import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";
import {
  CHAT_QUERY_JOB_TYPE,
  PULL_REQUEST_IMPACT_ANALYSIS_JOB_TYPE,
  PULL_REQUEST_WEBHOOK_JOB_TYPE,
  REPOSITORY_ANALYZE_JOB_TYPE,
  REPOSITORY_INGEST_JOB_TYPE,
  SIMULATION_NARRATION_JOB_TYPE,
  TELEMETRY_ENRICH_JOB_TYPE,
  type Job,
} from "@fluxora/shared-types";

import { createDefaultJobHandlers } from "./handlers.ts";
import {
  getAllowedJobTypesForPool,
  InvalidWorkerPoolError,
  isJobTypeAllowedForPool,
  loadWorkerPool,
  resolveOptionalWorkerPool,
  WORKER_POOL_JOB_TYPES,
  WORKER_POOLS,
} from "./pools.ts";
import { JobWorker, type WorkerJobStore } from "./worker.ts";

function makeJob(type: string): Job {
  const now = new Date();
  return {
    id: "11111111-1111-4111-8111-111111111111",
    organizationId: "22222222-2222-4222-8222-222222222222",
    type,
    payload: {},
    status: "running",
    idempotencyKey: `k-${type}`,
    attemptCount: 1,
    maxAttempts: 3,
    configuredMaxAttempts: 3,
    availableAt: now,
    lockedAt: now,
    lockedBy: "worker-pool-test",
    leaseExpiresAt: new Date(now.getTime() + 60_000),
    lastError: null,
    createdAt: now,
    startedAt: now,
    completedAt: null,
    failedAt: null,
  };
}

describe("Worker pool separation (Step 82 Remediation A)", () => {
  it("defines the exact five worker pools and their permitted job types", () => {
    expect(WORKER_POOLS).toEqual([
      "ingest",
      "analysis",
      "impact",
      "simulation",
      "ai",
    ]);
    expect(WORKER_POOL_JOB_TYPES).toEqual({
      ingest: [
        REPOSITORY_INGEST_JOB_TYPE,
        PULL_REQUEST_WEBHOOK_JOB_TYPE,
        TELEMETRY_ENRICH_JOB_TYPE,
      ],
      analysis: [REPOSITORY_ANALYZE_JOB_TYPE],
      impact: [PULL_REQUEST_IMPACT_ANALYSIS_JOB_TYPE],
      simulation: [],
      ai: [SIMULATION_NARRATION_JOB_TYPE, CHAT_QUERY_JOB_TYPE],
    });
  });

  it("fails closed on unknown, empty, or missing pool values", () => {
    expect(() => loadWorkerPool({})).toThrow(InvalidWorkerPoolError);
    expect(() => loadWorkerPool({ FLUXORA_WORKER_POOL: "" })).toThrow(
      InvalidWorkerPoolError,
    );
    expect(() => loadWorkerPool({ FLUXORA_WORKER_POOL: "admin" })).toThrow(
      InvalidWorkerPoolError,
    );
    expect(() =>
      resolveOptionalWorkerPool({ NODE_ENV: "production" }),
    ).toThrow(InvalidWorkerPoolError);
    expect(() =>
      resolveOptionalWorkerPool({
        NODE_ENV: "test",
        FLUXORA_WORKER_POOL: "bogus",
      }),
    ).toThrow(InvalidWorkerPoolError);
  });

  it("registers only permitted handlers for each pool", () => {
    const noop = async () => {};
    const analysisHandlers = createDefaultJobHandlers({
      pool: "analysis",
      analyzeHandler: noop,
      ingestHandler: noop,
      pullRequestWebhookHandler: noop,
      pullRequestImpactAnalysisHandler: noop,
      simulationNarrationHandler: noop,
      chatQueryHandler: noop,
      telemetryEnrichHandler: noop,
    });

    expect(Object.keys(analysisHandlers)).toEqual([REPOSITORY_ANALYZE_JOB_TYPE]);
    expect(analysisHandlers["test.echo"]).toBeUndefined();
    expect(isJobTypeAllowedForPool("analysis", REPOSITORY_INGEST_JOB_TYPE)).toBe(false);
    expect(isJobTypeAllowedForPool("analysis", CHAT_QUERY_JOB_TYPE)).toBe(false);
  });

  it("passes pool allowedJobTypes atomically to claimNextJob and rejects out-of-pool jobs", async () => {
    let capturedAllowedTypes: readonly string[] | undefined;
    let failedReason: string | undefined;
    let handlerExecuted = false;

    const store: WorkerJobStore = {
      async claimNextJob(_workerId, _leaseSeconds, _clientOrPool, allowedTypes) {
        capturedAllowedTypes = allowedTypes;
        // Simulate an adversarial or buggy store returning an ingest job to an analysis worker
        return makeJob(REPOSITORY_INGEST_JOB_TYPE);
      },
      async completeJob() {
        throw new Error("must not complete unauthorized job");
      },
      async failJob(jobId, _workerId, errorMessage) {
        failedReason = errorMessage;
        return { ...makeJob(REPOSITORY_INGEST_JOB_TYPE), id: jobId, status: "failed" };
      },
      async retryFailedJob() {
        throw new Error("unauthorized pool job must fail permanently, not retry");
      },
    };

    const worker = new JobWorker({
      workerId: "analysis-worker-1",
      workerPool: "analysis",
      useThreadedLeaseRenewal: false,
      jobStore: store,
      handlers: {
        [REPOSITORY_ANALYZE_JOB_TYPE]: async () => {
          handlerExecuted = true;
        },
        // Even if an ingest handler were somehow present, pool check blocks it before lookup
        [REPOSITORY_INGEST_JOB_TYPE]: async () => {
          handlerExecuted = true;
        },
      },
    });

    const processed = await worker.runOnce();
    assert.equal(processed, true);
    assert.deepEqual(capturedAllowedTypes, getAllowedJobTypesForPool("analysis"));
    assert.equal(handlerExecuted, false);
    assert.match(failedReason ?? "", /not authorized to execute job type "repository\.ingest"/);
  });
});
