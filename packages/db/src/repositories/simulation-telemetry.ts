/**
 * @file simulation-telemetry.ts
 * Deterministic runtime telemetry selection, eligibility policy, and bounded
 * loading for Phase 10 Step 70 (Runtime Telemetry Inputs for Deterministic Simulation).
 */

import {
  RUNTIME_SIMULATION_POLICY_VERSION,
  type RuntimeMetricEvaluation,
  type RuntimeMetricRejectionReason,
  type RuntimeNodeTelemetrySummary,
  type SimulationRuntimeTelemetrySummary,
  type TelemetryMetricKind,
  type TelemetrySignalType,
  type TelemetrySpanStatusCode,
} from "@fluxora/shared-types";
import type pg from "pg";

export const DEFAULT_SIMULATION_TELEMETRY_WINDOW_MS = 24 * 60 * 60 * 1000; // 24h
export const MAX_SIMULATION_TELEMETRY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // 30d
export const DEFAULT_SIMULATION_TELEMETRY_MAX_STALENESS_MS = 60 * 60 * 1000; // 1h
export const DEFAULT_SIMULATION_TELEMETRY_MIN_SAMPLES = 5;
export const MIN_SIMULATION_MAPPING_CONFIDENCE = 0.7;
export const MAX_SIMULATION_OBSERVATION_ROWS = 25_000;

export interface SimulationObservationCandidate {
  readonly id: string;
  readonly telemetrySourceId: string;
  readonly telemetrySourceStatus: string;
  readonly repositoryId: string;
  readonly nodeId: string | null;
  readonly serviceName: string | null;
  readonly metricName: string;
  readonly value: string;
  readonly signalType: TelemetrySignalType | null;
  readonly metricKind: TelemetryMetricKind | null;
  readonly traceId: string | null;
  readonly spanId: string | null;
  readonly spanStatusCode: TelemetrySpanStatusCode | null;
  readonly observedAt: Date;
  readonly mappingConfidence: number;
  readonly correlationMatchType: string | null;
  readonly correlationEvidenceId: string | null;
}

export interface EvaluateSimulationTelemetryInput {
  readonly nodeIds: readonly string[];
  readonly observations: readonly SimulationObservationCandidate[];
  readonly windowStart: Date;
  readonly windowEnd: Date;
  readonly maxStalenessMs?: number | undefined;
  readonly minSampleCount?: number | undefined;
}

export interface EvaluatedSimulationTelemetryOutput {
  readonly policyVersion: string;
  readonly windowStart: Date;
  readonly windowEnd: Date;
  readonly byNodeId: ReadonlyMap<string, RuntimeNodeTelemetrySummary>;
  readonly summary: SimulationRuntimeTelemetrySummary;
}

type MetricClassification =
  | { readonly kind: "latency"; readonly eligible: true; readonly unit: "ms" }
  | { readonly kind: "error_rate"; readonly eligible: true; readonly unit: "ratio" }
  | {
      readonly kind: "latency" | "error_rate";
      readonly eligible: false;
      readonly reason: RuntimeMetricRejectionReason;
    }
  | { readonly kind: "other"; readonly eligible: false };

const ELIGIBLE_LATENCY_MS_NAMES = new Set([
  "trace.span.duration_ms",
  "http.server.duration_ms",
  "http.client.duration_ms",
  "rpc.server.duration_ms",
  "rpc.client.duration_ms",
  "latency_ms",
]);

const ELIGIBLE_ERROR_RATE_NAMES = new Set([
  "error_rate",
  "http.server.error_rate",
  "http.client.error_rate",
  "rpc.error_rate",
]);

/**
 * Classifies an observation row against strict Step 70 metric semantic & unit rules.
 * Never assumes incompatible units (e.g. seconds, nanoseconds, raw counts) are interchangeable.
 */
