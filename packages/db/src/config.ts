import { readFileSync } from "node:fs";
import type pg from "pg";

const DATABASE_URL_ENV = "DATABASE_URL";
const WORKER_DATABASE_URL_ENV = "WORKER_DATABASE_URL";
const MIGRATOR_DATABASE_URL_ENV = "MIGRATOR_DATABASE_URL";
const READ_REPLICA_DATABASE_URL_ENV = "READ_REPLICA_DATABASE_URL";
const READ_REPLICA_MAX_POOL_SIZE_ENV = "READ_REPLICA_MAX_POOL_SIZE";
const READ_REPLICA_CONNECTION_TIMEOUT_MS_ENV = "READ_REPLICA_CONNECTION_TIMEOUT_MS";
const READ_REPLICA_IDLE_TIMEOUT_MS_ENV = "READ_REPLICA_IDLE_TIMEOUT_MS";
const DATABASE_SSL_CA_ENV = "DATABASE_SSL_CA";
const DATABASE_SSL_CA_PATH_ENV = "DATABASE_SSL_CA_PATH";
const PGSSLROOTCERT_ENV = "PGSSLROOTCERT";
const PGSSLMODE_ENV = "PGSSLMODE";

const INSECURE_POSTGRES_SSLMODES = new Set([
  "disable",
  "allow",
  "prefer",
  "no-verify",
]);
const ALLOWED_TLS_POSTGRES_SSLMODES = new Set([
  "require",
  "verify-ca",
  "verify-full",
]);

export class PostgresTlsConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PostgresTlsConfigurationError";
  }
}

export interface PostgresSslConfig {
  readonly rejectUnauthorized: true;
  readonly ca?: string;
}

export const WORKER_POOL_NAMES = [
  "ingest",
  "analysis",
  "impact",
  "simulation",
  "ai",
] as const;

export type WorkerPoolName = (typeof WORKER_POOL_NAMES)[number];

export const WORKER_POOL_DATABASE_URL_ENV: Readonly<Record<WorkerPoolName, string>> = {
  ingest: "WORKER_INGEST_DATABASE_URL",
  analysis: "WORKER_ANALYSIS_DATABASE_URL",
  impact: "WORKER_IMPACT_DATABASE_URL",
  simulation: "WORKER_SIMULATION_DATABASE_URL",
  ai: "WORKER_AI_DATABASE_URL",
};

export const WORKER_POOL_DATABASE_ROLES: Readonly<Record<WorkerPoolName, string>> = {
  ingest: "fluxora_worker_ingest",
  analysis: "fluxora_worker_analysis",
  impact: "fluxora_worker_impact",
  simulation: "fluxora_worker_simulation",
  ai: "fluxora_worker_ai",
};

export const LEGACY_SHARED_WORKER_ROLE = "fluxora_worker" as const;

export interface WorkerPoolDatabaseUrlOptions extends DatabaseUrlFallbackOptions {
  readonly allowWorkerDatabaseUrlFallback?: boolean;
}

export const DEFAULT_READ_REPLICA_MAX_POOL_SIZE = 10;
export const MIN_READ_REPLICA_MAX_POOL_SIZE = 1;
export const MAX_READ_REPLICA_MAX_POOL_SIZE = 50;
export const DEFAULT_READ_REPLICA_CONNECTION_TIMEOUT_MS = 5_000;
export const DEFAULT_READ_REPLICA_IDLE_TIMEOUT_MS = 30_000;

export interface DatabaseUrlFallbackOptions {
  readonly allowDatabaseUrlFallback?: boolean;
}

