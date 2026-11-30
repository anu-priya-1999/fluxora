/**
 * @file telemetry-correlation.ts
 * Deterministic GraphNode correlation and transactional observation persistence
 * for Phase 10 Step 68 (OpenTelemetry Ingestion & GraphNode Correlation).
 */

import {
  TELEMETRY_ENRICH_JOB_TYPE,
  type CreateEvidenceInput,
  type GraphNode,
  type GraphNodeType,
  type Job,
  type NormalizedTelemetryObservation,
  type Observation,
  type TelemetryAggregationTemporality,
  type TelemetryCorrelationMatchType,
  type TelemetryCorrelationResult,
  type TelemetryMetricKind,
  type TelemetrySignalType,
  type TelemetrySourceStatus,
  type TelemetrySpanKind,
  type TelemetrySpanStatusCode,
} from "@fluxora/shared-types";
import type pg from "pg";

import { withTenant } from "../tenant.ts";
import { EvidenceWriter } from "./evidence-writer.ts";
import { enqueueJobTx } from "./job.ts";
import {
  TelemetrySourceNotFoundError,
  TelemetryValidationError,
} from "./telemetry.ts";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DECIMAL_VALUE_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const MAX_METRIC_NAME_LENGTH = 255;

export const EXACT_MATCH_CONFIDENCE = 0.95;
export const NORMALIZED_MATCH_CONFIDENCE = 0.75;

export class TelemetrySourceInactiveError extends Error {
  readonly code = "telemetry_source_inactive";
  constructor(status: TelemetrySourceStatus) {
    super(`Telemetry source is '${status}' and cannot accept ingested telemetry.`);
    this.name = "TelemetrySourceInactiveError";
  }
}

export interface IngestTelemetryObservationsInput {
  readonly organizationId: string;
  readonly telemetrySourceId: string;
  readonly observations: readonly NormalizedTelemetryObservation[];
  readonly enqueueEnrichment?: boolean | undefined;
}

export interface ServiceCorrelationSummary {
  readonly correlation: TelemetryCorrelationResult;
  readonly observationCount: number;
}

export interface IngestTelemetryObservationsResult {
  readonly telemetrySourceId: string;
  readonly repositoryId: string;
  readonly analysisRunId: string | null;
  readonly observations: readonly Observation[];
  readonly correlations: readonly ServiceCorrelationSummary[];
  readonly enrichmentJob?: Job | null | undefined;
}

interface TelemetrySourceLookupRow {
  id: string;
  repository_id: string;
  status: TelemetrySourceStatus;
}

interface EligibleNodeRow {
  id: string;
  analysis_run_id: string;
  canonical_id: string;
  node_type: string;
  name: string;
  path: string | null;
  metadata: Record<string, unknown>;
  confidence: number;
  created_at: Date;
}

interface ObservationInsertRow {
  id: string;
  telemetry_source_id: string;
  repository_id: string;
  node_id: string | null;
  metric_name: string;
  value: string;
  observed_at: Date;
  created_at: Date;
  service_name: string | null;
  dependency_service_name: string | null;
  metric_unit: string | null;
  signal_type: string | null;
  metric_kind: string | null;
  aggregation_temporality: string | null;
  is_monotonic: boolean | null;
  trace_id: string | null;
  span_id: string | null;
  parent_span_id: string | null;
  span_kind: string | null;
  span_status_code: string | null;
  span_status_message: string | null;
  start_time: Date | null;
  end_time: Date | null;
}

/**
 * Deterministically normalizes a service name for fallback matching:
 * lowercase, trim, collapse separators (`_`, `.`, `/`, whitespace) to `-`.
 */
export function normalizeServiceName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s_./]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function getNodeServiceCandidates(node: GraphNode): string[] {
  const candidates: string[] = [node.name];
  const metaService = node.metadata?.serviceName;
  if (typeof metaService === "string" && metaService.trim().length > 0) {
    candidates.push(metaService.trim());
  }
  const metaOtelService = node.metadata?.["service.name"];
  if (typeof metaOtelService === "string" && metaOtelService.trim().length > 0) {
    candidates.push(metaOtelService.trim());
  }
  return candidates;
}

