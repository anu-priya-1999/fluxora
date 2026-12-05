import type { SupportedFramework, SupportedLanguage } from "@fluxora/shared-types";

export interface BenchmarkBudgets {
  readonly maxFileCount: number;
  readonly maxTotalBytes: number;
  readonly maxFileBytes: number;
  readonly timeoutMs: number;
  readonly maxRssBytes: number;
}

export const DEFAULT_BENCHMARK_BUDGETS: BenchmarkBudgets = {
  maxFileCount: 10_000,
  maxTotalBytes: 100 * 1024 * 1024,
  maxFileBytes: 5 * 1024 * 1024,
  timeoutMs: 120_000,
  maxRssBytes: 1536 * 1024 * 1024,
};

export type BenchmarkAbortCode =
  | "max_file_count"
  | "max_total_bytes"
  | "max_file_bytes"
  | "timeout"
  | "max_rss_bytes"
  | "invalid_input";

export interface BenchmarkAbortReason {
  readonly code: BenchmarkAbortCode;
  readonly stage: string;
  readonly message: string;
}

export interface StageTiming {
  readonly stage: string;
  readonly status: "completed" | "aborted" | "skipped";
  readonly durationMs: number;
  readonly cpuUserMs: number;
  readonly cpuSystemMs: number;
  readonly heapUsedBeforeBytes: number;
  readonly heapUsedAfterBytes: number;
  readonly rssAfterBytes: number;
  readonly note?: string | undefined;
}

export interface FileSizeDistribution {
  readonly count: number;
  readonly totalBytes: number;
  readonly minBytes: number | null;
  readonly maxBytes: number | null;
  readonly meanBytes: number | null;
  readonly p50Bytes: number | null;
  readonly p95Bytes: number | null;
  readonly p99Bytes: number | null;
}

export interface DatasetStats {
  readonly totalWalkedFiles: number;
  readonly totalWalkedBytes: number;
  readonly ignoredFiles: number;
  readonly binaryOrUnreadableFiles: number;
  readonly loadedFiles: number;
  readonly loadedBytes: number;
  readonly languageCounts: Readonly<Record<string, number>>;
}

export interface AnalysisStageMetrics {
  readonly supportedLanguages: readonly SupportedLanguage[];
  readonly supportedFrameworks: readonly SupportedFramework[];
  readonly totalSymbolsExtracted: number;
  readonly totalModuleReferences: number;
  readonly totalModuleInternalEdges: number;
  readonly totalRoutesDetected: number;
  readonly totalEventProducers: number;
  readonly totalEventConsumers: number;
  readonly totalDatabaseReferences: number;
  readonly totalTreeSitterFallbacks: number;
  readonly totalTreeSitterFailures: number;
  readonly totalNormalizedSymbols: number;
  readonly totalNormalizedRoutes: number;
  readonly totalNormalizedEvents: number;
  readonly totalNormalizedDatabaseReferences: number;
  readonly totalUnresolved: number;
  readonly totalDiagnostics: number;
  readonly cycleCount: number;
}

export interface GraphProjectionMetrics {
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly evidenceCount: number;
  readonly moduleNodes: number;
  readonly symbolNodes: number;
  readonly routeNodes: number;
  readonly eventNodes: number;
  readonly databaseNodes: number;
  readonly importEdges: number;
  readonly routeEdges: number;
  readonly eventEdges: number;
  readonly databaseEdges: number;
  readonly resolveEdges: number;
}

export type RepositoryWorkingTreeState =
  | "clean"
  | "dirty"
  | "not_git_or_unknown"
  | "golden_fixture"
  | "in_memory";

export interface RepositoryProvenance {
  readonly commitSha: string | null;
  readonly workingTreeState: RepositoryWorkingTreeState;
  readonly hasUncommittedChanges: boolean | null;
}

export interface BenchmarkSummary {
  readonly repoName: string;
  readonly repoPath: string;
  readonly commitSha: string | null;
  readonly provenance: RepositoryProvenance;
  readonly status: "completed" | "aborted";
  readonly abortReason: BenchmarkAbortReason | null;
  readonly budgets: BenchmarkBudgets;
  readonly dataset: DatasetStats;
  readonly fileSizeDistribution: FileSizeDistribution;
  readonly stages: readonly StageTiming[];
  readonly totalDurationMs: number;
  readonly totalCpuUserMs: number;
  readonly totalCpuSystemMs: number;
  readonly baselineRssBytes: number;
  readonly baselineHeapUsedBytes: number;
  readonly peakRssBytes: number;
  readonly peakHeapUsedBytes: number;
  readonly throughput: {
    readonly filesPerSecond: number | null;
    readonly mibPerSecond: number | null;
  };
  readonly analysisMetrics: AnalysisStageMetrics | null;
  readonly graphProjectionMetrics: GraphProjectionMetrics | null;
}

export type BenchmarkRunLabel =
  | "first_in_process_run"
  | "subsequent_in_process_run";

export interface BenchmarkCliRunRecord {
  readonly runIndex: number;
  readonly runLabel: BenchmarkRunLabel;
  readonly summary: BenchmarkSummary;
}

export interface BenchmarkExecutionMethodology {
  readonly mode: "sequential_in_process";
  readonly isolatedProcesses: false;
  readonly note: string;
}

export interface BenchmarkCliOutput {
  readonly benchmarkVersion: string;
  readonly repoName: string;
  readonly provenance: RepositoryProvenance;
  readonly executionMethodology: BenchmarkExecutionMethodology;
  readonly runCount: number;
  readonly runs: readonly BenchmarkCliRunRecord[];
  readonly failedRun: {
    readonly runIndex: number;
    readonly runLabel: BenchmarkRunLabel;
    readonly error: string;
  } | null;
}
