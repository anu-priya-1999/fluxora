import { createHash, randomBytes } from "node:crypto";
import pg from "pg";

import { loadRootEnvFile } from "../cli/env.ts";
import {
  getExpectedWorkerDatabaseRole,
  getMigratorDatabaseUrl,
  LEGACY_SHARED_WORKER_ROLE,
  verifyWorkerDatabaseIdentity,
  WORKER_POOL_DATABASE_URL_ENV,
  type VerifiedWorkerDatabaseIdentity,
  type WorkerPoolName,
} from "../config.ts";
import { runMigrations } from "../migrate/runner.ts";
import { closePool, createPool } from "../pool.ts";

loadRootEnvFile();

export const INTEGRATION_TEST_DB_PREFIX = "fluxora_it_" as const;
export const TEST_DB_OWNERSHIP_HARNESS = "fluxora-isolated-test-db" as const;
export const TEST_DB_OWNERSHIP_SCHEMA_VERSION = 1 as const;
/**
 * Minimum and default retention period (in hours) before an orphaned
 * `fluxora_it_*` database may be reclaimed by `cleanupOrphanTestDatabases`.
 * Enforces at least 24 hours so recently crashed or active integration test
 * runs can be inspected before automatic cleanup.
 */
export const MIN_ORPHAN_RETENTION_HOURS = 24 as const;
export const DEFAULT_ORPHAN_RETENTION_HOURS = 24 as const;
const MAX_POSTGRES_IDENTIFIER_BYTES = 63;

const PROTECTED_DATABASE_NAMES = new Set([
  "postgres",
  "template0",
  "template1",
  "fluxora_dev",
  "fluxora_step72_bench_test",
  "fluxora_step82_role_audit",
  "nimphy_dev",
  "nimphy_e2e",
]);

const ORPHAN_CLEANUP_EXCLUDED_NAMES = new Set([
  ...PROTECTED_DATABASE_NAMES,
  "fluxora_queue_test",
]);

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

export function assertValidPostgresIdentifier(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new Error("Safety violation: Database name must not be empty.");
  }
  if (Buffer.byteLength(trimmed, "utf8") > MAX_POSTGRES_IDENTIFIER_BYTES) {
    throw new Error(
      `Safety violation: Database name "${trimmed}" exceeds PostgreSQL ${MAX_POSTGRES_IDENTIFIER_BYTES}-byte identifier limit.`,
    );
  }
  if (!/^[a-z][a-z0-9_]*$/.test(trimmed)) {
    throw new Error(
      `Safety violation: Database name "${trimmed}" must match /^[a-z][a-z0-9_]*$/.`,
    );
  }
  return trimmed;
}

export function generateIsolatedTestDatabaseName(now: Date = new Date()): string {
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(now.getUTCDate()).padStart(2, "0");
  const randomHex = randomBytes(6).toString("hex");
  return assertValidPostgresIdentifier(
    `${INTEGRATION_TEST_DB_PREFIX}${yyyy}${mm}${dd}_${randomHex}`,
  );
}

