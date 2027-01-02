import assert from "node:assert/strict";
import { afterEach, describe, expect, it, vi } from "vitest";

const {
  recordDbReplicaHealthStateSpy,
  recordJobQueueDepthSpy,
  recordJobQueueOldestPendingAgeSpy,
  recordJobQueueMonitorErrorSpy,
} = vi.hoisted(() => ({
  recordDbReplicaHealthStateSpy: vi.fn(),
  recordJobQueueDepthSpy: vi.fn(),
  recordJobQueueOldestPendingAgeSpy: vi.fn(),
  recordJobQueueMonitorErrorSpy: vi.fn(),
}));

vi.mock("@fluxora/observability/signals", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@fluxora/observability/signals")>();
  return {
    ...actual,
    recordDbReplicaHealthState: recordDbReplicaHealthStateSpy,
    recordJobQueueDepth: recordJobQueueDepthSpy,
    recordJobQueueOldestPendingAge: recordJobQueueOldestPendingAgeSpy,
    recordJobQueueMonitorError: recordJobQueueMonitorErrorSpy,
  };
});

import {
  closePool,
  startReadReplicaHealthMonitor,
  stopReadReplicaHealthMonitor,
} from "./pool.ts";
import { startJobQueueMonitor, stopJobQueueMonitor } from "./queue-monitor.ts";

describe("DB replica health & job queue monitors (Step 86)", () => {
  afterEach(async () => {
    await stopReadReplicaHealthMonitor();
    await stopJobQueueMonitor();
    await closePool();
    recordDbReplicaHealthStateSpy.mockClear();
    recordJobQueueDepthSpy.mockClear();
    recordJobQueueOldestPendingAgeSpy.mockClear();
    recordJobQueueMonitorErrorSpy.mockClear();
  });

  it("prevents duplicate replica health schedulers and cleans up on stop", async () => {
    const checkFn = vi.fn(async () => ({
      configured: true,
      available: true,
      latencyMs: 5,
      inRecovery: true,
      lagMs: 12,
    }));

    const first = startReadReplicaHealthMonitor({
      intervalMs: 60_000,
      checkFn,
    });
    const second = startReadReplicaHealthMonitor({
      intervalMs: 60_000,
      checkFn,
    });

    assert.equal(first, second);
    assert.equal(first.isRunning(), true);

    await first.stop();
    assert.equal(first.isRunning(), false);
    assert.equal(checkFn.mock.calls.length, 1);
  });

  it("records bounded replica probe timeout without crashing", async () => {
    const onError = vi.fn();
    const monitor = startReadReplicaHealthMonitor({
      intervalMs: 60_000,
      timeoutMs: 20,
      checkFn: () => new Promise(() => {}),
      onError,
    });

    await new Promise((resolve) => setTimeout(resolve, 60));
    await monitor.stop();

    assert.equal(onError.mock.calls.length, 1);
    expect(recordDbReplicaHealthStateSpy).toHaveBeenCalledWith({
      configured: true,
      available: false,
      latencyMs: 20,
    });
  });

  it("polls job queue metrics without tenant IDs and prevents duplicate schedulers", async () => {
    const queryFn = vi.fn(async () => [
      {
        jobType: "repository.ingest",
        status: "pending",
        jobCount: 12,
        oldestPendingAgeSeconds: 45.5,
      },
      {
        jobType: "repository.ingest",
        status: "running",
        jobCount: 2,
        oldestPendingAgeSeconds: 0,
      },
    ]);

    const first = startJobQueueMonitor({
      intervalMs: 60_000,
      queryFn,
    });
    const second = startJobQueueMonitor({
      intervalMs: 60_000,
      queryFn,
    });

    assert.equal(first, second);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await first.stop();

    expect(recordJobQueueDepthSpy).toHaveBeenCalledWith(12, {
      jobType: "repository.ingest",
      status: "pending",
    });
    expect(recordJobQueueDepthSpy).toHaveBeenCalledWith(2, {
      jobType: "repository.ingest",
      status: "running",
    });
    expect(recordJobQueueOldestPendingAgeSpy).toHaveBeenCalledTimes(1);
    expect(recordJobQueueOldestPendingAgeSpy).toHaveBeenCalledWith(45.5, {
      jobType: "repository.ingest",
    });
  });

  it("records queue monitor error safely when DB query fails", async () => {
    const onError = vi.fn();
    const monitor = startJobQueueMonitor({
      intervalMs: 60_000,
      queryFn: async () => {
        const err = new Error("connection refused");
        err.name = "ConnectionRefusedError";
        throw err;
      },
      onError,
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    await monitor.stop();

    assert.equal(onError.mock.calls.length, 1);
    expect(recordJobQueueMonitorErrorSpy).toHaveBeenCalledWith(
      "ConnectionRefusedError",
    );
  });
});
