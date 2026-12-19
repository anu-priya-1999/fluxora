import { createHash } from "node:crypto";
import type {
  CreateEvidenceInput,
  CreateGraphEdgeInput,
  CreateGraphNodeInput,
  EvidenceSubjectType,
  ImpactFinding,
  RuntimeEdgeRelationshipCategory,
  SimulationResultState,
  SourceLocation,
  TelemetryCorrelationMatchType,
} from "@fluxora/shared-types";

import { EvidenceValidationError } from "./errors.ts";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BuildEvidenceParams {
  id?: string;
  organizationId: string;
  analysisRunId: string;
  subjectType: EvidenceSubjectType;
  subjectId: string;
  filePath: string;
  symbolId?: string | null;
  lineStart?: number | null;
  lineEnd?: number | null;
  columnStart?: number | null;
  columnEnd?: number | null;
  relationshipDescription: string;
  confidence?: number;
  metadata?: Record<string, unknown>;
}

/**
 * Pure, database-independent Evidence construction, deterministic identity,
 * and structural validation utilities.
 */
export class EvidenceBuilder {
  /**
   * Deterministically derives a UUID v4 string from a seed using SHA-256.
   */
  static generateDeterministicUuid(seed: string): string {
    const hash = createHash("sha256").update(seed).digest("hex");
    return [
      hash.slice(0, 8),
      hash.slice(8, 12),
      `4${hash.slice(13, 16)}`,
      `${((parseInt(hash.slice(16, 17), 16) & 0x3) | 0x8).toString(16)}${hash.slice(17, 20)}`,
      hash.slice(20, 32),
    ].join("-");
  }

  /**
   * Deterministically computes an evidence UUID based on semantic properties.
   */
  static generateEvidenceId(params: {
    analysisRunId: string;
    subjectType: EvidenceSubjectType;
    subjectId: string;
    filePath: string;
    relationshipDescription: string;
  }): string {
    const seed = `${params.analysisRunId}:evidence:${params.subjectType.trim()}:${params.subjectId}:${params.filePath.trim()}:${params.relationshipDescription.trim()}`;
    return EvidenceBuilder.generateDeterministicUuid(seed);
  }

  /**
   * Constructs and validates a CreateEvidenceInput record with deterministic identity.
   */
  static createEvidenceInput(params: BuildEvidenceParams): CreateEvidenceInput {
    const filePath = params.filePath.trim();
    const relationshipDescription = params.relationshipDescription.trim();
    const subjectType = params.subjectType.trim() as EvidenceSubjectType;
    const confidence = params.confidence ?? 1.0;

    const id =
      params.id ??
      EvidenceBuilder.generateEvidenceId({
        analysisRunId: params.analysisRunId,
        subjectType,
        subjectId: params.subjectId,
        filePath,
        relationshipDescription,
      });

    const input: CreateEvidenceInput = {
      id,
      organizationId: params.organizationId,
      analysisRunId: params.analysisRunId,
      subjectType,
      subjectId: params.subjectId,
      filePath,
      symbolId: params.symbolId ? params.symbolId.trim() : null,
      lineStart: params.lineStart ?? null,
      lineEnd: params.lineEnd ?? null,
      columnStart: params.columnStart ?? null,
      columnEnd: params.columnEnd ?? null,
      relationshipDescription,
      confidence,
      metadata: params.metadata ?? {},
    };

    EvidenceBuilder.assertEvidenceInput(input);
    return input;
  }

  /**
   * Constructs Evidence for a GraphNode record.
   */
  static createNodeEvidence(
    organizationId: string,
    analysisRunId: string,
    node: CreateGraphNodeInput,
    filePath: string,
    description: string,
    location?: SourceLocation,
    symbolId?: string | null,
  ): CreateEvidenceInput | null {
    if (!node.id) return null;

    return EvidenceBuilder.createEvidenceInput({
      organizationId,
      analysisRunId,
      subjectType: "graph_node",
      subjectId: node.id,
      filePath,
      symbolId: symbolId ?? null,
      lineStart: location?.start.line ?? null,
      lineEnd: location?.end.line ?? null,
      columnStart: location?.start.column ?? null,
      columnEnd: location?.end.column ?? null,
      relationshipDescription: description,
      confidence: node.confidence ?? 1.0,
      metadata: { canonicalId: node.canonicalId, nodeType: node.nodeType },
    });
  }