function loadPostgresCaCertificate(env: NodeJS.ProcessEnv): string | undefined {
  const inlineCa = env[DATABASE_SSL_CA_ENV];
  if (inlineCa !== undefined) {
    const normalized = inlineCa.replace(/\\n/g, "\n").trim();
    if (normalized.length === 0 || !normalized.includes("BEGIN CERTIFICATE")) {
      throw new PostgresTlsConfigurationError(
        `${DATABASE_SSL_CA_ENV} must contain a valid PEM certificate.`,
      );
    }
    return normalized;
  }

  const caPath =
    env[DATABASE_SSL_CA_PATH_ENV]?.trim() || env[PGSSLROOTCERT_ENV]?.trim();
  if (caPath !== undefined && caPath.length > 0) {
    let pem: string;
    try {
      pem = readFileSync(caPath, "utf8").trim();
    } catch {
      throw new PostgresTlsConfigurationError(
        "Configured PostgreSQL SSL CA certificate file could not be read.",
      );
    }
    if (pem.length === 0 || !pem.includes("BEGIN CERTIFICATE")) {
      throw new PostgresTlsConfigurationError(
        "Configured PostgreSQL SSL CA certificate file does not contain a valid PEM certificate.",
      );
    }
    return pem;
  }

  return undefined;
}

export function resolvePostgresSslOptions(
  connectionString: string,
  env: NodeJS.ProcessEnv = process.env,
): PostgresSslConfig | undefined {
  const trimmed = connectionString.trim();
  if (trimmed.length === 0) {
    throw new PostgresTlsConfigurationError(
      "Database pool connection string must not be empty.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new PostgresTlsConfigurationError(
      "Database connection string is not a valid PostgreSQL connection URL.",
    );
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new PostgresTlsConfigurationError(
      "Database connection string must use a postgres:// or postgresql:// protocol.",
    );
  }

  if (parsed.hostname.length === 0) {
    throw new PostgresTlsConfigurationError(
      "Database connection string must include a database hostname.",
    );
  }

  const isProduction = env.NODE_ENV?.trim().toLowerCase() === "production";
  const urlSslMode = parsed.searchParams.get("sslmode")?.trim().toLowerCase();
  const envSslMode = env[PGSSLMODE_ENV]?.trim().toLowerCase();
  const effectiveSslMode =
    urlSslMode && urlSslMode.length > 0
      ? urlSslMode
      : envSslMode && envSslMode.length > 0
        ? envSslMode
        : undefined;
  const sslParam = parsed.searchParams.get("ssl")?.trim().toLowerCase();
  const rejectUnauthorizedParam = parsed.searchParams
    .get("sslrejectunauthorized")
    ?.trim()
    .toLowerCase();

  if (
    rejectUnauthorizedParam === "false" ||
    rejectUnauthorizedParam === "0" ||
    effectiveSslMode === "no-verify"
  ) {
    throw new PostgresTlsConfigurationError(
      "PostgreSQL certificate verification cannot be disabled.",
    );
  }

  if (isProduction) {
    if (env.NODE_TLS_REJECT_UNAUTHORIZED?.trim() === "0") {
      throw new PostgresTlsConfigurationError(
        "NODE_TLS_REJECT_UNAUTHORIZED=0 is prohibited in NODE_ENV=production.",
      );
    }

    if (sslParam === "false" || sslParam === "0") {
      throw new PostgresTlsConfigurationError(
        "PostgreSQL TLS cannot be disabled in NODE_ENV=production.",
      );
    }

    if (
      effectiveSslMode !== undefined &&
      INSECURE_POSTGRES_SSLMODES.has(effectiveSslMode)
    ) {
      throw new PostgresTlsConfigurationError(
        `PostgreSQL TLS cannot use insecure sslmode="${effectiveSslMode}" in NODE_ENV=production.`,
      );
    }

    const explicitTls =
      (effectiveSslMode !== undefined &&
        ALLOWED_TLS_POSTGRES_SSLMODES.has(effectiveSslMode)) ||
      sslParam === "true" ||
      sslParam === "1";

    if (!explicitTls) {
      if (effectiveSslMode !== undefined) {
        throw new PostgresTlsConfigurationError(
          `Unsupported PostgreSQL sslmode="${effectiveSslMode}" in NODE_ENV=production.`,
        );
      }
      throw new PostgresTlsConfigurationError(
        "PostgreSQL connection URL must explicitly require TLS (e.g. sslmode=verify-full or sslmode=require) in NODE_ENV=production.",
      );
    }

    const ca = loadPostgresCaCertificate(env);
    return {
      rejectUnauthorized: true,
      ...(ca !== undefined ? { ca } : {}),
    };
  }

  const wantsTlsInNonProd =
    (effectiveSslMode !== undefined &&
      ALLOWED_TLS_POSTGRES_SSLMODES.has(effectiveSslMode)) ||
    sslParam === "true" ||
    sslParam === "1";

  if (wantsTlsInNonProd) {
    const ca = loadPostgresCaCertificate(env);
    return {
      rejectUnauthorized: true,
      ...(ca !== undefined ? { ca } : {}),
    };
  }

  return undefined;
}

