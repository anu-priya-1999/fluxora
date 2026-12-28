import pg from "pg";
import type {
  EnqueueJobInput,
  Job,
  JobPayload,
  JobStatus,
} from "@fluxora/shared-types";

import { getPool } from "../pool.ts";
import { localDatabaseRole, withTenant } from "../tenant.ts";

interface JobRow {
  id: string;
  organization_id: string;
  type: string;
  payload: JobPayload;
  status: JobStatus;
  idempotency_key: string;
  attempt_count: number;
  max_attempts: number;
  configured_max_attempts: number | null;
  available_at: Date;
  locked_at: Date | null;
  locked_by: string | null;
  lease_expires_at: Date | null;
  last_error: string | null;
  created_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  failed_at: Date | null;
}

function mapJob(row: JobRow): Job {
  return {
    id: row.id,
    organizationId: row.organization_id,
    type: row.type,
    payload: row.payload,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    configuredMaxAttempts: row.configured_max_attempts,
    availableAt: row.available_at,
    lockedAt: row.locked_at,
    lockedBy: row.locked_by,
    leaseExpiresAt: row.lease_expires_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    failedAt: row.failed_at,
  };
}

function validateEnqueueInput(input: EnqueueJobInput): void {
  if (input.type.trim().length === 0) {
    throw new Error("job type must not be empty");
  }

  if (input.idempotencyKey.trim().length === 0) {
    throw new Error("job idempotency key must not be empty");
  }

  if (
    input.maxAttempts !== undefined &&
    (!Number.isInteger(input.maxAttempts) || input.maxAttempts <= 0)
  ) {
    throw new Error("job maxAttempts must be a positive integer");
  }

  if (
    input.configuredMaxAttempts !== undefined &&
    (!Number.isInteger(input.configuredMaxAttempts) || input.configuredMaxAttempts <= 0)
  ) {
    throw new Error("job configuredMaxAttempts must be a positive integer");
  }

  if (
    input.maxAttempts !== undefined &&
    input.configuredMaxAttempts !== undefined &&
    input.maxAttempts !== input.configuredMaxAttempts
  ) {
    throw new Error(
      "job maxAttempts and configuredMaxAttempts must match when both are provided",
    );
  }
}

/**
 * Executes a callback with a database client configured for queue worker operations.
 *
 * Role-management contract:
 * - If an existing `pg.PoolClient` is passed via `clientOrPool`, the caller manages the client
 *   lifecycle and its transaction/role context; no `SET ROLE` or `RESET ROLE` is executed.
 * - If `clientOrPool` is undefined or a `pg.Pool`, the role configuration is validated first
 *   via `localDatabaseRole()`, preventing connection checkout/leaks on invalid configuration.
 *   A client is then checked out from the pool.
 *   If `localDatabaseRole()` returns a role name, `SET ROLE <role>` is executed before the callback.
 *   In the cleanup/exit paths, `RESET ROLE` is executed. If `RESET ROLE` throws, the client is evicted
 *   and destroyed from the pool via `client.release(resetError)` so that a connection with a tainted
 *   role is never returned to the idle pool.
 */
/**
 * Reliably distinguishes a `pg.PoolClient` from a `pg.Pool`.
 *
 * In node-postgres:
 * - `pg.Pool` provides connection-pool management counters (`totalCount`, `idleCount`, `waitingCount`)
 *   and a `connect()` method that yields a `PoolClient`. It never defines `release()`.
 * - `pg.PoolClient` wraps or extends `pg.Client` (inheriting `connect()` and `query()`) and provides
 *   `release()` to return the checked-out client to the pool.
 */
export function isPoolClient(
  clientOrPool: unknown,
): clientOrPool is pg.PoolClient {
  if (!clientOrPool || typeof clientOrPool !== "object") {
    return false;
  }
  if (clientOrPool instanceof pg.Pool) {
    return false;
  }
  return (
    "query" in clientOrPool &&
    typeof (clientOrPool as { release?: unknown }).release === "function" &&
    !("totalCount" in clientOrPool)
  );
}

