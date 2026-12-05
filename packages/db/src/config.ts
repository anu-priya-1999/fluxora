const DATABASE_URL_ENV = "DATABASE_URL";
const WORKER_DATABASE_URL_ENV = "WORKER_DATABASE_URL";
const MIGRATOR_DATABASE_URL_ENV = "MIGRATOR_DATABASE_URL";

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
