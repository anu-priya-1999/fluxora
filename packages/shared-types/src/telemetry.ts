/** Supported external runtime telemetry providers (`06-database-schema.md`). */
export const TelemetryProviders = ["datadog", "otel", "newrelic"] as const;

export type TelemetryProvider = (typeof TelemetryProviders)[number];

/** Minimal explicit lifecycle states for a configured telemetry source. */
export const TelemetrySourceStatuses = [
  "pending",
  "active",
  "error",
  "disabled",
] as const;

export type TelemetrySourceStatus = (typeof TelemetrySourceStatuses)[number];

/** Allowed state transitions for `TelemetrySource.status`. */
export const TELEMETRY_SOURCE_STATUS_TRANSITIONS: Record<
  TelemetrySourceStatus,
  readonly TelemetrySourceStatus[]
> = {
  pending: ["pending", "active", "error", "disabled"],
  active: ["active", "error", "disabled"],
  error: ["error", "pending", "active", "disabled"],
  disabled: ["disabled", "pending", "active"],
};

/**
 * Opaque encrypted configuration envelope (`enc:v<N>:...` or `kms:v<N>:...`).
 * Plaintext credentials or JSON objects must never be stored in `TelemetrySource.connectionConfig`.
 */
export type EncryptedConnectionConfig = string;

export interface TelemetrySource {
  id: string;
  repositoryId: string;
  provider: TelemetryProvider;
  connectionConfig: EncryptedConnectionConfig;
  status: TelemetrySourceStatus;
  createdAt: Date;
  updatedAt: Date;
}

export const TelemetrySignalTypes = ["metric", "trace"] as const;

export type TelemetrySignalType = (typeof TelemetrySignalTypes)[number];

export const TelemetryMetricKinds = ["gauge", "sum"] as const;

export type TelemetryMetricKind = (typeof TelemetryMetricKinds)[number];

export const TelemetrySpanKinds = [
  "unspecified",
  "internal",
  "server",
  "client",
  "producer",
  "consumer",
] as const;

export type TelemetrySpanKind = (typeof TelemetrySpanKinds)[number];

export const TelemetrySpanStatusCodes = ["unset", "ok", "error"] as const;

export type TelemetrySpanStatusCode = (typeof TelemetrySpanStatusCodes)[number];

export const TelemetryAggregationTemporalities = [
  "delta",
  "cumulative",
] as const;

export type TelemetryAggregationTemporality =
  (typeof TelemetryAggregationTemporalities)[number];

/** Fluxora-owned canonical circuit-breaker trip counter metric (Step 71). */
export const FLUXORA_CIRCUIT_BREAKER_TRIP_COUNT_METRIC =
  "fluxora.circuit_breaker.trip_count" as const;

/** Explicit OTLP data-point attribute identifying the target dependency service (Step 71). */
export const FLUXORA_DEPENDENCY_SERVICE_ATTR =
  "fluxora.dependency.service" as const;

export interface Observation {
  id: string;
  telemetrySourceId: string;
  repositoryId: string;
  /** Nullable until runtime telemetry is correlated to a deterministic GraphNode. */
  nodeId: string | null;
  metricName: string;
  /** Exact decimal string preserving PostgreSQL `NUMERIC` precision. */
  value: string;
  observedAt: Date;
  createdAt: Date;
  /** Preserved runtime service identity (`service.name`) when ingested via OTLP. */
  serviceName?: string | null;
  /** Preserved target dependency service identity (`fluxora.dependency.service`) when ingested via OTLP (Step 71). */
  dependencyServiceName?: string | null;
  /** Preserved OTLP metric unit (`metric.unit`) when ingested via OTLP (Step 71). */
  metricUnit?: string | null;
  signalType?: TelemetrySignalType | null;
  metricKind?: TelemetryMetricKind | null;
  aggregationTemporality?: TelemetryAggregationTemporality | null;
  isMonotonic?: boolean | null;
  traceId?: string | null;
  spanId?: string | null;
  parentSpanId?: string | null;
  spanKind?: TelemetrySpanKind | null;
  spanStatusCode?: TelemetrySpanStatusCode | null;
  spanStatusMessage?: string | null;
  startTime?: Date | null;
  endTime?: Date | null;
}

/** Deterministic service-name correlation outcome for Step 68. */
export const TelemetryCorrelationMatchTypes = [
  "exact",
  "normalized",
  "ambiguous",
  "unmatched",
  "no_graph_snapshot",
] as const;

export type TelemetryCorrelationMatchType =
  (typeof TelemetryCorrelationMatchTypes)[number];

export interface TelemetryCorrelationResult {
  readonly serviceName: string;
  readonly normalizedServiceName: string;
  readonly matchType: TelemetryCorrelationMatchType;
  readonly nodeId: string | null;
  readonly nodeName: string | null;
  readonly confidence: number;
  readonly analysisRunId: string | null;
  readonly candidateNodeIds: readonly string[];
  readonly evidenceId: string | null;
}