export function isApprovedTestDatabaseName(name: string): boolean {
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  if (
    lower.length === 0 ||
    Buffer.byteLength(trimmed, "utf8") > MAX_POSTGRES_IDENTIFIER_BYTES ||
    !/^[a-z][a-z0-9_]*$/.test(trimmed) ||
    PROTECTED_DATABASE_NAMES.has(lower) ||
    lower.endsWith("_dev") ||
    lower.includes("prod")
  ) {
    return false;
  }
  return (
    lower.startsWith(INTEGRATION_TEST_DB_PREFIX) ||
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

export function isOrphanCleanupCandidateName(name: string): boolean {
  const trimmed = name.trim();
  const lower = trimmed.toLowerCase();
  if (
    !lower.startsWith(INTEGRATION_TEST_DB_PREFIX) ||
    ORPHAN_CLEANUP_EXCLUDED_NAMES.has(lower)
  ) {
    return false;
  }
  return isApprovedTestDatabaseName(trimmed);
}

export function deriveDatabaseLockKeys(dbName: string): readonly [number, number] {
  const validated = assertValidPostgresIdentifier(dbName);
  const digest = createHash("sha256")
    .update(`fluxora:test-db-lock:${validated}`, "utf8")
    .digest();
  return [digest.readInt32BE(0), digest.readInt32BE(4)];
}

function quoteIdent(ident: string): string {
  return `"${assertValidPostgresIdentifier(ident)}"`;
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

export function derivePoolTestDatabaseUrl(
  pool: WorkerPoolName,
  dbName: string,
): string {
  const envName = WORKER_POOL_DATABASE_URL_ENV[pool];
  const rawPoolUrl = process.env[envName]?.trim();
  if (!rawPoolUrl || rawPoolUrl.length === 0) {
    throw new Error(
      `${envName} is required to derive isolated test URL for worker pool "${pool}". ` +
        `Legacy WORKER_DATABASE_URL and MIGRATOR_DATABASE_URL cannot be used as pool URLs.`,
    );
  }
  const expectedRole = getExpectedWorkerDatabaseRole(pool);
  const parsed = assertApprovedTestHost(rawPoolUrl);
  const configuredUser = decodeURIComponent(parsed.username);
  if (configuredUser === LEGACY_SHARED_WORKER_ROLE) {
    throw new Error(
      `Security violation: ${envName} cannot use retired legacy role "${LEGACY_SHARED_WORKER_ROLE}".`,
    );
  }
  if (configuredUser !== expectedRole) {
    throw new Error(
      `Security violation: ${envName} must configure username "${expectedRole}" (got "${configuredUser}").`,
    );
  }
  return deriveRuntimeTestDatabaseUrl(rawPoolUrl, dbName);
}

export interface DatabaseConnectionIdentity {
  readonly currentDatabase: string;
  readonly sessionUser: string;
  readonly currentUser: string;
  readonly runMarker: string;
}

export interface OrphanCleanupReport {
  readonly scanned: readonly string[];
  readonly dropped: readonly string[];
  readonly skippedActiveLock: readonly string[];
  readonly skippedActiveConnections: readonly string[];
  readonly skippedMissingMarker: readonly string[];
  readonly skippedRetention: readonly string[];
  readonly errors: readonly string[];
}

export interface IsolatedTestDatabaseResult {
  pool: pg.Pool;
  migratorPool: pg.Pool;
  testUrl: string;
  migratorUrl: string;
  dbName: string;
  appUrl: string | null;
  workerPoolUrls: Partial<Record<WorkerPoolName, string>>;
  identityVerification: {
    readonly runMarker: string;
    readonly migrator: DatabaseConnectionIdentity;
    readonly app: DatabaseConnectionIdentity | null;
    readonly workers: Partial<
      Record<WorkerPoolName, DatabaseConnectionIdentity & VerifiedWorkerDatabaseIdentity>
    >;
  };
  orphanCleanup: OrphanCleanupReport;
  trackPool: (poolToTrack: pg.Pool) => void;
  teardown: () => Promise<void>;
}

export async function verifyConnectionMarker(
  queryable: Pick<pg.Pool, "query">,
  expectedDbName: string,
  expectedRunMarker: string,
  expectedRole?: string,
): Promise<DatabaseConnectionIdentity> {
  const res = await queryable.query<{
    run_marker: string;
    current_database: string;
    session_user: string;
    current_user: string;
  }>(`
    SELECT
      m.run_marker,
      pg_catalog.current_database()::text AS current_database,
      session_user::text AS session_user,
      current_user::text AS current_user
    FROM public.fluxora_test_db_ownership AS m
    WHERE m.schema_version = $1 AND m.harness = $2
    LIMIT 1
  `, [TEST_DB_OWNERSHIP_SCHEMA_VERSION, TEST_DB_OWNERSHIP_HARNESS]);

  const row = res.rows[0];
  if (!row) {
    throw new Error(
      `Database identity verification failed: ownership marker missing in "${expectedDbName}".`,
    );
  }
  if (row.current_database !== expectedDbName) {
    throw new Error(
      `Database identity verification failed: expected current_database "${expectedDbName}", got "${row.current_database}".`,
    );
  }
  if (row.run_marker !== expectedRunMarker) {
    throw new Error(
      `Database identity verification failed: run marker mismatch for "${expectedDbName}".`,
    );
  }
  if (expectedRole !== undefined) {
    if (row.session_user !== expectedRole || row.current_user !== expectedRole) {
      throw new Error(
        `Database identity verification failed: expected session_user/current_user "${expectedRole}", got "${row.session_user}"/"${row.current_user}".`,
      );
    }
  }
  return {
    currentDatabase: row.current_database,
    sessionUser: row.session_user,
    currentUser: row.current_user,
    runMarker: row.run_marker,
  };
}

interface OwnershipMarkerInspection {
  readonly valid: boolean;
  readonly createdAt: Date | null;
}

export function parseOwnershipCreatedAt(
  rawCreatedAt: unknown,
  now: Date = new Date(),
): Date | null {
  if (rawCreatedAt === null || rawCreatedAt === undefined) {
    return null;
  }
  let parsed: Date;
  if (rawCreatedAt instanceof Date) {
    parsed = rawCreatedAt;
  } else if (typeof rawCreatedAt === "string" && rawCreatedAt.trim().length > 0) {
    parsed = new Date(rawCreatedAt);
  } else {
    return null;
  }
  const timeMs = parsed.getTime();
  if (!Number.isFinite(timeMs)) {
    return null;
  }
  if (timeMs > now.getTime()) {
    return null;
  }
  return parsed;
}

async function countOtherActiveConnections(
  adminClient: pg.Client,
  dbName: string,
): Promise<number> {
  const res = await adminClient.query<{ active_count: string }>(
    `SELECT count(*)::text AS active_count FROM pg_catalog.pg_stat_activity WHERE datname = $1 AND pid <> pg_catalog.pg_backend_pid()`,
    [dbName],
  );
  return Number.parseInt(res.rows[0]?.active_count ?? "0", 10);
}

async function inspectOwnershipMarker(
  baseMigratorUrl: string,
  dbName: string,
  now: Date = new Date(),
): Promise<OwnershipMarkerInspection> {
  const candidateUrl = new URL(baseMigratorUrl);
  candidateUrl.pathname = `/${dbName}`;
  const inspectClient = new pg.Client({
    connectionString: candidateUrl.toString(),
  });
  try {
    await inspectClient.connect();
    const markerRes = await inspectClient.query<{
      schema_version: number;
      harness: string;
      db_name: string;
      created_at: Date | string;
    }>(
      `SELECT schema_version, harness, db_name, created_at FROM public.fluxora_test_db_ownership LIMIT 2`,
    );
    if (markerRes.rows.length !== 1) {
      return { valid: false, createdAt: null };
    }
    const m = markerRes.rows[0];
    if (
      m === undefined ||
      m.schema_version !== TEST_DB_OWNERSHIP_SCHEMA_VERSION ||
      m.harness !== TEST_DB_OWNERSHIP_HARNESS ||
      m.db_name !== dbName
    ) {
      return { valid: false, createdAt: null };
    }
    const createdAt = parseOwnershipCreatedAt(m.created_at, now);
    if (createdAt === null) {
      return { valid: false, createdAt: null };
    }
    return { valid: true, createdAt };
  } catch {
    return { valid: false, createdAt: null };
  } finally {
    await inspectClient.end().catch(() => {});
  }
}

export async function cleanupOrphanTestDatabases(options?: {
  excludeDbName?: string;
  minRetentionHours?: number;
  now?: Date;
}): Promise<OrphanCleanupReport> {
  const minRetentionHours =
    options?.minRetentionHours ?? DEFAULT_ORPHAN_RETENTION_HOURS;
  if (
    !Number.isFinite(minRetentionHours) ||
    minRetentionHours < MIN_ORPHAN_RETENTION_HOURS
  ) {
    throw new Error(
      `Safety violation: Orphan retention period must be at least ${MIN_ORPHAN_RETENTION_HOURS} hours (got ${String(minRetentionHours)}).`,
    );
  }
  const retentionMs = minRetentionHours * 60 * 60 * 1000;
  const now = options?.now ?? new Date();

  const adminUrl = getAdminDatabaseUrl();
  const baseMigratorUrl = getMigratorDatabaseUrl({
    allowDatabaseUrlFallback: false,
  });
  const adminClient = new pg.Client({ connectionString: adminUrl });
  await adminClient.connect();

  const scanned: string[] = [];
  const dropped: string[] = [];
  const skippedActiveLock: string[] = [];
  const skippedActiveConnections: string[] = [];
  const skippedMissingMarker: string[] = [];
  const skippedRetention: string[] = [];
  const errors: string[] = [];

  try {
    const dbsRes = await adminClient.query<{ datname: string }>(
      `SELECT datname::text AS datname FROM pg_catalog.pg_database WHERE datname LIKE $1 ORDER BY datname ASC`,
      [`${INTEGRATION_TEST_DB_PREFIX}%`],
    );

    for (const row of dbsRes.rows) {
      const candidate = row.datname;
      if (candidate === options?.excludeDbName || !isOrphanCleanupCandidateName(candidate)) {
        continue;
      }
      scanned.push(candidate);

      const [key1, key2] = deriveDatabaseLockKeys(candidate);
      const lockRes = await adminClient.query<{ acquired: boolean }>(
        `SELECT pg_catalog.pg_try_advisory_lock($1::int4, $2::int4) AS acquired`,
        [key1, key2],
      );
      if (!lockRes.rows[0]?.acquired) {
        skippedActiveLock.push(candidate);
        continue;
      }

      try {
        const activeCount = await countOtherActiveConnections(adminClient, candidate);
        if (activeCount > 0) {
          skippedActiveConnections.push(candidate);
          continue;
        }

        // Verify valid harness ownership marker and retention period inside the candidate database
        const marker = await inspectOwnershipMarker(baseMigratorUrl, candidate, now);
        if (!marker.valid || marker.createdAt === null) {
          skippedMissingMarker.push(candidate);
          continue;
        }

        const ageMs = now.getTime() - marker.createdAt.getTime();
        if (ageMs < retentionMs) {
          skippedRetention.push(candidate);
          continue;
        }

        // Re-check pg_stat_activity after closing inspectClient
        if ((await countOtherActiveConnections(adminClient, candidate)) > 0) {
          skippedActiveConnections.push(candidate);
          continue;
        }

        await adminClient.query(`DROP DATABASE IF EXISTS ${quoteIdent(candidate)};`);
        dropped.push(candidate);
      } catch (err) {
        errors.push(`Failed to clean orphan "${candidate}": ${(err as Error).message}`);
      } finally {
        await adminClient
          .query(`SELECT pg_catalog.pg_advisory_unlock($1::int4, $2::int4)`, [key1, key2])
          .catch(() => {});
      }
    }
  } finally {
    await adminClient.end().catch(() => {});
  }

  return {
    scanned,
    dropped,
    skippedActiveLock,
    skippedActiveConnections,
    skippedMissingMarker,
    skippedRetention,
    errors,
  };
}

export async function setupIsolatedTestDatabase(options?: {
  dbName?: string;
  generateUniqueName?: boolean;
  cleanMigrations?: boolean;
  requiredWorkerPools?: readonly WorkerPoolName[];
  requireAppUrl?: boolean;
  cleanupOrphans?: boolean;
}): Promise<IsolatedTestDatabaseResult> {
  const useUniqueName =
    options?.generateUniqueName ?? (options?.dbName === undefined);
  const dbName = useUniqueName
    ? generateIsolatedTestDatabaseName()
    : assertValidPostgresIdentifier(options?.dbName ?? "fluxora_fix4_test");

  const testUrl = getScenarioTestDatabaseUrl(dbName);
  const { host } = verifyTestDatabaseSafety(testUrl, process.env.DATABASE_URL);

  const adminUrl = getAdminDatabaseUrl();
  const [lockKey1, lockKey2] = deriveDatabaseLockKeys(dbName);
  const lockClient = new pg.Client({ connectionString: adminUrl });
  await lockClient.connect();

  let lockAcquired = false;
  let dbCreated = false;
  let migratorPool: pg.Pool | undefined;
  const trackedPools: pg.Pool[] = [];

  const releaseLock = async (): Promise<void> => {
    try {
      if (lockAcquired) {
        await lockClient.query(
          `SELECT pg_catalog.pg_advisory_unlock($1::int4, $2::int4)`,
          [lockKey1, lockKey2],
        );
        lockAcquired = false;
      }
    } finally {
      await lockClient.end();
    }
  };

  const dropDisposableDbStrict = async (): Promise<void> => {
    const cleanupClient = new pg.Client({ connectionString: adminUrl });
    try {
      await cleanupClient.connect();
      await cleanupClient.query(`DROP DATABASE IF EXISTS ${quoteIdent(dbName)};`);
    } catch (err) {
      throw new Error(
        `Failed to drop disposable test database "${dbName}" on host "${host}". ` +
          `Manual recovery: DROP DATABASE IF EXISTS ${quoteIdent(dbName)}; ` +
          `Cause: ${(err as Error).message}`,
      );
    } finally {
      await cleanupClient.end().catch(() => {});
    }
  };

  const cleanupOnSetupFailure = async (primaryErr: unknown): Promise<never> => {
    const cleanupErrors: Error[] = [];
    for (const p of trackedPools) {
      try {
        await p.end();
      } catch (e) {
        cleanupErrors.push(e as Error);
      }
    }
    try {
      await closePool();
    } catch (e) {
      cleanupErrors.push(e as Error);
    }
    if (migratorPool !== undefined) {
      try {
        await migratorPool.end();
      } catch (e) {
        cleanupErrors.push(e as Error);
      }
    }
    if (dbCreated) {
      try {
        await dropDisposableDbStrict();
      } catch (e) {
        cleanupErrors.push(e as Error);
      }
    }
    try {
      await releaseLock();
    } catch (e) {
      cleanupErrors.push(e as Error);
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [primaryErr, ...cleanupErrors],
        `Provisioning failed AND cleanup encountered ${cleanupErrors.length} error(s) for "${dbName}": ` +
          `${(primaryErr as Error).message}`,
      );
    }
    throw primaryErr;
  };

  let orphanCleanup: OrphanCleanupReport = {
    scanned: [],
    dropped: [],
    skippedActiveLock: [],
    skippedActiveConnections: [],
    skippedMissingMarker: [],
    skippedRetention: [],
    errors: [],
  };

  try {
    const lockRes = await lockClient.query<{ acquired: boolean }>(
      `SELECT pg_catalog.pg_try_advisory_lock($1::int4, $2::int4) AS acquired`,
      [lockKey1, lockKey2],
    );
    if (!lockRes.rows[0]?.acquired) {
      throw new Error(
        `Failed to acquire run-ownership advisory lock for test database "${dbName}".`,
      );
    }
    lockAcquired = true;

    if (options?.cleanupOrphans !== false) {
      orphanCleanup = await cleanupOrphanTestDatabases({ excludeDbName: dbName });
    }

    const existsRes = await lockClient.query<{ exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = $1) AS exists`,
      [dbName],
    );
    if (existsRes.rows[0]?.exists === true) {
      const activeCount = await countOtherActiveConnections(lockClient, dbName);
      if (activeCount > 0) {
        throw new Error(
          `Safety violation: Pre-existing database "${dbName}" has ${activeCount} active connection(s). Refusing to reclaim or drop an active database.`,
        );
      }
      const baseMigratorUrl = getMigratorDatabaseUrl({
        allowDatabaseUrlFallback: false,
      });
      const now = new Date();
      const marker = await inspectOwnershipMarker(baseMigratorUrl, dbName, now);
      if (!marker.valid || marker.createdAt === null) {
        throw new Error(
          `Safety violation: Pre-existing database "${dbName}" does not have a verified "${TEST_DB_OWNERSHIP_HARNESS}" ownership marker. ` +
            `Refusing to drop or overwrite an unmarked database.`,
        );
      }
      const retentionMs = MIN_ORPHAN_RETENTION_HOURS * 60 * 60 * 1000;
      const ageMs = now.getTime() - marker.createdAt.getTime();
      if (ageMs < retentionMs) {
        throw new Error(
          `Safety violation: Pre-existing database "${dbName}" is within the ${MIN_ORPHAN_RETENTION_HOURS}-hour retention period. ` +
            `Refusing to reclaim or drop a recently created database.`,
        );
      }
      if ((await countOtherActiveConnections(lockClient, dbName)) > 0) {
        throw new Error(
          `Safety violation: Pre-existing database "${dbName}" has active connections. Refusing to reclaim or drop an active database.`,
        );
      }
      await lockClient.query(`DROP DATABASE ${quoteIdent(dbName)};`);
    }
    await lockClient.query(`CREATE DATABASE ${quoteIdent(dbName)};`);
    dbCreated = true;

    migratorPool = createPool(testUrl);

    const runMarker = randomBytes(32).toString("hex");
    await migratorPool.query(`
      CREATE TABLE IF NOT EXISTS public.fluxora_test_db_ownership (
        schema_version integer NOT NULL,
        harness text NOT NULL,
        db_name text NOT NULL,
        run_marker text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
      );
    `);
    await migratorPool.query(
      `INSERT INTO public.fluxora_test_db_ownership (schema_version, harness, db_name, run_marker) VALUES ($1, $2, $3, $4)`,
      [TEST_DB_OWNERSHIP_SCHEMA_VERSION, TEST_DB_OWNERSHIP_HARNESS, dbName, runMarker],
    );

    if (options?.cleanMigrations !== false) {
      await runMigrations(migratorPool);
    }

    const requiredPools = options?.requiredWorkerPools ?? [];
    const rolesToGrant: string[] = [];
    for (const poolName of requiredPools) {
      rolesToGrant.push(getExpectedWorkerDatabaseRole(poolName));
    }
    const rawAppUrl = process.env.DATABASE_URL?.trim();
    const appUrl =
      rawAppUrl && rawAppUrl.length > 0
        ? deriveRuntimeTestDatabaseUrl(rawAppUrl, dbName)
        : null;
    if (appUrl !== null) {
      const appUser = decodeURIComponent(new URL(appUrl).username);
      if (appUser === "fluxora_app") {
        rolesToGrant.push("fluxora_app");
      }
    }
    if (rolesToGrant.length > 0) {
      const existingRolesRes = await migratorPool.query<{ rolname: string }>(
        `SELECT rolname::text AS rolname FROM pg_catalog.pg_roles WHERE rolname = ANY($1::text[])`,
        [rolesToGrant],
      );
      const existingRoles = existingRolesRes.rows.map((r) => quoteIdent(r.rolname));
      if (existingRoles.length > 0) {
        await migratorPool.query(
          `GRANT SELECT ON TABLE public.fluxora_test_db_ownership TO ${existingRoles.join(", ")}`,
        );
      }
    }

    const migratorIdentity = await verifyConnectionMarker(migratorPool, dbName, runMarker);

    if (options?.requireAppUrl && appUrl === null) {
      throw new Error("DATABASE_URL is required for this isolated test suite.");
    }

    let appIdentity: DatabaseConnectionIdentity | null = null;
    if (options?.requireAppUrl && appUrl !== null) {
      const appCheckPool = createPool(appUrl);
      try {
        appIdentity = await verifyConnectionMarker(
          appCheckPool,
          dbName,
          runMarker,
          "fluxora_app",
        );
      } finally {
        await appCheckPool.end().catch(() => {});
      }
    }

    const workerPoolUrls: Partial<Record<WorkerPoolName, string>> = {};
    const workerIdentities: Partial<
      Record<WorkerPoolName, DatabaseConnectionIdentity & VerifiedWorkerDatabaseIdentity>
    > = {};

    for (const poolName of requiredPools) {
      const poolUrl = derivePoolTestDatabaseUrl(poolName, dbName);
      workerPoolUrls[poolName] = poolUrl;
      const checkPool = createPool(poolUrl);
      try {
        const verifiedRole = await verifyWorkerDatabaseIdentity(checkPool, poolName);
        const markerIdentity = await verifyConnectionMarker(
          checkPool,
          dbName,
          runMarker,
          verifiedRole.expectedRole,
        );
        workerIdentities[poolName] = {
          ...verifiedRole,
          ...markerIdentity,
        };
      } finally {
        await checkPool.end().catch(() => {});
      }
    }

    const teardown = async (): Promise<void> => {
      const cleanupErrors: Error[] = [];
      for (const p of trackedPools) {
        try {
          await p.end();
        } catch (e) {
          cleanupErrors.push(e as Error);
        }
      }
      try {
        await closePool();
      } catch (e) {
        cleanupErrors.push(e as Error);
      }
      if (migratorPool !== undefined) {
        try {
          await migratorPool.end();
        } catch (e) {
          cleanupErrors.push(e as Error);
        }
      }
      try {
        await dropDisposableDbStrict();
      } catch (e) {
        cleanupErrors.push(e as Error);
      }
      try {
        await releaseLock();
      } catch (e) {
        cleanupErrors.push(e as Error);
      }
      if (cleanupErrors.length > 0) {
        throw new AggregateError(
          cleanupErrors,
          `Test database teardown failed for "${dbName}" on "${host}": ` +
            cleanupErrors.map((e) => e.message).join("; "),
        );
      }
    };

    return {
      pool: migratorPool,
      migratorPool,
      testUrl,
      migratorUrl: testUrl,
      dbName,
      appUrl,
      workerPoolUrls,
      identityVerification: {
        runMarker,
        migrator: migratorIdentity,
        app: appIdentity,
        workers: workerIdentities,
      },
      orphanCleanup,
      trackPool: (poolToTrack: pg.Pool) => {
        trackedPools.push(poolToTrack);
      },
      teardown,
    };
  } catch (err) {
    return await cleanupOnSetupFailure(err);
  }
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
