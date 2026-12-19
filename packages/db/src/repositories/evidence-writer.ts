import {
  EvidenceBuilder,
  EvidenceIntegrityError,
  EvidenceValidationError,
  type BuildEvidenceParams,
} from "@fluxora/evidence";
import type {
  CreateEvidenceInput,
  CreateGraphEdgeInput,
  CreateGraphNodeInput,
  EvidenceRecord,
  EvidenceSubjectType,
  ImpactFinding,
  RuntimeEdgeRelationshipCategory,
  SimulationResultState,
  SourceLocation,
  TelemetryCorrelationMatchType,
} from "@fluxora/shared-types";
import type pg from "pg";

import { assertPrimaryPool } from "../pool.ts";
import { withTenant } from "../tenant.ts";

export {
  EvidenceIntegrityError,
  EvidenceValidationError,
  type BuildEvidenceParams,
};

interface EvidenceRow {
  id: string;
  analysis_run_id: string;
  subject_type: string;
  subject_id: string;
  file_path: string;
  symbol_id: string | null;
  line_start: number | null;
  line_end: number | null;
  column_start: number | null;
  column_end: number | null;
  relationship_description: string;
  confidence: number;
  metadata: Record<string, unknown>;
  created_at: Date;
}

/**
 * Evidence Writer abstraction providing deterministic evidence creation,
 * strict validation, single/batch database persistence, and transaction support.
 */
export class EvidenceWriter {
  private pool: pg.Pool | undefined;

  constructor(pool?: pg.Pool) {
    this.pool = pool;
  }

  /**
   * Deterministically derives a UUID v4 string from a seed using SHA-256.
   */
  static generateDeterministicUuid(seed: string): string {
    return EvidenceBuilder.generateDeterministicUuid(seed);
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
    return EvidenceBuilder.generateEvidenceId(params);
  }

  /**
   * Constructs and validates a CreateEvidenceInput record with deterministic identity.
   */
  static createEvidenceInput(params: BuildEvidenceParams): CreateEvidenceInput {
    return EvidenceBuilder.createEvidenceInput(params);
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
    return EvidenceBuilder.createNodeEvidence(
      organizationId,
      analysisRunId,
      node,
      filePath,
      description,
      location,
      symbolId,
    );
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
    return EvidenceBuilder.createEdgeEvidence(
      organizationId,
      analysisRunId,
      edge,
      filePath,
      description,
      location,
      symbolId,
    );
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
    return EvidenceBuilder.createImpactFindingEvidence(params);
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
    return EvidenceBuilder.createSimulationStateEvidence(params);
  }

  /**
   * Constructs Evidence for a runtime telemetry-to-GraphNode correlation (Phase 10 Step 68).
   * Preserves explicit mapping confidence, runtime-observed provenance, and distinguishes
   * exact, normalized, ambiguous, and unmatched outcomes without altering static graph truth.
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
    return EvidenceBuilder.createTelemetryCorrelationEvidence(params);
  }

  /**
   * Constructs immutable Evidence for a runtime graph enrichment conclusion (Phase 10 Step 69).
   * Identity is deterministically derived from (analysisRunId, enrichmentId, policyVersion,
   * traceSetHash) so repeated runs on identical traces are idempotent via ON CONFLICT DO NOTHING,
   * while new trace observations append a new immutable Evidence row without mutating history.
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
    return EvidenceBuilder.createRuntimeEdgeEnrichmentEvidence(params);
  }

  /**
   * Validates structural and semantic invariants of a CreateEvidenceInput object.
   */
  static assertEvidenceInput(input: CreateEvidenceInput): void {
    EvidenceBuilder.assertEvidenceInput(input);
  }