  /**
   * Constructs Evidence for a GraphEdge record.
   */
  static createEdgeEvidence(
    organizationId: string,
    analysisRunId: string,
    edge: CreateGraphEdgeInput,
    filePath: string,
    description: string,
    location?: SourceLocation,
    symbolId?: string | null,
  ): CreateEvidenceInput | null {
    if (!edge.id) return null;

    return EvidenceBuilder.createEvidenceInput({
      organizationId,
      analysisRunId,
      subjectType: "graph_edge",
      subjectId: edge.id,
      filePath,
      symbolId: symbolId ?? null,
      lineStart: location?.start.line ?? null,
      lineEnd: location?.end.line ?? null,
      columnStart: location?.start.column ?? null,
      columnEnd: location?.end.column ?? null,
      relationshipDescription: description,
      confidence: edge.confidence ?? 1.0,
      metadata: { canonicalId: edge.canonicalId ?? null, edgeType: edge.edgeType },
    });
  }

  /**
   * Constructs Evidence for an ImpactFinding record (Step 44).
   */
  static createImpactFindingEvidence(params: {
    organizationId: string;
    analysisRunId: string;
    impactAnalysisId: string;
    pullRequestId: string;
    finding: ImpactFinding;
    filePath?: string;
    relationshipDescription?: string;
    location?: SourceLocation;
    symbolId?: string | null;
    id?: string;
  }): CreateEvidenceInput {
    const node = params.finding.node;
    const filePath =
      params.filePath && params.filePath.trim().length > 0
        ? params.filePath.trim()
        : node.path && node.path.trim().length > 0
          ? node.path.trim()
          : "unknown";

    const description =
      params.relationshipDescription &&
      params.relationshipDescription.trim().length > 0
        ? params.relationshipDescription.trim()
        : `Impact finding: ${node.name} (${node.nodeType}) affected at depth ${params.finding.depth} via path [${params.finding.path.join(" -> ")}]`;

    const metadata: Record<string, unknown> = {
      impactAnalysisId: params.impactAnalysisId,
      pullRequestId: params.pullRequestId,
      nodeId: node.id,
      nodeType: node.nodeType,
      canonicalId: node.canonicalId,
      depth: params.finding.depth,
      path: params.finding.path,
      supportingEvidenceIds: params.finding.evidenceIds ?? [],
    };

    const id =
      params.id ??
      EvidenceBuilder.generateDeterministicUuid(
        `${params.analysisRunId}:evidence:impact_finding:${params.impactAnalysisId}:${node.id}:${filePath}:${description}`,
      );

    return EvidenceBuilder.createEvidenceInput({
      id,
      organizationId: params.organizationId,
      analysisRunId: params.analysisRunId,
      subjectType: "impact_finding",
      subjectId: node.id,
      filePath,
      symbolId: params.symbolId ?? node.canonicalId ?? null,
      lineStart:
        params.location?.start.line ??
        (typeof node.metadata?.lineStart === "number"
          ? node.metadata.lineStart
          : typeof node.metadata?.line_start === "number"
            ? node.metadata.line_start
            : null),
      lineEnd:
        params.location?.end.line ??
        (typeof node.metadata?.lineEnd === "number"
          ? node.metadata.lineEnd
          : typeof node.metadata?.line_end === "number"
            ? node.metadata.line_end
            : null),
      columnStart: params.location?.start.column ?? null,
      columnEnd: params.location?.end.column ?? null,
      relationshipDescription: description,
      confidence: params.finding.confidence ?? 1.0,
      metadata,
    });
  }

  /**
   * Constructs Evidence for a SimulationResult record (Step 54).
   * Links the simulated state change to the graph edge, the rule applied,
   * and base evidence provenance without fabricating source coordinates.
   */
  static createSimulationStateEvidence(params: {
    organizationId: string;
    analysisRunId: string;
    simulationResultId: string;
    nodeId: string;
    resultingState: SimulationResultState;
    ruleApplied: string;
    edgeId?: string | null | undefined;
    filePath?: string | undefined;
    symbolId?: string | null | undefined;
    lineStart?: number | null | undefined;
    lineEnd?: number | null | undefined;
    columnStart?: number | null | undefined;
    columnEnd?: number | null | undefined;
    relationshipDescription?: string | undefined;
    confidence?: number | undefined;
    metadata?: Record<string, unknown> | undefined;
    id?: string | undefined;
  }): CreateEvidenceInput {
    const filePath =
      params.filePath && params.filePath.trim().length > 0
        ? params.filePath.trim()
        : "unknown";

    const description =
      params.relationshipDescription &&
      params.relationshipDescription.trim().length > 0
        ? params.relationshipDescription.trim()
        : params.edgeId
          ? `Simulation state changed to ${params.resultingState} because rule ${params.ruleApplied} propagated impairment across graph edge ${params.edgeId}.`
          : `Simulation state set to ${params.resultingState} for node ${params.nodeId} via rule ${params.ruleApplied}.`;

    const metadata: Record<string, unknown> = {
      simulationResultId: params.simulationResultId,
      nodeId: params.nodeId,
      resultingState: params.resultingState,
      ruleApplied: params.ruleApplied,
      ...(params.edgeId ? { edgeId: params.edgeId } : {}),
      ...(params.metadata ?? {}),
    };

    const id = params.id;

    return EvidenceBuilder.createEvidenceInput({
      ...(id ? { id } : {}),
      organizationId: params.organizationId,
      analysisRunId: params.analysisRunId,
      subjectType: "simulation_state",
      subjectId: params.simulationResultId,
      filePath,
      symbolId: params.symbolId ?? null,
      lineStart: params.lineStart ?? null,
      lineEnd: params.lineEnd ?? null,
      columnStart: params.columnStart ?? null,
      columnEnd: params.columnEnd ?? null,
      relationshipDescription: description,
      confidence: params.confidence ?? 1.0,
      metadata,
    });
  }