function validatePostgresUrl(rawUrl: string, envName: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new Error(`${envName} must not be empty.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${envName} is not a valid PostgreSQL connection URL.`);
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(
      `${envName} must use a postgres:// or postgresql:// protocol.`,
    );
  }

  if (parsed.hostname.length === 0) {
    throw new Error(`${envName} must include a database hostname.`);
  }

  resolvePostgresSslOptions(trimmed);

  return trimmed;
}

export function getDatabaseUrl(): string {
  const url = process.env[DATABASE_URL_ENV];
  if (url === undefined || url.trim().length === 0) {
    throw new Error(
      `${DATABASE_URL_ENV} is not set. Copy .env.example to .env and point it at your local fluxora_dev database.`,
    );
  }
  return validatePostgresUrl(url, DATABASE_URL_ENV);
}

export function getWorkerDatabaseUrl(
  options?: DatabaseUrlFallbackOptions,
): string {
  const url = process.env[WORKER_DATABASE_URL_ENV];
  if (url !== undefined && url.trim().length > 0) {
    return validatePostgresUrl(url, WORKER_DATABASE_URL_ENV);
  }

  const allowFallback =
    options?.allowDatabaseUrlFallback === true &&
    process.env.NODE_ENV !== "production";

  if (allowFallback) {
    const fallbackUrl = process.env[DATABASE_URL_ENV];
    if (fallbackUrl !== undefined && fallbackUrl.trim().length > 0) {
      return validatePostgresUrl(fallbackUrl, DATABASE_URL_ENV);
    }
  }

  throw new Error(
    `${WORKER_DATABASE_URL_ENV} is not set. Configure ${WORKER_DATABASE_URL_ENV} with fluxora_worker credentials.`,
  );
}

export function getExpectedWorkerDatabaseRole(pool: WorkerPoolName): string {
  if (!(WORKER_POOL_NAMES as readonly string[]).includes(pool)) {
    throw new Error(
      `Invalid worker pool "${String(pool)}"; expected one of: ${WORKER_POOL_NAMES.join(", ")}.`,
    );
  }
  return WORKER_POOL_DATABASE_ROLES[pool];
}

export function getWorkerPoolDatabaseUrl(
  pool: WorkerPoolName,
  options?: WorkerPoolDatabaseUrlOptions,
): string {
  if (!(WORKER_POOL_NAMES as readonly string[]).includes(pool)) {
    throw new Error(
      `Invalid worker pool "${String(pool)}"; expected one of: ${WORKER_POOL_NAMES.join(", ")}.`,
    );
  }

  const envName = WORKER_POOL_DATABASE_URL_ENV[pool];
  const expectedRole = WORKER_POOL_DATABASE_ROLES[pool];
  const url = process.env[envName];
  if (url !== undefined && url.trim().length > 0) {
    return validatePostgresUrl(url, envName);
  }

  const isProduction = process.env.NODE_ENV === "production";
  if (!isProduction && options?.allowWorkerDatabaseUrlFallback === true) {
    const legacyWorkerUrl = process.env[WORKER_DATABASE_URL_ENV];
    if (legacyWorkerUrl !== undefined && legacyWorkerUrl.trim().length > 0) {
      return validatePostgresUrl(legacyWorkerUrl, WORKER_DATABASE_URL_ENV);
    }
    if (options.allowDatabaseUrlFallback === true) {
      const devUrl = process.env[DATABASE_URL_ENV];
      if (devUrl !== undefined && devUrl.trim().length > 0) {
        return validatePostgresUrl(devUrl, DATABASE_URL_ENV);
      }
    }
  }

  throw new Error(
    `${envName} is not set. Configure ${envName} with ${expectedRole} credentials.`,
  );
}

