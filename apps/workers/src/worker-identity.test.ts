import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Worker } from "node:worker_threads";
import { afterEach, describe, it } from "vitest";

import {
  closePool,
  configurePool,
  getWorkerPoolDatabaseUrl,
  localDatabaseRole,
  verifyWorkerDatabaseIdentity,
} from "@fluxora/db";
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
    WORKER_ANALYSIS_DATABASE_URL: process.env.WORKER_ANALYSIS_DATABASE_URL,
    MIGRATOR_DATABASE_URL: process.env.MIGRATOR_DATABASE_URL,
    FLUXORA_DATABASE_ROLE: process.env.FLUXORA_DATABASE_ROLE,
    FLUXORA_WORKER_POOL: process.env.FLUXORA_WORKER_POOL,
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

  it("fails clearly on development and production worker startup (run.ts) when FLUXORA_WORKER_POOL or pool DB URL is absent", () => {
    const runScriptPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "run.ts",
    );

    for (const nodeEnv of ["development", "production"] as const) {
      const missingPool = spawnSync(
        process.execPath,
        ["--experimental-strip-types", runScriptPath],
        {
          env: {
            ...process.env,
            NODE_ENV: nodeEnv,
            DATABASE_URL:
              "postgresql://fluxora_app:api_pw@localhost:5432/fluxora_dev",
            WORKER_DATABASE_URL:
              "postgresql://fluxora_worker:shared_pw@localhost:5432/fluxora_dev",
            FLUXORA_WORKER_POOL: "",
          },
          encoding: "utf8",
        },
      );

      assert.notEqual(missingPool.status, 0);
      assert.match(missingPool.stderr, /FLUXORA_WORKER_POOL must be set/);

      const missingPoolUrl = spawnSync(
        process.execPath,
        ["--experimental-strip-types", runScriptPath],
        {
          env: {
            ...process.env,
            NODE_ENV: nodeEnv,
            DATABASE_URL:
              "postgresql://fluxora_app:api_pw@localhost:5432/fluxora_dev",
            WORKER_DATABASE_URL:
              "postgresql://fluxora_worker:shared_pw@localhost:5432/fluxora_dev",
            FLUXORA_WORKER_POOL: "analysis",
            WORKER_ANALYSIS_DATABASE_URL: "",
          },
          encoding: "utf8",
        },
      );

      assert.notEqual(missingPoolUrl.status, 0);
      assert.match(missingPoolUrl.stderr, /WORKER_ANALYSIS_DATABASE_URL is not set/);
    }
  });

  it("resolves the dedicated pool URL and blocks FLUXORA_DATABASE_ROLE when FLUXORA_WORKER_POOL is set", () => {
    const analysisUrl =
      "postgresql://fluxora_worker_analysis:analysis_pw@localhost:5432/fluxora_dev";
    process.env.WORKER_ANALYSIS_DATABASE_URL = analysisUrl;
    process.env.FLUXORA_WORKER_POOL = "analysis";
    process.env.FLUXORA_DATABASE_ROLE = "fluxora_worker";
    process.env.NODE_ENV = "development";

    assert.equal(getWorkerPoolDatabaseUrl("analysis"), analysisUrl);
    assert.throws(
      () => localDatabaseRole(),
      /cannot override worker pool "analysis" identity/,
    );
  });

  it("verifies exact pool identity and rejects mismatched session/effective user, cross-pool membership, and legacy role", async () => {
    const makeMockQueryable = (row: Record<string, unknown>) => ({
      query: async () => ({ rows: [row] }) as never,
    });

    // 1. Successful exact pool identity verification
    const verified = await verifyWorkerDatabaseIdentity(
      makeMockQueryable({
        session_user: "fluxora_worker_analysis",
        current_user: "fluxora_worker_analysis",
        can_login: true,
        has_inherit: false,
        has_queue_membership: false,
        has_legacy_worker_membership: false,
        other_pool_memberships: [],
        is_superuser: false,
        bypasses_rls: false,
      }),
      "analysis",
    );
    assert.deepEqual(verified, {
      sessionUser: "fluxora_worker_analysis",
      currentUser: "fluxora_worker_analysis",
      expectedRole: "fluxora_worker_analysis",
    });

    // 2. Incorrect authenticated database identity
    await assert.rejects(
      () =>
        verifyWorkerDatabaseIdentity(
          makeMockQueryable({
            session_user: "fluxora_worker_ingest",
            current_user: "fluxora_worker_ingest",
            can_login: true,
            has_inherit: false,
            has_queue_membership: false,
            has_legacy_worker_membership: false,
            other_pool_memberships: [],
            is_superuser: false,
            bypasses_rls: false,
          }),
          "analysis",
        ),
      /authenticated as "fluxora_worker_ingest" instead of expected "fluxora_worker_analysis"/,
    );

    // 3. Session/effective-user mismatch (SET ROLE)
    await assert.rejects(
      () =>
        verifyWorkerDatabaseIdentity(
          makeMockQueryable({
            session_user: "fluxora_worker_analysis",
            current_user: "fluxora_worker_ingest",
            can_login: true,
            has_inherit: false,
            has_queue_membership: false,
            has_legacy_worker_membership: false,
            other_pool_memberships: [],
            is_superuser: false,
            bypasses_rls: false,
          }),
          "analysis",
        ),
      /effective role "fluxora_worker_ingest" does not match expected "fluxora_worker_analysis"/,
    );

    // 4. Cross-pool membership rejection
    await assert.rejects(
      () =>
        verifyWorkerDatabaseIdentity(
          makeMockQueryable({
            session_user: "fluxora_worker_analysis",
            current_user: "fluxora_worker_analysis",
            can_login: true,
            has_inherit: false,
            has_queue_membership: false,
            has_legacy_worker_membership: false,
            other_pool_memberships: ["fluxora_worker_ingest"],
            is_superuser: false,
            bypasses_rls: false,
          }),
          "analysis",
        ),
      /forbidden cross-pool membership in: fluxora_worker_ingest/,
    );

    // 5. Legacy shared-role rejection (direct or via membership)
    await assert.rejects(
      () =>
        verifyWorkerDatabaseIdentity(
          makeMockQueryable({
            session_user: "fluxora_worker",
            current_user: "fluxora_worker",
            can_login: false,
            has_inherit: false,
            has_queue_membership: false,
            has_legacy_worker_membership: false,
            other_pool_memberships: [],
            is_superuser: false,
            bypasses_rls: false,
          }),
          "analysis",
        ),
      /cannot use shared legacy role "fluxora_worker"/,
    );
  });
});
