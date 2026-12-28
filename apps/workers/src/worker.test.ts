import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { test } from "vitest";

import { JobLeaseLostError } from "@fluxora/db";
import type { Job } from "@fluxora/shared-types";

import { PermanentJobError, RetryableJobError, isRetryableJobError } from "./errors.ts";
import {
  createLeaseHeartbeatController,
  type LeaseHeartbeatMessage,
} from "./lease-heartbeat-worker.ts";
import {
  computeRetryDelay,
  DEFAULT_LEASE_SECONDS,
  HeartbeatUnavailableError,
  MAX_LEASE_SECONDS,
  MAX_RETRY_DELAY_SECONDS,
  JobWorker,
  type WorkerJobStore,
} from "./worker.ts";

function runningJob(attemptCount = 1): Job {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    organizationId: "11111111-1111-4111-8111-111111111111",
    type: "repository.ingest",
    payload: {},
    status: "running",
    idempotencyKey: "k",
    attemptCount,
    maxAttempts: 10,
    configuredMaxAttempts: 10,
    availableAt: new Date(),
    lockedAt: new Date(),
    lockedBy: "w1",
    leaseExpiresAt: new Date(Date.now() + 60_000),
    lastError: null,
    createdAt: new Date(),
    startedAt: new Date(),
    completedAt: null,
    failedAt: null,
  };
}

function failedJob(job: Job): Job {
  return { ...job, status: "failed", lastError: "x", failedAt: new Date() };
}

test("isRetryableJobError treats permanent ingestion failures as non-retryable", () => {
  assert.equal(isRetryableJobError(new PermanentJobError("no")), false);
  assert.equal(isRetryableJobError(new RetryableJobError("later")), true);
  assert.equal(isRetryableJobError(new Error("boom")), true);
});

test("computeRetryDelay produces bounded exponential backoff sequence", () => {
  const base = 5;
  // attempt 1: 5 * 2^0 = 5
  // attempt 2: 5 * 2^1 = 10
  // attempt 3: 5 * 2^2 = 20
  // attempt 4: 5 * 2^3 = 40
  // attempt 5: 5 * 2^4 = 80
  // attempt 6: 5 * 2^5 = 160
  // attempt 7: 5 * 2^6 = 320 -> capped at 300
  // attempt 8: 5 * 2^7 = 640 -> capped at 300
  const expected = [5, 10, 20, 40, 80, 160, 300, 300];
  const actual = [1, 2, 3, 4, 5, 6, 7, 8].map((attempt) =>
    computeRetryDelay(base, attempt),
  );
  assert.deepEqual(actual, expected);
  assert.equal(MAX_RETRY_DELAY_SECONDS, 300);
});

test("JobWorker retries retryable failures with exponential retry delays across attempts", async () => {
  const delays: number[] = [];
  let currentAttempt = 1;

  const store: WorkerJobStore = {
    async claimNextJob() {
      return runningJob(currentAttempt);
    },
    async completeJob() {
      throw new Error("should not complete");
    },
    async failJob(jobId) {
      return failedJob({ ...runningJob(currentAttempt), id: jobId });
    },
    async retryFailedJob(jobId, _workerId, retryDelaySeconds = 0) {
      delays.push(retryDelaySeconds);
      return { ...runningJob(currentAttempt), id: jobId, status: "pending" };
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    retryDelaySeconds: 5,
    handlers: {
      "repository.ingest": async () => {
        throw new RetryableJobError("temporary failure");
      },
    },
    jobStore: store,
  });

  for (let attempt = 1; attempt <= 7; attempt += 1) {
    currentAttempt = attempt;
    await worker.runOnce();
  }

  assert.deepEqual(delays, [5, 10, 20, 40, 80, 160, 300]);
});

test("JobWorker retries retryable failures and leaves permanent failures failed", async () => {
  const job = runningJob();
  const retried: string[] = [];
  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      throw new Error("should not complete");
    },
    async failJob(jobId) {
      return failedJob({ ...job, id: jobId });
    },
    async retryFailedJob(jobId) {
      retried.push(jobId);
      return { ...job, id: jobId, status: "pending" };
    },
  };

  const retryWorker = new JobWorker({
    workerId: "w1",
    handlers: {
      "repository.ingest": async () => {
        throw new RetryableJobError("rate limit");
      },
    },
    jobStore: store,
  });
  await retryWorker.runOnce();
  assert.deepEqual(retried, [job.id]);

  retried.length = 0;
  const permanentWorker = new JobWorker({
    workerId: "w1",
    handlers: {
      "repository.ingest": async () => {
        throw new PermanentJobError("needs reauth");
      },
    },
    jobStore: store,
  });
  await permanentWorker.runOnce();
  assert.deepEqual(retried, []);
});

