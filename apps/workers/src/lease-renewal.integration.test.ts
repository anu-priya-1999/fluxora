import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { afterAll, beforeAll, describe, it } from "vitest";

import {
  claimNextJob,
  closePool,
  completeJob,
  configurePool,
  createOrganization,
  createPool,
  enqueueJob,
  getJobById,
  getPool,
  loadRootEnvFile,
  MAX_LEASE_SECONDS,
  renewJobLease,
} from "@fluxora/db";

import {
  prepareBenchDatabase,
  resolveBenchWorkerDatabaseUrl,
} from "./benchmarks/bench-db.ts";
import { JobWorker } from "./worker.ts";

loadRootEnvFile();

const hasDbEnv =
  (typeof process.env.FLUXORA_BENCH_DATABASE_URL === "string" &&
    process.env.FLUXORA_BENCH_DATABASE_URL.trim().length > 0) ||
  (typeof process.env.DATABASE_URL === "string" &&
    process.env.DATABASE_URL.trim().length > 0);

const describeIfDb = hasDbEnv ? describe : describe.skip;

describeIfDb("Step 72: JobWorker PostgreSQL lease renewal integration", () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseRole = process.env.FLUXORA_DATABASE_ROLE;
  let orgId = "";
  let migratorPool: ReturnType<typeof createPool>;
  let workerBenchUrl = "";

  async function asProducer<T>(fn: (producerPool: ReturnType<typeof createPool>) => Promise<T>): Promise<T> {
    return fn(migratorPool);
  }

  beforeAll(async () => {
    const verified = await prepareBenchDatabase();
    assert.notEqual(verified.currentDatabase.toLowerCase(), "fluxora_dev");
    assert.ok(verified.migratorBenchUrl, "migratorBenchUrl must be resolved for test provisioning");

    migratorPool = createPool(verified.migratorBenchUrl);
    workerBenchUrl = resolveBenchWorkerDatabaseUrl(verified.dbName, process.env);

    await closePool();
    delete process.env.FLUXORA_DATABASE_ROLE;
    configurePool(workerBenchUrl);

    // Clean up any leftover test jobs from prior runs in the disposable bench DB
    await migratorPool.query(
      `DELETE FROM jobs WHERE type = 'test.echo' OR organization_id IN (SELECT id FROM organizations WHERE name LIKE 'bench-lease-test-%')`,
    );
    const org = await createOrganization(migratorPool, {
      name: `bench-lease-test-${Date.now()}`,
    });
    orgId = org.id;
  });

  afterAll(async () => {
    if (migratorPool) {
      if (orgId) {
        await migratorPool
          .query(`DELETE FROM jobs WHERE organization_id = $1::uuid`, [orgId])
          .catch(() => {});
      }
      await migratorPool.end().catch(() => {});
    }
    await closePool().catch(() => {});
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
  });

  it("completes a job within its original lease", async () => {
    const job = await asProducer((producerPool) =>
      enqueueJob(
        {
          organizationId: orgId,
          type: "test.echo",
          payload: { test: "within-lease" },
          idempotencyKey: `within-lease-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    const worker = new JobWorker({
      workerId: `lease-int-fast-${Date.now()}`,
      leaseSeconds: 10,
      leaseRenewalIntervalMs: 5_000,
      handlers: {
        "test.echo": async (claimedJob) => {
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
          type: "test.echo",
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
      leaseSeconds: 4,
      leaseRenewalIntervalMs: 500,
      onLeaseLost: (_j, err) => leaseLostErrors.push(err),
      onLeaseRenewalError: (_j, err) => renewalErrors.push(err),
      handlers: {
        "test.echo": async (claimedJob) => {
          assert.equal(claimedJob.id, job.id);
          // Synchronously block the main Node.js event loop for 5.5 seconds (> 4s lease).
          // An in-process setInterval would starve completely here; only the worker_threads
          // heartbeat can renew the PostgreSQL lease.
          const blockUntil = performance.now() + 5_500;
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
    const competingClaim = await claimNextJob(`competing-${Date.now()}`, 10, pool);
    assert.equal(competingClaim, null);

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
          type: "test.echo",
          payload: { test: "lost-ownership" },
          idempotencyKey: `lost-own-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    let competingJobId: string | null = null;
    const worker = new JobWorker({
      workerId: `lease-int-expired-${Date.now()}`,
      leaseSeconds: 1,
      leaseRenewalIntervalMs: 60_000,
      useThreadedLeaseRenewal: false,
      handlers: {
        "test.echo": async () => {
          await new Promise((r) => setTimeout(r, 2_000));
          const reclaimed = await claimNextJob(`reclaimer-${Date.now()}`, 10, pool);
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
          type: "test.echo",
          payload: { test: "thread-lease-lost-exit" },
          idempotencyKey: `thread-lost-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    const workerId = `lease-thread-owner-${Date.now()}`;
    const claimed = await claimNextJob(workerId, 1, pool);
    assert.equal(claimed?.id, job.id);

    // Wait for lease to expire and reclaim with another worker so renewJobLease throws JobLeaseLostError
    await new Promise((r) => setTimeout(r, 1_300));
    const reclaimerId = `lease-thread-reclaimer-${Date.now()}`;
    const reclaimed = await claimNextJob(reclaimerId, 10, pool);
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

    const exitCode = await Promise.race([
      new Promise<number>((resolve, reject) => {
        thread.once("exit", resolve);
        thread.once("error", reject);
      }),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("Heartbeat thread deadlocked after JobLeaseLostError")),
          5_000,
        ),
      ),
    ]);

    assert.equal(exitCode, 0);
    assert.ok(
      messages.some((m) => m.type === "lease_lost"),
      `Expected lease_lost message, got ${JSON.stringify(messages)}`,
    );

    await completeJob(job.id, reclaimerId, pool);
  });

  it("propagates cooperative AbortSignal to handler on lease loss and preserves reclaimer ownership", async () => {
    const pool = getPool();
    const job = await asProducer((producerPool) =>
      enqueueJob(
        {
          organizationId: orgId,
          type: "test.echo",
          payload: { test: "cooperative-abort" },
          idempotencyKey: `coop-abort-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    let sideEffectCommitted = false;
    let observedAbort = false;
    let reclaimerId: string | null = null;
    const lostErrors: Error[] = [];

    const worker = new JobWorker({
      workerId: `lease-int-coop-${Date.now()}`,
      leaseSeconds: 1,
      leaseRenewalIntervalMs: 1_500,
      useThreadedLeaseRenewal: true,
      onLeaseLost: (_j, err) => lostErrors.push(err),
      handlers: {
        "test.echo": async (_claimedJob, context) => {
          // Wait for 1s lease to expire before first 1.5s renewal tick, then reclaim
          await new Promise((r) => setTimeout(r, 1_250));
          reclaimerId = `coop-reclaimer-${Date.now()}`;
          const reclaimed = await claimNextJob(reclaimerId, 10, pool);
          assert.equal(reclaimed?.id, job.id);

          // Wait for the 1.5s threaded renewal tick to hit PostgreSQL and receive lease_lost
          const deadline = Date.now() + 8_000;
          while (!context?.signal.aborted && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 50));
          }
          observedAbort = context?.signal.aborted ?? false;
          context?.signal.throwIfAborted();
          sideEffectCommitted = true;
        },
      },
    });

    const processed = await worker.runOnce();
    assert.equal(processed, true);
    assert.equal(observedAbort, true);
    assert.equal(sideEffectCommitted, false);
    assert.equal(lostErrors.length, 1);

    const midState = await asProducer((producerPool) => getJobById(orgId, job.id, producerPool));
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
          pool.query(`SELECT * FROM public.fluxora_claim_next_job($1, $2)`, [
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
          type: "test.echo",
          payload: { test: "lease-bounds" },
          idempotencyKey: `lease-bounds-${Date.now()}-${Math.random()}`,
        },
        producerPool,
      ),
    );

    const claimed = await claimNextJob(workerId, 300, pool);
    assert.equal(claimed?.id, job.id);

    const renewed = await renewJobLease(job.id, workerId, MAX_LEASE_SECONDS, pool);
    assert.equal(renewed.id, job.id);

    await completeJob(job.id, workerId, pool);
  });
});
