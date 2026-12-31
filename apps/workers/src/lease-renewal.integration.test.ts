import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { afterAll, afterEach, beforeAll, describe, it } from "vitest";

import {
  claimNextJob,
  closePool,
  completeJob,
  configurePool,
  createOrganization,
  createPool,
  enqueueJob,
  failJob,
  getJobById,
  getPool,
  loadRootEnvFile,
  MAX_LEASE_SECONDS,
  renewJobLease,
  retryFailedJob,
} from "@fluxora/db";

import {
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "@fluxora/db/testing";
import { HeartbeatUnavailableError, JobWorker } from "./worker.ts";

loadRootEnvFile();

const rawIngestWorkerUrl = process.env.WORKER_INGEST_DATABASE_URL?.trim();
const hasWorkerIngestUrl =
  typeof rawIngestWorkerUrl === "string" && rawIngestWorkerUrl.length > 0;

const hasDbEnv =
  typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
  process.env.MIGRATOR_DATABASE_URL.trim().length > 0 &&
  hasWorkerIngestUrl;

const describeIfDb = hasDbEnv ? describe : describe.skip;

describeIfDb("Step 72: JobWorker PostgreSQL lease renewal integration", () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseRole = process.env.FLUXORA_DATABASE_ROLE;
  const originalWorkerPool = process.env.FLUXORA_WORKER_POOL;
  const testJobType = "telemetry.enrich";
  let dbSetup: IsolatedTestDatabaseResult | undefined;
  let orgId = "";
  let migratorPool: ReturnType<typeof createPool>;
  let workerBenchUrl = "";

  async function asProducer<T>(fn: (producerPool: ReturnType<typeof createPool>) => Promise<T>): Promise<T> {
    const prevRole = process.env.FLUXORA_DATABASE_ROLE;
    delete process.env.FLUXORA_DATABASE_ROLE;
    try {
      return await fn(migratorPool);
    } finally {
      if (prevRole !== undefined) {
        process.env.FLUXORA_DATABASE_ROLE = prevRole;
      }
    }
  }

  beforeAll(async () => {
    dbSetup = await setupIsolatedTestDatabase({
      requiredWorkerPools: ["ingest"],
    });
    assert.equal(
      dbSetup.identityVerification.workers.ingest?.sessionUser,
      "fluxora_worker_ingest",
    );
    assert.equal(
      dbSetup.identityVerification.workers.ingest?.currentDatabase,
      dbSetup.dbName,
    );

    migratorPool = dbSetup.migratorPool;
    workerBenchUrl = dbSetup.workerPoolUrls.ingest!;

    await closePool();
    delete process.env.FLUXORA_WORKER_POOL;
    delete process.env.FLUXORA_DATABASE_ROLE;
    process.env.DATABASE_URL = workerBenchUrl;
    configurePool(workerBenchUrl);

    const org = await createOrganization(migratorPool, {
      name: `isolated-lease-test-${Date.now()}`,
    });
    orgId = org.id;
  }, 120_000);

  afterEach(async () => {
    if (orgId && migratorPool) {
      await migratorPool
        .query(`DELETE FROM jobs WHERE organization_id = $1::uuid`, [orgId])
        .catch(() => {});
    }
  });

  afterAll(async () => {
    try {
      if (originalDatabaseUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = originalDatabaseUrl;
      }
      if (originalDatabaseRole === undefined) {
        delete process.env.FLUXORA_DATABASE_ROLE;
      } else {
        process.env.FLUXORA_DATABASE_ROLE = originalDatabaseRole;
      }
      if (originalWorkerPool === undefined) {
        delete process.env.FLUXORA_WORKER_POOL;
      } else {
        process.env.FLUXORA_WORKER_POOL = originalWorkerPool;
      }
    } finally {
      if (dbSetup) {
        await dbSetup.teardown();
      }
    }
  });

  it("completes a job within its original lease", async () => {
    const job = await asProducer((producerPool) =>
      enqueueJob(
        {
          organizationId: orgId,
          type: testJobType,
          payload: { test: "within-lease" },
          idempotencyKey: `within-lease-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    const worker = new JobWorker({
      workerId: `lease-int-fast-${Date.now()}`,
      allowedJobTypes: [testJobType],
      leaseSeconds: 10,
      leaseRenewalIntervalMs: 5_000,
      handlers: {
        [testJobType]: async (claimedJob) => {
          assert.equal(claimedJob.id, job.id);
        },
      },
    });

    const processed = await worker.runOnce();
    assert.equal(processed, true);

    const updated = await asProducer((producerPool) => getJobById(orgId, job.id, producerPool));
    assert.equal(updated?.status, "completed");
    assert.equal(updated?.lockedBy, null);
    assert.equal(updated?.leaseExpiresAt, null);
  });

  it("renews lease via worker_threads even while the main event loop is synchronously CPU-blocked", async () => {
    const pool = getPool();
    const job = await asProducer((producerPool) =>
      enqueueJob(
        {
          organizationId: orgId,
          type: testJobType,
          payload: { test: "cpu-blocked-renewal" },
          idempotencyKey: `cpu-block-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    const leaseLostErrors: Error[] = [];
    const renewalErrors: Error[] = [];

    const worker = new JobWorker({
      workerId: `lease-int-cpu-${Date.now()}`,
      allowedJobTypes: [testJobType],
      leaseSeconds: 10,
      leaseRenewalIntervalMs: 500,
      onLeaseLost: (_j, err) => leaseLostErrors.push(err),
      onLeaseRenewalError: (_j, err) => renewalErrors.push(err),
      handlers: {
        [testJobType]: async (claimedJob) => {
          assert.equal(claimedJob.id, job.id);
          // Synchronously block the main Node.js event loop for 11.5 seconds (> 10s lease).
          // An in-process setInterval would starve completely here; only the worker_threads
          // heartbeat can renew the PostgreSQL lease.
          const blockUntil = performance.now() + 11_500;
          while (performance.now() < blockUntil) {
            // intentional synchronous CPU busy-wait
          }
        },
      },
    });

    const processed = await worker.runOnce();
    assert.equal(processed, true);
    assert.equal(leaseLostErrors.length, 0);
    assert.equal(renewalErrors.length, 0);

    // Competing worker must not find an expired/stealable job
    const competingClaim = await claimNextJob(`competing-${Date.now()}`, 10, pool, [testJobType]);
    try {
      assert.equal(competingClaim, null);
    } finally {
      if (competingClaim !== null && competingClaim.lockedBy !== null) {
        await completeJob(competingClaim.id, competingClaim.lockedBy, pool).catch(() => {});
      }
    }

    const updated = await asProducer((producerPool) => getJobById(orgId, job.id, producerPool));
    assert.equal(updated?.status, "completed");
    assert.equal(updated?.attemptCount, 1);
    assert.equal(updated?.lockedBy, null);
    assert.equal(updated?.leaseExpiresAt, null);
  });

  it("prevents completion when ownership is lost after lease expiry without renewal", async () => {
    const pool = getPool();
    const job = await asProducer((producerPool) =>
      enqueueJob(
        {
          organizationId: orgId,
          type: testJobType,
          payload: { test: "lost-ownership" },
          idempotencyKey: `lost-own-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    let competingJobId: string | null = null;
    const worker = new JobWorker({
      workerId: `lease-int-expired-${Date.now()}`,
      allowedJobTypes: [testJobType],
      leaseSeconds: 1,
      leaseRenewalIntervalMs: 60_000,
      useThreadedLeaseRenewal: false,
      handlers: {
        [testJobType]: async () => {
          await new Promise((r) => setTimeout(r, 2_000));
          const reclaimed = await claimNextJob(`reclaimer-${Date.now()}`, 10, pool, [testJobType]);
          competingJobId = reclaimed?.id ?? null;
        },
      },
    });

    const processed = await worker.runOnce();
    assert.equal(processed, true);
    assert.equal(competingJobId, job.id);

    // Original worker's completeJob was rejected, so job remains running under reclaimer
    const midState = await asProducer((producerPool) => getJobById(orgId, job.id, producerPool));
    assert.equal(midState?.status, "running");
    assert.ok(midState?.lockedBy?.startsWith("reclaimer-"));

    // Cleanly complete as reclaimer
    const completed = await completeJob(job.id, midState!.lockedBy!, pool);
    assert.equal(completed.status, "completed");
  });

  it("heartbeat thread exits cleanly without self-deadlock when renewJobLease throws JobLeaseLostError", async () => {
    const pool = getPool();
    const job = await asProducer((producerPool) =>
      enqueueJob(
        {
          organizationId: orgId,
          type: testJobType,
          payload: { test: "thread-lease-lost-exit" },
          idempotencyKey: `thread-lost-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    const workerId = `lease-thread-owner-${Date.now()}`;
    const claimed = await claimNextJob(workerId, 1, pool, [testJobType]);
    assert.equal(claimed?.id, job.id);

    // Wait for lease to expire and reclaim with another worker so renewJobLease throws JobLeaseLostError
    await new Promise((r) => setTimeout(r, 1_300));
    const reclaimerId = `lease-thread-reclaimer-${Date.now()}`;
    const reclaimed = await claimNextJob(reclaimerId, 10, pool, [testJobType]);
    assert.equal(reclaimed?.id, job.id);

    const thread = new Worker(
      new URL("./lease-heartbeat-worker.ts", import.meta.url),
      {
        execArgv: ["--experimental-strip-types"],
        workerData: {
          jobId: job.id,
          workerId,
          leaseSeconds: 10,
          intervalMs: 100,
          databaseUrl: workerBenchUrl,
        },
      },
    );

    const messages: Array<{ type?: string; message?: string }> = [];
    thread.on("message", (msg: unknown) => {
      if (typeof msg === "object" && msg !== null) {
        messages.push(msg as { type?: string; message?: string });
      }
    });

    let deadlockTimeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const exitCode = await Promise.race([
        new Promise<number>((resolve, reject) => {
          thread.once("exit", resolve);
          thread.once("error", reject);
        }),
        new Promise<never>((_, reject) => {
          deadlockTimeoutId = setTimeout(
            () =>
              reject(
                new Error("Heartbeat thread deadlocked after JobLeaseLostError"),
              ),
            20_000,
          );
          deadlockTimeoutId.unref();
        }),
      ]);

      assert.equal(exitCode, 0);
      assert.ok(
        messages.some((m) => m.type === "lease_lost"),
        `Expected lease_lost message, got ${JSON.stringify(messages)}`,
      );
    } finally {
      if (deadlockTimeoutId !== undefined) {
        clearTimeout(deadlockTimeoutId);
      }
      await thread.terminate().catch(() => {});
      await completeJob(job.id, reclaimerId, pool).catch(() => {});
    }
  });

  it("propagates cooperative AbortSignal to handler on lease loss and preserves reclaimer ownership", async () => {
    const pool = getPool();
    const job = await asProducer((producerPool) =>
      enqueueJob(
        {
          organizationId: orgId,
          type: testJobType,
          payload: { test: "cooperative-abort" },
          idempotencyKey: `coop-abort-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    type CoopAbortStage =
      | "not_entered"
      | "entered"
      | "waiting_for_expiry"
      | "reclaiming"
      | "reclaim_failed"
      | "waiting_for_abort"
      | "abort_timed_out"
      | "aborted";

    let stage: CoopAbortStage = "not_entered";
    let handlerError: unknown = null;
    let initialLeaseExpiresAt: Date | null = null;
    let reclaimResultId: string | null = null;
    let sideEffectCommitted = false;
    let observedAbort = false;
    let reclaimerId: string | null = null;
    const lostErrors: Error[] = [];
    const renewalErrors: Error[] = [];

    const formatDiagnostics = () =>
      JSON.stringify({
        jobId: job.id,
        stage,
        initialLeaseExpiresAt: initialLeaseExpiresAt?.toISOString() ?? null,
        reclaimerId,
        reclaimResultId,
        observedAbort,
        sideEffectCommitted,
        lostErrorCount: lostErrors.length,
        renewalErrorMessages: renewalErrors.map((e) => e.message),
        handlerError:
          handlerError instanceof Error
            ? handlerError.message
            : handlerError !== null
              ? String(handlerError)
              : null,
      });

    const worker = new JobWorker({
      workerId: `lease-int-coop-${Date.now()}`,
      allowedJobTypes: [testJobType],
      leaseSeconds: 20,
      leaseRenewalIntervalMs: 30_000,
      heartbeatStartupTimeoutMs: 30_000,
      waitForHeartbeatReady: true,
      useThreadedLeaseRenewal: true,
      onLeaseLost: (_j, err) => lostErrors.push(err),
      onLeaseRenewalError: (_j, err) => renewalErrors.push(err),
      handlers: {
        [testJobType]: async (claimedJob, context) => {
          stage = "entered";
          try {
            if (claimedJob.id !== job.id) {
              throw new Error(
                `Expected claimed job ${job.id}, got ${claimedJob.id}`,
              );
            }

            // Read the actual renewed leaseExpiresAt from PostgreSQL (set by the
            // heartbeat thread's initial renewal before reporting readiness).
            stage = "waiting_for_expiry";
            const renewedJob = await asProducer((producerPool) =>
              getJobById(orgId, job.id, producerPool),
            );
            if (renewedJob?.leaseExpiresAt == null) {
              throw new Error(
                `Expected renewed leaseExpiresAt for job ${job.id}, got ${String(renewedJob?.leaseExpiresAt)}`,
              );
            }
            initialLeaseExpiresAt = renewedJob.leaseExpiresAt;

            // Wait until the actual database-reported lease has expired (+ safety margin),
            // leaving a wide reclamation window before the 30s renewal tick fires.
            const safetyMarginMs = 300;
            const waitMs = Math.max(
              0,
              initialLeaseExpiresAt.getTime() + safetyMarginMs - Date.now(),
            );
            if (waitMs > 0) {
              await new Promise((r) => setTimeout(r, waitMs));
            }

            stage = "reclaiming";
            reclaimerId = `coop-reclaimer-${Date.now()}`;
            const reclaimed = await claimNextJob(reclaimerId, 30, pool, [
              testJobType,
            ]);
            reclaimResultId = reclaimed?.id ?? null;
            if (reclaimed?.id !== job.id) {
              stage = "reclaim_failed";
              throw new Error(
                `Reclaimer ${reclaimerId} failed to reclaim job ${job.id} (got ${String(reclaimResultId)}, leaseExpiresAt=${initialLeaseExpiresAt.toISOString()}, now=${new Date().toISOString()})`,
              );
            }

            // Wait for the 30s threaded renewal tick to hit PostgreSQL and receive lease_lost
            stage = "waiting_for_abort";
            const deadline = Date.now() + 35_000;
            while (!context?.signal.aborted && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 50));
            }
            observedAbort = context?.signal.aborted ?? false;
            if (!observedAbort) {
              stage = "abort_timed_out";
              throw new Error(
                `Handler reached abort wait for job ${job.id} but signal was not aborted within 35000ms`,
              );
            }

            stage = "aborted";
            context?.signal.throwIfAborted();
            sideEffectCommitted = true;
          } catch (error) {
            if (stage !== "aborted") {
              handlerError = error;
            }
            throw error;
          }
        },
      },
    });

    const processed = await worker.runOnce();
    assert.equal(
      processed,
      true,
      `Expected worker.runOnce() to process job: ${formatDiagnostics()}`,
    );
    assert.notEqual(
      stage,
      "not_entered",
      `Handler never entered: ${formatDiagnostics()}`,
    );
    assert.equal(
      handlerError,
      null,
      `Handler failed during stage "${stage}": ${formatDiagnostics()}`,
    );
    assert.equal(
      reclaimResultId,
      job.id,
      `Reclaimer could not reclaim job: ${formatDiagnostics()}`,
    );
    assert.equal(
      observedAbort,
      true,
      `Handler did not observe cooperative AbortSignal: ${formatDiagnostics()}`,
    );
    assert.equal(
      stage,
      "aborted",
      `Expected handler stage "aborted": ${formatDiagnostics()}`,
    );
    assert.equal(
      sideEffectCommitted,
      false,
      `Handler committed side effect after lease loss: ${formatDiagnostics()}`,
    );
    assert.equal(
      lostErrors.length,
      1,
      `Expected exactly 1 onLeaseLost callback: ${formatDiagnostics()}`,
    );
    assert.equal(
      renewalErrors.length,
      0,
      `Unexpected lease renewal errors: ${formatDiagnostics()}`,
    );

    const midState = await asProducer((producerPool) =>
      getJobById(orgId, job.id, producerPool),
    );
    assert.equal(midState?.status, "running");
    assert.equal(midState?.lockedBy, reclaimerId);

    await completeJob(job.id, reclaimerId!, pool);
  });

  it("enforces bounded lease duration in TypeScript and PostgreSQL for claim and renewal", async () => {
    const pool = getPool();
    const workerId = `lease-bounds-worker-${Date.now()}`;

    // TypeScript validation rejects invalid values before hitting DB
    for (const invalid of [0, -5, 1.5, MAX_LEASE_SECONDS + 1]) {
      await assert.rejects(
        () => claimNextJob(workerId, invalid, pool),
        /between 1 and 900/,
      );
      await assert.rejects(
        () =>
          renewJobLease(
            "55555555-5555-4555-8555-555555555555",
            workerId,
            invalid,
            pool,
          ),
        /between 1 and 900/,
      );
    }

    // PostgreSQL functions directly reject 0, negative, and excessive values (> 900)
    for (const invalidSql of [0, -1, MAX_LEASE_SECONDS + 1]) {
      await assert.rejects(
        () =>
          migratorPool.query(`SELECT * FROM public.fluxora_claim_next_job($1, $2)`, [
            workerId,
            invalidSql,
          ]),
        /between 1 and 900/,
      );
      await assert.rejects(
        () =>
          pool.query(
            `SELECT * FROM public.fluxora_renew_job_lease($1::uuid, $2, $3)`,
            ["55555555-5555-4555-8555-555555555555", workerId, invalidSql],
          ),
        /between 1 and 900/,
      );
    }

    // Benchmark 300s lease and MAX_LEASE_SECONDS (900s) succeed for claim and renewal
    const job = await asProducer((producerPool) =>
      enqueueJob(
        {
          organizationId: orgId,
          type: testJobType,
          payload: { test: "lease-bounds" },
          idempotencyKey: `lease-bounds-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    const claimed = await claimNextJob(workerId, 300, pool, [testJobType]);
    assert.equal(claimed?.id, job.id);

    const renewed = await renewJobLease(job.id, workerId, MAX_LEASE_SECONDS, pool);
    assert.equal(renewed.id, job.id);

    await completeJob(job.id, workerId, pool);
  });

  it("performs immediate PostgreSQL lease renewal before ready and before handler execution", async () => {
    const pool = getPool();
    const job = await asProducer((producerPool) =>
      enqueueJob(
        {
          organizationId: orgId,
          type: testJobType,
          payload: { test: "initial-renewal-before-ready" },
          idempotencyKey: `init-renew-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    let claimedLeaseExpiresAt: Date | null = null;
    let observedLeaseExpiresAtInHandler: Date | null = null;

    const worker = new JobWorker({
      workerId: `lease-init-ready-${Date.now()}`,
      allowedJobTypes: [testJobType],
      leaseSeconds: 20,
      leaseRenewalIntervalMs: 60_000,
      useThreadedLeaseRenewal: true,
      waitForHeartbeatReady: true,
      databaseUrl: workerBenchUrl,
      jobStore: {
        async claimNextJob(wId, leaseSec, clientOrPool, allowedTypes) {
          const claimed = await claimNextJob(wId, leaseSec, clientOrPool ?? pool, allowedTypes);
          if (claimed) {
            claimedLeaseExpiresAt = claimed.leaseExpiresAt;
            // Small delay so PostgreSQL now() advances measurably before initial renewal
            await new Promise((r) => setTimeout(r, 50));
          }
          return claimed;
        },
        completeJob,
        failJob,
        retryFailedJob,
      },
      handlers: {
        [testJobType]: async (claimedJob) => {
          assert.equal(claimedJob.id, job.id);
          const current = await asProducer((producerPool) =>
            getJobById(orgId, claimedJob.id, producerPool),
          );
          observedLeaseExpiresAtInHandler = current?.leaseExpiresAt ?? null;
        },
      },
    });

    const processed = await worker.runOnce();
    assert.equal(processed, true);
    const claimedExpiry = claimedLeaseExpiresAt as Date | null;
    const observedExpiry = observedLeaseExpiresAtInHandler as Date | null;
    assert.ok(claimedExpiry !== null);
    assert.ok(observedExpiry !== null);
    assert.ok(
      observedExpiry.getTime() > claimedExpiry.getTime(),
      "initial PostgreSQL lease renewal must extend lease_expires_at before handler starts",
    );
  });

  it("prevents handler execution and retries when PostgreSQL is unreachable during initial heartbeat", async () => {
    const job = await asProducer((producerPool) =>
      enqueueJob(
        {
          organizationId: orgId,
          type: testJobType,
          payload: { test: "init-db-unreachable" },
          idempotencyKey: `init-db-err-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    let handlerCalled = false;
    const renewalErrors: Error[] = [];

    const worker = new JobWorker({
      workerId: `lease-init-db-err-${Date.now()}`,
      allowedJobTypes: [testJobType],
      leaseSeconds: 10,
      leaseRenewalIntervalMs: 5_000,
      heartbeatStartupTimeoutMs: 5_000,
      useThreadedLeaseRenewal: true,
      waitForHeartbeatReady: true,
      databaseUrl:
        "postgresql://fluxora_worker_ingest:wrong@127.0.0.1:1/nonexistent?connect_timeout=1",
      onLeaseRenewalError: (_j, err) => renewalErrors.push(err),
      handlers: {
        [testJobType]: async () => {
          handlerCalled = true;
        },
      },
    });

    const processed = await worker.runOnce();
    assert.equal(processed, true);
    assert.equal(handlerCalled, false, "handler must not execute when PostgreSQL is unreachable");
    assert.equal(renewalErrors.length, 1);
    assert.ok(renewalErrors[0] instanceof HeartbeatUnavailableError);
    assert.doesNotMatch(renewalErrors[0].message, /failed to become ready within/i);
    assert.match(
      renewalErrors[0].message,
      /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|connect/i,
    );

    const updated = await asProducer((producerPool) => getJobById(orgId, job.id, producerPool));
    assert.equal(updated?.status, "pending");
  });

  it("prevents handler execution and retries when PostgreSQL authentication fails during initial heartbeat", async () => {
    const job = await asProducer((producerPool) =>
      enqueueJob(
        {
          organizationId: orgId,
          type: testJobType,
          payload: { test: "init-auth-fail" },
          idempotencyKey: `init-auth-err-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    const badAuthUrl = new URL(workerBenchUrl);
    badAuthUrl.password = "invalid-test-password-for-auth-failure";

    let handlerCalled = false;
    const renewalErrors: Error[] = [];

    const worker = new JobWorker({
      workerId: `lease-init-auth-err-${Date.now()}`,
      allowedJobTypes: [testJobType],
      leaseSeconds: 10,
      leaseRenewalIntervalMs: 5_000,
      heartbeatStartupTimeoutMs: 5_000,
      useThreadedLeaseRenewal: true,
      waitForHeartbeatReady: true,
      databaseUrl: badAuthUrl.toString(),
      onLeaseRenewalError: (_j, err) => renewalErrors.push(err),
      handlers: {
        [testJobType]: async () => {
          handlerCalled = true;
        },
      },
    });

    const processed = await worker.runOnce();
    assert.equal(processed, true);
    assert.equal(handlerCalled, false, "handler must not execute on authentication failure");
    assert.equal(renewalErrors.length, 1);
    assert.ok(renewalErrors[0] instanceof HeartbeatUnavailableError);
    assert.doesNotMatch(renewalErrors[0].message, /failed to become ready within/i);
    assert.match(
      renewalErrors[0].message,
      /password authentication failed|authentication failed/i,
    );

    const updated = await asProducer((producerPool) => getJobById(orgId, job.id, producerPool));
    assert.equal(updated?.status, "pending");
  });

  it("prevents handler execution when lease is lost before initial heartbeat renewal", async () => {
    const pool = getPool();
    const job = await asProducer((producerPool) =>
      enqueueJob(
        {
          organizationId: orgId,
          type: testJobType,
          payload: { test: "init-lease-lost" },
          idempotencyKey: `init-lost-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    let handlerCalled = false;
    const reclaimerId = `init-reclaimer-${Date.now()}`;
    const lostErrors: Error[] = [];

    const worker = new JobWorker({
      workerId: `lease-init-lost-${Date.now()}`,
      allowedJobTypes: [testJobType],
      leaseSeconds: 1,
      leaseRenewalIntervalMs: 60_000,
      useThreadedLeaseRenewal: true,
      waitForHeartbeatReady: true,
      databaseUrl: workerBenchUrl,
      onLeaseLost: (_j, err) => lostErrors.push(err),
      jobStore: {
        async claimNextJob(wId, leaseSec, clientOrPool, allowedTypes) {
          const claimed = await claimNextJob(wId, leaseSec, clientOrPool ?? pool, allowedTypes);
          if (claimed) {
            await new Promise((r) => setTimeout(r, 1_250));
            const reclaimed = await claimNextJob(reclaimerId, 10, pool, [testJobType]);
            assert.equal(reclaimed?.id, claimed.id);
          }
          return claimed;
        },
        completeJob,
        failJob,
        retryFailedJob,
      },
      handlers: {
        [testJobType]: async () => {
          handlerCalled = true;
        },
      },
    });

    const processed = await worker.runOnce();
    assert.equal(processed, true);
    assert.equal(handlerCalled, false, "handler must not execute after pre-ready lease loss");
    assert.equal(lostErrors.length, 1);

    const midState = await asProducer((producerPool) => getJobById(orgId, job.id, producerPool));
    assert.equal(midState?.status, "running");
    assert.equal(midState?.lockedBy, reclaimerId);

    await completeJob(job.id, reclaimerId, pool);
  });
});