test("createDefaultJobHandlers registers pull_request.webhook handler and completes without error", async () => {
  const { createDefaultJobHandlers } = await import("./handlers.ts");
  const { PULL_REQUEST_WEBHOOK_JOB_TYPE } = await import("@fluxora/shared-types");

  const handlers = createDefaultJobHandlers({
    ingestHandler: async () => {},
  });

  assert.ok(PULL_REQUEST_WEBHOOK_JOB_TYPE in handlers);
  const handler = handlers[PULL_REQUEST_WEBHOOK_JOB_TYPE];
  assert.ok(typeof handler === "function");

  let completedJobId: string | null = null;
  const store: WorkerJobStore = {
    async claimNextJob() {
      return {
        ...runningJob(),
        type: PULL_REQUEST_WEBHOOK_JOB_TYPE,
      };
    },
    async completeJob(jobId) {
      completedJobId = jobId;
      return runningJob();
    },
    async failJob() {
      throw new Error("should not fail");
    },
    async retryFailedJob() {
      throw new Error("should not retry");
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    handlers,
    jobStore: store,
  });

  const processed = await worker.runOnce();
  assert.equal(processed, true);
  assert.equal(completedJobId, "55555555-5555-4555-8555-555555555555");
});

test("JobWorker preserves 60s default lease and renews active jobs until completion, then stops", async () => {
  assert.equal(DEFAULT_LEASE_SECONDS, 60);

  const claimedLeases: Array<number | undefined> = [];
  let renewCalls = 0;
  let completed = false;
  const job = runningJob();

  const store: WorkerJobStore = {
    async claimNextJob(_workerId, leaseSeconds) {
      claimedLeases.push(leaseSeconds);
      return job;
    },
    async renewJobLease(jobId, workerId, leaseSeconds) {
      assert.equal(completed, false, "must not renew after completion");
      assert.equal(jobId, job.id);
      assert.equal(workerId, "w1");
      assert.equal(leaseSeconds, 2);
      renewCalls += 1;
      return { ...job, leaseExpiresAt: new Date(Date.now() + 2_000) };
    },
    async completeJob(jobId) {
      completed = true;
      assert.equal(jobId, job.id);
      return { ...job, status: "completed", completedAt: new Date() };
    },
    async failJob() {
      throw new Error("should not fail");
    },
    async retryFailedJob() {
      throw new Error("should not retry");
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    leaseSeconds: 2,
    leaseRenewalIntervalMs: 30,
    handlers: {
      "repository.ingest": async () => {
        await new Promise((r) => setTimeout(r, 140));
      },
    },
    jobStore: store,
  });

  const processed = await worker.runOnce();
  assert.equal(processed, true);
  assert.deepEqual(claimedLeases, [2]);
  assert.ok(renewCalls >= 2, `expected >= 2 renewals, got ${renewCalls}`);

  const callsAtCompletion = renewCalls;
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(renewCalls, callsAtCompletion, "renewals must stop after completion");
});

test("JobWorker stops lease renewal after failure and handles renewal errors safely", async () => {
  let renewCalls = 0;
  let failed = false;
  const renewalErrors: Error[] = [];
  const lostErrors: Error[] = [];
  const job = runningJob();

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async renewJobLease() {
      assert.equal(failed, false, "must not renew after failure");
      renewCalls += 1;
      if (renewCalls === 1) {
        throw new Error("transient network error");
      }
      throw new JobLeaseLostError("lease stolen");
    },
    async completeJob() {
      throw new Error("should not complete");
    },
    async failJob(jobId) {
      failed = true;
      return failedJob({ ...job, id: jobId });
    },
    async retryFailedJob() {
      throw new Error("should not retry");
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    leaseSeconds: 2,
    leaseRenewalIntervalMs: 25,
    onLeaseRenewalError: (_j, err) => renewalErrors.push(err),
    onLeaseLost: (_j, err) => lostErrors.push(err),
    handlers: {
      "repository.ingest": async () => {
        await new Promise((r) => setTimeout(r, 120));
        throw new PermanentJobError("permanent failure");
      },
    },
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(failed, false, "must not fail job after lease loss");
  assert.equal(renewalErrors.length, 1);
  assert.equal(lostErrors.length, 1);
  assert.equal(renewCalls, 2, "must stop renewing once JobLeaseLostError occurs");
});

test("lease heartbeat controller shuts down without self-deadlock on JobLeaseLostError and cleans up resources", async () => {
  const messages: LeaseHeartbeatMessage[] = [];
  let poolClosedCount = 0;
  let portClosedCount = 0;
  let clearedCount = 0;
  let renewCalls = 0;

  const controller = createLeaseHeartbeatController(
    {
      jobId: "55555555-5555-4555-8555-555555555555",
      workerId: "w1",
      leaseSeconds: 60,
      intervalMs: 1_000,
    },
    {
      renewJobLease: async () => {
        renewCalls += 1;
        if (renewCalls === 1) {
          return {
            leaseExpiresAt: new Date(Date.now() + 60_000),
            lockedBy: "w1",
            status: "running",
          };
        }
        throw new JobLeaseLostError("lease lost in db");
      },
      closePool: async () => {
        poolClosedCount += 1;
      },
      postMessage: (msg) => {
        messages.push(msg);
      },
      closePort: () => {
        portClosedCount += 1;
      },
      clearIntervalFn: (id) => {
        clearedCount += 1;
        clearInterval(id);
      },
    },
  );

  const started = await controller.start();
  assert.equal(started, true);

  // Bounded timeout guarantees no self-deadlock
  await Promise.race([
    controller.tick(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("tick() deadlocked on JobLeaseLostError")), 500),
    ),
  ]);

  assert.equal(controller.isStopped(), true);
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.type, "lease_lost");
  assert.equal(poolClosedCount, 1);
  assert.equal(portClosedCount, 1);
  assert.equal(clearedCount, 1);

  // Shutdown is idempotent
  await controller.shutdown();
  assert.equal(poolClosedCount, 1);
  assert.equal(portClosedCount, 1);
  assert.equal(clearedCount, 1);
});