export interface VerifiedWorkerDatabaseIdentity {
  readonly sessionUser: string;
  readonly currentUser: string;
  readonly expectedRole: string;
}

/**
 * Verifies the authenticated PostgreSQL session identity for a worker pool at startup.
 * Fails closed if the session is not authenticated as the exact pool role
 * (`session_user` and `current_user`), lacks `LOGIN` or `NOINHERIT`, uses the former
 * shared `fluxora_worker` role, has membership in `fluxora_queue` or any other pool
 * role, or has elevated privileges (`SUPERUSER`, `BYPASSRLS`).
 */
export async function verifyWorkerDatabaseIdentity(
  queryable: Pick<pg.Pool, "query">,
  pool: WorkerPoolName,
  options?: { readonly requireExactRole?: boolean },
): Promise<VerifiedWorkerDatabaseIdentity> {
  const expectedRole = getExpectedWorkerDatabaseRole(pool);
  const requireExactRole = options?.requireExactRole ?? true;
  const otherPoolRoles = WORKER_POOL_NAMES.filter((name) => name !== pool).map(
    (name) => WORKER_POOL_DATABASE_ROLES[name],
  );

  const result = await queryable.query<{
    session_user: string;
    current_user: string;
    can_login: boolean;
    has_inherit: boolean;
    has_queue_membership: boolean;
    has_legacy_worker_membership: boolean;
    other_pool_memberships: string[];
    is_superuser: boolean;
    bypasses_rls: boolean;
  }>(
    `
    SELECT
      session_user::text AS session_user,
      current_user::text AS current_user,
      r.rolcanlogin AS can_login,
      r.rolinherit AS has_inherit,
      CASE
        WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_queue')
          THEN pg_catalog.pg_has_role(session_user, 'fluxora_queue', 'MEMBER')
        ELSE false
      END AS has_queue_membership,
      CASE
        WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker')
          THEN pg_catalog.pg_has_role(session_user, 'fluxora_worker', 'MEMBER')
        ELSE false
      END AS has_legacy_worker_membership,
      COALESCE(
        ARRAY(
          SELECT other_role
          FROM unnest($1::text[]) AS other_role
          WHERE EXISTS (
            SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = other_role
          )
          AND other_role <> session_user::text
          AND pg_catalog.pg_has_role(session_user, other_role, 'MEMBER')
        ),
        ARRAY[]::text[]
      ) AS other_pool_memberships,
      r.rolsuper AS is_superuser,
      r.rolbypassrls AS bypasses_rls
    FROM pg_catalog.pg_roles AS r
    WHERE r.rolname = session_user
  `,
    [otherPoolRoles],
  );

  const row = result.rows[0];
  if (row === undefined) {
    throw new Error(
      `Failed to verify PostgreSQL session identity for worker pool "${pool}".`,
    );
  }

  if (row.is_superuser || row.bypasses_rls) {
    throw new Error(
      `Security violation: worker pool "${pool}" authenticated as privileged role "${row.session_user}" (SUPERUSER or BYPASSRLS).`,
    );
  }

  if (row.has_queue_membership) {
    throw new Error(
      `Security violation: worker pool "${pool}" role "${row.session_user}" must not be a member of fluxora_queue.`,
    );
  }

  if (requireExactRole) {
    if (
      row.session_user === LEGACY_SHARED_WORKER_ROLE ||
      row.has_legacy_worker_membership
    ) {
      throw new Error(
        `Security violation: worker pool "${pool}" cannot use shared legacy role "${LEGACY_SHARED_WORKER_ROLE}"; expected "${expectedRole}".`,
      );
    }

    if (row.session_user !== expectedRole) {
      throw new Error(
        `Security violation: worker pool "${pool}" authenticated as "${row.session_user}" instead of expected "${expectedRole}".`,
      );
    }

    if (row.current_user !== expectedRole) {
      throw new Error(
        `Security violation: worker pool "${pool}" effective role "${row.current_user}" does not match expected "${expectedRole}".`,
      );
    }

    if (!row.can_login) {
      throw new Error(
        `Security violation: worker pool "${pool}" role "${expectedRole}" must have LOGIN enabled.`,
      );
    }

    if (row.has_inherit) {
      throw new Error(
        `Security violation: worker pool "${pool}" role "${expectedRole}" must have NOINHERIT.`,
      );
    }
  }

  if (row.other_pool_memberships.length > 0) {
    throw new Error(
      `Security violation: worker pool "${pool}" role "${row.session_user}" has forbidden cross-pool membership in: ${row.other_pool_memberships.join(", ")}.`,
    );
  }

  return {
    sessionUser: row.session_user,
    currentUser: row.current_user,
    expectedRole,
  };
}