export function classifyObservationMetric(
  metricName: string,
  signalType: TelemetrySignalType | null,
  metricKind: TelemetryMetricKind | null,
): MetricClassification {
  const name = metricName.trim().toLowerCase();

  if (signalType === "trace") {
    if (name === "trace.span.duration_ms") {
      return { kind: "latency", eligible: true, unit: "ms" };
    }
    if (name === "trace.span.error") {
      return { kind: "error_rate", eligible: true, unit: "ratio" };
    }
    return { kind: "other", eligible: false };
  }

  // Metric signal: require explicit gauge semantics and explicit canonical unit suffix
  const isLatencyCandidate =
    ELIGIBLE_LATENCY_MS_NAMES.has(name) ||
    name.includes("latency") ||
    name.includes("duration");

  if (isLatencyCandidate) {
    if (metricKind !== "gauge") {
      return { kind: "latency", eligible: false, reason: "invalid_metric_semantics" };
    }
    if (
      ELIGIBLE_LATENCY_MS_NAMES.has(name) ||
      name.endsWith(".duration_ms") ||
      name.endsWith("_duration_ms") ||
      name.endsWith("_latency_ms") ||
      name.endsWith(".latency_ms")
    ) {
      return { kind: "latency", eligible: true, unit: "ms" };
    }
    return { kind: "latency", eligible: false, reason: "incompatible_unit" };
  }

  const isErrorCandidate =
    ELIGIBLE_ERROR_RATE_NAMES.has(name) || name.includes("error");

  if (isErrorCandidate) {
    if (metricKind !== "gauge") {
      return { kind: "error_rate", eligible: false, reason: "invalid_metric_semantics" };
    }
    if (
      ELIGIBLE_ERROR_RATE_NAMES.has(name) ||
      name.endsWith(".error_rate") ||
      name.endsWith("_error_rate")
    ) {
      return { kind: "error_rate", eligible: true, unit: "ratio" };
    }
    return { kind: "error_rate", eligible: false, reason: "incompatible_unit" };
  }

  return { kind: "other", eligible: false };
}

function roundMetric(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function computeP95(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.ceil(0.95 * sorted.length) - 1);
  return roundMetric(sorted[idx]!, 4);
}

function makeRejectedEvaluation(
  nodeId: string,
  metricType: "latency" | "error_rate",
  reason: RuntimeMetricRejectionReason,
  windowStart: Date,
  windowEnd: Date,
  details?: {
    readonly metricName?: string | null;
    readonly sampleCount?: number;
    readonly telemetrySourceId?: string | null;
    readonly mappingConfidence?: number | null;
    readonly latestObservedAt?: Date | null;
    readonly supportingObservationIds?: readonly string[];
    readonly supportingEvidenceIds?: readonly string[];
  },
): RuntimeMetricEvaluation {
  return {
    nodeId,
    metricType,
    status: "rejected",
    unit: null,
    metricName: details?.metricName ?? null,
    value: null,
    sampleCount: details?.sampleCount ?? 0,
    telemetrySourceId: details?.telemetrySourceId ?? null,
    mappingConfidence: details?.mappingConfidence ?? null,
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    latestObservedAt: details?.latestObservedAt
      ? details.latestObservedAt.toISOString()
      : null,
    rejectionReason: reason,
    supportingObservationIds: details?.supportingObservationIds ?? [],
    supportingEvidenceIds: details?.supportingEvidenceIds ?? [],
  };
}

