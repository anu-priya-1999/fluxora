import pg from "pg";

import { loadRootEnvFile } from "../cli/env.ts";
import { getMigratorDatabaseUrl } from "../config.ts";
import { runMigrations } from "../migrate/runner.ts";
import { closePool, createPool } from "../pool.ts";

loadRootEnvFile();

export const APPROVED_TEST_HOSTS = [
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
  "postgres",
] as const;

export function isApprovedTestHost(hostname: string): boolean {
  const norm = hostname.replace(/^\[|\]$/g, "").toLowerCase().trim();
  return (APPROVED_TEST_HOSTS as readonly string[]).includes(norm);
}

export function assertApprovedTestHost(rawUrl: string | URL): URL {
  let parsed: URL;
  try {
    parsed = typeof rawUrl === "string" ? new URL(rawUrl) : rawUrl;
  } catch (err) {
    throw new Error(
      `Safety violation: Test database URL is not a valid URL: ${(err as Error).message}`,
    );
  }

  if (!isApprovedTestHost(parsed.hostname)) {
    throw new Error(
      `Safety violation: Test database URL targets unapproved remote host "${parsed.hostname}". ` +
        `Destructive and integration tests are restricted to approved local/CI hosts: ${APPROVED_TEST_HOSTS.join(", ")}.`,
    );
  }
  return parsed;
}

export function isApprovedTestDatabaseName(name: string): boolean {
  const lower = name.toLowerCase().trim();
  if (lower === "fluxora_dev" || lower.endsWith("_dev") || lower.includes("prod")) {
    return false;
  }
  return (
    lower.startsWith("fluxora_fix4_test") ||
    lower.startsWith("fluxora_scenario_") ||
    lower.startsWith("fluxora_clean_") ||
    lower.startsWith("fluxora_test_") ||
    lower.startsWith("fluxora_secdef_") ||
    lower.startsWith("fluxora_queue_") ||
    lower.includes("_test_") ||
    lower.endsWith("_test")
  );
}

export function verifyTestDatabaseSafety(
  testUrl: string,
  developmentUrl?: string,
): { dbName: string; host: string } {
  const parsed = assertApprovedTestHost(testUrl);
  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ""));

  if (!isApprovedTestDatabaseName(dbName)) {
    throw new Error(
      `Safety violation: Database name "${dbName}" is not an approved disposable test database. ` +
        `Refusing destructive test operations against non-test or development database.`,
    );
  }

  if (developmentUrl && developmentUrl.trim().length > 0) {
    try {
      const parsedDev = new URL(developmentUrl);
      const devDbName = decodeURIComponent(parsedDev.pathname.replace(/^\//, ""));
      if (
        devDbName.toLowerCase() === dbName.toLowerCase() &&
        parsedDev.hostname.toLowerCase() === parsed.hostname.toLowerCase()
      ) {
        throw new Error(
          `Safety violation: Test database URL targets the same database as development DATABASE_URL ("${dbName}"). ` +
            `Destructive tests must never target development databases.`,
        );
      }
    } catch (err) {
      if ((err as Error).message.includes("Safety violation")) {
        throw err;
      }
    }
  }

  return { dbName, host: parsed.hostname };
}

export function getScenarioTestDatabaseUrl(desiredDbName = "fluxora_fix4_test"): string {
  const explicit =
    process.env.FLUXORA_SCENARIO_TEST_DATABASE_URL ??
    process.env.FLUXORA_TEST_DATABASE_URL;

  if (explicit && explicit.trim().length > 0) {
    verifyTestDatabaseSafety(explicit, process.env.DATABASE_URL);
    return explicit.trim();
  }

  // Provisioning and migrations require explicit MIGRATOR_DATABASE_URL (never fall back to runtime DATABASE_URL)
  const baseMigratorUrl = getMigratorDatabaseUrl({
    allowDatabaseUrlFallback: false,
  });

  const parsed = assertApprovedTestHost(baseMigratorUrl);
  parsed.pathname = `/${desiredDbName}`;
  const derivedUrl = parsed.toString();
  verifyTestDatabaseSafety(derivedUrl, process.env.DATABASE_URL);
  return derivedUrl;
}

export function getAdminDatabaseUrl(): string {
  const baseMigratorUrl = getMigratorDatabaseUrl({
    allowDatabaseUrlFallback: false,
  });

  const parsed = assertApprovedTestHost(baseMigratorUrl);
  parsed.pathname = "/postgres";
  return parsed.toString();
}

export function deriveRuntimeTestDatabaseUrl(
  baseRuntimeUrl: string,
  dbName: string,
): string {
  const parsed = assertApprovedTestHost(baseRuntimeUrl);
  parsed.pathname = `/${dbName}`;
  const derivedUrl = parsed.toString();
  verifyTestDatabaseSafety(derivedUrl, process.env.DATABASE_URL);
  return derivedUrl;
}

export interface IsolatedTestDatabaseResult {
  pool: pg.Pool;
  migratorPool: pg.Pool;
  testUrl: string;
  migratorUrl: string;
  dbName: string;
  appUrl: string | null;
  workerUrl: string | null;
  teardown: () => Promise<void>;
}

export async function setupIsolatedTestDatabase(options?: {
  dbName?: string;
  cleanMigrations?: boolean;
}): Promise<IsolatedTestDatabaseResult> {
  const dbName = options?.dbName ?? `fluxora_fix4_test`;
  const testUrl = getScenarioTestDatabaseUrl(dbName);
  verifyTestDatabaseSafety(testUrl, process.env.DATABASE_URL);

  const adminUrl = getAdminDatabaseUrl();
  const adminClient = new pg.Client({ connectionString: adminUrl });
  await adminClient.connect();

  try {
    // Recreate clean disposable test database using migrator credentials only
    await adminClient.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE);`);
    await adminClient.query(`CREATE DATABASE ${dbName};`);
  } finally {
    await adminClient.end().catch(() => {});
  }

  // Use a dedicated migrator pool; never overwrite process.env.DATABASE_URL globally
  const migratorPool = createPool(testUrl);

  const dropDisposableDb = async (): Promise<void> => {
    const cleanupClient = new pg.Client({ connectionString: adminUrl });
    try {
      await cleanupClient.connect();
      await cleanupClient.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE);`);
    } catch {
      // Best-effort cleanup
    } finally {
      await cleanupClient.end().catch(() => {});
    }
  };

  try {
    if (options?.cleanMigrations !== false) {
      await runMigrations(migratorPool);
    }
  } catch (err) {
    await migratorPool.end().catch(() => {});
    await dropDisposableDb();
    throw err;
  }

  const rawAppUrl = process.env.DATABASE_URL?.trim();
  const appUrl =
    rawAppUrl && rawAppUrl.length > 0
      ? deriveRuntimeTestDatabaseUrl(rawAppUrl, dbName)
      : null;

  const rawWorkerUrl = process.env.WORKER_DATABASE_URL?.trim();
  const workerUrl =
    rawWorkerUrl && rawWorkerUrl.length > 0
      ? deriveRuntimeTestDatabaseUrl(rawWorkerUrl, dbName)
      : null;

  const teardown = async (): Promise<void> => {
    await closePool().catch(() => {});
    await migratorPool.end().catch(() => {});
    await dropDisposableDb();
  };

  return {
    pool: migratorPool,
    migratorPool,
    testUrl,
    migratorUrl: testUrl,
    dbName,
    appUrl,
    workerUrl,
    teardown,
  };
}

