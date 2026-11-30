/**
 * @file simulation-circuit-breaker.ts
 * Deterministic runtime circuit-breaker signal correlation, counter evaluation,
 * deduplication, and in-memory Simulation Engine override overlay for Phase 10 Step 71.
 */

import {
  extractSimulationEdgeMetadata,
  FLUXORA_CIRCUIT_BREAKER_TRIP_COUNT_METRIC,
  RUNTIME_OVERRIDE_POLICY_VERSION,
  type CircuitBreakerOverrideReason,
  type GraphEdge,
  type GraphNode,
  type RuntimeCircuitBreakerEvaluation,
  type RuntimeEdgeOverrideOverlay,
  type SimulationEdge,
  type SimulationNode,
  type TelemetryAggregationTemporality,
  type TelemetryMetricKind,
  type TelemetrySignalType,
} from "@fluxora/shared-types";
import type pg from "pg";

import {
  DEFAULT_SIMULATION_TELEMETRY_MAX_STALENESS_MS,
  DEFAULT_SIMULATION_TELEMETRY_MIN_SAMPLES,
  DEFAULT_SIMULATION_TELEMETRY_WINDOW_MS,
  MAX_SIMULATION_OBSERVATION_ROWS,
  MAX_SIMULATION_TELEMETRY_WINDOW_MS,
  MIN_SIMULATION_MAPPING_CONFIDENCE,
} from "./simulation-telemetry.ts";
import { correlateServiceNameToGraphNodes } from "./telemetry-correlation.ts";

export interface CircuitBreakerObservationCandidate {
  readonly id: string;
  readonly telemetrySourceId: string;
  readonly telemetrySourceStatus: string;
  readonly repositoryId: string;
  readonly nodeId: string | null;
  readonly serviceName: string | null;
  readonly dependencyServiceName: string | null;
  readonly metricName: string;
  readonly metricUnit: string | null;
  readonly value: string;
  readonly signalType: TelemetrySignalType | null;
  readonly metricKind: TelemetryMetricKind | null;
  readonly aggregationTemporality: TelemetryAggregationTemporality | null;
  readonly isMonotonic: boolean | null;
  readonly startTime: Date | null;
  readonly endTime: Date | null;
  readonly observedAt: Date;
  readonly callerMappingConfidence: number;
  readonly callerCorrelationMatchType: string | null;
  readonly callerCorrelationEvidenceId: string | null;
}

export interface EvaluateCircuitBreakerOverridesInput {
  readonly observations: readonly CircuitBreakerObservationCandidate[];
  readonly nodes: readonly (GraphNode | SimulationNode)[];
  readonly edges: readonly (GraphEdge | SimulationEdge)[];
  readonly windowStart: Date;
  readonly windowEnd: Date;
  readonly maxStalenessMs?: number | undefined;
  readonly minSampleCount?: number | undefined;
}

export interface EvaluatedCircuitBreakerOverridesOutput {
  readonly policyVersion: string;
  readonly evaluations: readonly RuntimeCircuitBreakerEvaluation[];
  readonly overridesByEdgeId: ReadonlyMap<string, RuntimeEdgeOverrideOverlay>;
}

interface DedupedIntervalSample {
  readonly id: string;
  readonly value: number;
  readonly startTime: Date;
  readonly endTime: Date;
  readonly observedAt: Date;
  readonly telemetrySourceId: string;
  readonly evidenceId: string | null;
}

