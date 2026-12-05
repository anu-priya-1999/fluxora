import pg from "pg";

import { getDatabaseUrl } from "./config.ts";

let pool: pg.Pool | undefined;
let configuredConnectionString: string | undefined;

export function createPool(connectionString: string): pg.Pool {
  const trimmed = connectionString.trim();
  if (trimmed.length === 0) {
    throw new Error("Database pool connection string must not be empty.");
  }

  return new pg.Pool({
    connectionString: trimmed,
    max: 10,
  });
}

export function configurePool(connectionString: string): pg.Pool {
  const trimmed = connectionString.trim();
  if (trimmed.length === 0) {
    throw new Error("Database pool connection string must not be empty.");
  }

  if (pool !== undefined) {
    if (configuredConnectionString !== trimmed) {
      throw new Error(
        "Database pool is already initialized and cannot be reconfigured with a different connection URL.",
      );
    }
    return pool;
  }

  configuredConnectionString = trimmed;
  pool = createPool(trimmed);
  return pool;
}

export function getConfiguredPoolUrl(): string | undefined {
  return configuredConnectionString;
}

export function getPool(): pg.Pool {
  if (pool === undefined) {
    const connectionString = getDatabaseUrl();
    configuredConnectionString = connectionString;
    pool = createPool(connectionString);
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool !== undefined) {
    const currentPool = pool;
    pool = undefined;
    configuredConnectionString = undefined;
    await currentPool.end();
  } else {
    configuredConnectionString = undefined;
  }
}