function evaluateLatencyForNode(
  nodeId: string,
  candidates: readonly SimulationObservationCandidate[],
  windowStart: Date,
  windowEnd: Date,
  maxStalenessMs: number,
  minSampleCount: number,
): RuntimeMetricEvaluation {
  if (candidates.length === 0) {
    return makeRejectedEvaluation(nodeId, "latency", "missing_metrics", windowStart, windowEnd);
  }

  const validSamples: {
    id: string;
    value: number;
    observedAt: Date;
    metricName: string;
    telemetrySourceId: string;
    mappingConfidence: number;
    evidenceId: string | null;
  }[] = [];

  let firstRejectionReason: RuntimeMetricRejectionReason | null = null;
  let latestAny: Date | null = null;
  let lastMeta: SimulationObservationCandidate | null = null;

  // Deduplicate trace.span.duration_ms by (trace_id, span_id)
  const seenSpans = new Set<string>();

  for (const obs of candidates) {
    if (!latestAny || obs.observedAt > latestAny) {
      latestAny = obs.observedAt;
      lastMeta = obs;
    }

    const cls = classifyObservationMetric(obs.metricName, obs.signalType, obs.metricKind);
    if (cls.kind !== "latency") {
      continue;
    }
    if (!cls.eligible) {
      firstRejectionReason ??= cls.reason;
      continue;
    }
    if (obs.telemetrySourceStatus !== "active") {
      firstRejectionReason ??= "inactive_telemetry_source";
      continue;
    }
    if (obs.correlationMatchType === "ambiguous") {
      firstRejectionReason ??= "ambiguous_mapping";
      continue;
    }
    if (obs.mappingConfidence < MIN_SIMULATION_MAPPING_CONFIDENCE) {
      firstRejectionReason ??= "low_mapping_confidence";
      continue;
    }

    const num = Number(obs.value);
    if (!Number.isFinite(num) || num < 0) {
      firstRejectionReason ??= "invalid_numeric_value";
      continue;
    }

    if (obs.signalType === "trace" && obs.traceId && obs.spanId) {
      const spanKey = `${obs.traceId}\u0000${obs.spanId}`;
      if (seenSpans.has(spanKey)) {
        continue;
      }
      seenSpans.add(spanKey);
    }

    validSamples.push({
      id: obs.id,
      value: num,
      observedAt: obs.observedAt,
      metricName: obs.metricName,
      telemetrySourceId: obs.telemetrySourceId,
      mappingConfidence: obs.mappingConfidence,
      evidenceId: obs.correlationEvidenceId,
    });
  }

  if (validSamples.length === 0) {
    return makeRejectedEvaluation(
      nodeId,
      "latency",
      firstRejectionReason ?? "missing_metrics",
      windowStart,
      windowEnd,
      {
        metricName: lastMeta?.metricName ?? null,
        telemetrySourceId: lastMeta?.telemetrySourceId ?? null,
        mappingConfidence: lastMeta?.mappingConfidence ?? null,
        latestObservedAt: latestAny,
      },
    );
  }

  const latestValid = validSamples.reduce(
    (max, s) => (s.observedAt > max ? s.observedAt : max),
    validSamples[0]!.observedAt,
  );
  const minFreshAt = new Date(windowEnd.getTime() - maxStalenessMs);
  if (latestValid < minFreshAt) {
    return makeRejectedEvaluation(nodeId, "latency", "stale_telemetry", windowStart, windowEnd, {
      metricName: validSamples[0]!.metricName,
      sampleCount: validSamples.length,
      telemetrySourceId: validSamples[0]!.telemetrySourceId,
      mappingConfidence: validSamples[0]!.mappingConfidence,
      latestObservedAt: latestValid,
    });
  }

  if (validSamples.length < minSampleCount) {
    return makeRejectedEvaluation(
      nodeId,
      "latency",
      "insufficient_samples",
      windowStart,
      windowEnd,
      {
        metricName: validSamples[0]!.metricName,
        sampleCount: validSamples.length,
        telemetrySourceId: validSamples[0]!.telemetrySourceId,
        mappingConfidence: validSamples[0]!.mappingConfidence,
        latestObservedAt: latestValid,
      },
    );
  }

  const p95 = computeP95(validSamples.map((s) => s.value));
  const evidenceIds = [
    ...new Set(
      validSamples
        .map((s) => s.evidenceId)
        .filter((id): id is string => id !== null),
    ),
  ].sort();

  return {
    nodeId,
    metricType: "latency",
    status: "accepted",
    unit: "ms",
    metricName: validSamples[0]!.metricName,
    value: p95,
    sampleCount: validSamples.length,
    telemetrySourceId: validSamples[0]!.telemetrySourceId,
    mappingConfidence: Math.min(...validSamples.map((s) => s.mappingConfidence)),
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    latestObservedAt: latestValid.toISOString(),
    rejectionReason: null,
    supportingObservationIds: validSamples
      .map((s) => s.id)
      .sort()
      .slice(0, 20),
    supportingEvidenceIds: evidenceIds,
  };
}