  /**
   * Constructs Evidence for a runtime telemetry-to-GraphNode correlation (Phase 10 Step 68).
   */
  static createTelemetryCorrelationEvidence(params: {
    organizationId: string;
    analysisRunId: string;
    telemetrySourceId: string;
    repositoryId: string;
    serviceName: string;
    normalizedServiceName: string;
    matchType: TelemetryCorrelationMatchType;
    nodeId: string | null;
    nodeName: string | null;
    nodeType?: string | null | undefined;
    canonicalId?: string | null | undefined;
    filePath?: string | null | undefined;
    confidence: number;
    candidateNodeIds: readonly string[];
    observationCount?: number | undefined;
    id?: string | undefined;
  }): CreateEvidenceInput {
    const filePath =
      params.filePath && params.filePath.trim().length > 0
        ? params.filePath.trim()
        : "runtime://otel";

    const subjectId = params.nodeId ?? params.telemetrySourceId;
    const description =
      params.nodeId !== null && params.nodeName !== null
        ? `Runtime OTel service '${params.serviceName}' (source ${params.telemetrySourceId}) ${params.matchType}-matched GraphNode '${params.nodeName}' (${params.nodeType ?? "service"}) with confidence ${params.confidence}.`
        : `Runtime OTel service '${params.serviceName}' (source ${params.telemetrySourceId}) was ${params.matchType} during correlation in analysis run ${params.analysisRunId}.`;

    const metadata: Record<string, unknown> = {
      provenance: "runtime-observed",
      inferred: true,
      matchType: params.matchType,
      telemetrySourceId: params.telemetrySourceId,
      repositoryId: params.repositoryId,
      serviceName: params.serviceName,
      normalizedServiceName: params.normalizedServiceName,
      nodeId: params.nodeId,
      candidateNodeIds: [...params.candidateNodeIds],
    };

    const deterministicId =
      params.id ??
      EvidenceBuilder.generateDeterministicUuid(
        `telemetry_correlation:${params.analysisRunId}:${params.telemetrySourceId}:${params.serviceName}:${params.matchType}:${params.nodeId ?? "null"}`,
      );

    return EvidenceBuilder.createEvidenceInput({
      id: deterministicId,
      organizationId: params.organizationId,
      analysisRunId: params.analysisRunId,
      subjectType: "telemetry_correlation",
      subjectId,
      filePath,
      symbolId: params.canonicalId ?? params.serviceName,
      relationshipDescription: description,
      confidence: params.confidence,
      metadata,
    });
  }

