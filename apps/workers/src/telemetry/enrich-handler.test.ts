import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { TELEMETRY_ENRICH_JOB_TYPE, type Job } from "@fluxora/shared-types";

import { createTelemetryEnrichHandler } from "./enrich-handler.ts";

describe("Phase 10 Step 69: telemetry.enrich worker handler", () => {
  const baseJob: Job = {
    id: "11111111-1111-4111-8111-111111111111",
    organizationId: "22222222-2222-4222-8222-222222222222",
    type: TELEMETRY_ENRICH_JOB_TYPE,
    payload: {
      repositoryId: "33333333-3333-4333-8333-333333333333",
      analysisRunId: "44444444-4444-4444-8444-444444444444",
    },
    status: "running",
    idempotencyKey: "k1",
    attemptCount: 1,
    maxAttempts: 3,
    configuredMaxAttempts: 3,
    availableAt: new Date(),
    lockedAt: new Date(),
    lockedBy: "worker-1",
    leaseExpiresAt: new Date(),
    lastError: null,
    createdAt: new Date(),
    startedAt: new Date(),
    completedAt: null,
    failedAt: null,
  };

  it("invokes enrichRuntimeGraph with tenant organizationId and repository/run payload", async () => {
    let called = false;
    const handler = createTelemetryEnrichHandler({
      pool: {} as never,
      enrichRuntimeGraph: async (_pool, input) => {
        called = true;
        assert.equal(input.organizationId, baseJob.organizationId);
        assert.equal(input.repositoryId, "33333333-3333-4333-8333-333333333333");
        assert.equal(input.analysisRunId, "44444444-4444-4444-8444-444444444444");
        return {
          repositoryId: input.repositoryId,
          analysisRunId: input.analysisRunId!,
          policyVersion: "runtime-enrichment-v1",
          reconstructedSpanCount: 2,
          rejectedSpanCount: 0,
          oversizedTraceCount: 0,
          reconstructedCallCount: 1,
          corroboratedCount: 1,
          runtimeOnlyCount: 0,
          enrichments: [],
          evidenceCount: 1,
        };
      },
    });

    await handler(baseJob);
    assert.equal(called, true);
  });

  it("rejects malformed repositoryId payloads", async () => {
    const handler = createTelemetryEnrichHandler({
      pool: {} as never,
      enrichRuntimeGraph: async () => {
        throw new Error("should not be called");
      },
    });

    await assert.rejects(
      () =>
        handler({
          ...baseJob,
          payload: { repositoryId: "not-a-uuid" },
        }),
      /repositoryId/,
    );
  });
});