test("lease heartbeat controller external shutdown waits for active renewal before closing pool", async () => {
  const events: string[] = [];
  let resolveRenewal!: () => void;
  const renewalStarted = new Promise<void>((resolve) => {
    // resolved when renewJobLease starts
    setTimeout(resolve, 0);
  });

  const controller = createLeaseHeartbeatController(
    {
      jobId: "55555555-5555-4555-8555-555555555555",
      workerId: "w1",
      leaseSeconds: 60,
      intervalMs: 1_000,
    },
    {
      renewJobLease: async () => {
        events.push("renew_start");
        await new Promise<void>((resolve) => {
          resolveRenewal = resolve;
        });
        events.push("renew_finish");
        return { leaseExpiresAt: new Date(Date.now() + 60_000) };
      },
      closePool: async () => {
        events.push("close_pool");
      },
      postMessage: (msg) => {
        events.push(`msg:${msg.type}`);
      },
      closePort: () => {
        events.push("close_port");
      },
    },
  );

  const tickPromise = controller.tick();
  await renewalStarted;
  const shutdownPromise = controller.shutdown();

  // Pool must not be closed while renewal is still in flight
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(events, ["renew_start"]);

  resolveRenewal();
  await Promise.all([tickPromise, shutdownPromise]);
  assert.deepEqual(events, [
    "renew_start",
    "renew_finish",
    "close_pool",
    "close_port",
  ]);
});

test("lease heartbeat controller distinguishes transient renewal errors from permanent lease loss", async () => {
  const messages: LeaseHeartbeatMessage[] = [];
  let poolClosed = false;
  let calls = 0;

  const controller = createLeaseHeartbeatController(
    {
      jobId: "55555555-5555-4555-8555-555555555555",
      workerId: "w1",
      leaseSeconds: 60,
      intervalMs: 1_000,
    },
    {
      renewJobLease: async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error("ECONNRESET");
        }
        return { leaseExpiresAt: new Date(Date.now() + 60_000) };
      },
      closePool: async () => {
        poolClosed = true;
      },
      postMessage: (msg) => {
        messages.push(msg);
      },
      closePort: () => {},
    },
  );

  await controller.tick();
  assert.equal(controller.isStopped(), false);
  assert.equal(poolClosed, false);
  assert.equal(messages[0]?.type, "renewal_error");

  await controller.tick();
  assert.equal(controller.isStopped(), false);
  assert.equal(messages[1]?.type, "renewed");
});

test("JobWorker aborts cooperative handler on unexpected heartbeat-thread exit and skips completion", async () => {
  const job = runningJob();
  const renewalErrors: Error[] = [];
  let completed = false;
  let retried = false;
  let observedAborted = false;
  let observedReason: unknown;
  const spawnedThreads: Worker[] = [];

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      completed = true;
      return { ...job, status: "completed", completedAt: new Date() };
    },
    async failJob() {
      throw new Error("should not fail");
    },
    async retryFailedJob() {
      retried = true;
      return { ...job, status: "pending" };
    },
  };

  let resolveThreadExit!: () => void;
  const threadExited = new Promise<void>((resolve) => {
    resolveThreadExit = resolve;
  });

  const worker = new JobWorker({
    workerId: "w1",
    handlers: {
      "repository.ingest": async (_j, context) => {
        await threadExited;
        await new Promise((r) => setTimeout(r, 20));
        observedAborted = context?.signal.aborted ?? false;
        observedReason = context?.signal.reason;
        context?.signal.throwIfAborted();
      },
    },
    onLeaseRenewalError: (_j, err) => renewalErrors.push(err),
    heartbeatThreadFactory: () => {
      const thread = new Worker("process.exit(2);", { eval: true });
      thread.once("exit", () => resolveThreadExit());
      spawnedThreads.push(thread);
      return thread;
    },
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(observedAborted, true);
  assert.ok(observedReason instanceof HeartbeatUnavailableError);
  assert.equal(completed, false, "must not complete after fatal heartbeat exit");
  assert.equal(retried, true, "should schedule retry via ownership-checked store");
  assert.equal(renewalErrors.length, 1);
  assert.ok(renewalErrors[0] instanceof HeartbeatUnavailableError);
  assert.match(renewalErrors[0]?.message ?? "", /exited unexpectedly.*code=2/);
  assert.equal(spawnedThreads.length, 1);
  assert.equal(spawnedThreads[0]?.listenerCount("message"), 0);
  assert.equal(spawnedThreads[0]?.listenerCount("error"), 0);
  assert.equal(spawnedThreads[0]?.listenerCount("exit"), 0);
});

