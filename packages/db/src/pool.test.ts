import assert from "node:assert/strict";
import type pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

const { emitDbRoutingLogSpy, recordDbRoutingErrorSpy } = vi.hoisted(() => ({
  emitDbRoutingLogSpy: vi.fn(),
  recordDbRoutingErrorSpy: vi.fn(),
}));

vi.mock("@fluxora/observability/signals", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@fluxora/observability/signals")>();
  return {
    ...actual,
    emitDbRoutingLog: emitDbRoutingLogSpy,
    recordDbRoutingError: recordDbRoutingErrorSpy,
  };
});

import {
  assertPrimaryPool,
  checkReadReplicaHealth,
  closePool,
  configurePool,
  configureReadReplicaPool,
  createPool,
  createReadReplicaPool,
  ReplicaWriteForbiddenError,
} from "./pool.ts";
import { EvidenceWriter } from "./repositories/evidence-writer.ts";

describe("PostgreSQL pool error listeners & primary-pool write protection", () => {
  afterEach(async () => {
    emitDbRoutingLogSpy.mockClear();
    recordDbRoutingErrorSpy.mockClear();
    await closePool();
  });

  it("attaches an error listener immediately to both primary and replica pools", async () => {
    const primary = createPool("postgresql://user:secret@localhost:5432/fluxora_test");
    const replica = createReadReplicaPool("postgresql://replica_user:replica_secret@localhost:5432/fluxora_test");

    try {
      assert.ok(primary.listenerCount("error") >= 1, "primary pool must attach error listener");
      assert.ok(replica.listenerCount("error") >= 1, "replica pool must attach error listener");
    } finally {
      await Promise.all([primary.end(), replica.end()]);
    }
  });

  it("handles idle-pool errors safely without crashing and without logging sensitive fields", async () => {
    const primary = createPool("postgresql://app_user:super_secret_pw@localhost:5432/fluxora_test");
    const replica = createReadReplicaPool("postgresql://rep_user:rep_secret_pw@localhost:5432/fluxora_test");

    try {
      const sensitivePrimaryError = Object.assign(
        new Error(
          "terminating connection due to administrator command postgresql://app_user:super_secret_pw@localhost:5432/fluxora_test tenant=11111111-1111-4111-8111-111111111111 SELECT * FROM graph_nodes WHERE id = $1",
        ),
        { name: "DatabaseError", code: "57P01" },
      );

      const sensitiveReplicaError = Object.assign(
        new Error(
          "read ECONNRESET postgresql://rep_user:rep_secret_pw@localhost:5432/fluxora_test",
        ),
        { name: "Error", code: "ECONNRESET" },
      );

      // Must not throw unhandled EventEmitter error
      primary.emit("error", sensitivePrimaryError);
      replica.emit("error", sensitiveReplicaError);

      expect(recordDbRoutingErrorSpy).toHaveBeenCalledTimes(2);
      expect(recordDbRoutingErrorSpy).toHaveBeenNthCalledWith(1, {
        target: "primary",
        reason: "57P01",
      });
      expect(recordDbRoutingErrorSpy).toHaveBeenNthCalledWith(2, {
        target: "replica",
        reason: "ECONNRESET",
      });

      expect(emitDbRoutingLogSpy).toHaveBeenCalledTimes(2);
      expect(emitDbRoutingLogSpy).toHaveBeenNthCalledWith(
        1,
        "PostgreSQL idle pool client error",
        "error",
        {
          pool_role: "primary",
          error_name: "DatabaseError",
          error_code: "57P01",
        },
      );
      expect(emitDbRoutingLogSpy).toHaveBeenNthCalledWith(
        2,
        "PostgreSQL idle pool client error",
        "error",
        {
          pool_role: "replica",
          error_name: "Error",
          error_code: "ECONNRESET",
        },
      );

      const serializedCalls = JSON.stringify(emitDbRoutingLogSpy.mock.calls);
      assert.ok(!serializedCalls.includes("super_secret_pw"));
      assert.ok(!serializedCalls.includes("rep_secret_pw"));
      assert.ok(!serializedCalls.includes("app_user"));
      assert.ok(!serializedCalls.includes("rep_user"));
      assert.ok(!serializedCalls.includes("postgresql://"));
      assert.ok(!serializedCalls.includes("SELECT * FROM"));
      assert.ok(!serializedCalls.includes("11111111-1111-4111-8111-111111111111"));
    } finally {
      await Promise.all([primary.end(), replica.end()]);
    }
  });

  it("does not swallow normal query failures on primary or replica pools", async () => {
    const primary = createPool("postgresql://user:pw@127.0.0.1:1/fluxora_unreachable");
    const replica = createReadReplicaPool("postgresql://user:pw@127.0.0.1:1/fluxora_unreachable");

    try {
      await assert.rejects(() => primary.query("SELECT 1"));
      await assert.rejects(() => replica.query("SELECT 1"));
    } finally {
      await Promise.all([primary.end(), replica.end()]);
    }
  });

  it("rejects both the configured singleton replica pool and independently created replica pools in assertPrimaryPool", async () => {
    const primary = configurePool("postgresql://user:pw@localhost:5432/fluxora_test");
    const configuredReplica = configureReadReplicaPool(
      "postgresql://replica:pw@localhost:5432/fluxora_test",
    );
    const independentReplica = createReadReplicaPool(
      "postgresql://replica:pw@localhost:5432/fluxora_test",
    );

    try {
      assert.doesNotThrow(() => assertPrimaryPool(primary, "testPrimaryWrite"));

      assert.throws(
        () => assertPrimaryPool(configuredReplica, "testConfiguredReplicaWrite"),
        (err: unknown) => err instanceof ReplicaWriteForbiddenError,
      );

      assert.throws(
        () => assertPrimaryPool(independentReplica, "testIndependentReplicaWrite"),
        (err: unknown) => err instanceof ReplicaWriteForbiddenError,
      );
    } finally {
      await independentReplica.end();
    }
  });

  it("blocks EvidenceWriter.writeEvidence and EvidenceWriter.writeEvidenceBatch on any replica-designated pool", async () => {
    const configuredReplica = configureReadReplicaPool(
      "postgresql://replica:pw@localhost:5432/fluxora_test",
    );
    const independentReplica = createReadReplicaPool(
      "postgresql://replica:pw@localhost:5432/fluxora_test",
    );

    const orgId = "11111111-1111-4111-8111-111111111111";
    const runId = "22222222-2222-4222-8222-222222222222";
    const nodeId = "33333333-3333-4333-8333-333333333333";
    const evidenceInput = EvidenceWriter.createEvidenceInput({
      organizationId: orgId,
      analysisRunId: runId,
      subjectType: "graph_node",
      subjectId: nodeId,
      filePath: "src/index.ts",
      relationshipDescription: "Test node",
    });

    try {
      await assert.rejects(
        () => EvidenceWriter.writeEvidence(configuredReplica, evidenceInput),
        (err: unknown) => err instanceof ReplicaWriteForbiddenError,
      );

      await assert.rejects(
        () => EvidenceWriter.writeEvidence(independentReplica, evidenceInput),
        (err: unknown) => err instanceof ReplicaWriteForbiddenError,
      );

      await assert.rejects(
        () => EvidenceWriter.writeEvidenceBatch(configuredReplica, orgId, [evidenceInput]),
        (err: unknown) => err instanceof ReplicaWriteForbiddenError,
      );

      await assert.rejects(
        () => EvidenceWriter.writeEvidenceBatch(independentReplica, orgId, []),
        (err: unknown) => err instanceof ReplicaWriteForbiddenError,
      );
    } finally {
      await independentReplica.end();
    }
  });
});