/**
 * Deterministically correlates an incoming OTel `service.name` against
 * eligible service/application GraphNodes from a single repository's AnalysisRun.
 * Never arbitrarily assigns ambiguous matches and never uses an LLM.
 */
export function correlateServiceNameToGraphNodes(
  serviceName: string,
  eligibleNodes: readonly GraphNode[],
): Omit<TelemetryCorrelationResult, "analysisRunId" | "evidenceId"> {
  const trimmedService = serviceName.trim();
  const normalizedService = normalizeServiceName(trimmedService);

  if (trimmedService.length === 0 || eligibleNodes.length === 0) {
    return {
      serviceName: trimmedService,
      normalizedServiceName: normalizedService,
      matchType: "unmatched",
      nodeId: null,
      nodeName: null,
      confidence: 0,
      candidateNodeIds: [],
    };
  }

  // 1. Exact match (case-sensitive on trimmed identity)
  const exactMatches = eligibleNodes.filter((node) =>
    getNodeServiceCandidates(node).some((candidate) => candidate.trim() === trimmedService),
  );

  if (exactMatches.length === 1) {
    const matched = exactMatches[0]!;
    return {
      serviceName: trimmedService,
      normalizedServiceName: normalizedService,
      matchType: "exact",
      nodeId: matched.id,
      nodeName: matched.name,
      confidence: EXACT_MATCH_CONFIDENCE,
      candidateNodeIds: [matched.id],
    };
  }

  if (exactMatches.length > 1) {
    return {
      serviceName: trimmedService,
      normalizedServiceName: normalizedService,
      matchType: "ambiguous",
      nodeId: null,
      nodeName: null,
      confidence: 0,
      candidateNodeIds: exactMatches.map((n) => n.id),
    };
  }

  // 2. Normalized match (case-insensitive, separator-normalized)
  if (normalizedService.length > 0) {
    const normalizedMatches = eligibleNodes.filter((node) =>
      getNodeServiceCandidates(node).some(
        (candidate) => normalizeServiceName(candidate) === normalizedService,
      ),
    );

    if (normalizedMatches.length === 1) {
      const matched = normalizedMatches[0]!;
      return {
        serviceName: trimmedService,
        normalizedServiceName: normalizedService,
        matchType: "normalized",
        nodeId: matched.id,
        nodeName: matched.name,
        confidence: NORMALIZED_MATCH_CONFIDENCE,
        candidateNodeIds: [matched.id],
      };
    }

    if (normalizedMatches.length > 1) {
      return {
        serviceName: trimmedService,
        normalizedServiceName: normalizedService,
        matchType: "ambiguous",
        nodeId: null,
        nodeName: null,
        confidence: 0,
        candidateNodeIds: normalizedMatches.map((n) => n.id),
      };
    }
  }

  // 3. Unmatched
  return {
    serviceName: trimmedService,
    normalizedServiceName: normalizedService,
    matchType: "unmatched",
    nodeId: null,
    nodeName: null,
    confidence: 0,
    candidateNodeIds: [],
  };
}