test("JobWorker prevents false completion when non-cooperative handler finishes after heartbeat exit", async () => {
  const job = runningJob();
  let completed = false;
  let retried = false;

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      completed = true;
      return { ...job, status: "completed", completedAt: new Date() };
    },
    async failJob() {
      throw new Error("should not fail");
    },
    async retryFailedJob() {
      retried = true;
      return { ...job, status: "pending" };
    },
  };

  let resolveThreadExit!: () => void;
  const threadExited = new Promise<void>((resolve) => {
    resolveThreadExit = resolve;
  });

  const worker = new JobWorker({
    workerId: "w1",
    handlers: {
      "repository.ingest": async () => {
        await threadExited;
        await new Promise((r) => setTimeout(r, 20));
        // Returns normally without checking context.signal
      },
    },
    heartbeatThreadFactory: () => {
      const thread = new Worker("process.exit(2);", { eval: true });
      thread.once("exit", () => resolveThreadExit());
      return thread;
    },
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(completed, false, "must not report completion without verified ownership");
  assert.equal(retried, true, "should release job for retry after fatal heartbeat failure");
});

test("JobWorker handles heartbeat thread error without duplicate notifications or listener leaks", async () => {
  const { EventEmitter } = await import("node:events");
  const job = runningJob();
  const renewalErrors: Error[] = [];
  let completed = false;
  let retried = false;
  let observedReason: unknown;

  const fakeThread = new EventEmitter() as unknown as Worker & {
    unref: () => void;
    postMessage: (msg: unknown) => void;
    terminate: () => Promise<number>;
  };
  fakeThread.unref = () => {};
  fakeThread.postMessage = () => {};
  fakeThread.terminate = async () => 0;

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      completed = true;
      return { ...job, status: "completed", completedAt: new Date() };
    },
    async failJob() {
      throw new Error("should not fail");
    },
    async retryFailedJob() {
      retried = true;
      return { ...job, status: "pending" };
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    handlers: {
      "repository.ingest": async (_j, context) => {
        fakeThread.emit("error", new Error("thread crashed"));
        fakeThread.emit("exit", 1);
        observedReason = context?.signal.reason;
        context?.signal.throwIfAborted();
      },
    },
    onLeaseRenewalError: (_j, err) => renewalErrors.push(err),
    heartbeatThreadFactory: () => fakeThread,
    jobStore: store,
  });

  await worker.runOnce();
  assert.ok(observedReason instanceof HeartbeatUnavailableError);
  assert.equal(completed, false);
  assert.equal(retried, true);
  assert.equal(renewalErrors.length, 1, "error followed by exit must notify only once");
  assert.equal(fakeThread.listenerCount("message"), 0);
  assert.equal(fakeThread.listenerCount("error"), 0);
  assert.equal(fakeThread.listenerCount("exit"), 0);
});

test("JobWorker does not abort on transient renewal_error messages and preserves normal shutdown", async () => {
  const { EventEmitter } = await import("node:events");
  const job = runningJob();
  const renewalErrors: Error[] = [];
  const leaseLostCalls: Error[] = [];
  let completed = false;
  let observedAborted = false;

  const fakeThread = new EventEmitter() as unknown as Worker & {
    unref: () => void;
    postMessage: (msg: unknown) => void;
    terminate: () => Promise<number>;
  };
  fakeThread.unref = () => {};
  fakeThread.postMessage = (msg: unknown) => {
    if (msg === "stop") {
      queueMicrotask(() => fakeThread.emit("exit", 0));
    }
  };
  fakeThread.terminate = async () => 0;

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      completed = true;
      return { ...job, status: "completed", completedAt: new Date() };
    },
    async failJob() {
      throw new Error("should not fail");
    },
    async retryFailedJob() {
      throw new Error("should not retry");
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    handlers: {
      "repository.ingest": async (_j, context) => {
        fakeThread.emit("message", { type: "renewal_error", message: "ECONNRESET" });
        await new Promise((r) => setTimeout(r, 20));
        observedAborted = context?.signal.aborted ?? false;
      },
    },
    onLeaseRenewalError: (_j, err) => renewalErrors.push(err),
    onLeaseLost: (_j, err) => leaseLostCalls.push(err),
    heartbeatThreadFactory: () => fakeThread,
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(observedAborted, false, "transient renewal_error must not abort handler");
  assert.equal(completed, true, "normal shutdown should allow completion");
  assert.equal(renewalErrors.length, 1, "only transient renewal_error reported, not normal exit");
  assert.equal(leaseLostCalls.length, 0);
  assert.equal(fakeThread.listenerCount("message"), 0);
  assert.equal(fakeThread.listenerCount("error"), 0);
  assert.equal(fakeThread.listenerCount("exit"), 0);
});

test("JobWorker validates leaseSeconds bounds including 60s default, 300s benchmark, and MAX_LEASE_SECONDS", () => {
  const handlers = { "test.echo": async () => {} };
  assert.equal(DEFAULT_LEASE_SECONDS, 60);
  assert.equal(MAX_LEASE_SECONDS, 900);

  // Valid configurations
  new JobWorker({ workerId: "w1", handlers, leaseSeconds: 60 });
  new JobWorker({ workerId: "w1", handlers, leaseSeconds: 300 });
  new JobWorker({ workerId: "w1", handlers, leaseSeconds: MAX_LEASE_SECONDS });

  // Invalid configurations
  for (const invalid of [0, -1, 1.5, MAX_LEASE_SECONDS + 1]) {
    assert.throws(
      () => new JobWorker({ workerId: "w1", handlers, leaseSeconds: invalid }),
      /between 1 and 900/,
    );
  }
});

