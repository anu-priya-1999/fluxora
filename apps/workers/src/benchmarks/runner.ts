import { existsSync } from "node:fs";
import path from "node:path";
import type {
  RepositoryDatabaseDetectionResult,
  RepositoryDetectorResult,
  RepositoryEventPatternDetectionResult,
  RepositoryModuleGraph,
  RepositoryNormalizedResult,
  RepositoryRouteDetectionResult,
  RepositorySymbolExtractionResult,
  TreeSitterParseResult,
} from "@fluxora/shared-types";

import { buildGraphProjection } from "../builder/graph-builder.ts";
import { detectRepositoryDatabaseReferences } from "../database/detector.ts";
import { detectRepositoryStack, isIgnoredPath } from "../detect/detector.ts";
import { detectRepositoryEventPatterns } from "../events/detector.ts";
import { GOLDEN_FIXTURE_PINNED_SHA } from "../fixtures/golden.ts";
import { extractRepositoryModuleGraph, type SnapshotFileMap } from "../modules/graph.ts";
import { normalizeAnalysis } from "../normalizer/normalizer.ts";
import { detectRepositoryRoutes } from "../routes/detector.ts";
import { extractSymbolsFromSource, isSupportedSymbolFile } from "../symbols/extractor.ts";
import { parseTreeSitterFile } from "../tree-sitter/index.ts";
import {
  computeFileSizeDistribution,
  loadGoldenBenchmarkSnapshot,
  loadLocalRepositorySnapshot,
  type LoadedRepositoryResult,
} from "./loader.ts";
import {
  DEFAULT_BENCHMARK_BUDGETS,
  type AnalysisStageMetrics,
  type BenchmarkAbortReason,
  type BenchmarkBudgets,
  type BenchmarkSummary,
  type DatasetStats,
  type FileSizeDistribution,
  type GraphProjectionMetrics,
  type RepositoryProvenance,
  type StageTiming,
} from "./types.ts";

export interface RunAnalysisBenchmarkInput {
  readonly repoName: string;
  readonly repoPath?: string | undefined;
  readonly golden?: boolean | undefined;
  readonly files?: SnapshotFileMap | undefined;
  readonly commitSha?: string | null | undefined;
  readonly provenance?: RepositoryProvenance | undefined;
  readonly budgets?: Partial<BenchmarkBudgets> | undefined;
  readonly organizationId?: string | undefined;
  readonly analysisRunId?: string | undefined;
}

function resolveBudgets(
  overrides?: Partial<BenchmarkBudgets>,
): BenchmarkBudgets {
  return {
    maxFileCount: overrides?.maxFileCount ?? DEFAULT_BENCHMARK_BUDGETS.maxFileCount,
    maxTotalBytes: overrides?.maxTotalBytes ?? DEFAULT_BENCHMARK_BUDGETS.maxTotalBytes,
    maxFileBytes: overrides?.maxFileBytes ?? DEFAULT_BENCHMARK_BUDGETS.maxFileBytes,
    timeoutMs: overrides?.timeoutMs ?? DEFAULT_BENCHMARK_BUDGETS.timeoutMs,
    maxRssBytes: overrides?.maxRssBytes ?? DEFAULT_BENCHMARK_BUDGETS.maxRssBytes,
  };
}