function evaluateErrorRateForNode(
  nodeId: string,
  candidates: readonly SimulationObservationCandidate[],
  windowStart: Date,
  windowEnd: Date,
  maxStalenessMs: number,
  minSampleCount: number,
): RuntimeMetricEvaluation {
  if (candidates.length === 0) {
    return makeRejectedEvaluation(nodeId, "error_rate", "missing_metrics", windowStart, windowEnd);
  }

  // Prefer explicit gauge error_rate metrics if present; otherwise derive from deduplicated trace spans
  const gaugeSamples: {
    id: string;
    value: number;
    observedAt: Date;
    metricName: string;
    telemetrySourceId: string;
    mappingConfidence: number;
    evidenceId: string | null;
  }[] = [];

  const traceSpans = new Map<
    string,
    {
      id: string;
      isError: boolean;
      observedAt: Date;
      telemetrySourceId: string;
      mappingConfidence: number;
      evidenceId: string | null;
    }
  >();

  let firstRejectionReason: RuntimeMetricRejectionReason | null = null;
  let latestAny: Date | null = null;
  let lastMeta: SimulationObservationCandidate | null = null;

  for (const obs of candidates) {
    if (!latestAny || obs.observedAt > latestAny) {
      latestAny = obs.observedAt;
      lastMeta = obs;
    }

    const cls = classifyObservationMetric(obs.metricName, obs.signalType, obs.metricKind);
    if (obs.signalType !== "trace" && cls.kind !== "error_rate") {
      continue;
    }
    if (obs.signalType !== "trace" && cls.kind === "error_rate" && !cls.eligible) {
      firstRejectionReason ??= cls.reason;
      continue;
    }
    if (obs.telemetrySourceStatus !== "active") {
      firstRejectionReason ??= "inactive_telemetry_source";
      continue;
    }
    if (obs.correlationMatchType === "ambiguous") {
      firstRejectionReason ??= "ambiguous_mapping";
      continue;
    }
    if (obs.mappingConfidence < MIN_SIMULATION_MAPPING_CONFIDENCE) {
      firstRejectionReason ??= "low_mapping_confidence";
      continue;
    }

    if (obs.signalType === "trace" && obs.traceId && obs.spanId) {
      const spanKey = `${obs.traceId}\u0000${obs.spanId}`;
      const existing = traceSpans.get(spanKey);
      const isErr = obs.spanStatusCode === "error";
      if (!existing) {
        traceSpans.set(spanKey, {
          id: obs.id,
          isError: isErr,
          observedAt: obs.observedAt,
          telemetrySourceId: obs.telemetrySourceId,
          mappingConfidence: obs.mappingConfidence,
          evidenceId: obs.correlationEvidenceId,
        });
      } else {
        traceSpans.set(spanKey, {
          ...existing,
          isError: existing.isError || isErr,
          observedAt: obs.observedAt > existing.observedAt ? obs.observedAt : existing.observedAt,
        });
      }
      continue;
    }

    if (cls.kind === "error_rate" && cls.eligible) {
      const num = Number(obs.value);
      if (!Number.isFinite(num) || num < 0 || num > 1) {
        firstRejectionReason ??= "invalid_numeric_value";
        continue;
      }
      gaugeSamples.push({
        id: obs.id,
        value: num,
        observedAt: obs.observedAt,
        metricName: obs.metricName,
        telemetrySourceId: obs.telemetrySourceId,
        mappingConfidence: obs.mappingConfidence,
        evidenceId: obs.correlationEvidenceId,
      });
    }
  }

  const minFreshAt = new Date(windowEnd.getTime() - maxStalenessMs);

  if (gaugeSamples.length > 0) {
    const latestValid = gaugeSamples.reduce(
      (max, s) => (s.observedAt > max ? s.observedAt : max),
      gaugeSamples[0]!.observedAt,
    );
    if (latestValid < minFreshAt) {
      return makeRejectedEvaluation(nodeId, "error_rate", "stale_telemetry", windowStart, windowEnd, {
        metricName: gaugeSamples[0]!.metricName,
        sampleCount: gaugeSamples.length,
        telemetrySourceId: gaugeSamples[0]!.telemetrySourceId,
        mappingConfidence: gaugeSamples[0]!.mappingConfidence,
        latestObservedAt: latestValid,
      });
    }
    if (gaugeSamples.length < minSampleCount) {
      return makeRejectedEvaluation(
        nodeId,
        "error_rate",
        "insufficient_samples",
        windowStart,
        windowEnd,
        {
          metricName: gaugeSamples[0]!.metricName,
          sampleCount: gaugeSamples.length,
          telemetrySourceId: gaugeSamples[0]!.telemetrySourceId,
          mappingConfidence: gaugeSamples[0]!.mappingConfidence,
          latestObservedAt: latestValid,
        },
      );
    }

    const mean = roundMetric(
      gaugeSamples.reduce((acc, s) => acc + s.value, 0) / gaugeSamples.length,
      6,
    );
    const evidenceIds = [
      ...new Set(
        gaugeSamples
          .map((s) => s.evidenceId)
          .filter((id): id is string => id !== null),
      ),
    ].sort();

    return {
      nodeId,
      metricType: "error_rate",
      status: "accepted",
      unit: "ratio",
      metricName: gaugeSamples[0]!.metricName,
      value: mean,
      sampleCount: gaugeSamples.length,
      telemetrySourceId: gaugeSamples[0]!.telemetrySourceId,
      mappingConfidence: Math.min(...gaugeSamples.map((s) => s.mappingConfidence)),
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
      latestObservedAt: latestValid.toISOString(),
      rejectionReason: null,
      supportingObservationIds: gaugeSamples
        .map((s) => s.id)
        .sort()
        .slice(0, 20),
      supportingEvidenceIds: evidenceIds,
    };
  }

  if (traceSpans.size > 0) {
    const spans = [...traceSpans.values()];
    const latestValid = spans.reduce(
      (max, s) => (s.observedAt > max ? s.observedAt : max),
      spans[0]!.observedAt,
    );
    if (latestValid < minFreshAt) {
      return makeRejectedEvaluation(nodeId, "error_rate", "stale_telemetry", windowStart, windowEnd, {
        metricName: "trace.span.error_rate",
        sampleCount: spans.length,
        telemetrySourceId: spans[0]!.telemetrySourceId,
        mappingConfidence: spans[0]!.mappingConfidence,
        latestObservedAt: latestValid,
      });
    }
    if (spans.length < minSampleCount) {
      return makeRejectedEvaluation(
        nodeId,
        "error_rate",
        "insufficient_samples",
        windowStart,
        windowEnd,
        {
          metricName: "trace.span.error_rate",
          sampleCount: spans.length,
          telemetrySourceId: spans[0]!.telemetrySourceId,
          mappingConfidence: spans[0]!.mappingConfidence,
          latestObservedAt: latestValid,
        },
      );
    }

    const errorCount = spans.filter((s) => s.isError).length;
    const rate = roundMetric(errorCount / spans.length, 6);
    const evidenceIds = [
      ...new Set(
        spans
          .map((s) => s.evidenceId)
          .filter((id): id is string => id !== null),
      ),
    ].sort();

    return {
      nodeId,
      metricType: "error_rate",
      status: "accepted",
      unit: "ratio",
      metricName: "trace.span.error_rate",
      value: rate,
      sampleCount: spans.length,
      telemetrySourceId: spans[0]!.telemetrySourceId,
      mappingConfidence: Math.min(...spans.map((s) => s.mappingConfidence)),
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
      latestObservedAt: latestValid.toISOString(),
      rejectionReason: null,
      supportingObservationIds: spans
        .map((s) => s.id)
        .sort()
        .slice(0, 20),
      supportingEvidenceIds: evidenceIds,
    };
  }

  return makeRejectedEvaluation(
    nodeId,
    "error_rate",
    firstRejectionReason ?? "missing_metrics",
    windowStart,
    windowEnd,
    {
      metricName: lastMeta?.metricName ?? null,
      telemetrySourceId: lastMeta?.telemetrySourceId ?? null,
      mappingConfidence: lastMeta?.mappingConfidence ?? null,
      latestObservedAt: latestAny,
    },
  );
}

