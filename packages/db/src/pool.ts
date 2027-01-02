import {
  emitDbRoutingLog,
  recordDbReplicaHealthCheck,
  recordDbRoutingError,
} from "@fluxora/observability/signals";
import pg from "pg";

import {
  getDatabaseUrl,
  getReadReplicaConnectionTimeoutMs,
  getReadReplicaDatabaseUrl,
  getReadReplicaIdleTimeoutMs,
  getReadReplicaPoolMax,
  resolvePostgresSslOptions,
} from "./config.ts";

let pool: pg.Pool | undefined;
let configuredConnectionString: string | undefined;

let readReplicaPool: pg.Pool | undefined;
let configuredReadReplicaConnectionString: string | undefined;
const readReplicaPools = new WeakSet<pg.Pool>();

function attachPoolErrorListener(
  targetPool: pg.Pool,
  poolRole: "primary" | "replica",
): void {
  targetPool.on("error", (error: unknown) => {
    const errorName =
      error instanceof Error && error.name.trim().length > 0
        ? error.name.trim()
        : "UnknownError";
    const rawCode =
      typeof error === "object" && error !== null
        ? (error as { code?: unknown }).code
        : undefined;
    const errorCode =
      typeof rawCode === "string" && rawCode.trim().length > 0
        ? rawCode.trim()
        : "unknown";

    recordDbRoutingError({
      target: poolRole,
      reason: errorCode !== "unknown" ? errorCode : errorName,
    });

    // Log only bounded, non-sensitive metadata (never URLs, credentials, SQL, or tenant IDs).
    emitDbRoutingLog("PostgreSQL idle pool client error", "error", {
      pool_role: poolRole,
      error_name: errorName,
      error_code: errorCode,
    });
  });
}

export class ReplicaWriteForbiddenError extends Error {
  constructor(operation: string) {
    super(
      `Write operation "${operation}" cannot be executed against the read-replica pool.`,
    );
    this.name = "ReplicaWriteForbiddenError";
  }
}

export interface ReadReplicaHealthStatus {
  readonly configured: boolean;
  readonly available: boolean;
  readonly latencyMs: number;
  readonly inRecovery?: boolean;
  readonly lagMs?: number | null;
  readonly error?: string;
}

export function createPool(connectionString: string): pg.Pool {
  const trimmed = connectionString.trim();
  if (trimmed.length === 0) {
    throw new Error("Database pool connection string must not be empty.");
  }

  const ssl = resolvePostgresSslOptions(trimmed);
  const createdPool = new pg.Pool({
    connectionString: trimmed,
    max: 10,
    ...(ssl !== undefined ? { ssl } : {}),
  });
  attachPoolErrorListener(createdPool, "primary");
  return createdPool;
}

