import { performance } from "node:perf_hooks";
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
import type {
  RepositoryDatabaseDiagnostic,
  RepositoryDatabaseReference,
  RepositoryEventPattern,
  RepositoryEventPatternDiagnostic,
  RepositoryModuleGraphDiagnostic,
  RepositorySymbolExtractionResult,
  RepositoryApiRoute,
  RepositoryExpressRouter,
  RepositoryRouteDiagnostic,
  TreeSitterParseResult,
} from "@fluxora/shared-types";

import { buildGraphProjection } from "../builder/graph-builder.ts";
import { runIsolatedPhase3Analysis } from "../analyze/sandbox.ts";
import {
  detectFileDatabaseReferences,
  summarizeRepositoryDatabaseReferences,
} from "../database/detector.ts";
import { detectRepositoryStack, isIgnoredPath } from "../detect/detector.ts";
import {
  detectFileEventPatterns,
  summarizeRepositoryEventPatterns,
} from "../events/detector.ts";
import {
  assembleRepositoryModuleGraph,
  extractFileRawModuleReferences,
  type RawModuleReference,
  type SnapshotFileMap,
} from "../modules/graph.ts";
import { normalizeAnalysis } from "../normalizer/normalizer.ts";
import type { Phase3PipelineResult } from "../pipeline/phase3.ts";
import {
  detectFileRoutes,
  summarizeRepositoryRoutes,
} from "../routes/detector.ts";
import {
  extractSymbolsFromSource,
  isSupportedSymbolFile,
} from "../symbols/extractor.ts";
import { parseTreeSitterFile } from "../tree-sitter/index.ts";
import {
  analysisCacheObjectKey,
  buildReverseDependencyMap,
  collectDirectDependents,
  computeFileContentHashes,
  computeGlobalConfigHash,
  computeSnapshotDiff,
  normalizeSnapshotFiles,
  parseAndValidateAnalysisCacheArtifact,
  parserVersionsMatch,
  serializeAnalysisCacheArtifact,
} from "./cache.ts";
import {
  DEFAULT_INCREMENTAL_PARSER_VERSIONS,
  INCREMENTAL_CACHE_SCHEMA_VERSION,
  type AnalysisCacheArtifact,
  type CachedFileAnalysisEntry,
  type IncrementalAnalysisStats,
  type IncrementalFallbackReason,
  type IncrementalPhase3AnalysisResult,
  type PersistedIncrementalAnalysisResult,
  type PreviousAnalysisRunRef,
} from "./types.ts";

export interface IncrementalPhase3Input {
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly snapshotId: string;
  readonly analysisRunId: string;
  readonly files: SnapshotFileMap;
  readonly rootDir?: string;
  readonly tsconfigPath?: string;
  readonly parserVersions?: Readonly<Record<string, string>>;
  readonly previousAnalysisRun?: PreviousAnalysisRunRef | null;
  readonly cacheStorage?: ObjectStorageClient | null;
  readonly preloadedCache?:
    | { readonly ok: true; readonly artifact: AnalysisCacheArtifact }
    | {
        readonly ok: false;
        readonly fallbackReason: Exclude<IncrementalFallbackReason, null>;
      };
}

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

async function analyzeSingleFile(
  relativePath: string,
  sourceText: string,
  sha256: string,
): Promise<CachedFileAnalysisEntry> {
  const symbolExtraction = isSupportedSymbolFile(relativePath)
    ? extractSymbolsFromSource({ relativePath, sourceText })
    : null;

  const moduleExtracted = isSupportedSymbolFile(relativePath)
    ? extractFileRawModuleReferences(relativePath, sourceText)
    : { references: [], diagnostics: [] };

  const routeDetection = detectFileRoutes(relativePath, sourceText);
  const eventDetection = detectFileEventPatterns(relativePath, sourceText);
  const databaseDetection = detectFileDatabaseReferences(
    relativePath,
    sourceText,
  );

  const primaryParserSucceeded = symbolExtraction !== null;
  const treeSitterResult = await parseTreeSitterFile({
    relativePath,
    sourceText,
    primaryParserSucceeded,
  });

  return {
    sha256,
    symbolExtraction,
    rawModuleReferences: moduleExtracted.references,
    moduleParseDiagnostics: moduleExtracted.diagnostics,
    routeDetection,
    eventDetection,
    databaseDetection,
    treeSitterResult,
  };
}

