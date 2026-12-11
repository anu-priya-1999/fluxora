import type {
  CostModelBreakdownItem,
  CostTaskBreakdownItem,
  DailyCostBreakdownItem,
  OrganizationCostSummaryResponse,
} from "@fluxora/shared-types";
import type pg from "pg";

import { localDatabaseRole, withTenantReadOnly } from "../tenant.ts";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BYTES_PER_GIB = 1024 * 1024 * 1024;
const MAX_PERIOD_DAYS = 366;

export const COST_DISCLAIMER =
  "Costs shown combine measured provider-token LLM spend with optional rate-configured infrastructure estimates. This is an operational visibility view, not a cloud provider invoice.";

export class CostQueryValidationError extends Error {
  readonly code = "invalid_request";

  constructor(message: string) {
    super(message);
    this.name = "CostQueryValidationError";
  }
}

export interface CostRatesConfig {
  readonly computeUsdPerSecond: number | null;
  readonly storageUsdPerGiBMonth: number | null;
}

function parseOptionalNonNegativeRate(
  env: NodeJS.ProcessEnv,
  key: string,
): number | null {
  const raw = env[key];
  if (raw === undefined || raw.trim().length === 0) {
    return null;
  }

  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${key} must be a non-negative finite number`);
  }

  return parsed;
}

/**
 * Loads optional infrastructure cost rates from environment configuration.
 * Unconfigured rates remain `null` so unknown pricing is never silently treated as zero.
 */
export function loadCostRatesConfig(
  env: NodeJS.ProcessEnv = process.env,
): CostRatesConfig {
  const perSecond = parseOptionalNonNegativeRate(
    env,
    "FLUXORA_COST_COMPUTE_USD_PER_SECOND",
  );
  const perHour = parseOptionalNonNegativeRate(
    env,
    "FLUXORA_COST_COMPUTE_USD_PER_HOUR",
  );
  const storagePerGiBMonth = parseOptionalNonNegativeRate(
    env,
    "FLUXORA_COST_STORAGE_USD_PER_GIB_MONTH",
  );

  const computeUsdPerSecond =
    perSecond !== null ? perSecond : perHour !== null ? perHour / 3600 : null;

  return {
    computeUsdPerSecond,
    storageUsdPerGiBMonth: storagePerGiBMonth,
  };
}

export function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export interface AIAnalysisCostRow {
  readonly subjectType: "impact_analysis" | "simulation" | "chat_query";
  readonly subjectId: string;
  readonly status: string;
  readonly modelUsed: string | null;
  readonly tokenCount: number;
  readonly costUsd: number;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
}

export interface AnalysisRunCostRow {
  readonly id: string;
  readonly status: string;
  readonly startedAt: Date | null;
  readonly completedAt: Date | null;
  readonly createdAt: Date;
}

export interface SnapshotCostRow {
  readonly id: string;
  readonly sizeBytes: number;
  readonly createdAt: Date;
}

export interface AggregateCostSummaryInput {
  readonly organizationId: string;
  readonly from: Date;
  readonly to: Date;
  readonly rates: CostRatesConfig;
  readonly aiAnalyses: readonly AIAnalysisCostRow[];
  readonly analysisRuns: readonly AnalysisRunCostRow[];
  readonly periodSnapshots: readonly SnapshotCostRow[];
  readonly totalSnapshotCount: number;
  readonly totalStoredBytes: number;
}

function toUtcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function buildUtcDateKeys(from: Date, to: Date): string[] {
  const keys: string[] = [];
  const cursor = new Date(
    Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()),
  );
  const end = new Date(
    Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate()),
  );

  // `to` is exclusive if it falls at exact UTC midnight; include end date if after midnight
  const lastInclusive =
    to.getTime() > end.getTime()
      ? end
      : new Date(end.getTime() - 86_400_000);

  while (cursor.getTime() <= lastInclusive.getTime()) {
    keys.push(toUtcDateKey(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
}

function extractTokenBreakdown(
  metadata: Record<string, unknown>,
): { inputTokens: number | null; outputTokens: number | null } {
  const topInput = metadata["inputTokens"];
  const topOutput = metadata["outputTokens"];
  if (
    typeof topInput === "number" &&
    Number.isFinite(topInput) &&
    typeof topOutput === "number" &&
    Number.isFinite(topOutput)
  ) {
    return { inputTokens: topInput, outputTokens: topOutput };
  }

  const breakdown = metadata["usageBreakdown"];
  if (typeof breakdown === "object" && breakdown !== null) {
    const record = breakdown as Record<string, unknown>;
    let inputSum = 0;
    let outputSum = 0;
    let found = false;

    for (const partKey of ["initial", "retry"]) {
      const part = record[partKey];
      if (typeof part === "object" && part !== null) {
        const p = part as Record<string, unknown>;
        if (
          typeof p["inputTokens"] === "number" &&
          typeof p["outputTokens"] === "number"
        ) {
          inputSum += p["inputTokens"];
          outputSum += p["outputTokens"];
          found = true;
        }
      }
    }

    if (found) {
      return { inputTokens: inputSum, outputTokens: outputSum };
    }
  }

  return { inputTokens: null, outputTokens: null };
}

function isRowCostUnavailable(row: AIAnalysisCostRow): boolean {
  if (row.metadata["costUnavailable"] === true) {
    return true;
  }
  if (row.costUsd === 0 && (row.tokenCount > 0 || row.metadata["provider"] === "mock")) {
    return true;
  }
  return false;
}

export function aggregateOrganizationCostSummary(
  input: AggregateCostSummaryInput,
): OrganizationCostSummaryResponse {
  const days = Math.max(
    1,
    Math.ceil((input.to.getTime() - input.from.getTime()) / 86_400_000),
  );

  // Deduplicate by (subjectType, subjectId) to prevent double-counting
  const dedupedAi = new Map<string, AIAnalysisCostRow>();
  for (const row of input.aiAnalyses) {
    const key = `${row.subjectType}:${row.subjectId}`;
    if (!dedupedAi.has(key)) {
      dedupedAi.set(key, row);
    }
  }

  const dedupedRuns = new Map<string, AnalysisRunCostRow>();
  for (const run of input.analysisRuns) {
    if (!dedupedRuns.has(run.id)) {
      dedupedRuns.set(run.id, run);
    }
  }

  const dedupedSnapshots = new Map<string, SnapshotCostRow>();
  for (const snap of input.periodSnapshots) {
    if (!dedupedSnapshots.has(snap.id)) {
      dedupedSnapshots.set(snap.id, snap);
    }
  }

  // Daily buckets
  const dateKeys = buildUtcDateKeys(input.from, input.to);
  const dailyMap = new Map<
    string,
    {
      llmCostUsd: number;
      llmPricedRequests: number;
      llmUnpricedRequests: number;
      llmTokens: number;
      llmRequests: number;
      computeSeconds: number;
      computeRuns: number;
      snapshotBytesAdded: number;
      snapshotsAdded: number;
    }
  >();

  for (const dk of dateKeys) {
    dailyMap.set(dk, {
      llmCostUsd: 0,
      llmPricedRequests: 0,
      llmUnpricedRequests: 0,
      llmTokens: 0,
      llmRequests: 0,
      computeSeconds: 0,
      computeRuns: 0,
      snapshotBytesAdded: 0,
      snapshotsAdded: 0,
    });
  }

  // LLM aggregations
  let llmPricedCount = 0;
  let llmUnpricedCount = 0;
  let llmTotalCost = 0;
  let llmTotalTokens = 0;
  let llmInputTokensSum = 0;
  let llmOutputTokensSum = 0;
  let llmHasTokenBreakdown = false;

  const modelMap = new Map<
    string,
    {
      requestCount: number;
      pricedCount: number;
      unpricedCount: number;
      totalTokens: number;
      inputTokens: number;
      outputTokens: number;
      hasTokenBreakdown: boolean;
      costUsd: number;
    }
  >();

  const taskMap = new Map<
    "impact_analysis" | "simulation" | "chat_query",
    {
      requestCount: number;
      pricedCount: number;
      unpricedCount: number;
      totalTokens: number;
      costUsd: number;
    }
  >();

  for (const row of dedupedAi.values()) {
    const modelName =
      row.modelUsed && row.modelUsed.trim().length > 0
        ? row.modelUsed.trim()
        : row.metadata["deterministicFallback"] === true
          ? "deterministic-fallback"
          : "unknown";

    const unpriced = isRowCostUnavailable(row);
    const tokens = Math.max(0, row.tokenCount);
    const { inputTokens, outputTokens } = extractTokenBreakdown(row.metadata);

    llmTotalTokens += tokens;
    if (inputTokens !== null && outputTokens !== null) {
      llmInputTokensSum += inputTokens;
      llmOutputTokensSum += outputTokens;
      llmHasTokenBreakdown = true;
    }

    if (unpriced) {
      llmUnpricedCount += 1;
    } else {
      llmPricedCount += 1;
      llmTotalCost += row.costUsd;
    }

    // Model bucket
    const m = modelMap.get(modelName) ?? {
      requestCount: 0,
      pricedCount: 0,
      unpricedCount: 0,
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      hasTokenBreakdown: false,
      costUsd: 0,
    };
    m.requestCount += 1;
    m.totalTokens += tokens;
    if (inputTokens !== null && outputTokens !== null) {
      m.inputTokens += inputTokens;
      m.outputTokens += outputTokens;
      m.hasTokenBreakdown = true;
    }
    if (unpriced) {
      m.unpricedCount += 1;
    } else {
      m.pricedCount += 1;
      m.costUsd += row.costUsd;
    }
    modelMap.set(modelName, m);

    // Task bucket
    const t = taskMap.get(row.subjectType) ?? {
      requestCount: 0,
      pricedCount: 0,
      unpricedCount: 0,
      totalTokens: 0,
      costUsd: 0,
    };
    t.requestCount += 1;
    t.totalTokens += tokens;
    if (unpriced) {
      t.unpricedCount += 1;
    } else {
      t.pricedCount += 1;
      t.costUsd += row.costUsd;
    }
    taskMap.set(row.subjectType, t);

    // Daily bucket
    const dk = toUtcDateKey(row.createdAt);
    const day = dailyMap.get(dk);
    if (day) {
      day.llmRequests += 1;
      day.llmTokens += tokens;
      if (unpriced) {
        day.llmUnpricedRequests += 1;
      } else {
        day.llmPricedRequests += 1;
        day.llmCostUsd += row.costUsd;
      }
    }
  }

  const llmRequestCount = dedupedAi.size;
  const llmCostStatus: OrganizationCostSummaryResponse["llm"]["cost_status"] =
    llmRequestCount === 0
      ? "empty"
      : llmPricedCount === 0
        ? "unavailable"
        : llmUnpricedCount > 0
          ? "partial"
          : "measured";

  const llmTotalCostUsd =
    llmCostStatus === "empty"
      ? 0
      : llmCostStatus === "unavailable"
        ? null
        : roundUsd(llmTotalCost);

  const byModel: CostModelBreakdownItem[] = Array.from(modelMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([model, m]) => {
      const status: CostModelBreakdownItem["cost_status"] =
        m.pricedCount === 0
          ? "unavailable"
          : m.unpricedCount > 0
            ? "partial"
            : "measured";
      return {
        model,
        request_count: m.requestCount,
        priced_request_count: m.pricedCount,
        unpriced_request_count: m.unpricedCount,
        total_tokens: m.totalTokens,
        input_tokens: m.hasTokenBreakdown ? m.inputTokens : null,
        output_tokens: m.hasTokenBreakdown ? m.outputTokens : null,
        cost_usd: status === "unavailable" ? null : roundUsd(m.costUsd),
        cost_status: status,
      };
    });

  const byTask: CostTaskBreakdownItem[] = Array.from(taskMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([taskType, t]) => {
      const status: CostTaskBreakdownItem["cost_status"] =
        t.pricedCount === 0
          ? "unavailable"
          : t.unpricedCount > 0
            ? "partial"
            : "measured";
      return {
        task_type: taskType,
        request_count: t.requestCount,
        priced_request_count: t.pricedCount,
        unpriced_request_count: t.unpricedCount,
        total_tokens: t.totalTokens,
        cost_usd: status === "unavailable" ? null : roundUsd(t.costUsd),
        cost_status: status,
      };
    });

  // Compute aggregations
  let measuredRunCount = 0;
  let unmeasuredRunCount = 0;
  let totalDurationSeconds = 0;

  for (const run of dedupedRuns.values()) {
    let durationSec = 0;
    if (run.startedAt !== null && run.completedAt !== null) {
      durationSec = Math.max(
        0,
        (run.completedAt.getTime() - run.startedAt.getTime()) / 1000,
      );
      measuredRunCount += 1;
      totalDurationSeconds += durationSec;
    } else {
      unmeasuredRunCount += 1;
    }

    const dk = toUtcDateKey(run.createdAt);
    const day = dailyMap.get(dk);
    if (day) {
      day.computeRuns += 1;
      day.computeSeconds += durationSec;
    }
  }

  const analysisRunCount = dedupedRuns.size;
  const roundedComputeSeconds = Math.round(totalDurationSeconds * 1000) / 1000;
  const computeCostStatus: OrganizationCostSummaryResponse["compute"]["cost_status"] =
    analysisRunCount === 0
      ? "empty"
      : input.rates.computeUsdPerSecond !== null && measuredRunCount > 0
        ? "estimated"
        : "unavailable";
  const estimatedComputeCostUsd =
    computeCostStatus === "empty"
      ? 0
      : computeCostStatus === "estimated" && input.rates.computeUsdPerSecond !== null
        ? roundUsd(totalDurationSeconds * input.rates.computeUsdPerSecond)
        : null;

  // Storage aggregations
  let periodStoredBytes = 0;
  for (const snap of dedupedSnapshots.values()) {
    periodStoredBytes += snap.sizeBytes;
    const dk = toUtcDateKey(snap.createdAt);
    const day = dailyMap.get(dk);
    if (day) {
      day.snapshotsAdded += 1;
      day.snapshotBytesAdded += snap.sizeBytes;
    }
  }

  const totalGiB = input.totalStoredBytes / BYTES_PER_GIB;
  const storageCostStatus: OrganizationCostSummaryResponse["storage"]["cost_status"] =
    input.totalSnapshotCount === 0
      ? "empty"
      : input.rates.storageUsdPerGiBMonth !== null
        ? "estimated"
        : "unavailable";
  const estimatedMonthlyStorageCostUsd =
    storageCostStatus === "empty"
      ? 0
      : storageCostStatus === "estimated" && input.rates.storageUsdPerGiBMonth !== null
        ? roundUsd(totalGiB * input.rates.storageUsdPerGiBMonth)
        : null;
  const estimatedPeriodStorageCostUsd =
    estimatedMonthlyStorageCostUsd !== null
      ? roundUsd(estimatedMonthlyStorageCostUsd * (days / 30))
      : null;

  const daily: DailyCostBreakdownItem[] = dateKeys.map((date) => {
    const d = dailyMap.get(date)!;
    const dayLlmCost =
      d.llmRequests === 0
        ? 0
        : d.llmPricedRequests === 0
          ? null
          : roundUsd(d.llmCostUsd);
    const dayComputeCost =
      d.computeRuns === 0
        ? 0
        : input.rates.computeUsdPerSecond !== null
          ? roundUsd(d.computeSeconds * input.rates.computeUsdPerSecond)
          : null;

    return {
      date,
      llm_cost_usd: dayLlmCost,
      llm_tokens: d.llmTokens,
      llm_requests: d.llmRequests,
      llm_unpriced_requests: d.llmUnpricedRequests,
      compute_seconds: Math.round(d.computeSeconds * 1000) / 1000,
      compute_runs: d.computeRuns,
      estimated_compute_cost_usd: dayComputeCost,
      snapshot_bytes_added: d.snapshotBytesAdded,
      snapshots_added: d.snapshotsAdded,
    };
  });

  const infraParts: number[] = [];
  if (estimatedComputeCostUsd !== null) {
    infraParts.push(estimatedComputeCostUsd);
  }
  if (estimatedPeriodStorageCostUsd !== null) {
    infraParts.push(estimatedPeriodStorageCostUsd);
  }

  const estimatedInfrastructureCostUsd =
    infraParts.length > 0
      ? roundUsd(infraParts.reduce((a, b) => a + b, 0))
      : null;

  const combinedParts: number[] = [];
  if (llmTotalCostUsd !== null) {
    combinedParts.push(llmTotalCostUsd);
  }
  if (estimatedInfrastructureCostUsd !== null) {
    combinedParts.push(estimatedInfrastructureCostUsd);
  }

  const combinedKnownCostUsd =
    combinedParts.length > 0
      ? roundUsd(combinedParts.reduce((a, b) => a + b, 0))
      : null;

  const hasUnavailableCosts =
    llmCostStatus === "unavailable" ||
    llmCostStatus === "partial" ||
    computeCostStatus === "unavailable" ||
    storageCostStatus === "unavailable";

  return {
    organization_id: input.organizationId,
    period: {
      from: input.from.toISOString(),
      to: input.to.toISOString(),
      days,
    },
    currency: "USD",
    rates: {
      compute_usd_per_second: input.rates.computeUsdPerSecond,
      storage_usd_per_gib_month: input.rates.storageUsdPerGiBMonth,
      llm_pricing_source: "DefaultModelPricingRegistry",
    },
    llm: {
      total_cost_usd: llmTotalCostUsd,
      cost_status: llmCostStatus,
      request_count: llmRequestCount,
      priced_request_count: llmPricedCount,
      unpriced_request_count: llmUnpricedCount,
      total_tokens: llmTotalTokens,
      input_tokens: llmHasTokenBreakdown ? llmInputTokensSum : null,
      output_tokens: llmHasTokenBreakdown ? llmOutputTokensSum : null,
      by_model: byModel,
      by_task: byTask,
    },
    compute: {
      analysis_run_count: analysisRunCount,
      measured_run_count: measuredRunCount,
      unmeasured_run_count: unmeasuredRunCount,
      total_duration_seconds: roundedComputeSeconds,
      estimated_cost_usd: estimatedComputeCostUsd,
      cost_status: computeCostStatus,
    },
    storage: {
      total_snapshot_count: input.totalSnapshotCount,
      total_stored_bytes: input.totalStoredBytes,
      period_snapshot_count: dedupedSnapshots.size,
      period_stored_bytes: periodStoredBytes,
      estimated_monthly_cost_usd: estimatedMonthlyStorageCostUsd,
      estimated_period_cost_usd: estimatedPeriodStorageCostUsd,
      cost_status: storageCostStatus,
    },
    daily,
    totals: {
      measured_llm_cost_usd: llmTotalCostUsd,
      estimated_infrastructure_cost_usd: estimatedInfrastructureCostUsd,
      combined_known_cost_usd: combinedKnownCostUsd,
      has_unavailable_costs: hasUnavailableCosts,
      disclaimer: COST_DISCLAIMER,
    },
  };
}

export interface GetOrganizationCostSummaryOptions {
  readonly organizationId: string;
  readonly from: Date;
  readonly to: Date;
  readonly rates?: CostRatesConfig | undefined;
}

/**
 * Queries tenant-scoped LLM, analysis compute, and snapshot storage usage
 * inside a `BEGIN READ ONLY` PostgreSQL transaction with `FORCE ROW LEVEL SECURITY`.
 */
export async function getOrganizationCostSummary(
  pool: pg.Pool,
  options: GetOrganizationCostSummaryOptions,
): Promise<OrganizationCostSummaryResponse> {
  if (!UUID_REGEX.test(options.organizationId)) {
    throw new CostQueryValidationError("Invalid organization ID format.");
  }

  if (
    Number.isNaN(options.from.getTime()) ||
    Number.isNaN(options.to.getTime()) ||
    options.from.getTime() >= options.to.getTime()
  ) {
    throw new CostQueryValidationError("from must be strictly earlier than to.");
  }

  const periodDays =
    (options.to.getTime() - options.from.getTime()) / 86_400_000;
  if (periodDays > MAX_PERIOD_DAYS) {
    throw new CostQueryValidationError(
      `Date range cannot exceed ${MAX_PERIOD_DAYS} days.`,
    );
  }

  const rates = options.rates ?? loadCostRatesConfig();

  return withTenantReadOnly(
    pool,
    options.organizationId,
    async (client) => {
      const aiResult = await client.query<{
        subject_type: "impact_analysis" | "simulation" | "chat_query";
        subject_id: string;
        status: string;
        model_used: string | null;
        token_count: number;
        cost_usd: string | number;
        metadata: Record<string, unknown> | null;
        created_at: Date;
      }>(
        `SELECT subject_type, subject_id, status, model_used, token_count, cost_usd, metadata, created_at
         FROM ai_analyses
         WHERE organization_id = $1::uuid
           AND status <> 'pending'
           AND created_at >= $2
           AND created_at < $3
         ORDER BY created_at ASC`,
        [options.organizationId, options.from, options.to],
      );

      const runsResult = await client.query<{
        id: string;
        status: string;
        started_at: Date | null;
        completed_at: Date | null;
        created_at: Date;
      }>(
        `SELECT ar.id, ar.status, ar.started_at, ar.completed_at, ar.created_at
         FROM analysis_runs ar
         JOIN repository_snapshots rs ON rs.id = ar.snapshot_id
         JOIN repositories r ON r.id = rs.repository_id
         WHERE r.organization_id = $1::uuid
           AND ar.created_at >= $2
           AND ar.created_at < $3
         ORDER BY ar.created_at ASC`,
        [options.organizationId, options.from, options.to],
      );

      const totalStorageResult = await client.query<{
        snapshot_count: number;
        total_bytes: string;
      }>(
        `SELECT COUNT(*)::int AS snapshot_count,
                COALESCE(SUM(rs.size_bytes), 0)::text AS total_bytes
         FROM repository_snapshots rs
         JOIN repositories r ON r.id = rs.repository_id
         WHERE r.organization_id = $1::uuid`,
        [options.organizationId],
      );

      const periodSnapshotsResult = await client.query<{
        id: string;
        size_bytes: string;
        created_at: Date;
      }>(
        `SELECT rs.id, rs.size_bytes::text AS size_bytes, rs.created_at
         FROM repository_snapshots rs
         JOIN repositories r ON r.id = rs.repository_id
         WHERE r.organization_id = $1::uuid
           AND rs.created_at >= $2
           AND rs.created_at < $3
         ORDER BY rs.created_at ASC`,
        [options.organizationId, options.from, options.to],
      );

      const totalRow = totalStorageResult.rows[0];

      return aggregateOrganizationCostSummary({
        organizationId: options.organizationId,
        from: options.from,
        to: options.to,
        rates,
        aiAnalyses: aiResult.rows.map((r) => ({
          subjectType: r.subject_type,
          subjectId: r.subject_id,
          status: r.status,
          modelUsed: r.model_used,
          tokenCount: Number(r.token_count) || 0,
          costUsd:
            typeof r.cost_usd === "number"
              ? r.cost_usd
              : parseFloat(String(r.cost_usd)) || 0,
          metadata: r.metadata ?? {},
          createdAt: r.created_at,
        })),
        analysisRuns: runsResult.rows.map((r) => ({
          id: r.id,
          status: r.status,
          startedAt: r.started_at,
          completedAt: r.completed_at,
          createdAt: r.created_at,
        })),
        periodSnapshots: periodSnapshotsResult.rows.map((r) => ({
          id: r.id,
          sizeBytes: Number(r.size_bytes) || 0,
          createdAt: r.created_at,
        })),
        totalSnapshotCount: totalRow ? Number(totalRow.snapshot_count) || 0 : 0,
        totalStoredBytes: totalRow ? Number(totalRow.total_bytes) || 0 : 0,
      });
    },
    { role: localDatabaseRole() },
  );
}
