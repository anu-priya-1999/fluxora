import { recordDbPoolAcquireLatency } from "@fluxora/observability/signals";
import type pg from "pg";

/** Session variable read by Postgres RLS policies (`06-database-schema.md` §6.5). */
export const TENANT_SESSION_VARIABLE = "app.current_org_id";

export async function setTenantOnClient(
  client: pg.PoolClient,
  organizationId: string,
): Promise<void> {
  await client.query(`SELECT set_config($1, $2, true)`, [
    TENANT_SESSION_VARIABLE,
    organizationId,
  ]);
}

export type TenantScopedCallback<T> = (client: pg.PoolClient) => Promise<T>;

/**
 * Runs `fn` inside a transaction with `app.current_org_id` set for RLS.
 * Callers must use the supplied client for all queries in `fn`.
 */
export const DATABASE_ROLE_ENV = "FLUXORA_DATABASE_ROLE";
export const READ_REPLICA_DATABASE_ROLE_ENV = "FLUXORA_READ_REPLICA_DATABASE_ROLE";

function parseSafeRoleName(envName: string): string | null {
  const role = process.env[envName];
  if (role === undefined || role.length === 0) {
    return null;
  }

  if (!/^[a-z][a-z0-9_]*$/.test(role)) {
    throw new Error(`${envName} is not a safe SQL identifier`);
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      `Security violation: ${envName} role-switching is forbidden in production.`,
    );
  }

  const workerPool = process.env.FLUXORA_WORKER_POOL?.trim();
  if (workerPool !== undefined && workerPool.length > 0) {
    throw new Error(
      `Security violation: ${envName} cannot override worker pool "${workerPool}" identity ("${role}").`,
    );
  }

  return role;
}

export function localDatabaseRole(): string | null {
  return parseSafeRoleName(DATABASE_ROLE_ENV);
}

export function localReadReplicaDatabaseRole(): string | null {
  return parseSafeRoleName(READ_REPLICA_DATABASE_ROLE_ENV);
}

export interface TenantOptions {
  readonly signal?: AbortSignal | undefined;
}

export async function withTenant<T>(
  pool: pg.Pool,
  organizationId: string,
  fn: TenantScopedCallback<T>,
  options?: TenantOptions,
): Promise<T> {
  options?.signal?.throwIfAborted();
  const acquireStart = performance.now();
  const client = await pool.connect();
  recordDbPoolAcquireLatency(
    Math.max(0, performance.now() - acquireStart),
    { mode: "read_write" },
  );
  let rollbackFailed = false;
  try {
    options?.signal?.throwIfAborted();
    await client.query("BEGIN");
    const role = localDatabaseRole();
    if (role !== null) {
      // Superusers bypass FORCE RLS. Tests (and any non-bypass app role)
      // set FLUXORA_DATABASE_ROLE so policies are actually evaluated.
      await client.query(`SET LOCAL ROLE ${role}`);
    }
    await setTenantOnClient(client, organizationId);
    options?.signal?.throwIfAborted();
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      rollbackFailed = true;
    }
    throw error;
  } finally {
    client.release(rollbackFailed ? true : undefined);
  }
}

export interface TenantReadOnlyOptions {
  readonly role?: string | null;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Runs `fn` inside an explicit `BEGIN READ ONLY` transaction with `app.current_org_id`
 * set for PostgreSQL RLS. Intended for read-replica (and read-only) queries.
 */
export async function withTenantReadOnly<T>(
  pool: pg.Pool,
  organizationId: string,
  fn: TenantScopedCallback<T>,
  options?: TenantReadOnlyOptions,
): Promise<T> {
  options?.signal?.throwIfAborted();
  const acquireStart = performance.now();
  const client = await pool.connect();
  recordDbPoolAcquireLatency(
    Math.max(0, performance.now() - acquireStart),
    { mode: "read_only" },
  );
  let rollbackFailed = false;
  try {
    options?.signal?.throwIfAborted();
    await client.query("BEGIN READ ONLY");
    const role =
      options?.role !== undefined
        ? options.role
        : localReadReplicaDatabaseRole();
    if (role !== null) {
      if (!/^[a-z][a-z0-9_]*$/.test(role)) {
        throw new Error("Read-replica role is not a safe SQL identifier");
      }
      await client.query(`SET LOCAL ROLE ${role}`);
    }
    await setTenantOnClient(client, organizationId);
    options?.signal?.throwIfAborted();
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      rollbackFailed = true;
    }
    throw error;
  } finally {
    client.release(rollbackFailed ? true : undefined);
  }
}
