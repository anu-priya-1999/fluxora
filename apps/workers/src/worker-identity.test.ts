import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Worker } from "node:worker_threads";
import { afterEach, describe, it } from "vitest";

import { closePool, configurePool } from "@fluxora/db";
import type { Job } from "@fluxora/shared-types";

import type { LeaseHeartbeatWorkerData } from "./lease-heartbeat-worker.ts";
import { JobWorker } from "./worker.ts";

class MockHeartbeatThread extends EventEmitter {
  public postMessage(): void {
    this.emit("exit", 0);
  }
  public unref(): void {}
  public async terminate(): Promise<number> {
    return 0;
  }
}

function makeJob(): Job {
  const now = new Date();
  return {
    id: "11111111-1111-4111-8111-111111111111",
    organizationId: "22222222-2222-4222-8222-222222222222",
    type: "test.identity",
    payload: {},
    status: "running",
    idempotencyKey: "identity-test-1",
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
  };
}

describe("Worker and heartbeat runtime identity separation", () => {
  const originalEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    WORKER_DATABASE_URL: process.env.WORKER_DATABASE_URL,
    MIGRATOR_DATABASE_URL: process.env.MIGRATOR_DATABASE_URL,
    FLUXORA_DATABASE_ROLE: process.env.FLUXORA_DATABASE_ROLE,
    NODE_ENV: process.env.NODE_ENV,
  };

  afterEach(async () => {
    await closePool();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it("passes WORKER_DATABASE_URL (and not DATABASE_URL) to the heartbeat thread", async () => {
    const apiUrl = "postgresql://fluxora_app:api_pw@localhost:5432/fluxora_dev";
    const workerUrl =
      "postgresql://fluxora_worker:worker_pw@localhost:5432/fluxora_dev";
    const migratorUrl =
      "postgresql://postgres:migrator_pw@localhost:5432/fluxora_dev";

    process.env.DATABASE_URL = apiUrl;
    process.env.WORKER_DATABASE_URL = workerUrl;
    process.env.MIGRATOR_DATABASE_URL = migratorUrl;
    delete process.env.FLUXORA_DATABASE_ROLE;

    configurePool(workerUrl);

    let capturedWorkerData: LeaseHeartbeatWorkerData | undefined;
    const job = makeJob();

    const worker = new JobWorker({
      workerId: "worker-identity-test",
      heartbeatThreadFactory: (data) => {
        capturedWorkerData = data;
        return new MockHeartbeatThread() as unknown as Worker;
      },
      jobStore: {
        claimNextJob: async () => job,
        completeJob: async () => job,
        failJob: async () => job,
        retryFailedJob: async () => job,
      },
      handlers: {
        "test.identity": async () => {},
      },
    });

    const processed = await worker.runOnce();
    assert.equal(processed, true);
    assert.equal(capturedWorkerData?.databaseUrl, workerUrl);
    assert.notEqual(capturedWorkerData?.databaseUrl, apiUrl);
    assert.notEqual(capturedWorkerData?.databaseUrl, migratorUrl);
    assert.equal(capturedWorkerData?.databaseRole, undefined);
  });

  it("refuses to pass MIGRATOR_DATABASE_URL to JobWorker or its heartbeat thread", () => {
    const migratorUrl =
      "postgresql://postgres:migrator_pw@localhost:5432/fluxora_dev";
    process.env.MIGRATOR_DATABASE_URL = migratorUrl;

    assert.throws(
      () =>
        new JobWorker({
          workerId: "worker-migrator-reject-test",
          databaseUrl: migratorUrl,
          heartbeatThreadFactory: () =>
            new MockHeartbeatThread() as unknown as Worker,
          jobStore: {
            claimNextJob: async () => makeJob(),
            completeJob: async () => makeJob(),
            failJob: async () => makeJob(),
            retryFailedJob: async () => makeJob(),
          },
          handlers: {
            "test.identity": async () => {},
          },
        }),
      /Refusing to pass MIGRATOR_DATABASE_URL/,
    );
  });

  it("preserves benchmark/test role-switching when FLUXORA_DATABASE_ROLE is set in non-production", async () => {
    const benchUrl = "postgresql://postgres:bench_pw@localhost:5432/fluxora_bench_test";
    process.env.DATABASE_URL = benchUrl;
    delete process.env.WORKER_DATABASE_URL;
    process.env.FLUXORA_DATABASE_ROLE = "fluxora_worker";
    process.env.NODE_ENV = "test";

    let capturedWorkerData: LeaseHeartbeatWorkerData | undefined;
    const job = makeJob();

    const worker = new JobWorker({
      workerId: "worker-role-switch-test",
      heartbeatThreadFactory: (data) => {
        capturedWorkerData = data;
        return new MockHeartbeatThread() as unknown as Worker;
      },
      jobStore: {
        claimNextJob: async () => job,
        completeJob: async () => job,
        failJob: async () => job,
        retryFailedJob: async () => job,
      },
      handlers: {
        "test.identity": async () => {},
      },
    });

    const processed = await worker.runOnce();
    assert.equal(processed, true);
    assert.equal(capturedWorkerData?.databaseUrl, benchUrl);
    assert.equal(capturedWorkerData?.databaseRole, "fluxora_worker");
  });

  it("fails clearly on production worker startup (run.ts) when WORKER_DATABASE_URL is absent", () => {
    const runScriptPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "run.ts",
    );

    const result = spawnSync(
      process.execPath,
      ["--experimental-strip-types", runScriptPath],
      {
        env: {
          ...process.env,
          NODE_ENV: "production",
          DATABASE_URL:
            "postgresql://fluxora_app:api_pw@localhost:5432/fluxora_dev",
          WORKER_DATABASE_URL: "",
        },
        encoding: "utf8",
      },
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /WORKER_DATABASE_URL is not set/);
  });
});