/**
 * Deterministically evaluates runtime latency and error-rate eligibility for each node.
 */
export function evaluateSimulationTelemetry(
  input: EvaluateSimulationTelemetryInput,
): EvaluatedSimulationTelemetryOutput {
  const maxStalenessMs =
    input.maxStalenessMs ?? DEFAULT_SIMULATION_TELEMETRY_MAX_STALENESS_MS;
  const minSampleCount =
    input.minSampleCount ?? DEFAULT_SIMULATION_TELEMETRY_MIN_SAMPLES;

  const byNodeRaw = new Map<string, SimulationObservationCandidate[]>();
  for (const obs of input.observations) {
    if (!obs.nodeId) continue;
    if (obs.observedAt < input.windowStart || obs.observedAt > input.windowEnd) {
      continue;
    }
    const list = byNodeRaw.get(obs.nodeId);
    if (list) {
      list.push(obs);
    } else {
      byNodeRaw.set(obs.nodeId, [obs]);
    }
  }

  const sortedNodeIds = [...new Set(input.nodeIds)].sort();
  const byNodeId = new Map<string, RuntimeNodeTelemetrySummary>();
  const evaluatedNodes: RuntimeNodeTelemetrySummary[] = [];
  let usedRuntimeTelemetry = false;

  for (const nodeId of sortedNodeIds) {
    const candidates = byNodeRaw.get(nodeId) ?? [];
    const latency = evaluateLatencyForNode(
      nodeId,
      candidates,
      input.windowStart,
      input.windowEnd,
      maxStalenessMs,
      minSampleCount,
    );
    const errorRate = evaluateErrorRateForNode(
      nodeId,
      candidates,
      input.windowStart,
      input.windowEnd,
      maxStalenessMs,
      minSampleCount,
    );

    if (latency.status === "accepted" || errorRate.status === "accepted") {
      usedRuntimeTelemetry = true;
    }

    const nodeSummary: RuntimeNodeTelemetrySummary = {
      nodeId,
      latency,
      errorRate,
    };
    byNodeId.set(nodeId, nodeSummary);
    evaluatedNodes.push(nodeSummary);
  }

  return {
    policyVersion: RUNTIME_SIMULATION_POLICY_VERSION,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    byNodeId,
    summary: {
      enabled: true,
      policy_version: RUNTIME_SIMULATION_POLICY_VERSION,
      used_runtime_telemetry: usedRuntimeTelemetry,
      window_start: input.windowStart.toISOString(),
      window_end: input.windowEnd.toISOString(),
      evaluated_nodes: evaluatedNodes,
    },
  };
}