test("JobWorker aborts cooperative handler on lease loss and skips completion", async () => {
  const job = runningJob();
  let completed = false;
  let failed = false;
  let retried = false;
  let sideEffectCommitted = false;
  let observedAborted = false;

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async renewJobLease() {
      throw new JobLeaseLostError("reclaimed by another worker");
    },
    async completeJob() {
      completed = true;
      return { ...job, status: "completed", completedAt: new Date() };
    },
    async failJob() {
      failed = true;
      return failedJob(job);
    },
    async retryFailedJob() {
      retried = true;
      return job;
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    leaseSeconds: 2,
    leaseRenewalIntervalMs: 15,
    handlers: {
      "repository.ingest": async (_j, context) => {
        await new Promise((r) => setTimeout(r, 60));
        observedAborted = context?.signal.aborted ?? false;
        context?.signal.throwIfAborted();
        sideEffectCommitted = true;
      },
    },
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(observedAborted, true);
  assert.equal(sideEffectCommitted, false, "must not commit side effects after abort");
  assert.equal(completed, false, "must not complete job after lease loss");
  assert.equal(failed, false, "must not fail reclaimed job after lease-loss abort");
  assert.equal(retried, false, "must not retry reclaimed job after lease-loss abort");
});

test("JobWorker retries rather than permanently failing when heartbeat becomes unavailable and handler throws PermanentJobError", async () => {
  const { EventEmitter } = await import("node:events");
  const job = runningJob();
  let completed = false;
  let failed = false;
  let retried = false;
  let retriedError: string | undefined;

  const fakeThread = new EventEmitter() as unknown as Worker & {
    unref: () => void;
    postMessage: (msg: unknown) => void;
    terminate: () => Promise<number>;
  };
  fakeThread.unref = () => {};
  fakeThread.postMessage = () => {};
  fakeThread.terminate = async () => 0;

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      completed = true;
      return { ...job, status: "completed", completedAt: new Date() };
    },
    async failJob() {
      failed = true;
      return failedJob(job);
    },
    async retryFailedJob(_jobId, _workerId, _delaySeconds, lastError) {
      retried = true;
      retriedError = lastError;
      return { ...job, status: "pending" };
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    handlers: {
      "repository.ingest": async () => {
        fakeThread.emit("error", new Error("heartbeat thread crashed"));
        fakeThread.emit("exit", 1);
        throw new PermanentJobError("wrapped permanent error");
      },
    },
    heartbeatThreadFactory: () => fakeThread,
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(completed, false);
  assert.equal(failed, false, "must not permanently fail when heartbeat is unavailable");
  assert.equal(retried, true, "must retry when heartbeat is unavailable");
  assert.match(retriedError ?? "", /heartbeat thread error/i);
});

test("JobWorker does not report completion and retries when heartbeat becomes unavailable and handler returns normally", async () => {
  const { EventEmitter } = await import("node:events");
  const job = runningJob();
  let completed = false;
  let failed = false;
  let retried = false;

  const fakeThread = new EventEmitter() as unknown as Worker & {
    unref: () => void;
    postMessage: (msg: unknown) => void;
    terminate: () => Promise<number>;
  };
  fakeThread.unref = () => {};
  fakeThread.postMessage = () => {};
  fakeThread.terminate = async () => 0;

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      completed = true;
      return { ...job, status: "completed", completedAt: new Date() };
    },
    async failJob() {
      failed = true;
      return failedJob(job);
    },
    async retryFailedJob() {
      retried = true;
      return { ...job, status: "pending" };
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    handlers: {
      "repository.ingest": async () => {
        fakeThread.emit("exit", 2);
      },
    },
    heartbeatThreadFactory: () => fakeThread,
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(completed, false, "must not report completion when heartbeat is unavailable");
  assert.equal(failed, false);
  assert.equal(retried, true, "must retry when heartbeat is unavailable");
});

test("JobWorker skips retry and permanent-failure updates when lease is lost and handler throws an unrelated error", async () => {
  const { EventEmitter } = await import("node:events");
  const job = runningJob();
  let completed = false;
  let failed = false;
  let retried = false;

  const fakeThread = new EventEmitter() as unknown as Worker & {
    unref: () => void;
    postMessage: (msg: unknown) => void;
    terminate: () => Promise<number>;
  };
  fakeThread.unref = () => {};
  fakeThread.postMessage = (msg: unknown) => {
    if (msg === "stop") {
      queueMicrotask(() => fakeThread.emit("exit", 0));
    }
  };
  fakeThread.terminate = async () => 0;

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      completed = true;
      return { ...job, status: "completed", completedAt: new Date() };
    },
    async failJob() {
      failed = true;
      return failedJob(job);
    },
    async retryFailedJob() {
      retried = true;
      return { ...job, status: "pending" };
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    handlers: {
      "repository.ingest": async () => {
        fakeThread.emit("message", { type: "lease_lost", message: "lease stolen" });
        throw new PermanentJobError("unrelated handler error");
      },
    },
    heartbeatThreadFactory: () => fakeThread,
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(completed, false);
  assert.equal(failed, false, "must not permanently fail after lease loss");
  assert.equal(retried, false, "must not retry after lease loss");
});

test("JobWorker permanently fails job on normal PermanentJobError when heartbeat is healthy", async () => {
  const { EventEmitter } = await import("node:events");
  const job = runningJob();
  let completed = false;
  let failed = false;
  let failedError: string | undefined;
  let retried = false;

  const fakeThread = new EventEmitter() as unknown as Worker & {
    unref: () => void;
    postMessage: (msg: unknown) => void;
    terminate: () => Promise<number>;
  };
  fakeThread.unref = () => {};
  fakeThread.postMessage = (msg: unknown) => {
    if (msg === "stop") {
      queueMicrotask(() => fakeThread.emit("exit", 0));
    }
  };
  fakeThread.terminate = async () => 0;

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      completed = true;
      return { ...job, status: "completed", completedAt: new Date() };
    },
    async failJob(_jobId, _workerId, lastError) {
      failed = true;
      failedError = lastError;
      return failedJob(job);
    },
    async retryFailedJob() {
      retried = true;
      return { ...job, status: "pending" };
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    handlers: {
      "repository.ingest": async () => {
        throw new PermanentJobError("invalid repository configuration");
      },
    },
    heartbeatThreadFactory: () => fakeThread,
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(completed, false);
  assert.equal(retried, false);
  assert.equal(failed, true);
  assert.equal(failedError, "invalid repository configuration");
});

test("JobWorker waits for heartbeat readiness before starting handler and cleans up on completion", async () => {
  const { EventEmitter } = await import("node:events");
  const job = runningJob();
  const events: string[] = [];
  let completed = false;

  const fakeThread = new EventEmitter() as unknown as Worker & {
    unref: () => void;
    postMessage: (msg: unknown) => void;
    terminate: () => Promise<number>;
  };
  fakeThread.unref = () => {};
  fakeThread.postMessage = (msg: unknown) => {
    if (msg === "stop") {
      queueMicrotask(() => fakeThread.emit("exit", 0));
    }
  };
  fakeThread.terminate = async () => 0;

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      completed = true;
      return { ...job, status: "completed", completedAt: new Date() };
    },
    async failJob() {
      throw new Error("should not fail");
    },
    async retryFailedJob() {
      throw new Error("should not retry");
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    waitForHeartbeatReady: true,
    handlers: {
      "repository.ingest": async () => {
        events.push("handler_start");
      },
    },
    heartbeatThreadFactory: () => fakeThread,
    jobStore: store,
  });

  const runPromise = worker.runOnce();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(events.length, 0, "handler must not start before ready message");

  events.push("emit_ready");
  fakeThread.emit("message", { type: "ready" });

  const processed = await runPromise;
  assert.equal(processed, true);
  assert.equal(completed, true);
  assert.deepEqual(events, ["emit_ready", "handler_start"]);
  assert.equal(fakeThread.listenerCount("message"), 0);
  assert.equal(fakeThread.listenerCount("error"), 0);
  assert.equal(fakeThread.listenerCount("exit"), 0);
});

