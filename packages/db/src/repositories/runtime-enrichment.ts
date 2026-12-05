/**
 * @file runtime-enrichment.ts
 * Deterministic runtime span reconstruction, static-edge corroboration,
 * runtime-only relationship discovery, and bounded confidence scoring
 * for Phase 10 Step 69 (Runtime Graph Confidence Enrichment).
 */

import {
  RUNTIME_ENRICHMENT_POLICY_VERSION,
  type CreateEvidenceInput,
  type ReconstructedServiceCall,
  type ReconstructedSpan,
  type RuntimeEdgeEnrichment,
  type RuntimeEdgeRelationshipCategory,
  type RuntimeEnrichmentResult,
  type TelemetrySpanKind,
  type TelemetrySpanStatusCode,
} from "@fluxora/shared-types";
import type pg from "pg";

import { withTenant } from "../tenant.ts";
import { EvidenceWriter } from "./evidence-writer.ts";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Minimum Step 68 node-mapping heuristic score required to accept a span endpoint. */
export const MIN_MAPPING_CONFIDENCE = 0.7;
/** Maximum runtime heuristic score for runtime-only edges (never 1.0 without static code proof). */
export const RUNTIME_ONLY_CONFIDENCE_CAP = 0.9;
/** Maximum effective heuristic score for runtime-corroborated static edges (unless static was already 1.0). */
export const CORROBORATED_CONFIDENCE_CAP = 0.99;
/** Half-life parameter k in s(T) = T / (T + k) for independent trace saturation. */
export const TRACE_SATURATION_HALF_LIFE = 2;
/** Maximum number of distinct traces loaded per keyset-paginated batch in enrichRuntimeGraphTx. */
export const TRACE_BATCH_SIZE = 250;
/** Hard upper bound on observation rows accepted for a single trace before deferring it. */
export const MAX_OBSERVATIONS_PER_TRACE = 10_000;
/** Hard upper bound on observation rows loaded per SQL query batch in enrichRuntimeGraphTx. */
export const MAX_OBSERVATIONS_PER_BATCH = 25_000;

export class RuntimeEnrichmentValidationError extends Error {
  readonly code = "invalid_input";
  constructor(message: string) {
    super(message);
    this.name = "RuntimeEnrichmentValidationError";
  }
}

export interface TraceObservationRow {
  readonly id: string;
  readonly telemetrySourceId: string;
  readonly repositoryId: string;
  readonly nodeId: string | null;
  readonly serviceName: string | null;
  readonly traceId: string | null;
  readonly spanId: string | null;
  readonly parentSpanId: string | null;
  readonly spanKind: TelemetrySpanKind | null;
  readonly spanStatusCode: TelemetrySpanStatusCode | null;
  readonly startTime: Date | null;
  readonly endTime: Date | null;
  readonly observedAt: Date;
  readonly mappingConfidence: number;
}

export interface SpanReconstructionOutput {
  readonly spans: readonly ReconstructedSpan[];
  readonly rejectedSpanCount: number;
}

