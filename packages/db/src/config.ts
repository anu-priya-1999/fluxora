const DATABASE_URL_ENV = "DATABASE_URL";
const WORKER_DATABASE_URL_ENV = "WORKER_DATABASE_URL";
const MIGRATOR_DATABASE_URL_ENV = "MIGRATOR_DATABASE_URL";
const READ_REPLICA_DATABASE_URL_ENV = "READ_REPLICA_DATABASE_URL";
const READ_REPLICA_MAX_POOL_SIZE_ENV = "READ_REPLICA_MAX_POOL_SIZE";
const READ_REPLICA_CONNECTION_TIMEOUT_MS_ENV = "READ_REPLICA_CONNECTION_TIMEOUT_MS";
const READ_REPLICA_IDLE_TIMEOUT_MS_ENV = "READ_REPLICA_IDLE_TIMEOUT_MS";

export const DEFAULT_READ_REPLICA_MAX_POOL_SIZE = 10;
export const MIN_READ_REPLICA_MAX_POOL_SIZE = 1;
export const MAX_READ_REPLICA_MAX_POOL_SIZE = 50;
export const DEFAULT_READ_REPLICA_CONNECTION_TIMEOUT_MS = 5_000;
export const DEFAULT_READ_REPLICA_IDLE_TIMEOUT_MS = 30_000;

export interface DatabaseUrlFallbackOptions {
  readonly allowDatabaseUrlFallback?: boolean;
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