export function createReadReplicaPool(connectionString: string): pg.Pool {
  const trimmed = connectionString.trim();
  if (trimmed.length === 0) {
    throw new Error("Read-replica pool connection string must not be empty.");
  }

  const ssl = resolvePostgresSslOptions(trimmed);
  const createdPool = new pg.Pool({
    connectionString: trimmed,
    max: getReadReplicaPoolMax(),
    connectionTimeoutMillis: getReadReplicaConnectionTimeoutMs(),
    idleTimeoutMillis: getReadReplicaIdleTimeoutMs(),
    ...(ssl !== undefined ? { ssl } : {}),
  });
  attachPoolErrorListener(createdPool, "replica");
  readReplicaPools.add(createdPool);
  return createdPool;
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

export function configureReadReplicaPool(connectionString: string): pg.Pool {
  const trimmed = connectionString.trim();
  if (trimmed.length === 0) {
    throw new Error("Read-replica pool connection string must not be empty.");
  }

  if (readReplicaPool !== undefined) {
    if (configuredReadReplicaConnectionString !== trimmed) {
      throw new Error(
        "Read-replica pool is already initialized and cannot be reconfigured with a different connection URL.",
      );
    }
    return readReplicaPool;
  }

  configuredReadReplicaConnectionString = trimmed;
  readReplicaPool = createReadReplicaPool(trimmed);
  return readReplicaPool;
}

export function getConfiguredPoolUrl(): string | undefined {
  return configuredConnectionString;
}

export function getConfiguredReadReplicaPoolUrl(): string | undefined {
  return configuredReadReplicaConnectionString;
}

export function hasReadReplicaPool(): boolean {
  return readReplicaPool !== undefined || getReadReplicaDatabaseUrl() !== undefined;
}

export function getPool(): pg.Pool {
  if (pool === undefined) {
    const connectionString = getDatabaseUrl();
    configuredConnectionString = connectionString;
    pool = createPool(connectionString);
  }
  return pool;
}

export function getReadReplicaPool(): pg.Pool | undefined {
  if (readReplicaPool === undefined) {
    const connectionString = getReadReplicaDatabaseUrl();
    if (connectionString === undefined) {
      return undefined;
    }
    configuredReadReplicaConnectionString = connectionString;
    readReplicaPool = createReadReplicaPool(connectionString);
  }
  return readReplicaPool;
}

/**
 * Guards write/mutation paths so they can never accidentally execute against
 * the read-replica pool.
 */
export function assertPrimaryPool(candidatePool: pg.Pool, operation: string): void {
  if (
    readReplicaPools.has(candidatePool) ||
    (readReplicaPool !== undefined && candidatePool === readReplicaPool)
  ) {
    throw new ReplicaWriteForbiddenError(operation);
  }
}

const REPLICA_HEALTH_QUERY = `
  SELECT
    pg_is_in_recovery() AS in_recovery,
    CASE
      WHEN pg_is_in_recovery() AND pg_last_xact_replay_timestamp() IS NOT NULL
      THEN GREATEST(0, EXTRACT(EPOCH FROM (now() - pg_last_xact_replay_timestamp())) * 1000)
      ELSE NULL
    END AS lag_ms
`;

interface ReplicaHealthQueryRow {
  readonly in_recovery?: boolean | null;
  readonly lag_ms?: number | string | null;
}

export async function checkReadReplicaHealth(
  replicaPool?: pg.Pool,
): Promise<ReadReplicaHealthStatus> {
  const replica = replicaPool ?? getReadReplicaPool();
  if (replica === undefined) {
    recordDbReplicaHealthCheck({ configured: false, available: false });
    return {
      configured: false,
      available: false,
      latencyMs: 0,
    };
  }

  const startedAt = performance.now();
  try {
    const result = await replica.query<ReplicaHealthQueryRow>(REPLICA_HEALTH_QUERY);
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    const row = result.rows?.[0];
    const inRecovery = Boolean(row?.in_recovery);
    const rawLagMs = row?.lag_ms;
    const parsedLagMs =
      rawLagMs !== null && rawLagMs !== undefined && Number.isFinite(Number(rawLagMs))
        ? Math.max(0, Math.round(Number(rawLagMs)))
        : null;

    recordDbReplicaHealthCheck({ configured: true, available: true });
    return {
      configured: true,
      available: true,
      latencyMs,
      inRecovery,
      lagMs: parsedLagMs,
    };
  } catch (error) {
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    recordDbReplicaHealthCheck({ configured: true, available: false });
    return {
      configured: true,
      available: false,
      latencyMs,
      error: error instanceof Error ? error.name : "ReplicaHealthCheckError",
    };
  }
}

export async function closePool(): Promise<void> {
  const closers: Promise<void>[] = [];

  if (pool !== undefined) {
    const currentPool = pool;
    pool = undefined;
    configuredConnectionString = undefined;
    closers.push(currentPool.end());
  } else {
    configuredConnectionString = undefined;
  }

  if (readReplicaPool !== undefined) {
    const currentReplicaPool = readReplicaPool;
    readReplicaPool = undefined;
    configuredReadReplicaConnectionString = undefined;
    closers.push(currentReplicaPool.end());
  } else {
    configuredReadReplicaConnectionString = undefined;
  }

  if (closers.length > 0) {
    await Promise.all(closers);
  }
}