  /**
   * Constructs immutable Evidence for a runtime graph enrichment conclusion (Phase 10 Step 69).
   */
  static createRuntimeEdgeEnrichmentEvidence(params: {
    organizationId: string;
    analysisRunId: string;
    enrichmentId: string;
    repositoryId: string;
    sourceNodeId: string;
    targetNodeId: string;
    edgeType: string;
    relationshipCategory: RuntimeEdgeRelationshipCategory;
    matchedStaticEdgeId: string | null;
    staticallyVerified: boolean;
    staticConfidence: number | null;
    runtimeConfidence: number;
    effectiveConfidence: number;
    policyVersion: string;
    telemetrySourceIds: readonly string[];
    distinctTraceIds: readonly string[];
    distinctSpanIds: readonly string[];
    windowStart: Date;
    windowEnd: Date;
    id?: string | undefined;
  }): CreateEvidenceInput {
    const sortedTraceIds = [...new Set(params.distinctTraceIds)].sort();
    const sortedSpanIds = [...new Set(params.distinctSpanIds)].sort();
    const sortedSourceIds = [...new Set(params.telemetrySourceIds)].sort();

    const traceSetHash = createHash("sha256")
      .update(sortedTraceIds.join(","))
      .digest("hex")
      .slice(0, 32);

    const deterministicId =
      params.id ??
      EvidenceBuilder.generateDeterministicUuid(
        `runtime_edge_enrichment:${params.analysisRunId}:${params.enrichmentId}:${params.policyVersion}:${traceSetHash}`,
      );

    const description =
      params.relationshipCategory === "corroborated"
        ? `Runtime telemetry (${sortedTraceIds.length} distinct trace(s), ${sortedSpanIds.length} span(s)) corroborated static ${params.edgeType} edge ${params.matchedStaticEdgeId} (${params.sourceNodeId} -> ${params.targetNodeId}); static confidence ${params.staticConfidence}, effective confidence ${params.effectiveConfidence}.`
        : `Runtime telemetry (${sortedTraceIds.length} distinct trace(s), ${sortedSpanIds.length} span(s)) observed unverified ${params.edgeType} call (${params.sourceNodeId} -> ${params.targetNodeId}) with no matching static edge; effective confidence ${params.effectiveConfidence}.`;

    const metadata: Record<string, unknown> = {
      provenance: "runtime-observed",
      staticallyVerified: params.staticallyVerified,
      relationshipCategory: params.relationshipCategory,
      policyVersion: params.policyVersion,
      repositoryId: params.repositoryId,
      sourceNodeId: params.sourceNodeId,
      targetNodeId: params.targetNodeId,
      edgeType: params.edgeType,
      matchedStaticEdgeId: params.matchedStaticEdgeId,
      staticConfidence: params.staticConfidence,
      runtimeConfidence: params.runtimeConfidence,
      effectiveConfidence: params.effectiveConfidence,
      telemetrySourceIds: sortedSourceIds,
      traceCount: sortedTraceIds.length,
      spanCount: sortedSpanIds.length,
      sampleTraceIds: sortedTraceIds.slice(0, 20),
      sampleSpanIds: sortedSpanIds.slice(0, 20),
      traceSetHash,
      windowStart: params.windowStart.toISOString(),
      windowEnd: params.windowEnd.toISOString(),
    };

    return EvidenceBuilder.createEvidenceInput({
      id: deterministicId,
      organizationId: params.organizationId,
      analysisRunId: params.analysisRunId,
      subjectType: "runtime_edge_enrichment",
      subjectId: params.enrichmentId,
      filePath: "runtime://otel/enrichment",
      symbolId: `${params.sourceNodeId}->${params.targetNodeId}`,
      relationshipDescription: description,
      confidence: params.effectiveConfidence,
      metadata,
    });
  }

  /**
   * Validates structural and semantic invariants of a CreateEvidenceInput object.
   */
  static assertEvidenceInput(input: CreateEvidenceInput): void {
    if (
      (input.id !== undefined && !UUID_REGEX.test(input.id)) ||
      !UUID_REGEX.test(input.analysisRunId) ||
      !UUID_REGEX.test(input.subjectId) ||
      !UUID_REGEX.test(input.organizationId) ||
      input.subjectType.trim().length === 0 ||
      input.filePath.trim().length === 0 ||
      input.relationshipDescription.trim().length === 0 ||
      (input.confidence !== undefined &&
        (!Number.isFinite(input.confidence) ||
          input.confidence < 0 ||
          input.confidence > 1)) ||
      (input.lineStart !== undefined &&
        input.lineStart !== null &&
        input.lineStart < 1) ||
      (input.lineEnd !== undefined &&
        input.lineEnd !== null &&
        input.lineStart !== undefined &&
        input.lineStart !== null &&
        input.lineEnd < input.lineStart) ||
      (input.columnStart !== undefined &&
        input.columnStart !== null &&
        input.columnStart < 1) ||
      (input.columnEnd !== undefined &&
        input.columnEnd !== null &&
        (input.columnEnd < 1 ||
          (input.columnStart !== undefined &&
            input.columnStart !== null &&
            (input.lineStart === input.lineEnd ||
              input.lineStart === null ||
              input.lineStart === undefined) &&
            input.columnEnd < input.columnStart)))
    ) {
      throw new EvidenceValidationError(
        "Invalid Evidence input: missing or malformed fields or invalid coordinates.",
      );
    }
  }
}