function makeRejectedCircuitBreakerEvaluation(params: {
  readonly edgeId?: string | null;
  readonly callerNodeId?: string | null;
  readonly dependencyNodeId?: string | null;
  readonly callerServiceName: string | null;
  readonly dependencyServiceName: string | null;
  readonly metricUnit?: string | null;
  readonly reason: CircuitBreakerOverrideReason;
  readonly sampleCount?: number;
  readonly telemetrySourceId?: string | null;
  readonly callerMappingConfidence?: number | null;
  readonly dependencyMappingConfidence?: number | null;
  readonly windowStart: Date;
  readonly windowEnd: Date;
  readonly latestObservedAt?: Date | null;
  readonly observedTripCount?: number | null;
  readonly supportingObservationIds?: readonly string[];
  readonly supportingEvidenceIds?: readonly string[];
}): RuntimeCircuitBreakerEvaluation {
  return {
    edgeId: params.edgeId ?? null,
    callerNodeId: params.callerNodeId ?? null,
    dependencyNodeId: params.dependencyNodeId ?? null,
    callerServiceName: params.callerServiceName,
    dependencyServiceName: params.dependencyServiceName,
    metricName: FLUXORA_CIRCUIT_BREAKER_TRIP_COUNT_METRIC,
    metricUnit: params.metricUnit ?? null,
    status: "rejected",
    reason: params.reason,
    observedTripCount: params.observedTripCount ?? null,
    sampleCount: params.sampleCount ?? 0,
    telemetrySourceId: params.telemetrySourceId ?? null,
    callerMappingConfidence: params.callerMappingConfidence ?? null,
    dependencyMappingConfidence: params.dependencyMappingConfidence ?? null,
    windowStart: params.windowStart.toISOString(),
    windowEnd: params.windowEnd.toISOString(),
    latestObservedAt: params.latestObservedAt
      ? params.latestObservedAt.toISOString()
      : null,
    supportingObservationIds: params.supportingObservationIds ?? [],
    supportingEvidenceIds: params.supportingEvidenceIds ?? [],
  };
}

function parseNonNegativeIntegerString(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(?:\.0+)?$/.test(trimmed)) {
    return null;
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || !Number.isSafeInteger(num) || num < 0) {
    return null;
  }
  return num;
}

function toEligibleServiceNodes(
  nodes: readonly (GraphNode | SimulationNode)[],
): GraphNode[] {
  return nodes.filter(
    (n): n is GraphNode =>
      n.nodeType === "service" || n.nodeType === "application",
  );
}

/**
 * Deterministically evaluates `fluxora.circuit_breaker.trip_count` observations
 * against caller/dependency GraphNodes, unique static synchronous `CALLS` edges,
 * monotonic DELTA counter semantics, interval deduplication, and overlap checks.
 */