test("JobWorker aborts startup on error before ready, cleans up worker, and never runs handler", async () => {
  const { EventEmitter } = await import("node:events");
  const job = runningJob();
  let handlerCalled = false;
  let retried = false;
  let terminated = false;
  const renewalErrors: Error[] = [];

  const fakeThread = new EventEmitter() as unknown as Worker & {
    unref: () => void;
    postMessage: (msg: unknown) => void;
    terminate: () => Promise<number>;
  };
  fakeThread.unref = () => {};
  fakeThread.postMessage = () => {};
  fakeThread.terminate = async () => {
    terminated = true;
    fakeThread.emit("exit", 1);
    return 1;
  };

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      throw new Error("should not complete");
    },
    async failJob() {
      throw new Error("should not fail");
    },
    async retryFailedJob() {
      retried = true;
      return { ...job, status: "pending" };
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    waitForHeartbeatReady: true,
    onLeaseRenewalError: (_j, err) => renewalErrors.push(err),
    handlers: {
      "repository.ingest": async () => {
        handlerCalled = true;
      },
    },
    heartbeatThreadFactory: () => {
      queueMicrotask(() => {
        fakeThread.emit("error", new Error("init failed"));
      });
      return fakeThread;
    },
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(handlerCalled, false, "handler must not run on startup error");
  assert.equal(terminated, true, "failed startup must terminate worker");
  assert.equal(retried, true);
  assert.equal(renewalErrors.length, 1);
  assert.ok(renewalErrors[0] instanceof HeartbeatUnavailableError);
  assert.equal(fakeThread.listenerCount("message"), 0);
  assert.equal(fakeThread.listenerCount("error"), 0);
  assert.equal(fakeThread.listenerCount("exit"), 0);
});