function buildDatasetFromMap(
  files: ReadonlyMap<string, string>,
): { dataset: DatasetStats; distribution: FileSizeDistribution } {
  const sizes: number[] = [];
  let totalWalkedBytes = 0;
  let loadedBytes = 0;
  let ignoredFiles = 0;
  let loadedFiles = 0;
  const languageCounts: Record<string, number> = {};

  for (const [relPath, text] of files.entries()) {
    const bytes = Buffer.byteLength(text, "utf8");
    totalWalkedBytes += bytes;
    if (isIgnoredPath(relPath)) {
      ignoredFiles++;
      continue;
    }
    loadedFiles++;
    sizes.push(bytes);
    loadedBytes += bytes;
    const ext = path.posix.extname(relPath.replace(/\\/g, "/")).toLowerCase();
    const lang =
      ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts"
        ? "TypeScript"
        : ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs"
          ? "JavaScript"
          : ext === ".json"
            ? "JSON"
            : ext === ".md" || ext === ".mdx" || ext === ".markdown"
              ? "Markdown"
              : ext === ".css" || ext === ".scss"
                ? "CSS"
                : ext === ".html" || ext === ".htm"
                  ? "HTML"
                  : "Other";
    languageCounts[lang] = (languageCounts[lang] ?? 0) + 1;
  }

  return {
    dataset: {
      totalWalkedFiles: files.size,
      totalWalkedBytes,
      ignoredFiles,
      binaryOrUnreadableFiles: 0,
      loadedFiles,
      loadedBytes,
      languageCounts,
    },
    distribution: computeFileSizeDistribution(sizes),
  };
}

function validateSyntheticMapBudgets(
  files: ReadonlyMap<string, string>,
  budgets: BenchmarkBudgets,
): BenchmarkAbortReason | null {
  let totalBytes = 0;
  let count = 0;
  for (const [relPath, text] of files.entries()) {
    if (isIgnoredPath(relPath)) {
      continue;
    }
    count++;
    const byteLen = Buffer.byteLength(text, "utf8");
    totalBytes += byteLen;
    if (byteLen > budgets.maxFileBytes) {
      return {
        code: "max_file_bytes",
        stage: "snapshot_preparation",
        message: `File "${relPath}" (${byteLen} bytes) exceeded maxFileBytes (${budgets.maxFileBytes})`,
      };
    }
    if (count > budgets.maxFileCount) {
      return {
        code: "max_file_count",
        stage: "snapshot_preparation",
        message: `Loaded file count exceeded maxFileCount (${budgets.maxFileCount})`,
      };
    }
    if (totalBytes > budgets.maxTotalBytes) {
      return {
        code: "max_total_bytes",
        stage: "snapshot_preparation",
        message: `Total loaded bytes (${totalBytes}) exceeded maxTotalBytes (${budgets.maxTotalBytes})`,
      };
    }
  }
  return null;
}