export function getMigratorDatabaseUrl(
  options?: DatabaseUrlFallbackOptions,
): string {
  const url = process.env[MIGRATOR_DATABASE_URL_ENV];
  if (url !== undefined && url.trim().length > 0) {
    return validatePostgresUrl(url, MIGRATOR_DATABASE_URL_ENV);
  }

  const allowFallback = options?.allowDatabaseUrlFallback ?? true;
  if (allowFallback) {
    const fallbackUrl = process.env[DATABASE_URL_ENV];
    if (fallbackUrl !== undefined && fallbackUrl.trim().length > 0) {
      return validatePostgresUrl(fallbackUrl, DATABASE_URL_ENV);
    }
  }

  throw new Error(
    `${MIGRATOR_DATABASE_URL_ENV} is not set. Configure ${MIGRATOR_DATABASE_URL_ENV} with migration administrator credentials.`,
  );
}

function parseBoundedIntEnv(
  envName: string,
  defaultValue: number,
  minValue: number,
  maxValue: number,
): number {
  const raw = process.env[envName];
  if (raw === undefined || raw.trim().length === 0) {
    return defaultValue;
  }

  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${envName} must be an integer between ${minValue} and ${maxValue}.`);
  }

  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < minValue || parsed > maxValue) {
    throw new Error(`${envName} must be an integer between ${minValue} and ${maxValue}.`);
  }

  return parsed;
}

/**
 * Returns the optional read-replica PostgreSQL connection URL when configured,
 * or `undefined` when read-replica routing is disabled.
 */
export function getReadReplicaDatabaseUrl(): string | undefined {
  const url = process.env[READ_REPLICA_DATABASE_URL_ENV];
  if (url === undefined || url.trim().length === 0) {
    return undefined;
  }
  return validatePostgresUrl(url, READ_REPLICA_DATABASE_URL_ENV);
}

export function getReadReplicaPoolMax(): number {
  return parseBoundedIntEnv(
    READ_REPLICA_MAX_POOL_SIZE_ENV,
    DEFAULT_READ_REPLICA_MAX_POOL_SIZE,
    MIN_READ_REPLICA_MAX_POOL_SIZE,
    MAX_READ_REPLICA_MAX_POOL_SIZE,
  );
}

export function getReadReplicaConnectionTimeoutMs(): number {
  return parseBoundedIntEnv(
    READ_REPLICA_CONNECTION_TIMEOUT_MS_ENV,
    DEFAULT_READ_REPLICA_CONNECTION_TIMEOUT_MS,
    100,
    60_000,
  );
}

export function getReadReplicaIdleTimeoutMs(): number {
  return parseBoundedIntEnv(
    READ_REPLICA_IDLE_TIMEOUT_MS_ENV,
    DEFAULT_READ_REPLICA_IDLE_TIMEOUT_MS,
    1_000,
    300_000,
  );
}