export async function ensureRlsTestRole(
  migratorPool: pg.Pool,
  options: {
    tables: readonly string[];
    selectOnlyTables?: readonly string[];
    functions?: readonly string[];
    types?: readonly string[];
  },
): Promise<void> {
  await migratorPool.query(`
    DO $$
    BEGIN
      CREATE ROLE fluxora_rls_test
        NOSUPERUSER
        NOCREATEDB
        NOCREATEROLE
        NOINHERIT
        NOLOGIN
        NOBYPASSRLS;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await migratorPool.query(`GRANT fluxora_rls_test TO CURRENT_USER`);
  await migratorPool.query(`GRANT USAGE ON SCHEMA public TO fluxora_rls_test`);

  for (const typeName of options.types ?? []) {
    await migratorPool.query(`
      DO $$
      BEGIN
        GRANT USAGE ON TYPE ${typeName} TO fluxora_rls_test;
      EXCEPTION
        WHEN undefined_object THEN NULL;
      END
      $$;
    `);
  }

  const functions = [
    "public.fluxora_current_org_id()",
    ...(options.functions ?? []),
  ];
  for (const fnSig of functions) {
    await migratorPool.query(
      `GRANT EXECUTE ON FUNCTION ${fnSig} TO fluxora_rls_test`,
    );
  }

  const selectOnlyTables = options.selectOnlyTables ?? ["public.organizations"];
  if (selectOnlyTables.length > 0) {
    await migratorPool.query(
      `GRANT SELECT ON TABLE ${selectOnlyTables.join(", ")} TO fluxora_rls_test`,
    );
  }

  if (options.tables.length > 0) {
    await migratorPool.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${options.tables.join(", ")} TO fluxora_rls_test`,
    );
  }
}

/**
 * Deterministically verifies that a target backend PID is actively waiting
 * on a PostgreSQL lock, eliminating timing assumptions in concurrency tests.
 */
export async function waitForLockWait(
  client: pg.Client | pg.Pool,
  blockedPid: number,
  timeoutMs = 5000,
): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const res = await client.query<{ count: string }>(
      `SELECT count(*) AS count FROM pg_locks WHERE pid = $1 AND NOT granted;`,
      [blockedPid],
    );
    if (parseInt(res.rows[0]?.count ?? "0", 10) > 0) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}