export async function runAnalysisBenchmark(
  input: RunAnalysisBenchmarkInput,
): Promise<BenchmarkSummary> {
  const budgets = resolveBudgets(input.budgets);
  const runStartMs = performance.now();
  const runStartCpu = process.cpuUsage();
  const stages: StageTiming[] = [];

  const baselineMem = process.memoryUsage();
  const baselineRssBytes = baselineMem.rss;
  const baselineHeapUsedBytes = baselineMem.heapUsed;
  let peakRssBytes = baselineRssBytes;
  let peakHeapUsedBytes = baselineHeapUsedBytes;

  const provenance: RepositoryProvenance =
    input.provenance ??
    (input.golden
      ? {
          commitSha: input.commitSha ?? GOLDEN_FIXTURE_PINNED_SHA,
          workingTreeState: "golden_fixture",
          hasUncommittedChanges: false,
        }
      : input.files !== undefined
        ? {
            commitSha: input.commitSha ?? null,
            workingTreeState: "in_memory",
            hasUncommittedChanges: null,
          }
        : {
            commitSha: input.commitSha ?? null,
            workingTreeState: "not_git_or_unknown",
            hasUncommittedChanges: null,
          });

  const sampleMemory = (): NodeJS.MemoryUsage => {
    const mem = process.memoryUsage();
    if (mem.rss > peakRssBytes) peakRssBytes = mem.rss;
    if (mem.heapUsed > peakHeapUsedBytes) peakHeapUsedBytes = mem.heapUsed;
    return mem;
  };

  const checkRuntimeGuard = (stage: string): BenchmarkAbortReason | null => {
    const elapsedMs = performance.now() - runStartMs;
    if (elapsedMs > budgets.timeoutMs) {
      return {
        code: "timeout",
        stage,
        message: `Execution exceeded timeoutMs (${budgets.timeoutMs} ms) at stage ${stage}`,
      };
    }
    const mem = sampleMemory();
    if (mem.rss > budgets.maxRssBytes) {
      return {
        code: "max_rss_bytes",
        stage,
        message: `Process RSS (${mem.rss} bytes) exceeded maxRssBytes (${budgets.maxRssBytes}) at stage ${stage}`,
      };
    }
    return null;
  };

  const makeAbortedSummary = (
    abortReason: BenchmarkAbortReason,
    dataset: DatasetStats,
    fileSizeDistribution: FileSizeDistribution,
  ): BenchmarkSummary => {
    const totalDurationMs = Math.round((performance.now() - runStartMs) * 1000) / 1000;
    const totalCpu = process.cpuUsage(runStartCpu);
    return {
      repoName: input.repoName,
      repoPath: input.repoPath ?? (input.golden ? "fixtures/golden/taxonomy" : "<in-memory>"),
      commitSha: provenance.commitSha,
      provenance,
      status: "aborted",
      abortReason,
      budgets,
      dataset,
      fileSizeDistribution,
      stages,
      totalDurationMs,
      totalCpuUserMs: Math.round((totalCpu.user / 1000) * 1000) / 1000,
      totalCpuSystemMs: Math.round((totalCpu.system / 1000) * 1000) / 1000,
      baselineRssBytes,
      baselineHeapUsedBytes,
      peakRssBytes,
      peakHeapUsedBytes,
      throughput: {
        filesPerSecond: null,
        mibPerSecond: null,
      },
      analysisMetrics: null,
      graphProjectionMetrics: null,
    };
  };

  // Stage 1: Snapshot / file-map preparation
  const prepStartMs = performance.now();
  const prepStartCpu = process.cpuUsage();
  const prepHeapBefore = sampleMemory().heapUsed;

  let loaded: LoadedRepositoryResult;
  if (input.files !== undefined) {
    const { dataset, distribution } = buildDatasetFromMap(input.files);
    const budgetErr = validateSyntheticMapBudgets(input.files, budgets);
    loaded = {
      status: budgetErr ? "aborted" : "completed",
      abortReason: budgetErr,
      files: input.files,
      dataset,
      fileSizeDistribution: distribution,
    };
  } else if (input.golden) {
    loaded = loadGoldenBenchmarkSnapshot(budgets);
  } else if (input.repoPath !== undefined && existsSync(input.repoPath)) {
    loaded = loadLocalRepositorySnapshot(input.repoPath, budgets, runStartMs);
  } else {
    const emptyStats = buildDatasetFromMap(new Map());
    stages.push({
      stage: "snapshot_preparation",
      status: "aborted",
      durationMs: Math.round((performance.now() - prepStartMs) * 1000) / 1000,
      cpuUserMs: 0,
      cpuSystemMs: 0,
      heapUsedBeforeBytes: prepHeapBefore,
      heapUsedAfterBytes: sampleMemory().heapUsed,
      rssAfterBytes: sampleMemory().rss,
    });
    return makeAbortedSummary(
      {
        code: "invalid_input",
        stage: "snapshot_preparation",
        message: `Repository path does not exist: ${String(input.repoPath)}`,
      },
      emptyStats.dataset,
      emptyStats.distribution,
    );
  }

  const prepCpu = process.cpuUsage(prepStartCpu);
  const prepMemAfter = sampleMemory();
  stages.push({
    stage: "snapshot_preparation",
    status: loaded.status,
    durationMs: Math.round((performance.now() - prepStartMs) * 1000) / 1000,
    cpuUserMs: Math.round((prepCpu.user / 1000) * 1000) / 1000,
    cpuSystemMs: Math.round((prepCpu.system / 1000) * 1000) / 1000,
    heapUsedBeforeBytes: prepHeapBefore,
    heapUsedAfterBytes: prepMemAfter.heapUsed,
    rssAfterBytes: prepMemAfter.rss,
  });

  if (loaded.status === "aborted" && loaded.abortReason !== null) {
    return makeAbortedSummary(
      loaded.abortReason,
      loaded.dataset,
      loaded.fileSizeDistribution,
    );
  }

  const files = loaded.files;
  const sortedFilePaths = Array.from(files.keys()).sort();

  const runStage = async <T>(
    stageName: string,
    fn: (checkStageGuard: () => BenchmarkAbortReason | null) => Promise<T> | T,
  ): Promise<{ value?: T; aborted?: BenchmarkAbortReason }> => {
    const guardBefore = checkRuntimeGuard(stageName);
    if (guardBefore !== null) {
      stages.push({
        stage: stageName,
        status: "aborted",
        durationMs: 0,
        cpuUserMs: 0,
        cpuSystemMs: 0,
        heapUsedBeforeBytes: sampleMemory().heapUsed,
        heapUsedAfterBytes: sampleMemory().heapUsed,
        rssAfterBytes: sampleMemory().rss,
        note: guardBefore.message,
      });
      return { aborted: guardBefore };
    }

    let intraAbort: BenchmarkAbortReason | null = null;
    const checkStageGuard = (): BenchmarkAbortReason | null => {
      if (intraAbort !== null) {
        return intraAbort;
      }
      const g = checkRuntimeGuard(stageName);
      if (g !== null) {
        intraAbort = g;
      }
      return g;
    };

    const sMs = performance.now();
    const sCpu = process.cpuUsage();
    const sHeapBefore = sampleMemory().heapUsed;
    const value = await fn(checkStageGuard);
    const eCpu = process.cpuUsage(sCpu);
    const eMem = sampleMemory();
    const durationMs = Math.round((performance.now() - sMs) * 1000) / 1000;

    const stageAbort = intraAbort ?? checkRuntimeGuard(stageName);
    if (stageAbort !== null) {
      stages.push({
        stage: stageName,
        status: "aborted",
        durationMs,
        cpuUserMs: Math.round((eCpu.user / 1000) * 1000) / 1000,
        cpuSystemMs: Math.round((eCpu.system / 1000) * 1000) / 1000,
        heapUsedBeforeBytes: sHeapBefore,
        heapUsedAfterBytes: eMem.heapUsed,
        rssAfterBytes: eMem.rss,
        note: stageAbort.message,
      });
      return { aborted: stageAbort };
    }

    stages.push({
      stage: stageName,
      status: "completed",
      durationMs,
      cpuUserMs: Math.round((eCpu.user / 1000) * 1000) / 1000,
      cpuSystemMs: Math.round((eCpu.system / 1000) * 1000) / 1000,
      heapUsedBeforeBytes: sHeapBefore,
      heapUsedAfterBytes: eMem.heapUsed,
      rssAfterBytes: eMem.rss,
    });

    return { value };
  };

  // Stage 2: Stack & language detection
  const detRes = await runStage<RepositoryDetectorResult>("stack_detection", () => {
    const detectorFiles = Array.from(files.keys()).map((p) => ({
      path: p,
      size: Buffer.byteLength(files.get(p) ?? "", "utf8"),
    }));
    return detectRepositoryStack({
      files: detectorFiles,
      readFile: async (relativePath: string) => files.get(relativePath) ?? null,
    });
  });
  if (detRes.aborted || !detRes.value) {
    return makeAbortedSummary(
      detRes.aborted!,
      loaded.dataset,
      loaded.fileSizeDistribution,
    );
  }
  const detection = detRes.value;

  // Stage 3: Symbol extraction (with intra-loop guard checks)
  const symRes = await runStage<RepositorySymbolExtractionResult[]>(
    "symbol_extraction",
    (checkStageGuard) => {
      const extractions: RepositorySymbolExtractionResult[] = [];
      let i = 0;
      for (const relativePath of sortedFilePaths) {
        if (i % 50 === 0) {
          if (checkStageGuard() !== null) {
            break;
          }
        }
        i++;
        if (isIgnoredPath(relativePath)) {
          continue;
        }
        if (isSupportedSymbolFile(relativePath)) {
          const sourceText = files.get(relativePath) ?? "";
          extractions.push(extractSymbolsFromSource({ relativePath, sourceText }));
        }
      }
      return extractions;
    },
  );
  if (symRes.aborted || !symRes.value) {
    return makeAbortedSummary(
      symRes.aborted!,
      loaded.dataset,
      loaded.fileSizeDistribution,
    );
  }
  const symbolExtractions = symRes.value;

  // Stage 4: Module graph extraction
  const modRes = await runStage<RepositoryModuleGraph>(
    "module_graph_extraction",
    () => extractRepositoryModuleGraph({ files }),
  );
  if (modRes.aborted || !modRes.value) {
    return makeAbortedSummary(
      modRes.aborted!,
      loaded.dataset,
      loaded.fileSizeDistribution,
    );
  }
  const moduleGraph = modRes.value;

  // Stage 5: Route detection
  const routeRes = await runStage<RepositoryRouteDetectionResult>(
    "route_detection",
    () => detectRepositoryRoutes({ files }),
  );
  if (routeRes.aborted || !routeRes.value) {
    return makeAbortedSummary(
      routeRes.aborted!,
      loaded.dataset,
      loaded.fileSizeDistribution,
    );
  }
  const routes = routeRes.value;

  // Stage 6: Event detection
  const eventRes = await runStage<RepositoryEventPatternDetectionResult>(
    "event_detection",
    () => detectRepositoryEventPatterns({ files }),
  );
  if (eventRes.aborted || !eventRes.value) {
    return makeAbortedSummary(
      eventRes.aborted!,
      loaded.dataset,
      loaded.fileSizeDistribution,
    );
  }
  const events = eventRes.value;

  // Stage 7: Database reference detection
  const dbRes = await runStage<RepositoryDatabaseDetectionResult>(
    "database_detection",
    () => detectRepositoryDatabaseReferences({ files }),
  );
  if (dbRes.aborted || !dbRes.value) {
    return makeAbortedSummary(
      dbRes.aborted!,
      loaded.dataset,
      loaded.fileSizeDistribution,
    );
  }
  const databaseReferences = dbRes.value;

  // Stage 8: Tree-sitter fallback pass (with intra-loop guard checks)
  const tsRes = await runStage<TreeSitterParseResult[]>(
    "tree_sitter_fallback",
    async (checkStageGuard) => {
      const results: TreeSitterParseResult[] = [];
      const symbolExtractedFiles = new Set(
        symbolExtractions
          .filter((s) => !s.diagnostics.some((d) => d.severity === "error"))
          .map((s) => s.relativePath),
      );
      let i = 0;
      for (const relativePath of sortedFilePaths) {
        if (i % 50 === 0) {
          if (checkStageGuard() !== null) {
            break;
          }
        }
        i++;
        if (isIgnoredPath(relativePath)) {
          continue;
        }
        const sourceText = files.get(relativePath) ?? "";
        const primaryParserSucceeded = symbolExtractedFiles.has(relativePath);
        results.push(
          await parseTreeSitterFile({
            relativePath,
            sourceText,
            primaryParserSucceeded,
          }),
        );
      }
      return results;
    },
  );
  if (tsRes.aborted || !tsRes.value) {
    return makeAbortedSummary(
      tsRes.aborted!,
      loaded.dataset,
      loaded.fileSizeDistribution,
    );
  }
  const treeSitterResults = tsRes.value;

  // Stage 9: Normalization
  const normRes = await runStage<RepositoryNormalizedResult>(
    "normalization",
    () =>
      normalizeAnalysis({
        detectionResult: detection,
        symbolExtractions,
        moduleGraph,
        routeResult: routes,
        eventResult: events,
        databaseResult: databaseReferences,
        treeSitterResults,
      }),
  );
  if (normRes.aborted || !normRes.value) {
    return makeAbortedSummary(
      normRes.aborted!,
      loaded.dataset,
      loaded.fileSizeDistribution,
    );
  }
  const normalized = normRes.value;

  // Stage 10: Graph projection
  const orgId = input.organizationId ?? "00000000-0000-4000-8000-000000000001";
  const runId = input.analysisRunId ?? "00000000-0000-4000-8000-000000000002";
  const projRes = await runStage("graph_projection", () =>
    buildGraphProjection({
      organizationId: orgId,
      analysisRunId: runId,
      normalizedResult: normalized,
    }),
  );
  if (projRes.aborted || !projRes.value) {
    return makeAbortedSummary(
      projRes.aborted!,
      loaded.dataset,
      loaded.fileSizeDistribution,
    );
  }
  const projection = projRes.value;

  const totalDurationMs = Math.round((performance.now() - runStartMs) * 1000) / 1000;
  const totalCpu = process.cpuUsage(runStartCpu);
  const totalSeconds = totalDurationMs / 1000;
  const totalMiB = loaded.dataset.loadedBytes / (1024 * 1024);

  const totalSymbolsExtracted = symbolExtractions.reduce(
    (acc, curr) => acc + curr.symbols.length,
    0,
  );
  const totalTreeSitterFallbacks = treeSitterResults.filter(
    (r) => r.usedFallback && r.success,
  ).length;
  const totalTreeSitterFailures = treeSitterResults.filter(
    (r) => r.usedFallback && !r.success,
  ).length;

  const analysisMetrics: AnalysisStageMetrics = {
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
    totalTreeSitterFailures,
    totalNormalizedSymbols: normalized.symbols.length,
    totalNormalizedRoutes: normalized.routes.length,
    totalNormalizedEvents: normalized.events.length,
    totalNormalizedDatabaseReferences: normalized.databaseReferences.length,
    totalUnresolved: normalized.unresolved.length,
    totalDiagnostics: normalized.diagnostics.length,
    cycleCount: normalized.statistics.cycleCount,
  };

  const graphProjectionMetrics: GraphProjectionMetrics = {
    nodeCount: projection.nodes.length,
    edgeCount: projection.edges.length,
    evidenceCount: projection.evidence.length,
    moduleNodes: projection.statistics.moduleNodes,
    symbolNodes: projection.statistics.symbolNodes,
    routeNodes: projection.statistics.routeNodes,
    eventNodes: projection.statistics.eventNodes,
    databaseNodes: projection.statistics.databaseNodes,
    importEdges: projection.statistics.importEdges,
    routeEdges: projection.statistics.routeEdges,
    eventEdges: projection.statistics.eventEdges,
    databaseEdges: projection.statistics.databaseEdges,
    resolveEdges: projection.statistics.resolveEdges,
  };

  return {
    repoName: input.repoName,
    repoPath: input.repoPath ?? (input.golden ? "fixtures/golden/taxonomy" : "<in-memory>"),
    commitSha: provenance.commitSha,
    provenance,
    status: "completed",
    abortReason: null,
    budgets,
    dataset: loaded.dataset,
    fileSizeDistribution: loaded.fileSizeDistribution,
    stages,
    totalDurationMs,
    totalCpuUserMs: Math.round((totalCpu.user / 1000) * 1000) / 1000,
    totalCpuSystemMs: Math.round((totalCpu.system / 1000) * 1000) / 1000,
    baselineRssBytes,
    baselineHeapUsedBytes,
    peakRssBytes,
    peakHeapUsedBytes,
    throughput: {
      filesPerSecond:
        totalSeconds > 0
          ? Math.round((loaded.dataset.loadedFiles / totalSeconds) * 100) / 100
          : null,
      mibPerSecond:
        totalSeconds > 0
          ? Math.round((totalMiB / totalSeconds) * 1000) / 1000
          : null,
    },
    analysisMetrics,
    graphProjectionMetrics,
  };
}
