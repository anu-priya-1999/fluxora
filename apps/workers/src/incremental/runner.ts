import {
  createAnalysisRun,
  getCompletedAnalysisRunForSnapshotTx,
  getLatestCompletedAnalysisRunForRepository,
  getLatestCompletedAnalysisRunForRepositoryTx,
  hasNewerCompletedAnalysisRunForSnapshotTx,
  lockRepositoryForAnalysisFinalizationTx,
  persistGraphBuildTx,
  updateAnalysisRunStatus,
  updateAnalysisRunStatusTx,
  withTenant,
} from "@fluxora/db";
import type { ObjectStorageClient } from "@fluxora/infrastructure";

import { runIsolatedPhase3Analysis } from "../analyze/sandbox.ts";
import type { SnapshotFileMap } from "../modules/graph.ts";
import {
  loadPreviousCacheArtifact,
  runIncrementalPhase3Analysis,
  type IncrementalPhase3Input,
} from "./analysis.ts";
import {
  analysisCacheObjectKey,
  computeGlobalConfigHash,
  normalizeSnapshotFiles,
  serializeAnalysisCacheArtifact,
} from "./cache.ts";
import {
  DEFAULT_INCREMENTAL_PARSER_VERSIONS,
  type PersistedIncrementalAnalysisResult,
} from "./types.ts";

export { runIncrementalPhase3Analysis, type IncrementalPhase3Input };

export type DbPool = Parameters<typeof getLatestCompletedAnalysisRunForRepository>[0];

export interface PersistedIncrementalAnalysisInput {
  readonly pool: DbPool;
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly snapshotId: string;
  readonly analysisRunId?: string;
  readonly files: SnapshotFileMap;
  readonly rootDir?: string;
  readonly tsconfigPath?: string;
  readonly parserVersions?: Readonly<Record<string, string>>;
  readonly cacheStorage?: ObjectStorageClient | null;
  readonly signal?: AbortSignal | undefined;
  /** Runs static analysis inside an isolated, terminable child process (defaults to true). */
  readonly isolated?: boolean | undefined;
  readonly analysisTimeoutMs?: number | undefined;
  readonly maxHeapMb?: number | undefined;
  /** Optional barrier hook invoked immediately before entering the finalization transaction (tests only). */
  readonly onBeforeFinalizeTx?: (() => Promise<void>) | undefined;
  /** Optional hook invoked inside the finalization transaction after persistence and before COMMIT (tests only). */
  readonly onAfterPersistBeforeCommit?: (() => Promise<void>) | undefined;
}


/**
 * Executes incremental analysis against PostgreSQL + ObjectStorage:
 * 1. Looks up the previous compatible completed AnalysisRun under tenant RLS.
 * 2. Creates a new immutable AnalysisRun (never mutates prior completed runs).
 * 3. Runs incremental Phase 3 + Graph Projection (with safe full-analysis fallback).
 * 4. Transactionally persists GraphNode, GraphEdge, Evidence, and completes the AnalysisRun.
 * 5. Writes the new versioned cache artifact to ObjectStorage after DB commit.
 */