export interface EnrichRuntimeGraphInput {
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly analysisRunId?: string | undefined;
  readonly windowStart?: Date | undefined;
  readonly windowEnd?: Date | undefined;
  readonly maxObservationsPerTrace?: number | undefined;
  readonly maxObservationsPerBatch?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

interface RuntimeEdgeEnrichmentRow {
  id: string;
  repository_id: string;
  analysis_run_id: string;
  source_node_id: string;
  target_node_id: string;
  edge_type: string;
  matched_static_edge_id: string | null;
  relationship_category: RuntimeEdgeRelationshipCategory;
  provenance: "runtime-observed";
  statically_verified: boolean;
  static_confidence: number | null;
  effective_confidence: number;
  runtime_confidence: number;
  observation_count: number;
  distinct_trace_count: number;
  distinct_span_count: number;
  error_span_count: number;
  telemetry_source_ids: string[];
  correlation_policy_version: string;
  first_observed_at: Date;
  last_observed_at: Date;
  metadata: Record<string, unknown>;
  created_at: Date;
  updated_at: Date;
}

function roundConfidence(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/**
 * Deterministic bounded runtime confidence policy (`runtime-enrichment-v1`).
 *
 * NOTE: All confidence values produced by this policy (and Step 68's 0.95 exact /
 * 0.75 normalized mapping scores) are deterministic, bounded heuristic scores
 * in [0, 1] — NOT calibrated statistical probabilities.
 *
 * Uses independent distinct trace count `T` (immune to duplicate observation rows
 * and duplicate span deliveries) and endpoint mapping score `q_min`:
 *   s(T) = T / (T + 2)   (monotonically increasing diminishing-returns saturation)
 *   C_runtime = min(0.90, q_min * s(T))
 */
export function computeRuntimeConfidence(
  distinctTraceCount: number,
  minMappingConfidence: number,
): number {
  if (
    !Number.isFinite(distinctTraceCount) ||
    distinctTraceCount <= 0 ||
    !Number.isFinite(minMappingConfidence) ||
    minMappingConfidence < MIN_MAPPING_CONFIDENCE
  ) {
    return 0;
  }
  const normalizedQuality = Math.min(1.0, Math.max(0.0, minMappingConfidence));
  const traceStrength =
    distinctTraceCount / (distinctTraceCount + TRACE_SATURATION_HALF_LIFE);
  return roundConfidence(
    Math.min(RUNTIME_ONLY_CONFIDENCE_CAP, normalizedQuality * traceStrength),
  );
}

/**
 * Deterministic effective heuristic score for a runtime-corroborated static edge:
 *   C_combined = 1 - (1 - C_static) * (1 - C_runtime)
 * Uses a noisy-OR-form monotonic algebraic combiner (without claiming statistical
 * independence of probabilities) to reward corroboration while:
 * - preserving the original `staticConfidence` floor (never decreases), and
 * - capping at 0.99 unless original `staticConfidence` was already 1.0.
 */
export function computeCorroboratedEffectiveConfidence(
  staticConfidence: number,
  runtimeConfidence: number,
): number {
  const s = Math.min(1.0, Math.max(0.0, staticConfidence));
  const r = Math.min(RUNTIME_ONLY_CONFIDENCE_CAP, Math.max(0.0, runtimeConfidence));
  if (r <= 0) {
    return roundConfidence(s);
  }
  const combined = 1 - (1 - s) * (1 - r);
  const capped = s >= 1.0 ? 1.0 : Math.min(CORROBORATED_CONFIDENCE_CAP, combined);
  return roundConfidence(Math.max(s, capped));
}

/**
 * Defines which parent -> child spanKind combinations represent valid OpenTelemetry
 * synchronous cross-service `CALLS` boundaries:
 * - `client -> server`: synchronous RPC / HTTP cross-service call (`CALLS`)
 * - `server -> server`: cross-service RPC when the caller propagated W3C traceparent
 *   without emitting a client-side span (only across distinct mapped services, `CALLS`)
 *
 * Asynchronous `producer -> consumer` messaging is explicitly deferred rather than
 * misrepresented as synchronous `CALLS` (static graph models events via `EMITS_EVENT` /
 * `CONSUMES_EVENT` through event nodes).
 *
 * Strictly rejects `internal`, `unspecified`, `producer -> consumer`, `consumer -> server`,
 * `server -> client`, and `* -> internal` / `* -> client` pairs so network calls are never
 * inferred from arbitrary parent-child relationships or misclassified as synchronous RPCs.
 */
export function isAcceptedCrossServiceSpanPair(
  parentKind: TelemetrySpanKind,
  childKind: TelemetrySpanKind,
): boolean {
  return (
    (parentKind === "client" && childKind === "server") ||
    (parentKind === "server" && childKind === "server")
  );
}

/**
 * Deterministically reconstructs unique logical spans from Step 68 observation rows
 * (which store multiple metric rows per span and may contain duplicate deliveries).
 * Rejects spans missing traceId/spanId or having conflicting identity/parent/node fields.
 */
export function reconstructSpansFromObservations(
  rows: readonly TraceObservationRow[],
): SpanReconstructionOutput {
  const groups = new Map<string, TraceObservationRow[]>();
  let rejectedSpanCount = 0;

  for (const row of rows) {
    const traceId = row.traceId?.trim() ?? "";
    const spanId = row.spanId?.trim() ?? "";
    if (traceId.length === 0 || spanId.length === 0) {
      rejectedSpanCount++;
      continue;
    }
    const key = `${traceId}\u0000${spanId}`;
    const list = groups.get(key);
    if (list) {
      list.push(row);
    } else {
      groups.set(key, [row]);
    }
  }

  const spans: ReconstructedSpan[] = [];
  const sortedKeys = [...groups.keys()].sort();

  for (const key of sortedKeys) {
    const group = groups.get(key)!;
    const first = group[0]!;
    const traceId = first.traceId!.trim();
    const spanId = first.spanId!.trim();

    let consistent = true;
    const serviceNames = new Set<string>();
    const parentSpanIds = new Set<string | null>();
    const spanKinds = new Set<TelemetrySpanKind>();
    const nonNullNodes = new Map<string, number>();

    let statusCode: TelemetrySpanStatusCode = "unset";
    let startTime = first.startTime ?? first.observedAt;
    let endTime = first.endTime ?? first.observedAt;

    for (const row of group) {
      const svc = row.serviceName?.trim() ?? "";
      if (svc.length === 0) {
        consistent = false;
        break;
      }
      serviceNames.add(svc);
      const parent = row.parentSpanId?.trim();
      parentSpanIds.add(parent && parent.length > 0 ? parent : null);
      spanKinds.add(row.spanKind ?? "unspecified");

      if (row.nodeId !== null) {
        const prevConf = nonNullNodes.get(row.nodeId);
        if (prevConf === undefined || row.mappingConfidence > prevConf) {
          nonNullNodes.set(row.nodeId, row.mappingConfidence);
        }
      }

      if (row.spanStatusCode === "error") {
        statusCode = "error";
      } else if (row.spanStatusCode === "ok" && statusCode === "unset") {
        statusCode = "ok";
      }

      const rowStart = row.startTime ?? row.observedAt;
      const rowEnd = row.endTime ?? row.observedAt;
      if (rowStart < startTime) startTime = rowStart;
      if (rowEnd > endTime) endTime = rowEnd;
    }

    if (
      !consistent ||
      serviceNames.size !== 1 ||
      parentSpanIds.size !== 1 ||
      spanKinds.size !== 1 ||
      nonNullNodes.size > 1
    ) {
      rejectedSpanCount++;
      continue;
    }

    const [nodeId, mappingConfidence] =
      nonNullNodes.size === 1 ? [...nonNullNodes.entries()][0]! : [null, 0];

    spans.push({
      traceId,
      spanId,
      parentSpanId: [...parentSpanIds][0]!,
      serviceName: [...serviceNames][0]!,
      nodeId,
      mappingConfidence,
      telemetrySourceId: first.telemetrySourceId,
      spanKind: [...spanKinds][0]!,
      spanStatusCode: statusCode,
      startTime,
      endTime,
      observationCount: group.length,
    });
  }

  return { spans, rejectedSpanCount };
}

/**
 * Reconstructs distinct cross-service calls from reconstructed spans within each trace.
 * Never infers calls from trace co-occurrence without an explicit valid parent-child link,
 * never creates self-edges, and never double-counts same-service client/internal wrappers.
 */
export function reconstructServiceCallsFromSpans(
  spans: readonly ReconstructedSpan[],
): readonly ReconstructedServiceCall[] {
  const byTrace = new Map<string, ReconstructedSpan[]>();
  for (const span of spans) {
    const list = byTrace.get(span.traceId);
    if (list) {
      list.push(span);
    } else {
      byTrace.set(span.traceId, [span]);
    }
  }

  interface CallAccumulator {
    sourceNodeId: string;
    targetNodeId: string;
    distinctTraceIds: Set<string>;
    distinctSpanIds: Set<string>;
    errorSpanIds: Set<string>;
    observationCount: number;
    telemetrySourceIds: Set<string>;
    minMappingConfidence: number;
    firstObservedAt: Date;
    lastObservedAt: Date;
  }

  const calls = new Map<string, CallAccumulator>();

  for (const [traceId, traceSpans] of byTrace.entries()) {
    const spanById = new Map<string, ReconstructedSpan>();
    for (const s of traceSpans) {
      spanById.set(s.spanId, s);
    }

    for (const child of traceSpans) {
      if (child.parentSpanId === null) {
        continue;
      }
      const parent = spanById.get(child.parentSpanId);
      if (!parent) {
        continue;
      }
      if (parent.nodeId === null || child.nodeId === null) {
        continue;
      }
      if (
        parent.mappingConfidence < MIN_MAPPING_CONFIDENCE ||
        child.mappingConfidence < MIN_MAPPING_CONFIDENCE
      ) {
        continue;
      }
      if (parent.nodeId === child.nodeId) {
        continue;
      }
      if (!isAcceptedCrossServiceSpanPair(parent.spanKind, child.spanKind)) {
        continue;
      }

      const key = `${parent.nodeId}->${child.nodeId}`;
      const compositeSpanId = `${traceId}:${child.spanId}`;
      let acc = calls.get(key);
      if (!acc) {
        acc = {
          sourceNodeId: parent.nodeId,
          targetNodeId: child.nodeId,
          distinctTraceIds: new Set<string>(),
          distinctSpanIds: new Set<string>(),
          errorSpanIds: new Set<string>(),
          observationCount: 0,
          telemetrySourceIds: new Set<string>(),
          minMappingConfidence: Math.min(
            parent.mappingConfidence,
            child.mappingConfidence,
          ),
          firstObservedAt: child.startTime,
          lastObservedAt: child.endTime,
        };
        calls.set(key, acc);
      }

      acc.distinctTraceIds.add(traceId);
      acc.distinctSpanIds.add(compositeSpanId);
      if (child.spanStatusCode === "error") {
        acc.errorSpanIds.add(compositeSpanId);
      }
      acc.observationCount += child.observationCount;
      acc.telemetrySourceIds.add(parent.telemetrySourceId);
      acc.telemetrySourceIds.add(child.telemetrySourceId);
      acc.minMappingConfidence = Math.min(
        acc.minMappingConfidence,
        parent.mappingConfidence,
        child.mappingConfidence,
      );
      if (child.startTime < acc.firstObservedAt) {
        acc.firstObservedAt = child.startTime;
      }
      if (child.endTime > acc.lastObservedAt) {
        acc.lastObservedAt = child.endTime;
      }
    }
  }

  return [...calls.values()]
    .map((acc): ReconstructedServiceCall => ({
      sourceNodeId: acc.sourceNodeId,
      targetNodeId: acc.targetNodeId,
      edgeType: "CALLS",
      distinctTraceIds: [...acc.distinctTraceIds].sort(),
      distinctSpanIds: [...acc.distinctSpanIds].sort(),
      observationCount: acc.observationCount,
      errorSpanCount: acc.errorSpanIds.size,
      telemetrySourceIds: [...acc.telemetrySourceIds].sort(),
      minMappingConfidence: acc.minMappingConfidence,
      firstObservedAt: acc.firstObservedAt,
      lastObservedAt: acc.lastObservedAt,
    }))
    .sort((a, b) =>
      `${a.sourceNodeId}:${a.targetNodeId}`.localeCompare(
        `${b.sourceNodeId}:${b.targetNodeId}`,
      ),
    );
}

function mapEnrichmentRow(row: RuntimeEdgeEnrichmentRow): RuntimeEdgeEnrichment {
  return {
    id: row.id,
    repositoryId: row.repository_id,
    analysisRunId: row.analysis_run_id,
    sourceNodeId: row.source_node_id,
    targetNodeId: row.target_node_id,
    edgeType: row.edge_type,
    matchedStaticEdgeId: row.matched_static_edge_id,
    relationshipCategory: row.relationship_category,
    provenance: row.provenance,
    staticallyVerified: row.statically_verified,
    staticConfidence: row.static_confidence,
    effectiveConfidence: row.effective_confidence,
    runtimeConfidence: row.runtime_confidence,
    observationCount: row.observation_count,
    distinctTraceCount: row.distinct_trace_count,
    distinctSpanCount: row.distinct_span_count,
    errorSpanCount: row.error_span_count,
    telemetrySourceIds: row.telemetry_source_ids ?? [],
    correlationPolicyVersion: row.correlation_policy_version,
    firstObservedAt: row.first_observed_at,
    lastObservedAt: row.last_observed_at,
    metadata: row.metadata ?? {},
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Runs deterministic runtime graph enrichment for a repository's AnalysisRun
 * within a tenant-scoped PostgreSQL transaction.
 */
export async function enrichRuntimeGraph(
  pool: pg.Pool,
  input: EnrichRuntimeGraphInput,
): Promise<RuntimeEnrichmentResult> {
  input.signal?.throwIfAborted();
  if (!UUID_REGEX.test(input.organizationId)) {
    throw new RuntimeEnrichmentValidationError("Invalid organizationId UUID.");
  }
  if (!UUID_REGEX.test(input.repositoryId)) {
    throw new RuntimeEnrichmentValidationError("Invalid repositoryId UUID.");
  }
  if (
    input.analysisRunId !== undefined &&
    !UUID_REGEX.test(input.analysisRunId)
  ) {
    throw new RuntimeEnrichmentValidationError("Invalid analysisRunId UUID.");
  }

  return withTenant(pool, input.organizationId, async (client) => {
    return enrichRuntimeGraphTx(client, input);
  });
}

/**
 * Transaction-scoped runtime graph enrichment using an active tenant-configured PoolClient.
 */
export async function enrichRuntimeGraphTx(
  client: pg.PoolClient,
  input: EnrichRuntimeGraphInput,
): Promise<RuntimeEnrichmentResult> {
  input.signal?.throwIfAborted();
  const maxObservationsPerTrace =
    input.maxObservationsPerTrace ?? MAX_OBSERVATIONS_PER_TRACE;
  const maxObservationsPerBatch =
    input.maxObservationsPerBatch ?? MAX_OBSERVATIONS_PER_BATCH;

  if (
    !Number.isInteger(maxObservationsPerTrace) ||
    maxObservationsPerTrace < 1 ||
    maxObservationsPerTrace > MAX_OBSERVATIONS_PER_TRACE
  ) {
    throw new RuntimeEnrichmentValidationError(
      `maxObservationsPerTrace must be an integer between 1 and ${MAX_OBSERVATIONS_PER_TRACE}.`,
    );
  }
  if (
    !Number.isInteger(maxObservationsPerBatch) ||
    maxObservationsPerBatch < maxObservationsPerTrace ||
    maxObservationsPerBatch > MAX_OBSERVATIONS_PER_BATCH
  ) {
    throw new RuntimeEnrichmentValidationError(
      `maxObservationsPerBatch must be an integer between maxObservationsPerTrace (${maxObservationsPerTrace}) and ${MAX_OBSERVATIONS_PER_BATCH}.`,
    );
  }

  // 1. Resolve target AnalysisRun within the repository
  let analysisRunId = input.analysisRunId ?? null;
  if (analysisRunId === null) {
    const runRes = await client.query<{ id: string }>(
      `SELECT ar.id
       FROM public.analysis_runs ar
       JOIN public.repository_snapshots rs ON rs.id = ar.snapshot_id
       WHERE rs.repository_id = $1::uuid
         AND ar.status IN ('completed', 'partial')
       ORDER BY COALESCE(ar.completed_at, ar.created_at) DESC, ar.id DESC
       LIMIT 1`,
      [input.repositoryId],
    );
    analysisRunId = runRes.rows[0]?.id ?? null;
  } else {
    const verifyRunRes = await client.query<{ id: string }>(
      `SELECT ar.id
       FROM public.analysis_runs ar
       JOIN public.repository_snapshots rs ON rs.id = ar.snapshot_id
       WHERE ar.id = $1::uuid
         AND rs.repository_id = $2::uuid`,
      [analysisRunId, input.repositoryId],
    );
    if (!verifyRunRes.rows[0]) {
      throw new RuntimeEnrichmentValidationError(
        "AnalysisRun not found for the specified repository.",
      );
    }
  }

  if (analysisRunId === null) {
    throw new RuntimeEnrichmentValidationError(
      "No completed or partial AnalysisRun exists for the repository.",
    );
  }

  // Serialize concurrent enrichments for the same AnalysisRun so stale snapshots
  // cannot overwrite newer enrichment summaries or diverge from Evidence.
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtext('runtime_enrichment:' || $1::text))`,
    [analysisRunId],
  );

  // 2. Load eligible GraphNodes in this AnalysisRun
  const nodesRes = await client.query<{ id: string }>(
    `SELECT id FROM public.graph_nodes WHERE analysis_run_id = $1::uuid`,
    [analysisRunId],
  );
  const runNodeIds = new Set(nodesRes.rows.map((r) => r.id));

  // 3. Load Step 68 telemetry_correlation confidence per (telemetrySourceId, serviceName, nodeId)
  const corrRes = await client.query<{
    confidence: number;
    metadata: Record<string, unknown>;
  }>(
    `SELECT confidence, metadata
     FROM public.evidence
     WHERE analysis_run_id = $1::uuid
       AND subject_type = 'telemetry_correlation'`,
    [analysisRunId],
  );
  const correlationConfidenceMap = new Map<string, number>();
  for (const row of corrRes.rows) {
    const meta = row.metadata ?? {};
    const srcId = typeof meta.telemetrySourceId === "string" ? meta.telemetrySourceId : "";
    const svcName = typeof meta.serviceName === "string" ? meta.serviceName : "";
    const nodeId = typeof meta.nodeId === "string" ? meta.nodeId : "";
    if (srcId && svcName && nodeId) {
      correlationConfidenceMap.set(`${srcId}:${svcName}:${nodeId}`, row.confidence);
    }
  }

  // 4. Load & reconstruct trace observations in bounded keyset-paginated trace batches
  const baseWindowParams: unknown[] = [input.repositoryId];
  let windowSql = "";
  if (input.windowStart) {
    baseWindowParams.push(input.windowStart);
    windowSql += ` AND o.observed_at >= $${baseWindowParams.length}::timestamptz`;
  }
  if (input.windowEnd) {
    baseWindowParams.push(input.windowEnd);
    windowSql += ` AND o.observed_at <= $${baseWindowParams.length}::timestamptz`;
  }

  interface MergedCallAccumulator {
    sourceNodeId: string;
    targetNodeId: string;
    distinctTraceIds: Set<string>;
    distinctSpanIds: Set<string>;
    observationCount: number;
    errorSpanCount: number;
    telemetrySourceIds: Set<string>;
    minMappingConfidence: number;
    firstObservedAt: Date;
    lastObservedAt: Date;
  }

  const mergedCalls = new Map<string, MergedCallAccumulator>();
  let totalReconstructedSpans = 0;
  let totalRejectedSpans = 0;
  let oversizedTraceCount = 0;
  let lastTraceId: string | null = null;

  type ObservationQueryRow = {
    id: string;
    telemetry_source_id: string;
    repository_id: string;
    node_id: string | null;
    service_name: string | null;
    trace_id: string | null;
    span_id: string | null;
    parent_span_id: string | null;
    span_kind: TelemetrySpanKind | null;
    span_status_code: TelemetrySpanStatusCode | null;
    start_time: Date | null;
    end_time: Date | null;
    observed_at: Date;
  };

  const processObservationRows = (rows: readonly ObservationQueryRow[]): void => {
    if (rows.length === 0) {
      return;
    }
    const traceRows: TraceObservationRow[] = rows.map((r) => {
      const validNodeId = r.node_id !== null && runNodeIds.has(r.node_id) ? r.node_id : null;
      const svcName = r.service_name?.trim() ?? "";
      const mappedConf =
        validNodeId !== null && svcName.length > 0
          ? (correlationConfidenceMap.get(
              `${r.telemetry_source_id}:${svcName}:${validNodeId}`,
            ) ?? 0)
          : 0;

      return {
        id: r.id,
        telemetrySourceId: r.telemetry_source_id,
        repositoryId: r.repository_id,
        nodeId: validNodeId,
        serviceName: r.service_name,
        traceId: r.trace_id,
        spanId: r.span_id,
        parentSpanId: r.parent_span_id,
        spanKind: r.span_kind,
        spanStatusCode: r.span_status_code,
        startTime: r.start_time,
        endTime: r.end_time,
        observedAt: r.observed_at,
        mappingConfidence: mappedConf,
      };
    });

    const batchSpans = reconstructSpansFromObservations(traceRows);
    totalReconstructedSpans += batchSpans.spans.length;
    totalRejectedSpans += batchSpans.rejectedSpanCount;

    const batchCalls = reconstructServiceCallsFromSpans(batchSpans.spans);
    for (const bc of batchCalls) {
      const key = `${bc.sourceNodeId}->${bc.targetNodeId}`;
      let acc = mergedCalls.get(key);
      if (!acc) {
        acc = {
          sourceNodeId: bc.sourceNodeId,
          targetNodeId: bc.targetNodeId,
          distinctTraceIds: new Set<string>(),
          distinctSpanIds: new Set<string>(),
          observationCount: 0,
          errorSpanCount: 0,
          telemetrySourceIds: new Set<string>(),
          minMappingConfidence: bc.minMappingConfidence,
          firstObservedAt: bc.firstObservedAt,
          lastObservedAt: bc.lastObservedAt,
        };
        mergedCalls.set(key, acc);
      }
      for (const tid of bc.distinctTraceIds) acc.distinctTraceIds.add(tid);
      for (const sid of bc.distinctSpanIds) acc.distinctSpanIds.add(sid);
      acc.observationCount += bc.observationCount;
      acc.errorSpanCount += bc.errorSpanCount;
      for (const srcId of bc.telemetrySourceIds) acc.telemetrySourceIds.add(srcId);
      acc.minMappingConfidence = Math.min(acc.minMappingConfidence, bc.minMappingConfidence);
      if (bc.firstObservedAt < acc.firstObservedAt) acc.firstObservedAt = bc.firstObservedAt;
      if (bc.lastObservedAt > acc.lastObservedAt) acc.lastObservedAt = bc.lastObservedAt;
    }
  };

  while (true) {
    input.signal?.throwIfAborted();
    const traceBatchParams: unknown[] = [...baseWindowParams];
    let cursorSql = "";
    if (lastTraceId !== null) {
      traceBatchParams.push(lastTraceId);
      cursorSql = ` AND o.trace_id > $${traceBatchParams.length}`;
    }
    traceBatchParams.push(TRACE_BATCH_SIZE);
    const limitParam = `$${traceBatchParams.length}`;

    const traceIdsRes = await client.query<{
      trace_id: string;
      observation_count: number;
    }>(
      `SELECT o.trace_id, COUNT(*)::int AS observation_count
       FROM public.observations o
       WHERE o.repository_id = $1::uuid
         AND o.signal_type = 'trace'
         AND o.trace_id IS NOT NULL
         AND o.span_id IS NOT NULL
         ${windowSql}
         ${cursorSql}
       GROUP BY o.trace_id
       ORDER BY o.trace_id ASC
       LIMIT ${limitParam}`,
      traceBatchParams,
    );

    if (traceIdsRes.rows.length === 0) {
      break;
    }

    lastTraceId = traceIdsRes.rows[traceIdsRes.rows.length - 1]!.trace_id;

    // Partition traces: reject/defer any oversized trace before loading observations
    // so it is never silently truncated and never generates incomplete graph claims.
    const subBatches: string[][] = [];
    let currentSubBatch: string[] = [];
    let currentSubBatchCount = 0;

    for (const row of traceIdsRes.rows) {
      if (row.observation_count > maxObservationsPerTrace) {
        oversizedTraceCount++;
        continue;
      }
      if (
        currentSubBatch.length > 0 &&
        currentSubBatchCount + row.observation_count > maxObservationsPerBatch
      ) {
        subBatches.push(currentSubBatch);
        currentSubBatch = [];
        currentSubBatchCount = 0;
      }
      currentSubBatch.push(row.trace_id);
      currentSubBatchCount += row.observation_count;
    }
    if (currentSubBatch.length > 0) {
      subBatches.push(currentSubBatch);
    }

    for (const subBatchTraceIds of subBatches) {
      input.signal?.throwIfAborted();
      const obsParams: unknown[] = [
        ...baseWindowParams,
        subBatchTraceIds,
        maxObservationsPerBatch + 1,
      ];
      const traceIdsParam = `$${obsParams.length - 1}`;
      const obsLimitParam = `$${obsParams.length}`;

      const obsRes = await client.query<ObservationQueryRow>(
        `SELECT o.id, o.telemetry_source_id, o.repository_id, o.node_id, o.service_name,
                o.trace_id, o.span_id, o.parent_span_id, o.span_kind, o.span_status_code,
                o.start_time, o.end_time, o.observed_at
         FROM public.observations o
         WHERE o.repository_id = $1::uuid
           AND o.signal_type = 'trace'
           AND o.trace_id = ANY(${traceIdsParam}::text[])
           AND o.span_id IS NOT NULL
           ${windowSql}
         ORDER BY o.observed_at ASC, o.id ASC
         LIMIT ${obsLimitParam}`,
        obsParams,
      );

      if (obsRes.rows.length <= maxObservationsPerBatch) {
        processObservationRows(obsRes.rows);
        continue;
      }

      // Concurrent ingestion pushed this sub-batch past maxObservationsPerBatch:
      // re-fetch each trace individually with a hard per-trace bound rather than truncating.
      for (const singleTraceId of subBatchTraceIds) {
        const singleParams: unknown[] = [
          ...baseWindowParams,
          singleTraceId,
          maxObservationsPerTrace + 1,
        ];
        const singleTraceParam = `$${singleParams.length - 1}`;
        const singleLimitParam = `$${singleParams.length}`;

        const singleRes = await client.query<ObservationQueryRow>(
          `SELECT o.id, o.telemetry_source_id, o.repository_id, o.node_id, o.service_name,
                  o.trace_id, o.span_id, o.parent_span_id, o.span_kind, o.span_status_code,
                  o.start_time, o.end_time, o.observed_at
           FROM public.observations o
           WHERE o.repository_id = $1::uuid
             AND o.signal_type = 'trace'
             AND o.trace_id = ${singleTraceParam}
             AND o.span_id IS NOT NULL
             ${windowSql}
           ORDER BY o.observed_at ASC, o.id ASC
           LIMIT ${singleLimitParam}`,
          singleParams,
        );

        if (singleRes.rows.length > maxObservationsPerTrace) {
          oversizedTraceCount++;
          continue;
        }
        processObservationRows(singleRes.rows);
      }
    }

    if (traceIdsRes.rows.length < TRACE_BATCH_SIZE) {
      break;
    }
  }

  const calls: ReconstructedServiceCall[] = [...mergedCalls.values()]
    .map((acc): ReconstructedServiceCall => ({
      sourceNodeId: acc.sourceNodeId,
      targetNodeId: acc.targetNodeId,
      edgeType: "CALLS",
      distinctTraceIds: [...acc.distinctTraceIds].sort(),
      distinctSpanIds: [...acc.distinctSpanIds].sort(),
      observationCount: acc.observationCount,
      errorSpanCount: acc.errorSpanCount,
      telemetrySourceIds: [...acc.telemetrySourceIds].sort(),
      minMappingConfidence: acc.minMappingConfidence,
      firstObservedAt: acc.firstObservedAt,
      lastObservedAt: acc.lastObservedAt,
    }))
    .sort((a, b) =>
      `${a.sourceNodeId}:${a.targetNodeId}`.localeCompare(
        `${b.sourceNodeId}:${b.targetNodeId}`,
      ),
    );

  if (calls.length === 0) {
    return {
      repositoryId: input.repositoryId,
      analysisRunId,
      policyVersion: RUNTIME_ENRICHMENT_POLICY_VERSION,
      reconstructedSpanCount: totalReconstructedSpans,
      rejectedSpanCount: totalRejectedSpans,
      oversizedTraceCount,
      reconstructedCallCount: 0,
      corroboratedCount: 0,
      runtimeOnlyCount: 0,
      enrichments: [],
      evidenceCount: 0,
    };
  }

  // 6. Load existing static CALLS edges for this AnalysisRun
  input.signal?.throwIfAborted();
  const staticEdgesRes = await client.query<{
    id: string;
    source_node_id: string;
    target_node_id: string;
    edge_type: string;
    confidence: number;
  }>(
    `SELECT id, source_node_id, target_node_id, edge_type, confidence
     FROM public.graph_edges
     WHERE analysis_run_id = $1::uuid
       AND edge_type = 'CALLS'`,
    [analysisRunId],
  );

  const staticEdgeByPair = new Map<
    string,
    { id: string; confidence: number; edgeType: string }
  >();
  for (const se of staticEdgesRes.rows) {
    staticEdgeByPair.set(`${se.source_node_id}->${se.target_node_id}`, {
      id: se.id,
      confidence: se.confidence,
      edgeType: se.edge_type,
    });
  }

  // 7. Upsert runtime_edge_enrichments and write immutable Evidence
  input.signal?.throwIfAborted();
  const enrichments: RuntimeEdgeEnrichment[] = [];
  const evidenceInputs: CreateEvidenceInput[] = [];
  let corroboratedCount = 0;
  let runtimeOnlyCount = 0;

  for (const call of calls) {
    const runtimeConfidence = computeRuntimeConfidence(
      call.distinctTraceIds.length,
      call.minMappingConfidence,
    );
    if (runtimeConfidence <= 0) {
      continue;
    }

    const staticMatch = staticEdgeByPair.get(
      `${call.sourceNodeId}->${call.targetNodeId}`,
    );

    const relationshipCategory: RuntimeEdgeRelationshipCategory = staticMatch
      ? "corroborated"
      : "runtime_only";
    const staticallyVerified = staticMatch !== undefined;
    const matchedStaticEdgeId = staticMatch ? staticMatch.id : null;
    const staticConfidence = staticMatch ? staticMatch.confidence : null;
    const effectiveConfidence = staticMatch
      ? computeCorroboratedEffectiveConfidence(
          staticMatch.confidence,
          runtimeConfidence,
        )
      : runtimeConfidence;

    const deterministicId = staticMatch
      ? EvidenceWriter.generateDeterministicUuid(
          `runtime_enrichment:${analysisRunId}:corroborated:${staticMatch.id}`,
        )
      : EvidenceWriter.generateDeterministicUuid(
          `runtime_enrichment:${analysisRunId}:runtime_only:${call.sourceNodeId}:${call.targetNodeId}:${call.edgeType}`,
        );

    const metadata = {
      sampleTraceIds: call.distinctTraceIds.slice(0, 20),
      sampleSpanIds: call.distinctSpanIds.slice(0, 20),
      minMappingConfidence: call.minMappingConfidence,
    };

    const upsertSql = staticMatch
      ? `INSERT INTO public.runtime_edge_enrichments (
           id, repository_id, analysis_run_id, source_node_id, target_node_id, edge_type,
           matched_static_edge_id, relationship_category, provenance, statically_verified,
           static_confidence, effective_confidence, runtime_confidence,
           observation_count, distinct_trace_count, distinct_span_count, error_span_count,
           telemetry_source_ids, correlation_policy_version, first_observed_at, last_observed_at, metadata
         )
         VALUES (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6,
           $7::uuid, $8, 'runtime-observed', $9,
           $10, $11, $12,
           $13, $14, $15, $16,
           $17::uuid[], $18, $19::timestamptz, $20::timestamptz, $21::jsonb
         )
         ON CONFLICT (analysis_run_id, matched_static_edge_id) WHERE matched_static_edge_id IS NOT NULL
         DO UPDATE SET
           static_confidence = EXCLUDED.static_confidence,
           effective_confidence = EXCLUDED.effective_confidence,
           runtime_confidence = EXCLUDED.runtime_confidence,
           observation_count = EXCLUDED.observation_count,
           distinct_trace_count = EXCLUDED.distinct_trace_count,
           distinct_span_count = EXCLUDED.distinct_span_count,
           error_span_count = EXCLUDED.error_span_count,
           telemetry_source_ids = EXCLUDED.telemetry_source_ids,
           correlation_policy_version = EXCLUDED.correlation_policy_version,
           first_observed_at = LEAST(public.runtime_edge_enrichments.first_observed_at, EXCLUDED.first_observed_at),
           last_observed_at = GREATEST(public.runtime_edge_enrichments.last_observed_at, EXCLUDED.last_observed_at),
           metadata = EXCLUDED.metadata,
           updated_at = now()
         RETURNING *`
      : `INSERT INTO public.runtime_edge_enrichments (
           id, repository_id, analysis_run_id, source_node_id, target_node_id, edge_type,
           matched_static_edge_id, relationship_category, provenance, statically_verified,
           static_confidence, effective_confidence, runtime_confidence,
           observation_count, distinct_trace_count, distinct_span_count, error_span_count,
           telemetry_source_ids, correlation_policy_version, first_observed_at, last_observed_at, metadata
         )
         VALUES (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6,
           $7::uuid, $8, 'runtime-observed', $9,
           $10, $11, $12,
           $13, $14, $15, $16,
           $17::uuid[], $18, $19::timestamptz, $20::timestamptz, $21::jsonb
         )
         ON CONFLICT (analysis_run_id, source_node_id, target_node_id, edge_type) WHERE matched_static_edge_id IS NULL
         DO UPDATE SET
           effective_confidence = EXCLUDED.effective_confidence,
           runtime_confidence = EXCLUDED.runtime_confidence,
           observation_count = EXCLUDED.observation_count,
           distinct_trace_count = EXCLUDED.distinct_trace_count,
           distinct_span_count = EXCLUDED.distinct_span_count,
           error_span_count = EXCLUDED.error_span_count,
           telemetry_source_ids = EXCLUDED.telemetry_source_ids,
           correlation_policy_version = EXCLUDED.correlation_policy_version,
           first_observed_at = LEAST(public.runtime_edge_enrichments.first_observed_at, EXCLUDED.first_observed_at),
           last_observed_at = GREATEST(public.runtime_edge_enrichments.last_observed_at, EXCLUDED.last_observed_at),
           metadata = EXCLUDED.metadata,
           updated_at = now()
         RETURNING *`;

    const res = await client.query<RuntimeEdgeEnrichmentRow>(upsertSql, [
      deterministicId,
      input.repositoryId,
      analysisRunId,
      call.sourceNodeId,
      call.targetNodeId,
      call.edgeType,
      matchedStaticEdgeId,
      relationshipCategory,
      staticallyVerified,
      staticConfidence,
      effectiveConfidence,
      runtimeConfidence,
      call.observationCount,
      call.distinctTraceIds.length,
      call.distinctSpanIds.length,
      call.errorSpanCount,
      call.telemetrySourceIds,
      RUNTIME_ENRICHMENT_POLICY_VERSION,
      call.firstObservedAt.toISOString(),
      call.lastObservedAt.toISOString(),
      JSON.stringify(metadata),
    ]);

    const persisted = mapEnrichmentRow(res.rows[0]!);
    enrichments.push(persisted);

    if (relationshipCategory === "corroborated") {
      corroboratedCount++;
    } else {
      runtimeOnlyCount++;
    }

    evidenceInputs.push(
      EvidenceWriter.createRuntimeEdgeEnrichmentEvidence({
        organizationId: input.organizationId,
        analysisRunId,
        enrichmentId: persisted.id,
        repositoryId: input.repositoryId,
        sourceNodeId: persisted.sourceNodeId,
        targetNodeId: persisted.targetNodeId,
        edgeType: persisted.edgeType,
        relationshipCategory: persisted.relationshipCategory,
        matchedStaticEdgeId: persisted.matchedStaticEdgeId,
        staticallyVerified: persisted.staticallyVerified,
        staticConfidence: persisted.staticConfidence,
        runtimeConfidence: persisted.runtimeConfidence,
        effectiveConfidence: persisted.effectiveConfidence,
        policyVersion: RUNTIME_ENRICHMENT_POLICY_VERSION,
        telemetrySourceIds: call.telemetrySourceIds,
        distinctTraceIds: call.distinctTraceIds,
        distinctSpanIds: call.distinctSpanIds,
        windowStart: persisted.firstObservedAt,
        windowEnd: persisted.lastObservedAt,
      }),
    );
  }

  const writtenEvidence =
    evidenceInputs.length > 0
      ? await EvidenceWriter.writeEvidenceBatchTx(client, evidenceInputs)
      : [];

  return {
    repositoryId: input.repositoryId,
    analysisRunId,
    policyVersion: RUNTIME_ENRICHMENT_POLICY_VERSION,
    reconstructedSpanCount: totalReconstructedSpans,
    rejectedSpanCount: totalRejectedSpans,
    oversizedTraceCount,
    reconstructedCallCount: calls.length,
    corroboratedCount,
    runtimeOnlyCount,
    enrichments,
    evidenceCount: writtenEvidence.length,
  };
}

/**
 * Lists runtime edge enrichments for a given AnalysisRun within tenant RLS scope.
 */
export async function listRuntimeEdgeEnrichmentsTx(
  client: pg.PoolClient,
  analysisRunId: string,
): Promise<RuntimeEdgeEnrichment[]> {
  const res = await client.query<RuntimeEdgeEnrichmentRow>(
    `SELECT *
     FROM public.runtime_edge_enrichments
     WHERE analysis_run_id = $1::uuid
     ORDER BY relationship_category ASC, source_node_id ASC, target_node_id ASC, id ASC`,
    [analysisRunId],
  );
  return res.rows.map(mapEnrichmentRow);
}

export async function listRuntimeEdgeEnrichments(
  pool: pg.Pool,
  organizationId: string,
  analysisRunId: string,
): Promise<RuntimeEdgeEnrichment[]> {
  if (!UUID_REGEX.test(organizationId) || !UUID_REGEX.test(analysisRunId)) {
    throw new RuntimeEnrichmentValidationError("Invalid organizationId or analysisRunId UUID.");
  }
  return withTenant(pool, organizationId, async (client) =>
    listRuntimeEdgeEnrichmentsTx(client, analysisRunId),
  );
}