async function loadPreviousCacheArtifact(input: {
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly previousAnalysisRun: PreviousAnalysisRunRef | null | undefined;
  readonly parserVersions: Readonly<Record<string, string>>;
  readonly globalConfigHash: string;
  readonly cacheStorage: ObjectStorageClient | null | undefined;
}): Promise<
  | { readonly ok: true; readonly artifact: AnalysisCacheArtifact }
  | {
      readonly ok: false;
      readonly fallbackReason: Exclude<IncrementalFallbackReason, null>;
    }
> {
  const {
    organizationId,
    repositoryId,
    previousAnalysisRun,
    parserVersions,
    globalConfigHash,
    cacheStorage,
  } = input;

  if (!previousAnalysisRun) {
    return { ok: false, fallbackReason: "no_previous_run" };
  }

  if (previousAnalysisRun.status !== "completed") {
    return { ok: false, fallbackReason: "previous_run_incomplete" };
  }

  if (!parserVersionsMatch(parserVersions, previousAnalysisRun.parserVersions)) {
    return { ok: false, fallbackReason: "cache_incompatible" };
  }

  if (!cacheStorage) {
    return { ok: false, fallbackReason: "cache_missing" };
  }

  const key = analysisCacheObjectKey(
    organizationId,
    repositoryId,
    previousAnalysisRun.snapshotId,
    previousAnalysisRun.id,
  );

  let rawBytes: Uint8Array;
  try {
    const exists = await cacheStorage.exists(key);
    if (!exists) {
      return { ok: false, fallbackReason: "cache_missing" };
    }
    rawBytes = await cacheStorage.get(key);
  } catch {
    return { ok: false, fallbackReason: "cache_missing" };
  }

  const parsed = parseAndValidateAnalysisCacheArtifact(rawBytes, {
    organizationId,
    repositoryId,
    snapshotId: previousAnalysisRun.snapshotId,
    analysisRunId: previousAnalysisRun.id,
    parserVersions,
  });

  if (!parsed.ok) {
    return { ok: false, fallbackReason: parsed.reason };
  }

  if (parsed.artifact.globalConfigHash !== globalConfigHash) {
    return { ok: false, fallbackReason: "global_config_changed" };
  }

  return { ok: true, artifact: parsed.artifact };
}

/**
 * Runs deterministic Phase 3 + Graph Projection with incremental file-level reuse.
 *
 * - Compares normalized SHA-256 file hashes against the previous compatible completed run.
 * - Reprocesses only added, modified, and direct-dependent files.
 * - Excludes deleted/renamed-away files so no stale symbols/edges/evidence remain.
 * - Falls back safely to a full analysis on missing, corrupt, incompatible, or globally-changed state.
 * - Recomputes repository-wide module resolution, normalization, and graph projection with fresh run-scoped IDs.
 */