export async function runAndPersistIncrementalAnalysis(
  input: PersistedIncrementalAnalysisInput,
): Promise<PersistedIncrementalAnalysisResult> {
  const parserVersions =
    input.parserVersions ?? DEFAULT_INCREMENTAL_PARSER_VERSIONS;

  input.signal?.throwIfAborted();

  const previousAnalysisRun = await getLatestCompletedAnalysisRunForRepository(
    input.pool,
    input.organizationId,
    input.repositoryId,
    { excludeSnapshotId: input.snapshotId },
  );

  input.signal?.throwIfAborted();

  const analysisRun = await createAnalysisRun(input.pool, {
    ...(input.analysisRunId !== undefined ? { id: input.analysisRunId } : {}),
    organizationId: input.organizationId,
    snapshotId: input.snapshotId,
    status: "running",
    parserVersions,
  });

  try {
    // Use a read-only storage wrapper during analysis so the new run's cache
    // artifact is written only after the PostgreSQL transaction commits.
    const readOnlyStorage: ObjectStorageClient | null = input.cacheStorage
      ? {
          put: async () => {},
          get: (key) => input.cacheStorage!.get(key),
          exists: (key) => input.cacheStorage!.exists(key),
          delete: async () => false,
          close: async () => {},
        }
      : null;

    const useIsolatedSandbox = input.isolated ?? true;
    const incrementalResult = useIsolatedSandbox
      ? await (async () => {
          const normalizedFiles = normalizeSnapshotFiles(input.files);
          const globalConfigHash = computeGlobalConfigHash({
            files: normalizedFiles,
            parserVersions,
            rootDir: input.rootDir ?? "/repo",
            tsconfigPath: input.tsconfigPath ?? "tsconfig.json",
          });
          const preloadedCache = await loadPreviousCacheArtifact({
            organizationId: input.organizationId,
            repositoryId: input.repositoryId,
            previousAnalysisRun,
            parserVersions,
            globalConfigHash,
            cacheStorage: readOnlyStorage,
          });
          return runIsolatedPhase3Analysis({
            organizationId: input.organizationId,
            repositoryId: input.repositoryId,
            snapshotId: input.snapshotId,
            analysisRunId: analysisRun.id,
            files: normalizedFiles,
            ...(input.rootDir !== undefined ? { rootDir: input.rootDir } : {}),
            ...(input.tsconfigPath !== undefined
              ? { tsconfigPath: input.tsconfigPath }
              : {}),
            parserVersions,
            previousAnalysisRun,
            preloadedCache,
            ...(input.analysisTimeoutMs !== undefined
              ? { timeoutMs: input.analysisTimeoutMs }
              : {}),
            ...(input.maxHeapMb !== undefined
              ? { maxHeapMb: input.maxHeapMb }
              : {}),
            ...(input.signal !== undefined ? { signal: input.signal } : {}),
          });
        })()
      : await runIncrementalPhase3Analysis({
          organizationId: input.organizationId,
          repositoryId: input.repositoryId,
          snapshotId: input.snapshotId,
          analysisRunId: analysisRun.id,
          files: input.files,
          ...(input.rootDir !== undefined ? { rootDir: input.rootDir } : {}),
          ...(input.tsconfigPath !== undefined
            ? { tsconfigPath: input.tsconfigPath }
            : {}),
          parserVersions,
          previousAnalysisRun,
          cacheStorage: readOnlyStorage,
        });

    const coverageSummary = {
      filesAnalyzed: incrementalResult.phase3.summary.filesAnalyzed,
      incremental: incrementalResult.stats,
    };

    input.signal?.throwIfAborted();

    if (input.onBeforeFinalizeTx) {
      await input.onBeforeFinalizeTx();
      input.signal?.throwIfAborted();
    }

    const finalization = await withTenant(
      input.pool,
      input.organizationId,
      async (client) => {
        await lockRepositoryForAnalysisFinalizationTx(client, input.repositoryId);

        const completedForSnapshot = await getCompletedAnalysisRunForSnapshotTx(
          client,
          input.snapshotId,
        );
        if (completedForSnapshot !== null) {
          await updateAnalysisRunStatusTx(
            client,
            analysisRun.id,
            "failed",
            new Date(),
            {
              ...coverageSummary,
              skippedReason: "already_completed",
              supersededByAnalysisRunId: completedForSnapshot.id,
            },
          );
          return {
            status: "skipped_already_completed" as const,
            analysisRunId: completedForSnapshot.id,
          };
        }

        const hasNewer = await hasNewerCompletedAnalysisRunForSnapshotTx(
          client,
          input.repositoryId,
          input.snapshotId,
        );
        if (hasNewer) {
          await updateAnalysisRunStatusTx(
            client,
            analysisRun.id,
            "failed",
            new Date(),
            {
              ...coverageSummary,
              skippedReason: "stale_snapshot",
            },
          );
          return {
            status: "skipped_stale_snapshot" as const,
            analysisRunId: analysisRun.id,
          };
        }

        input.signal?.throwIfAborted();

        const effectivePreviousRun =
          await getLatestCompletedAnalysisRunForRepositoryTx(
            client,
            input.repositoryId,
            {
              excludeSnapshotId: input.snapshotId,
              excludeAnalysisRunId: analysisRun.id,
            },
          );

        const persistedGraph = await persistGraphBuildTx(client, {
          organizationId: input.organizationId,
          analysisRunId: analysisRun.id,
          nodes: incrementalResult.graphProjection.nodes,
          edges: incrementalResult.graphProjection.edges,
          evidence: incrementalResult.graphProjection.evidence,
          previousAnalysisRunId: effectivePreviousRun?.id ?? null,
          completeAnalysisRun: {
            completedAt: new Date(),
            coverageSummary,
          },
        });

        if (input.onAfterPersistBeforeCommit) {
          await input.onAfterPersistBeforeCommit();
        }

        input.signal?.throwIfAborted();

        return {
          status: "completed" as const,
          analysisRunId: analysisRun.id,
          persistedGraph,
        };
      },
    );

    if (finalization.status !== "completed") {
      return {
        ...incrementalResult,
        status: finalization.status,
        analysisRunId: finalization.analysisRunId,
      };
    }

    if (input.cacheStorage) {
      const cacheKey = analysisCacheObjectKey(
        input.organizationId,
        input.repositoryId,
        input.snapshotId,
        analysisRun.id,
      );
      await input.cacheStorage
        .put(
          cacheKey,
          serializeAnalysisCacheArtifact(incrementalResult.cacheArtifact),
          { contentType: "application/json" },
        )
        .catch((cacheError: unknown) => {
          console.warn(
            `[incremental-analysis] post-commit cache write failed for run=${analysisRun.id}:`,
            cacheError instanceof Error ? cacheError.message : String(cacheError),
          );
        });
    }

    return {
      ...incrementalResult,
      status: "completed",
      analysisRunId: analysisRun.id,
      persistedGraph: finalization.persistedGraph,
    };
  } catch (error) {
    await updateAnalysisRunStatus(
      input.pool,
      input.organizationId,
      analysisRun.id,
      "failed",
      new Date(),
    ).catch(() => {});
    throw error;
  }
}
