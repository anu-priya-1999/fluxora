import ts from "typescript";
import type { PersistGraphBuildResult } from "@fluxora/db";
import type {
  AnalysisRun,
  GraphProjectionResult,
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

import type { RawModuleReference } from "../modules/graph.ts";
import type { Phase3PipelineResult } from "../pipeline/phase3.ts";

export const INCREMENTAL_CACHE_SCHEMA_VERSION =
  "incremental-analysis-cache-v1" as const;

export const DEFAULT_INCREMENTAL_PARSER_VERSIONS: Readonly<
  Record<string, string>
> = {
  phase3: "1.0.0",
  typescript: ts.version,
  treeSitter: "web-tree-sitter-1",
  normalizer: "1.0.0",
  graphBuilder: "1.0.0",
  cacheSchema: INCREMENTAL_CACHE_SCHEMA_VERSION,
};

export type IncrementalFallbackReason =
  | "no_previous_run"
  | "previous_run_incomplete"
  | "cache_missing"
  | "cache_corrupt"
  | "cache_incompatible"
  | "global_config_changed"
  | "missing_cached_file_entry"
  | null;

export interface FileSnapshotDiff {
  readonly addedFiles: readonly string[];
  readonly modifiedFiles: readonly string[];
  readonly deletedFiles: readonly string[];
  readonly unchangedFiles: readonly string[];
}

export interface IncrementalAnalysisStats {
  readonly mode: "full" | "incremental";
  readonly fallbackReason: IncrementalFallbackReason;
  readonly totalFiles: number;
  readonly addedFiles: number;
  readonly modifiedFiles: number;
  readonly deletedFiles: number;
  readonly dependentFilesReprocessed: number;
  readonly filesParsed: number;
  readonly cachedFilesReused: number;
  readonly previousAnalysisRunId: string | null;
  readonly previousSnapshotId: string | null;
  readonly durationMs: number;
}

export interface CachedFileAnalysisEntry {
  readonly sha256: string;
  readonly symbolExtraction: RepositorySymbolExtractionResult | null;
  readonly rawModuleReferences: readonly RawModuleReference[];
  readonly moduleParseDiagnostics: readonly RepositoryModuleGraphDiagnostic[];
  readonly routeDetection: {
    readonly routes: readonly RepositoryApiRoute[];
    readonly routers: readonly RepositoryExpressRouter[];
    readonly diagnostics: readonly RepositoryRouteDiagnostic[];
  };
  readonly eventDetection: {
    readonly producers: readonly RepositoryEventPattern[];
    readonly consumers: readonly RepositoryEventPattern[];
    readonly diagnostics: readonly RepositoryEventPatternDiagnostic[];
  };
  readonly databaseDetection: {
    readonly references: readonly RepositoryDatabaseReference[];
    readonly diagnostics: readonly RepositoryDatabaseDiagnostic[];
  };
  readonly treeSitterResult: TreeSitterParseResult | null;
}

export interface AnalysisCacheArtifact {
  readonly schemaVersion: typeof INCREMENTAL_CACHE_SCHEMA_VERSION;
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly snapshotId: string;
  readonly analysisRunId: string;
  readonly parserVersions: Readonly<Record<string, string>>;
  readonly globalConfigHash: string;
  readonly fileHashes: Readonly<Record<string, string>>;
  readonly reverseDependencies: Readonly<Record<string, readonly string[]>>;
  readonly files: Readonly<Record<string, CachedFileAnalysisEntry>>;
}

export type PreviousAnalysisRunRef = Pick<
  AnalysisRun,
  "id" | "snapshotId" | "status" | "parserVersions"
>;

export interface IncrementalPhase3AnalysisResult {
  readonly phase3: Phase3PipelineResult;
  readonly graphProjection: GraphProjectionResult;
  readonly stats: IncrementalAnalysisStats;
  readonly cacheArtifact: AnalysisCacheArtifact;
}

export type PersistedIncrementalAnalysisStatus =
  | "completed"
  | "skipped_already_completed"
  | "skipped_stale_snapshot";

export interface PersistedIncrementalAnalysisResult
  extends IncrementalPhase3AnalysisResult {
  readonly status: PersistedIncrementalAnalysisStatus;
  readonly analysisRunId: string;
  readonly persistedGraph?: PersistGraphBuildResult;
}
