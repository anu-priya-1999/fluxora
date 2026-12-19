import type {
  GraphBuilderOptions,
  PersistedGraphResult,
} from "@fluxora/shared-types";
import { persistGraphBuild } from "@fluxora/db";

import {
  buildGraphProjection,
  generateDeterministicUuid,
} from "./projection.ts";

export { buildGraphProjection, generateDeterministicUuid };

/**
 * Builds and persists the Graph Projection atomically to PostgreSQL inside a single transaction.
 */
export async function buildAndPersistGraph(
  pool: Parameters<typeof persistGraphBuild>[0],
  options: GraphBuilderOptions,
): Promise<PersistedGraphResult> {
  const projection = buildGraphProjection(options);

  const persisted = await persistGraphBuild(pool, {
    organizationId: options.organizationId,
    analysisRunId: options.analysisRunId,
    nodes: projection.nodes,
    edges: projection.edges,
    evidence: projection.evidence,
    previousAnalysisRunId: options.previousAnalysisRunId,
    emitEvent: options.emitEvent,
  });

  return {
    nodes: persisted.nodes,
    edges: persisted.edges,
    evidence: persisted.evidence,
    statistics: projection.statistics,
    diff: persisted.diff,
    event: persisted.event,
  };
}