export function evaluateCircuitBreakerOverrides(
  input: EvaluateCircuitBreakerOverridesInput,
): EvaluatedCircuitBreakerOverridesOutput {
  const maxStalenessMs =
    input.maxStalenessMs ?? DEFAULT_SIMULATION_TELEMETRY_MAX_STALENESS_MS;
  const minSampleCount =
    input.minSampleCount ?? DEFAULT_SIMULATION_TELEMETRY_MIN_SAMPLES;

  const eligibleNodes = toEligibleServiceNodes(input.nodes);

  // Filter strictly to the canonical metric within the evaluation window
  const relevant = input.observations.filter(
    (obs) =>
      obs.metricName === FLUXORA_CIRCUIT_BREAKER_TRIP_COUNT_METRIC &&
      obs.observedAt >= input.windowStart &&
      obs.observedAt <= input.windowEnd,
  );

  // Group deterministically by (callerServiceName, dependencyServiceName)
  const groups = new Map<string, CircuitBreakerObservationCandidate[]>();
  for (const obs of relevant) {
    const callerKey = obs.serviceName?.trim() ?? "";
    const depKey = obs.dependencyServiceName?.trim() ?? "";
    const groupKey = `${callerKey}\u0000${depKey}`;
    const list = groups.get(groupKey);
    if (list) {
      list.push(obs);
    } else {
      groups.set(groupKey, [obs]);
    }
  }

  const sortedGroupKeys = [...groups.keys()].sort();
  const evaluations: RuntimeCircuitBreakerEvaluation[] = [];
  const overridesByEdgeId = new Map<string, RuntimeEdgeOverrideOverlay>();

  for (const groupKey of sortedGroupKeys) {
    const candidates = groups.get(groupKey)!;
    // Sort deterministically so canonical observation ID selection on duplicate delivery is deterministic
    const sortedCandidates = [...candidates].sort((a, b) => {
      const timeDiff = a.observedAt.getTime() - b.observedAt.getTime();
      if (timeDiff !== 0) return timeDiff;
      return a.id.localeCompare(b.id);
    });

    const first = sortedCandidates[0]!;
    const callerServiceName = first.serviceName?.trim() || null;
    const dependencyServiceName = first.dependencyServiceName?.trim() || null;
    const latestAny = sortedCandidates.reduce(
      (max, c) => (c.observedAt > max ? c.observedAt : max),
      sortedCandidates[0]!.observedAt,
    );

    // 1. Caller mapping validation (Step 68 correlation)
    if (first.callerCorrelationMatchType === "ambiguous") {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          callerServiceName,
          dependencyServiceName,
          reason: "ambiguous_caller_mapping",
          telemetrySourceId: first.telemetrySourceId,
          callerMappingConfidence: first.callerMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
        }),
      );
      continue;
    }

    if (!first.nodeId || !callerServiceName) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          callerServiceName,
          dependencyServiceName,
          reason: "unmatched_caller_mapping",
          telemetrySourceId: first.telemetrySourceId,
          callerMappingConfidence: first.callerMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
        }),
      );
      continue;
    }

    if (first.callerMappingConfidence < MIN_SIMULATION_MAPPING_CONFIDENCE) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          callerNodeId: first.nodeId,
          callerServiceName,
          dependencyServiceName,
          reason: "low_mapping_confidence",
          telemetrySourceId: first.telemetrySourceId,
          callerMappingConfidence: first.callerMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
        }),
      );
      continue;
    }

    const callerNodeId = first.nodeId;
    const callerMappingConfidence = first.callerMappingConfidence;

    // 2. Dependency mapping validation (deterministic service-name correlation)
    if (!dependencyServiceName) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          callerNodeId,
          callerServiceName,
          dependencyServiceName: null,
          reason: "unmatched_dependency_mapping",
          telemetrySourceId: first.telemetrySourceId,
          callerMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
        }),
      );
      continue;
    }

    const depCorr = correlateServiceNameToGraphNodes(
      dependencyServiceName,
      eligibleNodes,
    );

    if (depCorr.matchType === "ambiguous") {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          callerNodeId,
          callerServiceName,
          dependencyServiceName,
          reason: "ambiguous_dependency_mapping",
          telemetrySourceId: first.telemetrySourceId,
          callerMappingConfidence,
          dependencyMappingConfidence: depCorr.confidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
        }),
      );
      continue;
    }

    if (
      depCorr.matchType === "unmatched" ||
      depCorr.matchType === "no_graph_snapshot" ||
      !depCorr.nodeId
    ) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          callerNodeId,
          callerServiceName,
          dependencyServiceName,
          reason: "unmatched_dependency_mapping",
          telemetrySourceId: first.telemetrySourceId,
          callerMappingConfidence,
          dependencyMappingConfidence: depCorr.confidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
        }),
      );
      continue;
    }

    if (depCorr.confidence < MIN_SIMULATION_MAPPING_CONFIDENCE) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          callerNodeId,
          dependencyNodeId: depCorr.nodeId,
          callerServiceName,
          dependencyServiceName,
          reason: "low_mapping_confidence",
          telemetrySourceId: first.telemetrySourceId,
          callerMappingConfidence,
          dependencyMappingConfidence: depCorr.confidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
        }),
      );
      continue;
    }

    const dependencyNodeId = depCorr.nodeId;
    const dependencyMappingConfidence = depCorr.confidence;

    // 3. Unique static synchronous CALLS edge resolution
    const matchingEdges = input.edges.filter(
      (e) =>
        e.edgeType === "CALLS" &&
        e.sourceNodeId === callerNodeId &&
        e.targetNodeId === dependencyNodeId,
    );

    if (matchingEdges.length === 0) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          callerNodeId,
          dependencyNodeId,
          callerServiceName,
          dependencyServiceName,
          reason: "missing_static_edge",
          telemetrySourceId: first.telemetrySourceId,
          callerMappingConfidence,
          dependencyMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
        }),
      );
      continue;
    }

    if (matchingEdges.length > 1) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          callerNodeId,
          dependencyNodeId,
          callerServiceName,
          dependencyServiceName,
          reason: "ambiguous_static_edge",
          telemetrySourceId: first.telemetrySourceId,
          callerMappingConfidence,
          dependencyMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
        }),
      );
      continue;
    }

    const staticEdge = matchingEdges[0]!;
    const staticMeta = extractSimulationEdgeMetadata(staticEdge.metadata);

    if (staticMeta.sync === false) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          edgeId: staticEdge.id,
          callerNodeId,
          dependencyNodeId,
          callerServiceName,
          dependencyServiceName,
          reason: "non_synchronous_edge",
          telemetrySourceId: first.telemetrySourceId,
          callerMappingConfidence,
          dependencyMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
        }),
      );
      continue;
    }

    // 4. Counter semantics, interval validation, and duplicate/overlap checks
    let firstRejectionReason: CircuitBreakerOverrideReason | null = null;
    const dedupedByInterval = new Map<string, DedupedIntervalSample>();
    let intervalConflict = false;

    for (const obs of sortedCandidates) {
      if (obs.telemetrySourceStatus !== "active") {
        firstRejectionReason ??= "inactive_telemetry_source";
        continue;
      }

      if (
        obs.signalType !== "metric" ||
        obs.metricKind !== "sum" ||
        obs.aggregationTemporality !== "delta" ||
        obs.isMonotonic !== true
      ) {
        firstRejectionReason ??= "invalid_metric_semantics";
        continue;
      }

      if (obs.metricUnit !== "1") {
        firstRejectionReason ??= "incompatible_unit";
        continue;
      }

      const num = parseNonNegativeIntegerString(obs.value);
      if (num === null) {
        firstRejectionReason ??= "invalid_numeric_value";
        continue;
      }

      if (
        !(obs.startTime instanceof Date) ||
        Number.isNaN(obs.startTime.getTime()) ||
        !(obs.endTime instanceof Date) ||
        Number.isNaN(obs.endTime.getTime()) ||
        obs.endTime < obs.startTime
      ) {
        firstRejectionReason ??= "invalid_interval";
        continue;
      }

      const intervalKey = `${obs.telemetrySourceId}\u0000${callerServiceName}\u0000${dependencyServiceName}\u0000${obs.startTime.toISOString()}\u0000${obs.endTime.toISOString()}`;
      const existing = dedupedByInterval.get(intervalKey);
      if (existing) {
        if (existing.value !== num) {
          intervalConflict = true;
          firstRejectionReason = "conflicting_duplicate_interval";
          break;
        }
        // Identical duplicate delivery: keep original canonical observation ID
        continue;
      }

      dedupedByInterval.set(intervalKey, {
        id: obs.id,
        value: num,
        startTime: obs.startTime,
        endTime: obs.endTime,
        observedAt: obs.observedAt,
        telemetrySourceId: obs.telemetrySourceId,
        evidenceId: obs.callerCorrelationEvidenceId,
      });
    }

    if (intervalConflict) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          edgeId: staticEdge.id,
          callerNodeId,
          dependencyNodeId,
          callerServiceName,
          dependencyServiceName,
          metricUnit: "1",
          reason: "conflicting_duplicate_interval",
          telemetrySourceId: first.telemetrySourceId,
          callerMappingConfidence,
          dependencyMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
        }),
      );
      continue;
    }

    const dedupedSamples = [...dedupedByInterval.values()].sort((a, b) => {
      const startDiff = a.startTime.getTime() - b.startTime.getTime();
      if (startDiff !== 0) return startDiff;
      const endDiff = a.endTime.getTime() - b.endTime.getTime();
      if (endDiff !== 0) return endDiff;
      return a.id.localeCompare(b.id);
    });

    if (dedupedSamples.length === 0) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          edgeId: staticEdge.id,
          callerNodeId,
          dependencyNodeId,
          callerServiceName,
          dependencyServiceName,
          reason: firstRejectionReason ?? "missing_metrics",
          telemetrySourceId: first.telemetrySourceId,
          callerMappingConfidence,
          dependencyMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
        }),
      );
      continue;
    }

    // Reject overlapping intervals that could double-count trips
    let hasOverlap = false;
    for (let i = 1; i < dedupedSamples.length; i++) {
      if (
        dedupedSamples[i - 1]!.endTime.getTime() >
        dedupedSamples[i]!.startTime.getTime()
      ) {
        hasOverlap = true;
        break;
      }
    }

    if (hasOverlap) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          edgeId: staticEdge.id,
          callerNodeId,
          dependencyNodeId,
          callerServiceName,
          dependencyServiceName,
          metricUnit: "1",
          reason: "overlapping_intervals",
          sampleCount: dedupedSamples.length,
          telemetrySourceId: dedupedSamples[0]!.telemetrySourceId,
          callerMappingConfidence,
          dependencyMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestAny,
          supportingObservationIds: dedupedSamples.map((s) => s.id).sort(),
        }),
      );
      continue;
    }

    // 5. Freshness and sample-count checks
    const latestValid = dedupedSamples.reduce(
      (max, s) => (s.observedAt > max ? s.observedAt : max),
      dedupedSamples[0]!.observedAt,
    );
    const minFreshAt = new Date(input.windowEnd.getTime() - maxStalenessMs);
    if (latestValid < minFreshAt) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          edgeId: staticEdge.id,
          callerNodeId,
          dependencyNodeId,
          callerServiceName,
          dependencyServiceName,
          metricUnit: "1",
          reason: "stale_telemetry",
          sampleCount: dedupedSamples.length,
          telemetrySourceId: dedupedSamples[0]!.telemetrySourceId,
          callerMappingConfidence,
          dependencyMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestValid,
          supportingObservationIds: dedupedSamples.map((s) => s.id).sort(),
        }),
      );
      continue;
    }

    if (dedupedSamples.length < minSampleCount) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          edgeId: staticEdge.id,
          callerNodeId,
          dependencyNodeId,
          callerServiceName,
          dependencyServiceName,
          metricUnit: "1",
          reason: "insufficient_samples",
          sampleCount: dedupedSamples.length,
          telemetrySourceId: dedupedSamples[0]!.telemetrySourceId,
          callerMappingConfidence,
          dependencyMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestValid,
          supportingObservationIds: dedupedSamples.map((s) => s.id).sort(),
        }),
      );
      continue;
    }

    const totalTripCount = dedupedSamples.reduce((sum, s) => sum + s.value, 0);
    const supportingObservationIds = dedupedSamples
      .map((s) => s.id)
      .sort()
      .slice(0, 50);
    const supportingEvidenceIds = [
      ...new Set(
        dedupedSamples
          .map((s) => s.evidenceId)
          .filter((id): id is string => id !== null),
      ),
    ].sort();

    // Zero trips do NOT establish absence of a circuit breaker
    if (totalTripCount === 0) {
      evaluations.push(
        makeRejectedCircuitBreakerEvaluation({
          edgeId: staticEdge.id,
          callerNodeId,
          dependencyNodeId,
          callerServiceName,
          dependencyServiceName,
          metricUnit: "1",
          reason: "zero_trip_count",
          observedTripCount: 0,
          sampleCount: dedupedSamples.length,
          telemetrySourceId: dedupedSamples[0]!.telemetrySourceId,
          callerMappingConfidence,
          dependencyMappingConfidence,
          windowStart: input.windowStart,
          windowEnd: input.windowEnd,
          latestObservedAt: latestValid,
          supportingObservationIds,
          supportingEvidenceIds,
        }),
      );
      continue;
    }

    // 6. Positive trip count vs. static GraphEdge metadata
    if (staticMeta.hasCircuitBreaker === false) {
      evaluations.push({
        edgeId: staticEdge.id,
        callerNodeId,
        dependencyNodeId,
        callerServiceName,
        dependencyServiceName,
        metricName: FLUXORA_CIRCUIT_BREAKER_TRIP_COUNT_METRIC,
        metricUnit: "1",
        status: "conflict",
        reason: "static_false_conflict",
        observedTripCount: totalTripCount,
        sampleCount: dedupedSamples.length,
        telemetrySourceId: dedupedSamples[0]!.telemetrySourceId,
        callerMappingConfidence,
        dependencyMappingConfidence,
        windowStart: input.windowStart.toISOString(),
        windowEnd: input.windowEnd.toISOString(),
        latestObservedAt: latestValid.toISOString(),
        supportingObservationIds,
        supportingEvidenceIds,
      });
      continue;
    }

    const isCorroborated = staticMeta.hasCircuitBreaker === true;
    const evaluation: RuntimeCircuitBreakerEvaluation = {
      edgeId: staticEdge.id,
      callerNodeId,
      dependencyNodeId,
      callerServiceName,
      dependencyServiceName,
      metricName: FLUXORA_CIRCUIT_BREAKER_TRIP_COUNT_METRIC,
      metricUnit: "1",
      status: isCorroborated ? "corroborated" : "applied",
      reason: isCorroborated
        ? "corroborated_static_true"
        : "applied_runtime_trip_count",
      observedTripCount: totalTripCount,
      sampleCount: dedupedSamples.length,
      telemetrySourceId: dedupedSamples[0]!.telemetrySourceId,
      callerMappingConfidence,
      dependencyMappingConfidence,
      windowStart: input.windowStart.toISOString(),
      windowEnd: input.windowEnd.toISOString(),
      latestObservedAt: latestValid.toISOString(),
      supportingObservationIds,
      supportingEvidenceIds,
    };

    evaluations.push(evaluation);
    overridesByEdgeId.set(staticEdge.id, {
      edgeId: staticEdge.id,
      hasCircuitBreakerOverride: true,
      evaluation,
    });
  }

  return {
    policyVersion: RUNTIME_OVERRIDE_POLICY_VERSION,
    evaluations,
    overridesByEdgeId,
  };
}