export async function withWorkerClient<T>(
  clientOrPool: pg.Pool | pg.PoolClient | undefined,
  fn: (client: pg.PoolClient | pg.ClientBase) => Promise<T>,
): Promise<T> {
  if (isPoolClient(clientOrPool)) {
    return fn(clientOrPool);
  }

  const role = localDatabaseRole();
  const pool = (clientOrPool as pg.Pool | undefined) ?? getPool();
  const client = await pool.connect();

  let result: T;
  try {
    if (role !== null) {
      await client.query(`SET ROLE ${role}`);
    }
    result = await fn(client);
  } catch (operationError) {
    if (role !== null) {
      try {
        await client.query("RESET ROLE");
        client.release();
      } catch (resetErr) {
        // Destroy tainted client from pool
        client.release(resetErr as Error);
      }
    } else {
      client.release();
    }
    throw operationError;
  }

  // Normal exit path
  if (role !== null) {
    try {
      await client.query("RESET ROLE");
      client.release();
    } catch (resetErr) {
      // Destroy tainted client from pool and surface reset failure
      client.release(resetErr as Error);
      throw resetErr;
    }
  } else {
    client.release();
  }

  return result;
}

const JOB_COLUMNS = `
  id,
  organization_id,
  type,
  payload,
  status,
  idempotency_key,
  attempt_count,
  max_attempts,
  configured_max_attempts,
  available_at,
  locked_at,
  locked_by,
  lease_expires_at,
  last_error,
  created_at,
  started_at,
  completed_at,
  failed_at
`;

export async function enqueueJobTx(
  client: pg.PoolClient,
  input: EnqueueJobInput,
): Promise<Job> {
  validateEnqueueInput(input);

  const normalizedType = input.type.trim();
  const normalizedIdempotencyKey = input.idempotencyKey.trim();
  const configuredLimit =
    input.configuredMaxAttempts ?? input.maxAttempts ?? 3;

  const insertResult = await client.query<JobRow>(
    `
      INSERT INTO jobs (
        organization_id,
        type,
        payload,
        idempotency_key,
        max_attempts,
        configured_max_attempts,
        available_at
      )
      VALUES ($1, $2, $3, $4, $5, $5, COALESCE($6, now()))
      ON CONFLICT (
        organization_id,
        idempotency_key
      )
      DO NOTHING
      RETURNING ${JOB_COLUMNS}
    `,
    [
      input.organizationId,
      normalizedType,
      input.payload ?? {},
      normalizedIdempotencyKey,
      configuredLimit,
      input.availableAt ?? null,
    ],
  );

  const insertedRow = insertResult.rows[0];
  if (insertedRow !== undefined) {
    return mapJob(insertedRow);
  }

  const existingResult = await client.query<JobRow>(
    `
      SELECT ${JOB_COLUMNS}
      FROM jobs
      WHERE organization_id = $1
        AND idempotency_key = $2
    `,
    [input.organizationId, normalizedIdempotencyKey],
  );

  const existingRow = existingResult.rows[0];
  if (existingRow === undefined) {
    throw new Error(
      `Failed to enqueue job: conflicting job for organization ${input.organizationId} and idempotency key "${normalizedIdempotencyKey}" could not be read (check tenant context, RLS visibility, or transaction isolation level)`,
    );
  }

  return mapJob(existingRow);
}

export async function enqueueJob(
  input: EnqueueJobInput,
  pool: pg.Pool = getPool(),
): Promise<Job> {
  validateEnqueueInput(input);

  return withTenant(pool, input.organizationId, async (client) =>
    enqueueJobTx(client, input),
  );
}