test("JobWorker fails startup on premature worker exit before ready and never runs handler", async () => {
  const job = runningJob();
  let handlerCalled = false;
  let retried = false;
  const spawnedThreads: Worker[] = [];

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      throw new Error("should not complete");
    },
    async failJob() {
      throw new Error("should not fail");
    },
    async retryFailedJob() {
      retried = true;
      return { ...job, status: "pending" };
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    waitForHeartbeatReady: true,
    handlers: {
      "repository.ingest": async () => {
        handlerCalled = true;
      },
    },
    heartbeatThreadFactory: () => {
      const thread = new Worker("process.exit(3);", { eval: true });
      spawnedThreads.push(thread);
      return thread;
    },
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(handlerCalled, false);
  assert.equal(retried, true);
  assert.equal(spawnedThreads.length, 1);
  assert.equal(spawnedThreads[0]?.listenerCount("message"), 0);
  assert.equal(spawnedThreads[0]?.listenerCount("error"), 0);
  assert.equal(spawnedThreads[0]?.listenerCount("exit"), 0);
});

test("JobWorker enforces heartbeat startup timeout, terminates hung worker, and skips handler", async () => {
  const job = runningJob();
  let handlerCalled = false;
  let retried = false;
  let retriedError = "";
  const spawnedThreads: Worker[] = [];

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      throw new Error("should not complete");
    },
    async failJob() {
      throw new Error("should not fail");
    },
    async retryFailedJob(_jobId, _workerId, _delaySeconds, lastError) {
      retried = true;
      retriedError = lastError ?? "";
      return { ...job, status: "pending" };
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    waitForHeartbeatReady: true,
    heartbeatStartupTimeoutMs: 50,
    handlers: {
      "repository.ingest": async () => {
        handlerCalled = true;
      },
    },
    heartbeatThreadFactory: () => {
      const thread = new Worker("setInterval(() => {}, 1000);", { eval: true });
      spawnedThreads.push(thread);
      return thread;
    },
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(handlerCalled, false);
  assert.equal(retried, true);
  assert.match(retriedError, /failed to become ready within 50ms/);
  assert.equal(spawnedThreads.length, 1);
  assert.equal(spawnedThreads[0]?.listenerCount("message"), 0);
  assert.equal(spawnedThreads[0]?.listenerCount("error"), 0);
  assert.equal(spawnedThreads[0]?.listenerCount("exit"), 0);
});

test("JobWorker rejects invalid readiness message, terminates worker, and skips handler", async () => {
  const { EventEmitter } = await import("node:events");
  const job = runningJob();
  let handlerCalled = false;
  let retried = false;
  let terminated = false;
  let retriedError = "";

  const fakeThread = new EventEmitter() as unknown as Worker & {
    unref: () => void;
    postMessage: (msg: unknown) => void;
    terminate: () => Promise<number>;
  };
  fakeThread.unref = () => {};
  fakeThread.postMessage = () => {};
  fakeThread.terminate = async () => {
    terminated = true;
    fakeThread.emit("exit", 1);
    return 1;
  };

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      throw new Error("should not complete");
    },
    async failJob() {
      throw new Error("should not fail");
    },
    async retryFailedJob(_jobId, _workerId, _delaySeconds, lastError) {
      retried = true;
      retriedError = lastError ?? "";
      return { ...job, status: "pending" };
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    waitForHeartbeatReady: true,
    handlers: {
      "repository.ingest": async () => {
        handlerCalled = true;
      },
    },
    heartbeatThreadFactory: () => {
      queueMicrotask(() => {
        fakeThread.emit("message", { type: "unexpected_type" });
      });
      return fakeThread;
    },
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(handlerCalled, false);
  assert.equal(terminated, true);
  assert.equal(retried, true);
  assert.match(retriedError, /unknown readiness message type/);
  assert.equal(fakeThread.listenerCount("message"), 0);
  assert.equal(fakeThread.listenerCount("error"), 0);
  assert.equal(fakeThread.listenerCount("exit"), 0);
});

test("JobWorker aborts heartbeat startup on parent cancellation and cleans up worker", async () => {
  const job = runningJob();
  let handlerCalled = false;
  let retried = false;
  const spawnedThreads: Worker[] = [];
  const abortController = new AbortController();

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      throw new Error("should not complete");
    },
    async failJob() {
      throw new Error("should not fail");
    },
    async retryFailedJob() {
      retried = true;
      return { ...job, status: "pending" };
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    waitForHeartbeatReady: true,
    heartbeatStartupTimeoutMs: 5_000,
    handlers: {
      "repository.ingest": async () => {
        handlerCalled = true;
      },
    },
    heartbeatThreadFactory: () => {
      const thread = new Worker("setInterval(() => {}, 1000);", { eval: true });
      spawnedThreads.push(thread);
      setTimeout(() => abortController.abort(), 30);
      return thread;
    },
    jobStore: store,
  });

  await worker.runOnce(abortController.signal);
  assert.equal(handlerCalled, false);
  assert.equal(retried, true);
  assert.equal(spawnedThreads.length, 1);
  assert.equal(spawnedThreads[0]?.listenerCount("message"), 0);
  assert.equal(spawnedThreads[0]?.listenerCount("error"), 0);
  assert.equal(spawnedThreads[0]?.listenerCount("exit"), 0);
});

