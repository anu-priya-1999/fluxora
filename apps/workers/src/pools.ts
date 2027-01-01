import { assertProductionTlsEnabled } from "@fluxora/infrastructure";
import {
  CHAT_QUERY_JOB_TYPE,
  PULL_REQUEST_IMPACT_ANALYSIS_JOB_TYPE,
  PULL_REQUEST_WEBHOOK_JOB_TYPE,
  REPOSITORY_ANALYZE_JOB_TYPE,
  REPOSITORY_INGEST_JOB_TYPE,
  SIMULATION_NARRATION_JOB_TYPE,
  TELEMETRY_ENRICH_JOB_TYPE,
} from "@fluxora/shared-types";

export const WORKER_POOLS = [
  "ingest",
  "analysis",
  "impact",
  "simulation",
  "ai",
] as const;

export type WorkerPool = (typeof WORKER_POOLS)[number];

/**
 * Authoritative mapping from each worker pool to the exact PostgreSQL job types
 * it is permitted to claim and execute.
 *
 * - `ingest`: repository snapshot ingestion, PR webhook ingestion, and runtime telemetry enrichment.
 * - `analysis`: untrusted static AST analysis (`repository.analyze`) only; zero access to ingest/impact/sim/ai.
 * - `impact`: deterministic PR blast-radius / impact analysis (`pull_request.impact_analysis`).
 * - `simulation`: reserved for async simulation jobs (currently synchronous; empty claim set fails closed).
 * - `ai`: LLM-backed narration and Q&A (`simulation.narration`, `chat.query`).
 */
export const WORKER_POOL_JOB_TYPES: Readonly<Record<WorkerPool, readonly string[]>> = {
  ingest: [
    REPOSITORY_INGEST_JOB_TYPE,
    PULL_REQUEST_WEBHOOK_JOB_TYPE,
    TELEMETRY_ENRICH_JOB_TYPE,
  ],
  analysis: [REPOSITORY_ANALYZE_JOB_TYPE],
  impact: [PULL_REQUEST_IMPACT_ANALYSIS_JOB_TYPE],
  simulation: [],
  ai: [SIMULATION_NARRATION_JOB_TYPE, CHAT_QUERY_JOB_TYPE],
};

export class InvalidWorkerPoolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidWorkerPoolError";
  }
}

export function isValidWorkerPool(value: string): value is WorkerPool {
  return (WORKER_POOLS as readonly string[]).includes(value);
}

/**
 * Parses and validates `FLUXORA_WORKER_POOL`.
 *
 * Fails closed on any unknown, empty, or invalid pool value.
 * In `NODE_ENV=production`, `FLUXORA_WORKER_POOL` is mandatory and must be explicitly set.
 */
export function loadWorkerPool(
  env: NodeJS.ProcessEnv = process.env,
  options: { readonly requireExplicit?: boolean } = {},
): WorkerPool {
  const raw = env.FLUXORA_WORKER_POOL;
  if (raw === undefined || raw.trim().length === 0) {
    if (options.requireExplicit ?? true) {
      throw new InvalidWorkerPoolError(
        `FLUXORA_WORKER_POOL must be set to one of: ${WORKER_POOLS.join(", ")}`,
      );
    }
    throw new InvalidWorkerPoolError(
      `FLUXORA_WORKER_POOL must be set to one of: ${WORKER_POOLS.join(", ")}`,
    );
  }

  const normalized = raw.trim();
  if (!isValidWorkerPool(normalized)) {
    throw new InvalidWorkerPoolError(
      `Invalid FLUXORA_WORKER_POOL "${normalized}"; expected one of: ${WORKER_POOLS.join(", ")}`,
    );
  }

  return normalized;
}

/**
 * Loads `FLUXORA_WORKER_POOL` when set, failing closed on invalid values.
 * Returns `undefined` only when unset and `NODE_ENV !== "production"`.
 */
export function resolveOptionalWorkerPool(
  env: NodeJS.ProcessEnv = process.env,
): WorkerPool | undefined {
  const raw = env.FLUXORA_WORKER_POOL;
  if (raw === undefined || raw.trim().length === 0) {
    if (env.NODE_ENV === "production") {
      throw new InvalidWorkerPoolError(
        `FLUXORA_WORKER_POOL is required in production and must be one of: ${WORKER_POOLS.join(", ")}`,
      );
    }
    return undefined;
  }

  return loadWorkerPool(env);
}

export function getAllowedJobTypesForPool(pool: WorkerPool): readonly string[] {
  return WORKER_POOL_JOB_TYPES[pool];
}

export function isJobTypeAllowedForPool(
  pool: WorkerPool,
  jobType: string,
): boolean {
  return WORKER_POOL_JOB_TYPES[pool].includes(jobType);
}

/**
 * Establishes and verifies the worker process service identity from the validated pool.
 * Fails closed if a conflicting FLUXORA_SERVICE_ROLE is already set.
 */
export function establishWorkerServiceIdentity(
  workerPool: WorkerPool,
  env: NodeJS.ProcessEnv = process.env,
): void {
  assertProductionTlsEnabled(env);

  const expectedRole = `worker-${workerPool}`;
  const existingRole = env.FLUXORA_SERVICE_ROLE?.trim().toLowerCase();
  if (existingRole && existingRole !== expectedRole) {
    throw new Error(
      `Security violation: worker pool "${workerPool}" cannot start with FLUXORA_SERVICE_ROLE="${existingRole}".`,
    );
  }
  env.FLUXORA_SERVICE_ROLE = expectedRole;
}