function assertValidObservation(obs: NormalizedTelemetryObservation): void {
  if (typeof obs.serviceName !== "string" || obs.serviceName.trim().length === 0) {
    throw new TelemetryValidationError("Observation serviceName must be a non-empty string.");
  }
  const trimmedMetric = obs.metricName.trim();
  if (
    typeof obs.metricName !== "string" ||
    trimmedMetric.length === 0 ||
    trimmedMetric.length > MAX_METRIC_NAME_LENGTH ||
    trimmedMetric !== obs.metricName
  ) {
    throw new TelemetryValidationError(
      `metricName must be a trimmed string between 1 and ${MAX_METRIC_NAME_LENGTH} characters.`,
    );
  }
  if (typeof obs.value !== "string" || !DECIMAL_VALUE_REGEX.test(obs.value.trim())) {
    throw new TelemetryValidationError("Observation value must be a valid finite decimal string.");
  }
  if (!(obs.observedAt instanceof Date) || Number.isNaN(obs.observedAt.getTime())) {
    throw new TelemetryValidationError("Observation observedAt must be a valid Date.");
  }
  if (obs.metricKind === "sum") {
    if (obs.aggregationTemporality !== "delta" && obs.aggregationTemporality !== "cumulative") {
      throw new TelemetryValidationError(
        "Sum observation must specify 'delta' or 'cumulative' aggregationTemporality.",
      );
    }
    if (typeof obs.isMonotonic !== "boolean") {
      throw new TelemetryValidationError("Sum observation must specify boolean isMonotonic.");
    }
  } else if (obs.metricKind === "gauge") {
    if (obs.aggregationTemporality !== undefined || obs.isMonotonic !== undefined) {
      throw new TelemetryValidationError(
        "Gauge observation must not specify aggregationTemporality or isMonotonic.",
      );
    }
  }
  if (
    obs.startTime !== undefined &&
    (!(obs.startTime instanceof Date) || Number.isNaN(obs.startTime.getTime()))
  ) {
    throw new TelemetryValidationError("Observation startTime must be a valid Date.");
  }
  if (
    obs.endTime !== undefined &&
    (!(obs.endTime instanceof Date) || Number.isNaN(obs.endTime.getTime()))
  ) {
    throw new TelemetryValidationError("Observation endTime must be a valid Date.");
  }
  if (obs.startTime !== undefined && obs.endTime !== undefined && obs.endTime < obs.startTime) {
    throw new TelemetryValidationError("Observation endTime must be >= startTime.");
  }
  if (obs.dependencyServiceName !== undefined) {
    const trimmedDep = obs.dependencyServiceName.trim();
    if (trimmedDep.length === 0 || trimmedDep.length > 255) {
      throw new TelemetryValidationError(
        "Observation dependencyServiceName must be a non-empty string up to 255 characters.",
      );
    }
  }
  if (obs.metricUnit !== undefined) {
    const trimmedUnit = obs.metricUnit.trim();
    if (trimmedUnit.length === 0 || trimmedUnit.length > 64) {
      throw new TelemetryValidationError(
        "Observation metricUnit must be a non-empty string up to 64 characters.",
      );
    }
  }
}

/**
 * Resolves the telemetry source and repository, correlates incoming service names
 * against the repository's latest completed/partial AnalysisRun GraphNodes,
 * records EvidenceWriter provenance, and persists normalized Observations atomically
 * within a single tenant-isolated transaction.
 */
