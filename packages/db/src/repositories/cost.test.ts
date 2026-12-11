import assert from "node:assert/strict";
import { describe, test } from "vitest";

import {
  aggregateOrganizationCostSummary,
  loadCostRatesConfig,
} from "./cost.ts";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const SUBJ_1 = "22222222-2222-4222-8222-222222222222";
const SUBJ_2 = "33333333-3333-4333-8333-333333333333";
const RUN_1 = "44444444-4444-4444-8444-444444444444";
const SNAP_1 = "55555555-5555-4555-8555-555555555555";

describe("Cost Accounting Aggregation (Step 76)", () => {
  test("loadCostRatesConfig returns null for unconfigured rates and rejects negative/non-numeric rates", () => {
    const empty = loadCostRatesConfig({});
    assert.equal(empty.computeUsdPerSecond, null);
    assert.equal(empty.storageUsdPerGiBMonth, null);

    const perHour = loadCostRatesConfig({
      FLUXORA_COST_COMPUTE_USD_PER_HOUR: "0.36",
      FLUXORA_COST_STORAGE_USD_PER_GIB_MONTH: "0.023",
    });
    assert.ok(Math.abs((perHour.computeUsdPerSecond ?? 0) - 0.0001) < 1e-9);
    assert.equal(perHour.storageUsdPerGiBMonth, 0.023);

    assert.throws(
      () => loadCostRatesConfig({ FLUXORA_COST_COMPUTE_USD_PER_SECOND: "-1" }),
      /non-negative/,
    );
    assert.throws(
      () => loadCostRatesConfig({ FLUXORA_COST_STORAGE_USD_PER_GIB_MONTH: "abc" }),
      /non-negative/,
    );
  });

  test("aggregates LLM spend, tokens, model/task breakdowns, and deduplicates repeated usage events", () => {
    const from = new Date("2026-12-01T00:00:00.000Z");
    const to = new Date("2026-12-03T00:00:00.000Z");

    const summary = aggregateOrganizationCostSummary({
      organizationId: ORG_A,
      from,
      to,
      rates: {
        computeUsdPerSecond: 0.001,
        storageUsdPerGiBMonth: 0.025,
      },
      aiAnalyses: [
        {
          subjectType: "impact_analysis",
          subjectId: SUBJ_1,
          status: "completed",
          modelUsed: "claude-sonnet-5-5",
          tokenCount: 1500,
          costUsd: 0.007,
          metadata: { inputTokens: 1000, outputTokens: 500 },
          createdAt: new Date("2026-12-01T10:00:00.000Z"),
        },
        // Duplicate entry for same (subjectType, subjectId) must not double-count
        {
          subjectType: "impact_analysis",
          subjectId: SUBJ_1,
          status: "completed",
          modelUsed: "claude-sonnet-5-5",
          tokenCount: 1500,
          costUsd: 0.007,
          metadata: { inputTokens: 1000, outputTokens: 500 },
          createdAt: new Date("2026-12-01T10:00:00.000Z"),
        },
        {
          subjectType: "chat_query",
          subjectId: SUBJ_2,
          status: "completed",
          modelUsed: "claude-haiku-5-5",
          tokenCount: 2000,
          costUsd: 0.0006,
          metadata: { inputTokens: 1000, outputTokens: 1000 },
          createdAt: new Date("2026-12-02T12:00:00.000Z"),
        },
      ],
      analysisRuns: [
        {
          id: RUN_1,
          status: "completed",
          startedAt: new Date("2026-12-01T10:00:00.000Z"),
          completedAt: new Date("2026-12-01T10:00:30.000Z"),
          createdAt: new Date("2026-12-01T10:00:00.000Z"),
        },
        // Duplicate run id must not double-count
        {
          id: RUN_1,
          status: "completed",
          startedAt: new Date("2026-12-01T10:00:00.000Z"),
          completedAt: new Date("2026-12-01T10:00:30.000Z"),
          createdAt: new Date("2026-12-01T10:00:00.000Z"),
        },
      ],
      periodSnapshots: [
        {
          id: SNAP_1,
          sizeBytes: 1024 * 1024 * 1024, // 1 GiB
          createdAt: new Date("2026-12-01T09:59:00.000Z"),
        },
      ],
      totalSnapshotCount: 1,
      totalStoredBytes: 1024 * 1024 * 1024,
    });

    assert.equal(summary.llm.request_count, 2);
    assert.equal(summary.llm.total_tokens, 3500);
    assert.equal(summary.llm.input_tokens, 2000);
    assert.equal(summary.llm.output_tokens, 1500);
    assert.equal(summary.llm.total_cost_usd, 0.0076);
    assert.equal(summary.llm.cost_status, "measured");
    assert.equal(summary.llm.by_model.length, 2);
    assert.equal(summary.llm.by_task.length, 2);

    assert.equal(summary.compute.analysis_run_count, 1);
    assert.equal(summary.compute.total_duration_seconds, 30);
    assert.equal(summary.compute.estimated_cost_usd, 0.03);
    assert.equal(summary.compute.cost_status, "estimated");

    assert.equal(summary.storage.total_stored_bytes, 1024 * 1024 * 1024);
    assert.equal(summary.storage.estimated_monthly_cost_usd, 0.025);
    assert.equal(summary.storage.cost_status, "estimated");

    assert.equal(summary.daily.length, 2);
    assert.equal(summary.daily[0]?.date, "2026-12-01");
    assert.equal(summary.daily[0]?.llm_cost_usd, 0.007);
    assert.equal(summary.daily[0]?.compute_seconds, 30);
    assert.equal(summary.daily[1]?.date, "2026-12-02");
    assert.equal(summary.daily[1]?.llm_cost_usd, 0.0006);
  });

  test("never treats unknown LLM pricing or unconfigured infra rates as zero spend", () => {
    const summary = aggregateOrganizationCostSummary({
      organizationId: ORG_A,
      from: new Date("2026-12-01T00:00:00.000Z"),
      to: new Date("2026-12-02T00:00:00.000Z"),
      rates: {
        computeUsdPerSecond: null,
        storageUsdPerGiBMonth: null,
      },
      aiAnalyses: [
        {
          subjectType: "chat_query",
          subjectId: SUBJ_1,
          status: "completed",
          modelUsed: "custom-unpriced-model",
          tokenCount: 500,
          costUsd: 0,
          metadata: { costUnavailable: true, inputTokens: 300, outputTokens: 200 },
          createdAt: new Date("2026-12-01T12:00:00.000Z"),
        },
      ],
      analysisRuns: [
        {
          id: RUN_1,
          status: "completed",
          startedAt: new Date("2026-12-01T12:00:00.000Z"),
          completedAt: new Date("2026-12-01T12:00:15.000Z"),
          createdAt: new Date("2026-12-01T12:00:00.000Z"),
        },
      ],
      periodSnapshots: [
        {
          id: SNAP_1,
          sizeBytes: 500_000,
          createdAt: new Date("2026-12-01T11:59:00.000Z"),
        },
      ],
      totalSnapshotCount: 1,
      totalStoredBytes: 500_000,
    });

    assert.equal(summary.llm.cost_status, "unavailable");
    assert.equal(summary.llm.total_cost_usd, null);
    assert.equal(summary.llm.unpriced_request_count, 1);
    assert.equal(summary.llm.by_model[0]?.cost_usd, null);
    assert.equal(summary.llm.by_model[0]?.cost_status, "unavailable");

    assert.equal(summary.compute.cost_status, "unavailable");
    assert.equal(summary.compute.estimated_cost_usd, null);
    assert.equal(summary.storage.cost_status, "unavailable");
    assert.equal(summary.storage.estimated_monthly_cost_usd, null);
    assert.equal(summary.totals.has_unavailable_costs, true);
    assert.equal(summary.totals.combined_known_cost_usd, null);
  });

  test("handles empty periods cleanly", () => {
    const summary = aggregateOrganizationCostSummary({
      organizationId: ORG_A,
      from: new Date("2026-12-01T00:00:00.000Z"),
      to: new Date("2026-12-04T00:00:00.000Z"),
      rates: {
        computeUsdPerSecond: null,
        storageUsdPerGiBMonth: null,
      },
      aiAnalyses: [],
      analysisRuns: [],
      periodSnapshots: [],
      totalSnapshotCount: 0,
      totalStoredBytes: 0,
    });

    assert.equal(summary.llm.cost_status, "empty");
    assert.equal(summary.llm.total_cost_usd, 0);
    assert.equal(summary.compute.cost_status, "empty");
    assert.equal(summary.storage.cost_status, "empty");
    assert.equal(summary.daily.length, 3);
    assert.equal(summary.totals.has_unavailable_costs, false);
  });
});