export interface NormalizedTelemetryObservation {
  readonly serviceName: string;
  readonly dependencyServiceName?: string | undefined;
  readonly metricName: string;
  readonly metricUnit?: string | undefined;
  readonly value: string;
  readonly observedAt: Date;
  readonly signalType: TelemetrySignalType;
  readonly metricKind?: TelemetryMetricKind | undefined;
  readonly aggregationTemporality?: TelemetryAggregationTemporality | undefined;
  readonly isMonotonic?: boolean | undefined;
  readonly traceId?: string | undefined;
  readonly spanId?: string | undefined;
  readonly parentSpanId?: string | undefined;
  readonly spanKind?: TelemetrySpanKind | undefined;
  readonly spanStatusCode?: TelemetrySpanStatusCode | undefined;
  readonly spanStatusMessage?: string | undefined;
  readonly startTime?: Date | undefined;
  readonly endTime?: Date | undefined;
}

export interface TelemetryIngestItemError {
  readonly signalType: "trace" | "metric";
  readonly resourceIndex: number;
  readonly itemIndex: number;
  readonly code: string;
  readonly message: string;
}

export const TELEMETRY_INGEST_MAX_BODY_BYTES = 1_048_576; // 1 MiB
export const TELEMETRY_INGEST_MAX_OBSERVATIONS = 500;
export const TELEMETRY_INGEST_MAX_RESOURCES = 50;

export interface OtlpExportTracePartialSuccess {
  readonly rejectedSpans: number;
  readonly errorMessage?: string | undefined;
}

export interface OtlpExportTraceServiceResponse {
  readonly partialSuccess?: OtlpExportTracePartialSuccess | undefined;
}

export interface OtlpExportMetricsPartialSuccess {
  readonly rejectedDataPoints: number;
  readonly errorMessage?: string | undefined;
}

export interface OtlpExportMetricsServiceResponse {
  readonly partialSuccess?: OtlpExportMetricsPartialSuccess | undefined;
}

export interface OtlpStatusErrorResponse {
  readonly code: number;
  readonly message: string;
  readonly details?: readonly Record<string, unknown>[] | undefined;
}

/** Phase 10 Step 69: Runtime Graph Confidence Enrichment contracts. */
export const RUNTIME_ENRICHMENT_POLICY_VERSION = "runtime-enrichment-v1" as const;

export const RuntimeEdgeRelationshipCategories = [
  "corroborated",
  "runtime_only",
] as const;

export type RuntimeEdgeRelationshipCategory =
  (typeof RuntimeEdgeRelationshipCategories)[number];

export interface RuntimeEdgeEnrichment {
  readonly id: string;
  readonly repositoryId: string;
  readonly analysisRunId: string;
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly edgeType: string;
  readonly matchedStaticEdgeId: string | null;
  readonly relationshipCategory: RuntimeEdgeRelationshipCategory;
  readonly provenance: "runtime-observed";
  readonly staticallyVerified: boolean;
  readonly staticConfidence: number | null;
  readonly effectiveConfidence: number;
  readonly runtimeConfidence: number;
  readonly observationCount: number;
  readonly distinctTraceCount: number;
  readonly distinctSpanCount: number;
  readonly errorSpanCount: number;
  readonly telemetrySourceIds: readonly string[];
  readonly correlationPolicyVersion: string;
  readonly firstObservedAt: Date;
  readonly lastObservedAt: Date;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ReconstructedSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly serviceName: string;
  readonly nodeId: string | null;
  readonly mappingConfidence: number;
  readonly telemetrySourceId: string;
  readonly spanKind: TelemetrySpanKind;
  readonly spanStatusCode: TelemetrySpanStatusCode;
  readonly startTime: Date;
  readonly endTime: Date;
  readonly observationCount: number;
}

export interface ReconstructedServiceCall {
  readonly sourceNodeId: string;
  readonly targetNodeId: string;
  readonly edgeType: "CALLS";
  readonly distinctTraceIds: readonly string[];
  readonly distinctSpanIds: readonly string[];
  readonly observationCount: number;
  readonly errorSpanCount: number;
  readonly telemetrySourceIds: readonly string[];
  readonly minMappingConfidence: number;
  readonly firstObservedAt: Date;
  readonly lastObservedAt: Date;
}

export interface RuntimeEnrichmentResult {
  readonly repositoryId: string;
  readonly analysisRunId: string;
  readonly policyVersion: string;
  readonly reconstructedSpanCount: number;
  readonly rejectedSpanCount: number;
  readonly oversizedTraceCount: number;
  readonly reconstructedCallCount: number;
  readonly corroboratedCount: number;
  readonly runtimeOnlyCount: number;
  readonly enrichments: readonly RuntimeEdgeEnrichment[];
  readonly evidenceCount: number;
}