/**
 * Loads bounded, tenant-scoped runtime observations and Step 68 correlation evidence
 * for a simulation's GraphNodes within an active `withTenant` PostgreSQL transaction.
 */
export async function loadRuntimeTelemetryForSimulationTx(
  client: pg.PoolClient,
  params: {
    readonly repositoryId: string;
    readonly analysisRunId: string;
    readonly nodeIds: readonly string[];
    readonly windowMs?: number | undefined;
    readonly maxStalenessMs?: number | undefined;
    readonly minSampleCount?: number | undefined;
    readonly asOf?: Date | undefined;
  },
): Promise<EvaluatedSimulationTelemetryOutput> {
  const windowEnd = params.asOf ?? new Date();
  const windowMs = Math.min(
    MAX_SIMULATION_TELEMETRY_WINDOW_MS,
    Math.max(1, params.windowMs ?? DEFAULT_SIMULATION_TELEMETRY_WINDOW_MS),
  );
  const windowStart = new Date(windowEnd.getTime() - windowMs);

  const uniqueNodeIds = [...new Set(params.nodeIds)].sort();
  if (uniqueNodeIds.length === 0) {
    return evaluateSimulationTelemetry({
      nodeIds: [],
      observations: [],
      windowStart,
      windowEnd,
      maxStalenessMs: params.maxStalenessMs,
      minSampleCount: params.minSampleCount,
    });
  }

  // 1. Load Step 68 telemetry_correlation evidence for this AnalysisRun
  const corrRes = await client.query<{
    id: string;
    confidence: number;
    metadata: Record<string, unknown>;
  }>(
    `SELECT id, confidence, metadata
     FROM public.evidence
     WHERE analysis_run_id = $1::uuid
       AND subject_type = 'telemetry_correlation'`,
    [params.analysisRunId],
  );

  const correlationByKey = new Map<
    string,
    { evidenceId: string; confidence: number; matchType: string | null }
  >();
  for (const row of corrRes.rows) {
    const meta = row.metadata ?? {};
    const srcId = typeof meta.telemetrySourceId === "string" ? meta.telemetrySourceId : "";
    const svcName = typeof meta.serviceName === "string" ? meta.serviceName : "";
    const nodeId = typeof meta.nodeId === "string" ? meta.nodeId : "";
    const matchType = typeof meta.matchType === "string" ? meta.matchType : null;
    if (srcId && svcName && nodeId) {
      correlationByKey.set(`${srcId}:${svcName}:${nodeId}`, {
        evidenceId: row.id,
        confidence: Number(row.confidence),
        matchType,
      });
    }
  }

  // 2. Bounded indexed query over public.observations for the target repository and nodes
  const obsRes = await client.query<{
    id: string;
    telemetry_source_id: string;
    telemetry_source_status: string;
    repository_id: string;
    node_id: string | null;
    service_name: string | null;
    metric_name: string;
    value: string;
    signal_type: TelemetrySignalType | null;
    metric_kind: TelemetryMetricKind | null;
    trace_id: string | null;
    span_id: string | null;
    span_status_code: TelemetrySpanStatusCode | null;
    observed_at: Date;
  }>(
    `SELECT o.id, o.telemetry_source_id, ts.status AS telemetry_source_status,
            o.repository_id, o.node_id, o.service_name, o.metric_name, o.value::text AS value,
            o.signal_type, o.metric_kind, o.trace_id, o.span_id, o.span_status_code,
            o.observed_at
     FROM public.observations o
     JOIN public.telemetry_sources ts ON ts.id = o.telemetry_source_id
     WHERE o.repository_id = $1::uuid
       AND o.node_id = ANY($2::uuid[])
       AND o.observed_at >= $3::timestamptz
       AND o.observed_at <= $4::timestamptz
     ORDER BY o.observed_at DESC, o.id DESC
     LIMIT $5`,
    [
      params.repositoryId,
      uniqueNodeIds,
      windowStart.toISOString(),
      windowEnd.toISOString(),
      MAX_SIMULATION_OBSERVATION_ROWS,
    ],
  );

  const candidates: SimulationObservationCandidate[] = obsRes.rows.map((r) => {
    const svcName = r.service_name?.trim() ?? "";
    const corr =
      r.node_id && svcName
        ? correlationByKey.get(`${r.telemetry_source_id}:${svcName}:${r.node_id}`)
        : undefined;

    return {
      id: r.id,
      telemetrySourceId: r.telemetry_source_id,
      telemetrySourceStatus: r.telemetry_source_status,
      repositoryId: r.repository_id,
      nodeId: r.node_id,
      serviceName: r.service_name,
      metricName: r.metric_name,
      value: r.value,
      signalType: r.signal_type,
      metricKind: r.metric_kind,
      traceId: r.trace_id,
      spanId: r.span_id,
      spanStatusCode: r.span_status_code,
      observedAt: r.observed_at,
      mappingConfidence: corr?.confidence ?? 0,
      correlationMatchType: corr?.matchType ?? null,
      correlationEvidenceId: corr?.evidenceId ?? null,
    };
  });

  return evaluateSimulationTelemetry({
    nodeIds: uniqueNodeIds,
    observations: candidates,
    windowStart,
    windowEnd,
    maxStalenessMs: params.maxStalenessMs,
    minSampleCount: params.minSampleCount,
  });
}