  /**
   * Writes a single evidence record inside a database connection pool.
   */
  static async writeEvidence(
    pool: pg.Pool,
    input: CreateEvidenceInput | BuildEvidenceParams,
  ): Promise<EvidenceRecord> {
    assertPrimaryPool(pool, "EvidenceWriter.writeEvidence");

    const formatted =
      "id" in input && input.id !== undefined
        ? (input as CreateEvidenceInput)
        : EvidenceWriter.createEvidenceInput(input as BuildEvidenceParams);

    EvidenceWriter.assertEvidenceInput(formatted);

    return withTenant(pool, formatted.organizationId, async (client) => {
      return EvidenceWriter.writeEvidenceSingleTx(client, formatted);
    });
  }

  /**
   * Writes a batch of evidence records inside a database pool with tenant isolation.
   */
  static async writeEvidenceBatch(
    pool: pg.Pool,
    organizationId: string,
    records: readonly CreateEvidenceInput[],
  ): Promise<EvidenceRecord[]> {
    assertPrimaryPool(pool, "EvidenceWriter.writeEvidenceBatch");

    if (records.length === 0) return [];

    for (const r of records) {
      EvidenceWriter.assertEvidenceInput(r);
    }

    return withTenant(pool, organizationId, async (client) => {
      return EvidenceWriter.writeEvidenceBatchTx(client, records);
    });
  }