test("JobWorker aborts execution on lease loss immediately after startup", async () => {
  const { EventEmitter } = await import("node:events");
  const job = runningJob();
  let handlerCalled = false;
  let completed = false;
  let failed = false;
  let retried = false;

  const fakeThread = new EventEmitter() as unknown as Worker & {
    unref: () => void;
    postMessage: (msg: unknown) => void;
    terminate: () => Promise<number>;
  };
  fakeThread.unref = () => {};
  fakeThread.postMessage = (msg: unknown) => {
    if (msg === "stop") {
      queueMicrotask(() => fakeThread.emit("exit", 0));
    }
  };
  fakeThread.terminate = async () => 0;

  const store: WorkerJobStore = {
    async claimNextJob() {
      return job;
    },
    async completeJob() {
      completed = true;
      return { ...job, status: "completed", completedAt: new Date() };
    },
    async failJob() {
      failed = true;
      return failedJob(job);
    },
    async retryFailedJob() {
      retried = true;
      return { ...job, status: "pending" };
    },
  };

  const worker = new JobWorker({
    workerId: "w1",
    waitForHeartbeatReady: true,
    handlers: {
      "repository.ingest": async () => {
        handlerCalled = true;
      },
    },
    heartbeatThreadFactory: () => {
      queueMicrotask(() => {
        fakeThread.emit("message", { type: "ready" });
        fakeThread.emit("message", {
          type: "lease_lost",
          message: "lease lost right after ready",
        });
      });
      return fakeThread;
    },
    jobStore: store,
  });

  await worker.runOnce();
  assert.equal(handlerCalled, false, "handler must not run if lease is already lost");
  assert.equal(completed, false);
  assert.equal(failed, false);
  assert.equal(retried, false);
  assert.equal(fakeThread.listenerCount("message"), 0);
  assert.equal(fakeThread.listenerCount("error"), 0);
  assert.equal(fakeThread.listenerCount("exit"), 0);
});

test("lease heartbeat controller start() fails closed on connection/auth error or invalid ownership without scheduling timer", async () => {
  for (const scenario of [
    {
      name: "connection error",
      renew: async () => {
        throw new Error("ECONNREFUSED");
      },
      expectedMessageType: "renewal_error" as const,
    },
    {
      name: "lease lost",
      renew: async () => {
        throw new JobLeaseLostError("expired");
      },
      expectedMessageType: "lease_lost" as const,
    },
    {
      name: "null leaseExpiresAt",
      renew: async () => ({ leaseExpiresAt: null, lockedBy: "w1", status: "running" }),
      expectedMessageType: "lease_lost" as const,
    },
    {
      name: "mismatched lockedBy",
      renew: async () => ({
        leaseExpiresAt: new Date(Date.now() + 60_000),
        lockedBy: "other-worker",
        status: "running",
      }),
      expectedMessageType: "lease_lost" as const,
    },
  ]) {
    const messages: LeaseHeartbeatMessage[] = [];
    let poolClosed = 0;
    let portClosed = 0;
    let intervalScheduled = false;

    const controller = createLeaseHeartbeatController(
      {
        jobId: "55555555-5555-4555-8555-555555555555",
        workerId: "w1",
        leaseSeconds: 60,
        intervalMs: 100,
      },
      {
        renewJobLease: scenario.renew,
        closePool: async () => {
          poolClosed += 1;
        },
        postMessage: (msg) => {
          messages.push(msg);
        },
        closePort: () => {
          portClosed += 1;
        },
        setIntervalFn: ((() => {
          intervalScheduled = true;
          return 1 as unknown as ReturnType<typeof setInterval>;
        }) as unknown) as typeof setInterval,
      },
    );

    const started = await controller.start();
    assert.equal(started, false, `${scenario.name}: start() must return false`);
    assert.equal(controller.isStopped(), true, `${scenario.name}: must be stopped`);
    assert.equal(intervalScheduled, false, `${scenario.name}: must not schedule timer`);
    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.type, scenario.expectedMessageType);
    assert.equal(poolClosed, 1);
    assert.equal(portClosed, 1);
  }
});

test("lease heartbeat controller start() prevents overlapping recurring renewal and cleans up on concurrent shutdown", async () => {
  const events: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let resolveInitial!: () => void;

  const controller = createLeaseHeartbeatController(
    {
      jobId: "55555555-5555-4555-8555-555555555555",
      workerId: "w1",
      leaseSeconds: 60,
      intervalMs: 10,
    },
    {
      renewJobLease: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        events.push("renew_start");
        if (events.length === 1) {
          await new Promise<void>((resolve) => {
            resolveInitial = resolve;
          });
        }
        events.push("renew_end");
        inFlight -= 1;
        return {
          leaseExpiresAt: new Date(Date.now() + 60_000),
          lockedBy: "w1",
          status: "running",
        };
      },
      closePool: async () => {
        events.push("close_pool");
      },
      postMessage: (msg) => {
        events.push(`msg:${msg.type}`);
      },
      closePort: () => {
        events.push("close_port");
      },
    },
  );

  const startPromise = controller.start();
  await new Promise((r) => setTimeout(r, 10));
  // Concurrent tick() while initial renewal is in flight must be skipped
  await controller.tick();
  assert.equal(maxInFlight, 1);

  resolveInitial();
  const started = await startPromise;
  assert.equal(started, true);
  await new Promise((r) => setTimeout(r, 35));
  await controller.shutdown();
  assert.equal(maxInFlight, 1);
  assert.ok(events.includes("close_pool"));
  assert.ok(events.includes("close_port"));
});
