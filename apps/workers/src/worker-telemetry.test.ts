import { afterEach, describe, expect, it, vi } from "vitest";
import { JobLeaseLostError } from "@fluxora/db";
import type { Job } from "@fluxora/shared-types";

const { recordWorkerJobOutcomeSpy, recordWorkerLeaseLostSpy } = vi.hoisted(() => ({
  recordWorkerJobOutcomeSpy: vi.fn(),
  recordWorkerLeaseLostSpy: vi.fn(),
}));

vi.mock("@fluxora/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@fluxora/observability")>();
  return {
    ...actual,
    recordWorkerJobOutcome: recordWorkerJobOutcomeSpy,
    recordWorkerLeaseLost: recordWorkerLeaseLostSpy,
  };
});

import { PermanentJobError } from "./errors.ts";
import { JobWorker } from "./worker.ts";

function createJob(overrides: Partial<Job> = {}): Job {
  const now = new Date();
  return {
    id: "job-1",
    organizationId: "org-1",
    type: "repository.ingest",
    payload: {},
    status: "running",
    idempotencyKey: "idem-1",
    attemptCount: 1,
    maxAttempts: 3,
    configuredMaxAttempts: 3,
    availableAt: now,
    lockedAt: now,
    lockedBy: "worker-1",
    leaseExpiresAt: new Date(now.getTime() + 30_000),
    lastError: null,
    createdAt: now,
    startedAt: now,
    completedAt: null,
    failedAt: null,
    ...overrides,
  };
}

describe("JobWorker telemetry (Step 86)", () => {
  afterEach(() => {
    recordWorkerJobOutcomeSpy.mockClear();
    recordWorkerLeaseLostSpy.mockClear();
  });

  it("records completed, retried, failed, and lease_lost outcomes", async () => {
    const completeJob = vi.fn(async (id: string) => createJob({ id, status: "completed" }));
    const failJob = vi.fn(async (id: string) => createJob({ id, status: "failed" }));
    const retryFailedJob = vi.fn(async (id: string) => createJob({ id, status: "pending" }));

    let mode: "complete" | "retry" | "fail" | "lease_lost" = "complete";

    const worker = new JobWorker({
      workerId: "worker-1",
      workerPool: "ingest",
      useThreadedLeaseRenewal: false,
      leaseRenewalIntervalMs: 15,
      handlers: {
        "repository.ingest": async (_job, ctx) => {
          if (mode === "retry") {
            throw new Error("transient error");
          }
          if (mode === "fail") {
            throw new PermanentJobError("permanent error");
          }
          if (mode === "lease_lost") {
            await new Promise<void>((resolve) => {
              if (!ctx?.signal) {
                resolve();
                return;
              }
              ctx.signal.addEventListener("abort", () => resolve(), { once: true });
            });
            throw ctx?.signal.reason ?? new JobLeaseLostError("lease lost");
          }
        },
      },
      jobStore: {
        claimNextJob: vi.fn(),
        completeJob,
        failJob,
        retryFailedJob,
        renewJobLease: async () => {
          if (mode === "lease_lost") {
            throw new JobLeaseLostError("lease stolen");
          }
          return createJob();
        },
      },
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const executeJob = (worker as any).executeJob.bind(worker) as (job: Job) => Promise<void>;

    await executeJob(createJob({ id: "j-1" }));
    mode = "retry";
    await executeJob(createJob({ id: "j-2" }));
    mode = "fail";
    await executeJob(createJob({ id: "j-3" }));
    mode = "lease_lost";
    await executeJob(createJob({ id: "j-4" }));

    expect(recordWorkerJobOutcomeSpy).toHaveBeenNthCalledWith(1, expect.any(Number), {
      jobType: "repository.ingest",
      workerPool: "ingest",
      outcome: "completed",
    });
    expect(recordWorkerJobOutcomeSpy).toHaveBeenNthCalledWith(2, expect.any(Number), {
      jobType: "repository.ingest",
      workerPool: "ingest",
      outcome: "retried",
    });
    expect(recordWorkerJobOutcomeSpy).toHaveBeenNthCalledWith(3, expect.any(Number), {
      jobType: "repository.ingest",
      workerPool: "ingest",
      outcome: "failed",
    });
    expect(recordWorkerJobOutcomeSpy).toHaveBeenNthCalledWith(4, expect.any(Number), {
      jobType: "repository.ingest",
      workerPool: "ingest",
      outcome: "lease_lost",
    });
    expect(recordWorkerLeaseLostSpy).toHaveBeenCalledWith({
      jobType: "repository.ingest",
      workerPool: "ingest",
    });
  });
});