export async function runIncrementalPhase3Analysis(
  input: IncrementalPhase3Input,
): Promise<IncrementalPhase3AnalysisResult> {
  const startedAt = performance.now();
  const rootDir = input.rootDir ?? "/repo";
  const tsconfigPath = input.tsconfigPath ?? "tsconfig.json";
  const parserVersions =
    input.parserVersions ?? DEFAULT_INCREMENTAL_PARSER_VERSIONS;

  const files = normalizeSnapshotFiles(input.files);
  const fileHashes = computeFileContentHashes(files);
  const globalConfigHash = computeGlobalConfigHash({
    files,
    parserVersions,
    rootDir,
    tsconfigPath,
  });

  const sortedPaths = Array.from(files.keys()).sort();
  const analyzablePaths = sortedPaths.filter((p) => !isIgnoredPath(p));
  const analyzableSet = new Set(analyzablePaths);

  const cacheLoad =
    input.preloadedCache !== undefined
      ? input.preloadedCache
      : await loadPreviousCacheArtifact({
          organizationId: input.organizationId,
          repositoryId: input.repositoryId,
          previousAnalysisRun: input.previousAnalysisRun,
          parserVersions,
          globalConfigHash,
          cacheStorage: input.cacheStorage,
        });

  let fallbackReason: IncrementalFallbackReason = cacheLoad.ok
    ? null
    : cacheLoad.fallbackReason;
  let mode: "full" | "incremental" = cacheLoad.ok ? "incremental" : "full";

  let addedCount = 0;
  let modifiedCount = 0;
  let deletedCount = 0;
  let dependentCount = 0;
  let filesToParse = analyzablePaths;
  let filesToReuse: string[] = [];

  if (cacheLoad.ok) {
    const diff = computeSnapshotDiff(cacheLoad.artifact.fileHashes, fileHashes);
    const addedAnalyzable = diff.addedFiles.filter((p) => analyzableSet.has(p));
    const modifiedAnalyzable = diff.modifiedFiles.filter((p) =>
      analyzableSet.has(p),
    );
    const deletedPaths = diff.deletedFiles;

    const directDependents = collectDirectDependents(
      [...addedAnalyzable, ...modifiedAnalyzable, ...deletedPaths],
      cacheLoad.artifact.reverseDependencies,
      analyzableSet,
    );

    const reprocessSet = new Set<string>([
      ...addedAnalyzable,
      ...modifiedAnalyzable,
      ...directDependents,
    ]);

    const candidateReuse = diff.unchangedFiles.filter(
      (p) => analyzableSet.has(p) && !reprocessSet.has(p),
    );

    const missingCachedEntry = candidateReuse.some(
      (p) => cacheLoad.artifact.files[p] === undefined,
    );

    if (missingCachedEntry) {
      mode = "full";
      fallbackReason = "missing_cached_file_entry";
      filesToParse = analyzablePaths;
      filesToReuse = [];
    } else {
      addedCount = addedAnalyzable.length;
      modifiedCount = modifiedAnalyzable.length;
      deletedCount = deletedPaths.length;
      dependentCount = directDependents.filter(
        (d) => !addedAnalyzable.includes(d) && !modifiedAnalyzable.includes(d),
      ).length;
      filesToParse = Array.from(reprocessSet).sort();
      filesToReuse = candidateReuse.sort();
    }
  }

  // Step 18: Stack Detection (fast metadata/manifest pass over current snapshot)
  const detectorFiles = sortedPaths.map((p) => ({
    path: p,
    size: files.get(p)?.length ?? 0,
  }));
  const detection = await detectRepositoryStack({
    files: detectorFiles,
    readFile: async (relativePath: string) => files.get(relativePath) ?? null,
  });

  // Steps 19, 20 (raw parse), 21, 22, 23, 24: per-file results (parsed or reused)
  const fileEntries: Record<string, CachedFileAnalysisEntry> = {};

  for (const reusedPath of filesToReuse) {
    fileEntries[reusedPath] = cacheLoad.ok
      ? cacheLoad.artifact.files[reusedPath]!
      : await analyzeSingleFile(
          reusedPath,
          files.get(reusedPath) ?? "",
          fileHashes[reusedPath]!,
        );
  }

  for (const parsePath of filesToParse) {
    const sourceText = files.get(parsePath) ?? "";
    const sha256 = fileHashes[parsePath]!;
    fileEntries[parsePath] = await analyzeSingleFile(
      parsePath,
      sourceText,
      sha256,
    );
  }

  // Assemble ordered Phase 3 inputs
  const symbolExtractions: RepositorySymbolExtractionResult[] = [];
  const rawReferencesByFile = new Map<string, readonly RawModuleReference[]>();
  const moduleFilesAnalyzed: string[] = [];
  const moduleParseDiagnostics: RepositoryModuleGraphDiagnostic[] = [];
  const allRoutes: RepositoryApiRoute[] = [];
  const allRouters: RepositoryExpressRouter[] = [];
  const routeDiagnostics: RepositoryRouteDiagnostic[] = [];
  const allProducers: RepositoryEventPattern[] = [];
  const allConsumers: RepositoryEventPattern[] = [];
  const eventDiagnostics: RepositoryEventPatternDiagnostic[] = [];
  const allDbReferences: RepositoryDatabaseReference[] = [];
  const dbDiagnostics: RepositoryDatabaseDiagnostic[] = [];
  const treeSitterResults: TreeSitterParseResult[] = [];

  for (const relativePath of analyzablePaths) {
    const entry = fileEntries[relativePath]!;
    if (entry.symbolExtraction !== null) {
      symbolExtractions.push(entry.symbolExtraction);
    }
    if (isSupportedSymbolFile(relativePath)) {
      moduleFilesAnalyzed.push(relativePath);
      rawReferencesByFile.set(relativePath, entry.rawModuleReferences);
      moduleParseDiagnostics.push(...entry.moduleParseDiagnostics);
    }
    allRoutes.push(...entry.routeDetection.routes);
    allRouters.push(...entry.routeDetection.routers);
    routeDiagnostics.push(...entry.routeDetection.diagnostics);
    allProducers.push(...entry.eventDetection.producers);
    allConsumers.push(...entry.eventDetection.consumers);
    eventDiagnostics.push(...entry.eventDetection.diagnostics);
    allDbReferences.push(...entry.databaseDetection.references);
    dbDiagnostics.push(...entry.databaseDetection.diagnostics);
    if (entry.treeSitterResult !== null) {
      treeSitterResults.push(entry.treeSitterResult);
    }
  }

  // Step 20 resolution (repository-wide against current snapshot)
  const moduleGraph = assembleRepositoryModuleGraph({
    files,
    filesAnalyzed: moduleFilesAnalyzed,
    rawReferencesByFile,
    parseDiagnostics: moduleParseDiagnostics,
    rootDir,
    tsconfigPath,
  });

  const routes = summarizeRepositoryRoutes(
    allRoutes,
    allRouters,
    routeDiagnostics,
  );
  const events = summarizeRepositoryEventPatterns(
    allProducers,
    allConsumers,
    eventDiagnostics,
  );
  const databaseReferences = summarizeRepositoryDatabaseReferences(
    allDbReferences,
    dbDiagnostics,
  );

  // Step 25: Repository-wide Normalization
  const normalized = normalizeAnalysis({
    detectionResult: detection,
    symbolExtractions,
    moduleGraph,
    routeResult: routes,
    eventResult: events,
    databaseResult: databaseReferences,
    treeSitterResults,
  });

  const totalSymbolsExtracted = symbolExtractions.reduce(
    (acc, curr) => acc + curr.symbols.length,
    0,
  );
  const totalTreeSitterFallbacks = treeSitterResults.filter(
    (r) => r.usedFallback && r.success,
  ).length;

  const phase3: Phase3PipelineResult = {
    detection,
    symbolExtractions,
    moduleGraph,
    routes,
    events,
    databaseReferences,
    treeSitterResults,
    normalized,
    summary: {
      filesAnalyzed: files.size,
      supportedLanguages: detection.languages,
      supportedFrameworks: detection.frameworks,
      totalSymbolsExtracted,
      totalModuleReferences: moduleGraph.references.length,
      totalModuleInternalEdges: moduleGraph.internalEdges.length,
      totalRoutesDetected: routes.routes.length,
      totalEventProducers: events.producers.length,
      totalEventConsumers: events.consumers.length,
      totalDatabaseReferences: databaseReferences.references.length,
      totalTreeSitterFallbacks,
      totalNormalizedSymbols: normalized.symbols.length,
      totalNormalizedRoutes: normalized.routes.length,
      totalNormalizedEvents: normalized.events.length,
      totalNormalizedDatabaseReferences: normalized.databaseReferences.length,
      totalUnresolved: normalized.unresolved.length,
      totalDiagnostics: normalized.diagnostics.length,
      cycleCount: normalized.statistics.cycleCount,
    },
  };

  // Graph Projection with fresh analysisRunId-scoped UUIDs & EvidenceWriter
  const graphProjection = buildGraphProjection({
    organizationId: input.organizationId,
    analysisRunId: input.analysisRunId,
    normalizedResult: normalized,
  });

  const reverseDependencies = buildReverseDependencyMap(moduleGraph);
  const cacheArtifact: AnalysisCacheArtifact = {
    schemaVersion: INCREMENTAL_CACHE_SCHEMA_VERSION,
    organizationId: input.organizationId,
    repositoryId: input.repositoryId,
    snapshotId: input.snapshotId,
    analysisRunId: input.analysisRunId,
    parserVersions,
    globalConfigHash,
    fileHashes,
    reverseDependencies,
    files: fileEntries,
  };

  if (input.cacheStorage) {
    const cacheKey = analysisCacheObjectKey(
      input.organizationId,
      input.repositoryId,
      input.snapshotId,
      input.analysisRunId,
    );
    await input.cacheStorage.put(
      cacheKey,
      serializeAnalysisCacheArtifact(cacheArtifact),
      { contentType: "application/json" },
    );
  }

  const durationMs = Number((performance.now() - startedAt).toFixed(2));
  const stats: IncrementalAnalysisStats = {
    mode,
    fallbackReason,
    totalFiles: files.size,
    addedFiles: addedCount,
    modifiedFiles: modifiedCount,
    deletedFiles: deletedCount,
    dependentFilesReprocessed: dependentCount,
    filesParsed: filesToParse.length,
    cachedFilesReused: filesToReuse.length,
    previousAnalysisRunId: input.previousAnalysisRun?.id ?? null,
    previousSnapshotId: input.previousAnalysisRun?.snapshotId ?? null,
    durationMs,
  };

  return {
    phase3,
    graphProjection,
    stats,
    cacheArtifact,
  };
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
