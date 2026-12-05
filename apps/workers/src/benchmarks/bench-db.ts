import {
  createPool,
  getMigratorDatabaseUrl,
  getPool,
  loadRootEnvFile,
  runMigrations,
  type RunMigrationsResult,
} from "@fluxora/db";

const APPROVED_LOCAL_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "postgres",
]);

export interface VerifiedBenchDatabase {
  readonly benchUrl: string;
  readonly migratorBenchUrl: string | null;
  readonly dbName: string;
  readonly currentDatabase: string;
  readonly currentUser: string;
  readonly isSuperuser: boolean;
  readonly migrationsApplied: number;
}

/**
 * Validates that a benchmark database URL targets an approved local host
 * and a disposable benchmark/test database name (never `fluxora_dev` or prod).
 */
export function assertSafeBenchDatabaseUrl(
  rawUrl: string,
  devDatabaseUrl?: string,
): { url: URL; dbName: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (error) {
    throw new Error(
      `Invalid benchmark database URL: ${(error as Error).message}`,
    );
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase().trim();
  if (!APPROVED_LOCAL_HOSTS.has(host)) {
    throw new Error(
      `Safety violation: Benchmark database host "${parsed.hostname}" is not an approved local host.`,
    );
  }

  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, "")).trim();
  const lower = dbName.toLowerCase();
  if (
    lower.length === 0 ||
    lower === "postgres" ||
    lower === "template0" ||
    lower === "template1" ||
    lower === "fluxora_dev" ||
    lower.endsWith("_dev") ||
    lower.includes("prod")
  ) {
    throw new Error(
      `Safety violation: Database "${dbName}" is forbidden for benchmark writes.`,
    );
  }

  if (
    !lower.includes("bench") &&
    !lower.includes("_test") &&
    !lower.endsWith("_test")
  ) {
    throw new Error(
      `Safety violation: Benchmark database name "${dbName}" must explicitly include "bench" or "_test".`,
    );
  }

  if (!/^[a-zA-Z0-9_]+$/.test(dbName)) {
    throw new Error(
      `Safety violation: Benchmark database name "${dbName}" contains unsafe characters.`,
    );
  }

  if (devDatabaseUrl && devDatabaseUrl.trim().length > 0) {
    try {
      const parsedDev = new URL(devDatabaseUrl);
      const devDbName = decodeURIComponent(
        parsedDev.pathname.replace(/^\//, ""),
      ).trim();
      if (devDbName.toLowerCase() === lower) {
        throw new Error(
          `Safety violation: Benchmark database "${dbName}" matches development DATABASE_URL.`,
        );
      }
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes("Safety violation")
      ) {
        throw error;
      }
    }
  }

  return { url: parsed, dbName };
}

/**
 * Resolves `FLUXORA_BENCH_DATABASE_URL` (or derives a safe disposable
 * `fluxora_step72_bench_test` URL from `DATABASE_URL` without touching `fluxora_dev`).
 */
export function resolveBenchDatabaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): {
  benchUrl: string;
  dbName: string;
  adminUrl: string | null;
  migratorBenchUrl: string | null;
} {
  const devUrl = env.DATABASE_URL;
  const migratorUrl = env.MIGRATOR_DATABASE_URL?.trim();
  const explicit = env.FLUXORA_BENCH_DATABASE_URL?.trim();

  const deriveMigratorUrls = (
    targetDbName: string,
    fallbackUrl: string,
  ): { adminUrl: string | null; migratorBenchUrl: string | null } => {
    const base = migratorUrl && migratorUrl.length > 0 ? migratorUrl : fallbackUrl;
    try {
      const adminParsed = new URL(base);
      adminParsed.pathname = "/postgres";
      const migratorParsed = new URL(base);
      migratorParsed.pathname = `/${targetDbName}`;
      return {
        adminUrl: adminParsed.toString(),
        migratorBenchUrl:
          migratorUrl && migratorUrl.length > 0 ? migratorParsed.toString() : null,
      };
    } catch {
      return { adminUrl: null, migratorBenchUrl: null };
    }
  };

  if (explicit && explicit.length > 0) {
    const { dbName } = assertSafeBenchDatabaseUrl(explicit, devUrl);
    const { adminUrl, migratorBenchUrl } = deriveMigratorUrls(dbName, explicit);
    return { benchUrl: explicit, dbName, adminUrl, migratorBenchUrl };
  }

  if (!devUrl || devUrl.trim().length === 0) {
    throw new Error(
      "Neither FLUXORA_BENCH_DATABASE_URL nor DATABASE_URL is configured.",
    );
  }

  const derived = new URL(devUrl);
  const dbName = "fluxora_step72_bench_test";
  derived.pathname = `/${dbName}`;
  const benchUrl = derived.toString();
  assertSafeBenchDatabaseUrl(benchUrl, devUrl);

  const { adminUrl, migratorBenchUrl } = deriveMigratorUrls(dbName, devUrl);
  return { benchUrl, dbName, adminUrl, migratorBenchUrl };
}