export async function getJobById(
  organizationId: string,
  jobId: string,
  pool: pg.Pool = getPool(),
): Promise<Job | null> {
  return withTenant(pool, organizationId, async (client) => {
    const result = await client.query<JobRow>(
      `
        SELECT
          id,
          organization_id,
          type,
          payload,
          status,
          idempotency_key,
          attempt_count,
          max_attempts,
          configured_max_attempts,
          available_at,
          locked_at,
          locked_by,
          lease_expires_at,
          last_error,
          created_at,
          started_at,
          completed_at,
          failed_at
        FROM jobs
        WHERE id = $1
      `,
      [jobId],
    );

    if (result.rows.length === 0) {
      return null;
    }

    const row = result.rows[0];

    if (row === undefined) {
      throw new Error("Failed to get job: PostgreSQL returned no row");
    }

    return mapJob(row);
  });
}

export const DEFAULT_LEASE_SECONDS = 60;
export const MAX_LEASE_SECONDS = 900;

export function validateLeaseSeconds(leaseSeconds: number): void {
  if (
    !Number.isInteger(leaseSeconds) ||
    leaseSeconds <= 0 ||
    leaseSeconds > MAX_LEASE_SECONDS
  ) {
    throw new Error(
      `leaseSeconds must be a positive integer between 1 and ${MAX_LEASE_SECONDS}`,
    );
  }
}

export async function claimNextJob(
  workerId: string,
  leaseSeconds = DEFAULT_LEASE_SECONDS,
  clientOrPool?: pg.Pool | pg.PoolClient,
  allowedJobTypes?: readonly string[],
): Promise<Job | null> {
  if (workerId.trim().length === 0) {
    throw new Error("workerId must not be empty");
  }

  validateLeaseSeconds(leaseSeconds);

  if (allowedJobTypes !== undefined && allowedJobTypes.length === 0) {
    return null;
  }

  return withWorkerClient(clientOrPool, async (client) => {
    const result =
      allowedJobTypes !== undefined
        ? await client.query<JobRow>(
            `
              SELECT
                id,
                organization_id,
                type,
                payload,
                status,
                idempotency_key,
                attempt_count,
                max_attempts,
                configured_max_attempts,
                available_at,
                locked_at,
                locked_by,
                lease_expires_at,
                last_error,
                created_at,
                started_at,
                completed_at,
                failed_at
              FROM public.fluxora_claim_next_job_for_types($1, $2, $3)
            `,
            [workerId.trim(), leaseSeconds, [...allowedJobTypes]],
          )
        : await client.query<JobRow>(
            `
              SELECT
                id,
                organization_id,
                type,
                payload,
                status,
                idempotency_key,
                attempt_count,
                max_attempts,
                configured_max_attempts,
                available_at,
                locked_at,
                locked_by,
                lease_expires_at,
                last_error,
                created_at,
                started_at,
                completed_at,
                failed_at
              FROM public.fluxora_claim_next_job($1, $2)
            `,
            [workerId.trim(), leaseSeconds],
          );

    const row = result.rows[0];

    if (row === undefined) {
      return null;
    }

    return mapJob(row);
  });
}

export class JobLeaseLostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobLeaseLostError";
  }
}

export async function renewJobLease(
  jobId: string,
  workerId: string,
  leaseSeconds = DEFAULT_LEASE_SECONDS,
  clientOrPool?: pg.Pool | pg.PoolClient,
): Promise<Job> {
  if (jobId.trim().length === 0) {
    throw new Error("jobId must not be empty");
  }

  if (workerId.trim().length === 0) {
    throw new Error("workerId must not be empty");
  }

  validateLeaseSeconds(leaseSeconds);

  return withWorkerClient(clientOrPool, async (client) => {
    const result = await client.query<JobRow>(
      `
        SELECT
          id,
          organization_id,
          type,
          payload,
          status,
          idempotency_key,
          attempt_count,
          max_attempts,
          configured_max_attempts,
          available_at,
          locked_at,
          locked_by,
          lease_expires_at,
          last_error,
          created_at,
          started_at,
          completed_at,
          failed_at
        FROM public.fluxora_renew_job_lease($1, $2, $3)
      `,
      [jobId.trim(), workerId.trim(), leaseSeconds],
    );

    const row = result.rows[0];

    if (row === undefined) {
      throw new JobLeaseLostError(
        "Job lease renewal rejected: job is not running, not owned by the worker, or its lease has expired",
      );
    }

    return mapJob(row);
  });
}