/**
 * Loads bounded, tenant-scoped `fluxora.circuit_breaker.trip_count` observations
 * and evaluates deterministic circuit-breaker overrides within an active `withTenant` transaction.
 */
export async function loadCircuitBreakerOverridesForSimulationTx(
  client: pg.PoolClient,
  params: {
    readonly repositoryId: string;
    readonly analysisRunId: string;
    readonly nodes: readonly (GraphNode | SimulationNode)[];
    readonly edges: readonly (GraphEdge | SimulationEdge)[];
    readonly windowMs?: number | undefined;
    readonly maxStalenessMs?: number | undefined;
    readonly minSampleCount?: number | undefined;
    readonly asOf?: Date | undefined;
  },
): Promise<EvaluatedCircuitBreakerOverridesOutput> {
  const windowEnd = params.asOf ?? new Date();
  const windowMs = Math.min(
    MAX_SIMULATION_TELEMETRY_WINDOW_MS,
    Math.max(1, params.windowMs ?? DEFAULT_SIMULATION_TELEMETRY_WINDOW_MS),
  );
  const windowStart = new Date(windowEnd.getTime() - windowMs);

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
    const srcId =
      typeof meta.telemetrySourceId === "string" ? meta.telemetrySourceId : "";
    const svcName = typeof meta.serviceName === "string" ? meta.serviceName : "";
    const nodeId = typeof meta.nodeId === "string" ? meta.nodeId : "";
    const matchType =
      typeof meta.matchType === "string" ? meta.matchType : null;
    if (srcId && svcName && nodeId) {
      correlationByKey.set(`${srcId}:${svcName}:${nodeId}`, {
        evidenceId: row.id,
        confidence: Number(row.confidence),
        matchType,
      });
    } else if (srcId && svcName && matchType === "ambiguous") {
      correlationByKey.set(`${srcId}:${svcName}:ambiguous`, {
        evidenceId: row.id,
        confidence: Number(row.confidence),
        matchType,
      });
    }
  }

  // 2. Bounded indexed query over public.observations for circuit-breaker trip counts
  const obsRes = await client.query<{
    id: string;
    telemetry_source_id: string;
    telemetry_source_status: string;
    repository_id: string;
    node_id: string | null;
    service_name: string | null;
    dependency_service_name: string | null;
    metric_name: string;
    metric_unit: string | null;
    value: string;
    signal_type: TelemetrySignalType | null;
    metric_kind: TelemetryMetricKind | null;
    aggregation_temporality: TelemetryAggregationTemporality | null;
    is_monotonic: boolean | null;
    start_time: Date | null;
    end_time: Date | null;
    observed_at: Date;
  }>(
    `SELECT o.id, o.telemetry_source_id, ts.status AS telemetry_source_status,
            o.repository_id, o.node_id, o.service_name, o.dependency_service_name,
            o.metric_name, o.metric_unit, o.value::text AS value,
            o.signal_type, o.metric_kind, o.aggregation_temporality, o.is_monotonic,
            o.start_time, o.end_time, o.observed_at
     FROM public.observations o
     JOIN public.telemetry_sources ts ON ts.id = o.telemetry_source_id
     WHERE o.repository_id = $1::uuid
       AND o.metric_name = $2
       AND o.observed_at >= $3::timestamptz
       AND o.observed_at <= $4::timestamptz
     ORDER BY o.observed_at DESC, o.id DESC
     LIMIT $5`,
    [
      params.repositoryId,
      FLUXORA_CIRCUIT_BREAKER_TRIP_COUNT_METRIC,
      windowStart.toISOString(),
      windowEnd.toISOString(),
      MAX_SIMULATION_OBSERVATION_ROWS,
    ],
  );

  const candidates: CircuitBreakerObservationCandidate[] = obsRes.rows.map(
    (r) => {
      const svcName = r.service_name?.trim() ?? "";
      const corr = r.node_id && svcName
        ? correlationByKey.get(`${r.telemetry_source_id}:${svcName}:${r.node_id}`)
        : svcName
          ? correlationByKey.get(`${r.telemetry_source_id}:${svcName}:ambiguous`)
          : undefined;

      return {
        id: r.id,
        telemetrySourceId: r.telemetry_source_id,
        telemetrySourceStatus: r.telemetry_source_status,
        repositoryId: r.repository_id,
        nodeId: r.node_id,
        serviceName: r.service_name,
        dependencyServiceName: r.dependency_service_name,
        metricName: r.metric_name,
        metricUnit: r.metric_unit,
        value: r.value,
        signalType: r.signal_type,
        metricKind: r.metric_kind,
        aggregationTemporality: r.aggregation_temporality,
        isMonotonic: r.is_monotonic,
        startTime: r.start_time,
        endTime: r.end_time,
        observedAt: r.observed_at,
        callerMappingConfidence: corr?.confidence ?? 0,
        callerCorrelationMatchType: corr?.matchType ?? null,
        callerCorrelationEvidenceId: corr?.evidenceId ?? null,
      };
    },
  );

  return evaluateCircuitBreakerOverrides({
    observations: candidates,
    nodes: params.nodes,
    edges: params.edges,
    windowStart,
    windowEnd,
    maxStalenessMs: params.maxStalenessMs,
    minSampleCount: params.minSampleCount,
  });
}