/**
 * Derives a safe disposable worker connection URL targeting `benchDbName`
 * while preserving the `fluxora_worker` credentials from `WORKER_DATABASE_URL`
 * (or `FLUXORA_BENCH_WORKER_DATABASE_URL` when explicitly provided).
 * Never returns a URL pointing at `fluxora_dev` or a production database.
 */
export function resolveBenchWorkerDatabaseUrl(
  benchDbName: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const devUrl = env.DATABASE_URL;
  const devWorkerUrl = env.WORKER_DATABASE_URL?.trim();
  const explicitWorkerBench = env.FLUXORA_BENCH_WORKER_DATABASE_URL?.trim();

  const validateAgainstDevUrl = (candidate: string): void => {
    if (!devUrl || devUrl.trim().length === 0) return;
    const devDbName = decodeURIComponent(
      new URL(devUrl).pathname.replace(/^\//, ""),
    ).trim();
    if (devDbName.toLowerCase() !== benchDbName.toLowerCase()) {
      assertSafeBenchDatabaseUrl(candidate, devUrl);
    }
  };

  if (explicitWorkerBench && explicitWorkerBench.length > 0) {
    const { dbName } = assertSafeBenchDatabaseUrl(explicitWorkerBench, devWorkerUrl);
    validateAgainstDevUrl(explicitWorkerBench);
    if (dbName !== benchDbName) {
      throw new Error(
        `Safety violation: FLUXORA_BENCH_WORKER_DATABASE_URL targets "${dbName}", expected "${benchDbName}".`,
      );
    }
    return explicitWorkerBench;
  }

  if (devWorkerUrl && devWorkerUrl.length > 0) {
    const parsed = new URL(devWorkerUrl);
    parsed.pathname = `/${benchDbName}`;
    const derivedWorkerBench = parsed.toString();
    assertSafeBenchDatabaseUrl(derivedWorkerBench, devWorkerUrl);
    validateAgainstDevUrl(derivedWorkerBench);
    return derivedWorkerBench;
  }

  const { benchUrl, dbName } = resolveBenchDatabaseUrl(env);
  if (dbName !== benchDbName) {
    throw new Error(
      `Safety violation: Fallback benchmark URL targets "${dbName}", expected "${benchDbName}".`,
    );
  }
  return benchUrl;
}

/**
 * Ensures the disposable benchmark database exists (never dropping or resetting
 * any pre-existing database), applies pending migrations if needed, and verifies
 * the active database identity before any benchmark writes occur.
 */
export async function prepareBenchDatabase(): Promise<VerifiedBenchDatabase> {
  loadRootEnvFile();
  const migratorBaseUrl = getMigratorDatabaseUrl({
    allowDatabaseUrlFallback: false,
  });
  const { benchUrl, dbName, adminUrl, migratorBenchUrl } = resolveBenchDatabaseUrl({
    ...process.env,
    MIGRATOR_DATABASE_URL: migratorBaseUrl,
  });

  if (adminUrl === null || migratorBenchUrl === null) {
    throw new Error(
      "MIGRATOR_DATABASE_URL must be a valid PostgreSQL URL to provision and migrate the disposable benchmark database.",
    );
  }

  const adminPool = createPool(adminUrl);
  try {
    const existsRes = await adminPool.query<{ exists: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = $1) AS exists`,
      [dbName],
    );
    if (!existsRes.rows[0]?.exists) {
      await adminPool.query(`CREATE DATABASE ${dbName}`);
    }
  } finally {
    await adminPool.end().catch(() => {});
  }

  let migrationResult: RunMigrationsResult;
  const migratorPool = createPool(migratorBenchUrl);
  try {
    migrationResult = await runMigrations(migratorPool);
  } finally {
    await migratorPool.end().catch(() => {});
  }

  const pool = createPool(benchUrl);
  let identity:
    | {
        current_database: string;
        current_user: string;
        is_superuser: boolean;
      }
    | undefined;
  try {
    const identityRes = await pool.query<{
      current_database: string;
      current_user: string;
      is_superuser: boolean;
    }>(
      `SELECT
         current_database() AS current_database,
         current_user AS current_user,
         (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser`,
    );
    identity = identityRes.rows[0];
  } finally {
    await pool.end().catch(() => {});
  }
  if (!identity || identity.current_database !== dbName) {
    throw new Error(
      `Database identity check failed: expected "${dbName}", got "${identity?.current_database ?? "unknown"}"`,
    );
  }
  if (
    identity.current_database.toLowerCase() === "fluxora_dev" ||
    identity.current_database.toLowerCase().includes("prod")
  ) {
    throw new Error(
      `Safety violation: Refusing to run benchmark on "${identity.current_database}".`,
    );
  }

  return {
    benchUrl,
    migratorBenchUrl,
    dbName,
    currentDatabase: identity.current_database,
    currentUser: identity.current_user,
    isSuperuser: identity.is_superuser,
    migrationsApplied: migrationResult.applied.length,
  };
}

/**
 * Verifies that `fluxora_app` exists and is a non-superuser role without
 * `BYPASSRLS` so PostgreSQL Row-Level Security is strictly enforced.
 */
export async function verifyBenchAppRoleProperties(): Promise<{
  rolname: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
}> {
  const pool = getPool();
  const res = await pool.query<{
    rolname: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
  }>(
    `SELECT rolname, rolsuper, rolbypassrls
     FROM pg_roles
     WHERE rolname = 'fluxora_app'`,
  );

  const row = res.rows[0];
  if (!row) {
    throw new Error(`RLS verification failed: role "fluxora_app" does not exist.`);
  }
  if (row.rolsuper) {
    throw new Error(`RLS verification failed: "fluxora_app" has rolsuper = true.`);
  }
  if (row.rolbypassrls) {
    throw new Error(`RLS verification failed: "fluxora_app" has rolbypassrls = true.`);
  }

  return row;
}

/**
 * Grants non-superuser `fluxora_app` table/schema privileges on the verified
 * disposable benchmark database so RLS policies are actively enforced.
 */
export async function ensureBenchAppRoleGrants(
  verified?: Pick<VerifiedBenchDatabase, "migratorBenchUrl">,
): Promise<void> {
  await verifyBenchAppRoleProperties();
  const migratorBenchUrl =
    verified?.migratorBenchUrl ??
    resolveBenchDatabaseUrl(process.env).migratorBenchUrl;

  if (migratorBenchUrl !== null) {
    const adminPool = createPool(migratorBenchUrl);
    try {
      await adminPool.query(`GRANT USAGE ON SCHEMA public TO fluxora_app`);
      await adminPool.query(`GRANT SELECT ON TABLE organizations TO fluxora_app`);
      await adminPool.query(`
        GRANT SELECT, INSERT, UPDATE, DELETE
        ON TABLE repositories, repository_snapshots, commits, analysis_runs, graph_nodes, graph_edges, evidence, events
        TO fluxora_app
      `);
    } finally {
      await adminPool.end();
    }
    return;
  }

  const pool = getPool();
  const cur = await pool.query<{ current_user: string }>(
    `SELECT current_user AS current_user`,
  );
  if (cur.rows[0]?.current_user !== "fluxora_app") {
    await pool.query(`GRANT fluxora_app TO CURRENT_USER`);
    await pool.query(`GRANT USAGE ON SCHEMA public TO fluxora_app`);
    await pool.query(`GRANT SELECT ON TABLE organizations TO fluxora_app`);
    await pool.query(`
      GRANT SELECT, INSERT, UPDATE, DELETE
      ON TABLE repositories, repository_snapshots, commits, analysis_runs, graph_nodes, graph_edges, evidence, events
      TO fluxora_app
    `);
  }
}