export async function completeJob(
  jobId: string,
  workerId: string,
  clientOrPool?: pg.Pool | pg.PoolClient,
): Promise<Job> {
  if (jobId.trim().length === 0) {
    throw new Error("jobId must not be empty");
  }

  if (workerId.trim().length === 0) {
    throw new Error("workerId must not be empty");
  }

  return withWorkerClient(clientOrPool, async (client) => {
    const result = await client.query<JobRow>(
      `
        SELECT
          id,
          organization_id,
          type,
          payload,
          status,
          idempotency_key,
          attempt_count,
          max_attempts,
          configured_max_attempts,
          available_at,
          locked_at,
          locked_by,
          lease_expires_at,
          last_error,
          created_at,
          started_at,
          completed_at,
          failed_at
        FROM public.fluxora_complete_job($1, $2)
      `,
      [jobId.trim(), workerId.trim()],
    );

    const row = result.rows[0];

    if (row === undefined) {
      throw new Error(
        "Job completion rejected: job is not owned by the worker or its lease has expired",
      );
    }

    return mapJob(row);
  });
}

export async function failJob(
  jobId: string,
  workerId: string,
  errorMessage: string,
  clientOrPool?: pg.Pool | pg.PoolClient,
): Promise<Job> {
  if (jobId.trim().length === 0) {
    throw new Error("jobId must not be empty");
  }

  if (workerId.trim().length === 0) {
    throw new Error("workerId must not be empty");
  }

  if (errorMessage.trim().length === 0) {
    throw new Error("errorMessage must not be empty");
  }

  return withWorkerClient(clientOrPool, async (client) => {
    const result = await client.query<JobRow>(
      `
        SELECT
          id,
          organization_id,
          type,
          payload,
          status,
          idempotency_key,
          attempt_count,
          max_attempts,
          configured_max_attempts,
          available_at,
          locked_at,
          locked_by,
          lease_expires_at,
          last_error,
          created_at,
          started_at,
          completed_at,
          failed_at
        FROM public.fluxora_fail_job($1, $2, $3)
      `,
      [jobId.trim(), workerId.trim(), errorMessage.trim()],
    );

    const row = result.rows[0];

    if (row === undefined) {
      throw new Error(
        "Job failure rejected: job is not owned by the worker or its lease has expired",
      );
    }

    return mapJob(row);
  });
}

export async function retryFailedJob(
  jobId: string,
  workerId: string,
  retryDelaySeconds = 0,
  errorMessage?: string,
  clientOrPool?: pg.Pool | pg.PoolClient,
): Promise<Job> {
  if (jobId.trim().length === 0) {
    throw new Error("jobId must not be empty");
  }

  if (workerId.trim().length === 0) {
    throw new Error("workerId must not be empty");
  }

  if (!Number.isInteger(retryDelaySeconds) || retryDelaySeconds < 0) {
    throw new Error("retryDelaySeconds must be a non-negative integer");
  }

  return withWorkerClient(clientOrPool, async (client) => {
    const result = await client.query<JobRow>(
      `
        SELECT
          id,
          organization_id,
          type,
          payload,
          status,
          idempotency_key,
          attempt_count,
          max_attempts,
          configured_max_attempts,
          available_at,
          locked_at,
          locked_by,
          lease_expires_at,
          last_error,
          created_at,
          started_at,
          completed_at,
          failed_at
        FROM public.fluxora_retry_failed_job($1, $2, $3, $4)
      `,
      [jobId.trim(), workerId.trim(), retryDelaySeconds, errorMessage ?? null],
    );

    const row = result.rows[0];

    if (row === undefined) {
      throw new Error(
        "Job retry rejected: job is not running, not owned by the worker, lease has expired, or state is invalid",
      );
    }

    return mapJob(row);
  });
}