describe("checkReadReplicaHealth (Step 85)", () => {
  it("reports inRecovery and rounded lagMs when replica is in recovery", async () => {
    const mockPool = {
      query: async () => ({
        rows: [{ in_recovery: true, lag_ms: "42.6" }],
      }),
    } as unknown as pg.Pool;

    const status = await checkReadReplicaHealth(mockPool);
    expect(status.configured).toBe(true);
    expect(status.available).toBe(true);
    expect(status.inRecovery).toBe(true);
    expect(status.lagMs).toBe(43);
    expect(status.latencyMs).toBeGreaterThanOrEqual(0);
    expect(status.error).toBeUndefined();
  });

  it("reports lagMs as null when replica is not in recovery", async () => {
    const mockPool = {
      query: async () => ({
        rows: [{ in_recovery: false, lag_ms: null }],
      }),
    } as unknown as pg.Pool;

    const status = await checkReadReplicaHealth(mockPool);
    expect(status.configured).toBe(true);
    expect(status.available).toBe(true);
    expect(status.inRecovery).toBe(false);
    expect(status.lagMs).toBeNull();
  });

  it("fails safely without leaking connection strings or credentials", async () => {
    const mockPool = {
      query: async () => {
        throw new Error(
          "connect ECONNREFUSED postgres://fluxora_read_replica:topsecret@replica.internal:5432/fluxora",
        );
      },
    } as unknown as pg.Pool;

    const status = await checkReadReplicaHealth(mockPool);
    expect(status.configured).toBe(true);
    expect(status.available).toBe(false);
    expect(status.error).toBe("Error");
    expect(JSON.stringify(status)).not.toContain("topsecret");
    expect(JSON.stringify(status)).not.toContain("postgres://");
    expect(JSON.stringify(status)).not.toContain("replica.internal");
  });
});