export async function ingestTelemetryObservations(
  pool: pg.Pool,
  input: IngestTelemetryObservationsInput,
): Promise<IngestTelemetryObservationsResult> {
  if (!UUID_REGEX.test(input.organizationId)) {
    throw new TelemetryValidationError("Invalid organizationId format. Must be a valid UUID.");
  }
  if (!UUID_REGEX.test(input.telemetrySourceId)) {
    throw new TelemetryValidationError("Invalid telemetrySourceId format. Must be a valid UUID.");
  }
  for (const obs of input.observations) {
    assertValidObservation(obs);
  }

  return withTenant(pool, input.organizationId, async (client) => {
    // 1. Resolve telemetry_source (RLS enforces tenant isolation)
    const sourceResult = await client.query<TelemetrySourceLookupRow>(
      `SELECT id, repository_id, status
       FROM public.telemetry_sources
       WHERE id = $1::uuid`,
      [input.telemetrySourceId],
    );

    const source = sourceResult.rows[0];
    if (!source) {
      throw new TelemetrySourceNotFoundError();
    }
    if (source.status === "disabled" || source.status === "error") {
      throw new TelemetrySourceInactiveError(source.status);
    }

    // 2. Resolve latest eligible AnalysisRun for this repository
    const runResult = await client.query<{ id: string }>(
      `SELECT ar.id
       FROM public.analysis_runs ar
       JOIN public.repository_snapshots rs ON rs.id = ar.snapshot_id
       WHERE rs.repository_id = $1::uuid
         AND ar.status IN ('completed', 'partial')
       ORDER BY COALESCE(ar.completed_at, ar.created_at) DESC, ar.id DESC
       LIMIT 1`,
      [source.repository_id],
    );

    const analysisRunId = runResult.rows[0]?.id ?? null;

    if (input.observations.length === 0) {
      return {
        telemetrySourceId: source.id,
        repositoryId: source.repository_id,
        analysisRunId,
        observations: [],
        correlations: [],
      };
    }

    // 3. Load eligible service/application GraphNodes for the resolved AnalysisRun
    let eligibleNodes: GraphNode[] = [];
    if (analysisRunId !== null) {
      const nodesResult = await client.query<EligibleNodeRow>(
        `SELECT id, analysis_run_id, canonical_id, node_type, name, path, metadata, confidence, created_at
         FROM public.graph_nodes
         WHERE analysis_run_id = $1::uuid
           AND node_type IN ('service', 'application')
         ORDER BY created_at ASC, id ASC`,
        [analysisRunId],
      );
      eligibleNodes = nodesResult.rows.map((row) => ({
        id: row.id,
        analysisRunId: row.analysis_run_id,
        canonicalId: row.canonical_id,
        nodeType: row.node_type as GraphNodeType,
        name: row.name,
        path: row.path,
        metadata: row.metadata ?? {},
        confidence: row.confidence,
        createdAt: row.created_at,
      }));
    }

    const nodeById = new Map(eligibleNodes.map((n) => [n.id, n]));

    // 4. Correlate distinct service names and build EvidenceWriter records
    const serviceCounts = new Map<string, number>();
    for (const obs of input.observations) {
      const key = obs.serviceName.trim();
      serviceCounts.set(key, (serviceCounts.get(key) ?? 0) + 1);
    }

    const correlationByService = new Map<string, TelemetryCorrelationResult>();
    const evidenceInputs: CreateEvidenceInput[] = [];
    const evidenceKeyByService = new Map<string, string>();

    for (const [serviceName, observationCount] of serviceCounts.entries()) {
      if (analysisRunId === null) {
        const matchType: TelemetryCorrelationMatchType = "no_graph_snapshot";
        correlationByService.set(serviceName, {
          serviceName,
          normalizedServiceName: normalizeServiceName(serviceName),
          matchType,
          nodeId: null,
          nodeName: null,
          confidence: 0,
          analysisRunId: null,
          candidateNodeIds: [],
          evidenceId: null,
        });
        continue;
      }

      const base = correlateServiceNameToGraphNodes(serviceName, eligibleNodes);
      const matchedNode = base.nodeId !== null ? nodeById.get(base.nodeId) : undefined;

      const evidenceInput = EvidenceWriter.createTelemetryCorrelationEvidence({
        organizationId: input.organizationId,
        analysisRunId,
        telemetrySourceId: source.id,
        repositoryId: source.repository_id,
        serviceName: base.serviceName,
        normalizedServiceName: base.normalizedServiceName,
        matchType: base.matchType,
        nodeId: base.nodeId,
        nodeName: base.nodeName,
        nodeType: matchedNode?.nodeType ?? null,
        canonicalId: matchedNode?.canonicalId ?? null,
        filePath: matchedNode?.path ?? null,
        confidence: base.confidence,
        candidateNodeIds: base.candidateNodeIds,
        observationCount,
      });

      evidenceInputs.push(evidenceInput);
      if (evidenceInput.id) {
        evidenceKeyByService.set(serviceName, evidenceInput.id);
      }

      correlationByService.set(serviceName, {
        ...base,
        analysisRunId,
        evidenceId: evidenceInput.id ?? null,
      });
    }

    if (evidenceInputs.length > 0) {
      const writtenEvidence = await EvidenceWriter.writeEvidenceBatchTx(
        client,
        evidenceInputs,
      );
      let idx = 0;
      for (const [serviceName] of serviceCounts.entries()) {
        const existing = correlationByService.get(serviceName);
        if (existing && existing.analysisRunId !== null) {
          const ev = writtenEvidence[idx++];
          if (ev) {
            correlationByService.set(serviceName, {
              ...existing,
              evidenceId: ev.id,
            });
          }
        }
      }
    }

    // 5. Persist normalized observations in a single batch INSERT
    const telemetrySourceIds: string[] = [];
    const repositoryIds: string[] = [];
    const nodeIds: (string | null)[] = [];
    const metricNames: string[] = [];
    const values: string[] = [];
    const observedAts: string[] = [];
    const serviceNames: string[] = [];
    const dependencyServiceNames: (string | null)[] = [];
    const metricUnits: (string | null)[] = [];
    const signalTypes: TelemetrySignalType[] = [];
    const metricKinds: (TelemetryMetricKind | null)[] = [];
    const aggregationTemporalities: (TelemetryAggregationTemporality | null)[] = [];
    const isMonotonics: (boolean | null)[] = [];
    const traceIds: (string | null)[] = [];
    const spanIds: (string | null)[] = [];
    const parentSpanIds: (string | null)[] = [];
    const spanKinds: (TelemetrySpanKind | null)[] = [];
    const spanStatusCodes: (TelemetrySpanStatusCode | null)[] = [];
    const spanStatusMessages: (string | null)[] = [];
    const startTimes: (string | null)[] = [];
    const endTimes: (string | null)[] = [];

    for (const obs of input.observations) {
      const trimmedService = obs.serviceName.trim();
      const corr = correlationByService.get(trimmedService);
      telemetrySourceIds.push(source.id);
      repositoryIds.push(source.repository_id);
      nodeIds.push(corr?.nodeId ?? null);
      metricNames.push(obs.metricName);
      values.push(obs.value.trim());
      observedAts.push(obs.observedAt.toISOString());
      serviceNames.push(trimmedService);
      dependencyServiceNames.push(
        obs.dependencyServiceName !== undefined
          ? obs.dependencyServiceName.trim()
          : null,
      );
      metricUnits.push(
        obs.metricUnit !== undefined ? obs.metricUnit.trim() : null,
      );
      signalTypes.push(obs.signalType);
      metricKinds.push(obs.metricKind ?? null);
      aggregationTemporalities.push(obs.aggregationTemporality ?? null);
      isMonotonics.push(obs.isMonotonic ?? null);
      traceIds.push(obs.traceId ?? null);
      spanIds.push(obs.spanId ?? null);
      parentSpanIds.push(obs.parentSpanId ?? null);
      spanKinds.push(obs.spanKind ?? null);
      spanStatusCodes.push(obs.spanStatusCode ?? null);
      spanStatusMessages.push(obs.spanStatusMessage ?? null);
      startTimes.push(obs.startTime ? obs.startTime.toISOString() : null);
      endTimes.push(obs.endTime ? obs.endTime.toISOString() : null);
    }

    const insertResult = await client.query<ObservationInsertRow>(
      `INSERT INTO public.observations (
         telemetry_source_id,
         repository_id,
         node_id,
         metric_name,
         value,
         observed_at,
         service_name,
         dependency_service_name,
         metric_unit,
         signal_type,
         metric_kind,
         aggregation_temporality,
         is_monotonic,
         trace_id,
         span_id,
         parent_span_id,
         span_kind,
         span_status_code,
         span_status_message,
         start_time,
         end_time
       )
       SELECT
         t.telemetry_source_id,
         t.repository_id,
         t.node_id,
         t.metric_name,
         t.value,
         t.observed_at,
         t.service_name,
         t.dependency_service_name,
         t.metric_unit,
         t.signal_type,
         t.metric_kind,
         t.aggregation_temporality,
         t.is_monotonic,
         t.trace_id,
         t.span_id,
         t.parent_span_id,
         t.span_kind,
         t.span_status_code,
         t.span_status_message,
         t.start_time,
         t.end_time
       FROM unnest(
         $1::uuid[],
         $2::uuid[],
         $3::uuid[],
         $4::text[],
         $5::numeric[],
         $6::timestamptz[],
         $7::text[],
         $8::text[],
         $9::text[],
         $10::text[],
         $11::text[],
         $12::text[],
         $13::boolean[],
         $14::text[],
         $15::text[],
         $16::text[],
         $17::text[],
         $18::text[],
         $19::text[],
         $20::timestamptz[],
         $21::timestamptz[]
       ) AS t(
         telemetry_source_id,
         repository_id,
         node_id,
         metric_name,
         value,
         observed_at,
         service_name,
         dependency_service_name,
         metric_unit,
         signal_type,
         metric_kind,
         aggregation_temporality,
         is_monotonic,
         trace_id,
         span_id,
         parent_span_id,
         span_kind,
         span_status_code,
         span_status_message,
         start_time,
         end_time
       )
       RETURNING
         id,
         telemetry_source_id,
         repository_id,
         node_id,
         metric_name,
         value::text AS value,
         observed_at,
         created_at,
         service_name,
         dependency_service_name,
         metric_unit,
         signal_type,
         metric_kind,
         aggregation_temporality,
         is_monotonic,
         trace_id,
         span_id,
         parent_span_id,
         span_kind,
         span_status_code,
         span_status_message,
         start_time,
         end_time`,
      [
        telemetrySourceIds,
        repositoryIds,
        nodeIds,
        metricNames,
        values,
        observedAts,
        serviceNames,
        dependencyServiceNames,
        metricUnits,
        signalTypes,
        metricKinds,
        aggregationTemporalities,
        isMonotonics,
        traceIds,
        spanIds,
        parentSpanIds,
        spanKinds,
        spanStatusCodes,
        spanStatusMessages,
        startTimes,
        endTimes,
      ],
    );

    const observations: Observation[] = insertResult.rows.map((row) => ({
      id: row.id,
      telemetrySourceId: row.telemetry_source_id,
      repositoryId: row.repository_id,
      nodeId: row.node_id,
      metricName: row.metric_name,
      value: row.value,
      observedAt: row.observed_at,
      createdAt: row.created_at,
      serviceName: row.service_name,
      dependencyServiceName: row.dependency_service_name,
      metricUnit: row.metric_unit,
      signalType: row.signal_type as TelemetrySignalType | null,
      metricKind: row.metric_kind as TelemetryMetricKind | null,
      aggregationTemporality: row.aggregation_temporality as TelemetryAggregationTemporality | null,
      isMonotonic: row.is_monotonic,
      traceId: row.trace_id,
      spanId: row.span_id,
      parentSpanId: row.parent_span_id,
      spanKind: row.span_kind as TelemetrySpanKind | null,
      spanStatusCode: row.span_status_code as TelemetrySpanStatusCode | null,
      spanStatusMessage: row.span_status_message,
      startTime: row.start_time,
      endTime: row.end_time,
    }));

    const correlations: ServiceCorrelationSummary[] = [];
    for (const [serviceName, observationCount] of serviceCounts.entries()) {
      const correlation = correlationByService.get(serviceName)!;
      correlations.push({ correlation, observationCount });
    }

    let enrichmentJob: Job | null = null;
    if (
      input.enqueueEnrichment !== false &&
      analysisRunId !== null &&
      observations.length > 0 &&
      observations.some((obs) => obs.signalType === "trace")
    ) {
      const latestObs = observations[observations.length - 1]!;
      enrichmentJob = await enqueueJobTx(client, {
        organizationId: input.organizationId,
        type: TELEMETRY_ENRICH_JOB_TYPE,
        payload: {
          repositoryId: source.repository_id,
          analysisRunId,
        },
        idempotencyKey: `telemetry.enrich:${source.repository_id}:${analysisRunId}:${latestObs.id}`,
      });
    }

    return {
      telemetrySourceId: source.id,
      repositoryId: source.repository_id,
      analysisRunId,
      observations,
      correlations,
      enrichmentJob,
    };
  });
}