  /**
   * Writes a single evidence row using an active PoolClient inside a transaction.
   */
  static async writeEvidenceSingleTx(
    client: pg.PoolClient,
    input: CreateEvidenceInput,
  ): Promise<EvidenceRecord> {
    const metadata = input.metadata ?? {};
    const confidence = input.confidence ?? 1.0;

    const query =
      input.id === undefined
        ? `INSERT INTO evidence (
           analysis_run_id, subject_type, subject_id, file_path, symbol_id,
           line_start, line_end, column_start, column_end, relationship_description, confidence, metadata
         )
         VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
         RETURNING id, analysis_run_id, subject_type, subject_id, file_path, symbol_id,
                   line_start, line_end, column_start, column_end, relationship_description, confidence, metadata, created_at`
        : `INSERT INTO evidence (
           id, analysis_run_id, subject_type, subject_id, file_path, symbol_id,
           line_start, line_end, column_start, column_end, relationship_description, confidence, metadata
         )
         VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)
         ON CONFLICT (id) DO NOTHING
         RETURNING id, analysis_run_id, subject_type, subject_id, file_path, symbol_id,
                   line_start, line_end, column_start, column_end, relationship_description, confidence, metadata, created_at`;

    const params =
      input.id === undefined
        ? [
            input.analysisRunId,
            input.subjectType.trim(),
            input.subjectId,
            input.filePath.trim(),
            input.symbolId ? input.symbolId.trim() : null,
            input.lineStart ?? null,
            input.lineEnd ?? null,
            input.columnStart ?? null,
            input.columnEnd ?? null,
            input.relationshipDescription.trim(),
            confidence,
            JSON.stringify(metadata),
          ]
        : [
            input.id,
            input.analysisRunId,
            input.subjectType.trim(),
            input.subjectId,
            input.filePath.trim(),
            input.symbolId ? input.symbolId.trim() : null,
            input.lineStart ?? null,
            input.lineEnd ?? null,
            input.columnStart ?? null,
            input.columnEnd ?? null,
            input.relationshipDescription.trim(),
            confidence,
            JSON.stringify(metadata),
          ];

    const res = await client.query<EvidenceRow>(query, params);
    const row = res.rows[0];
    if (row) {
      return EvidenceWriter.mapEvidenceRow(row);
    }

    if (input.id === undefined) {
      throw new Error("Evidence write returned no row");
    }

    // Conflict on deterministic ID: verify existing immutable record matches exactly
    const existingRes = await client.query<EvidenceRow>(
      `SELECT id, analysis_run_id, subject_type, subject_id, file_path, symbol_id,
              line_start, line_end, column_start, column_end, relationship_description, confidence, metadata, created_at
       FROM evidence
       WHERE id = $1::uuid`,
      [input.id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new EvidenceIntegrityError(
        `Evidence record '${input.id}' already exists in an inaccessible scope and cannot be overwritten.`,
      );
    }

    if (!EvidenceWriter.matchesImmutableContent(existing, input)) {
      throw new EvidenceIntegrityError(
        `Evidence record '${input.id}' already exists with different immutable content.`,
      );
    }

    return EvidenceWriter.mapEvidenceRow(existing);
  }

  /**
   * Writes a batch of evidence records inside an active PoolClient transaction.
   */
  static async writeEvidenceBatchTx(
    client: pg.PoolClient,
    records: readonly CreateEvidenceInput[],
  ): Promise<EvidenceRecord[]> {
    const written: EvidenceRecord[] = [];
    for (const input of records) {
      const row = await EvidenceWriter.writeEvidenceSingleTx(client, input);
      written.push(row);
    }
    return written;
  }

  /**
   * Instance method: Write a single evidence record using constructor pool.
   */
  async write(
    input: CreateEvidenceInput | BuildEvidenceParams,
  ): Promise<EvidenceRecord> {
    if (!this.pool) {
      throw new Error("EvidenceWriter instance requires a pg.Pool parameter");
    }
    return EvidenceWriter.writeEvidence(this.pool, input);
  }

  /**
   * Instance method: Write a batch of evidence records using constructor pool.
   */
  async writeBatch(
    organizationId: string,
    records: readonly CreateEvidenceInput[],
  ): Promise<EvidenceRecord[]> {
    if (!this.pool) {
      throw new Error("EvidenceWriter instance requires a pg.Pool parameter");
    }
    return EvidenceWriter.writeEvidenceBatch(this.pool, organizationId, records);
  }

  private static matchesImmutableContent(
    existing: EvidenceRow,
    input: CreateEvidenceInput,
  ): boolean {
    const expectedSymbolId = input.symbolId ? input.symbolId.trim() : null;
    const expectedConfidence = input.confidence ?? 1.0;

    return (
      existing.analysis_run_id === input.analysisRunId &&
      existing.subject_type === input.subjectType.trim() &&
      existing.subject_id === input.subjectId &&
      existing.file_path === input.filePath.trim() &&
      existing.symbol_id === expectedSymbolId &&
      existing.line_start === (input.lineStart ?? null) &&
      existing.line_end === (input.lineEnd ?? null) &&
      existing.column_start === (input.columnStart ?? null) &&
      existing.column_end === (input.columnEnd ?? null) &&
      existing.relationship_description === input.relationshipDescription.trim() &&
      existing.confidence === expectedConfidence &&
      EvidenceWriter.canonicalJsonEqual(existing.metadata ?? {}, input.metadata ?? {})
    );
  }

  private static canonicalJsonEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) {
      return true;
    }
    if (typeof a !== typeof b || a === null || b === null) {
      return false;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
        return false;
      }
      return a.every((item, idx) => EvidenceWriter.canonicalJsonEqual(item, b[idx]));
    }
    if (typeof a === "object" && typeof b === "object") {
      const aObj = a as Record<string, unknown>;
      const bObj = b as Record<string, unknown>;
      const aKeys = Object.keys(aObj).filter((k) => aObj[k] !== undefined);
      const bKeys = Object.keys(bObj).filter((k) => bObj[k] !== undefined);
      if (aKeys.length !== bKeys.length) {
        return false;
      }
      return aKeys.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(bObj, key) &&
          EvidenceWriter.canonicalJsonEqual(aObj[key], bObj[key]),
      );
    }
    return false;
  }

  private static mapEvidenceRow(row: EvidenceRow): EvidenceRecord {
    return {
      id: row.id,
      analysisRunId: row.analysis_run_id,
      subjectType: row.subject_type as EvidenceSubjectType,
      subjectId: row.subject_id,
      filePath: row.file_path,
      symbolId: row.symbol_id,
      lineStart: row.line_start,
      lineEnd: row.line_end,
      columnStart: row.column_start,
      columnEnd: row.column_end,
      relationshipDescription: row.relationship_description,
      confidence: row.confidence,
      metadata: row.metadata ?? {},
      createdAt: row.created_at,
    };
  }
}
