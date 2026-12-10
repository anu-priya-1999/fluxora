import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

import {
  getRepositorySnapshotById,
  hasNewerCompletedAnalysisRunForSnapshot,
  listAnalysisRuns,
  type PersistGraphBuildResult,
} from "@fluxora/db";
import {
  snapshotObjectKey,
  type ObjectStorageClient,
} from "@fluxora/infrastructure";
import {
  getTracer,
  markSpanError,
  markSpanSuccess,
} from "@fluxora/observability";
import {
  parseRepositoryAnalyzeJobPayload,
  type Job,
} from "@fluxora/shared-types";

import {
  runAndPersistIncrementalAnalysis,
  type DbPool,
  type IncrementalAnalysisStats,
} from "../incremental/index.ts";
import { extractTarGz } from "../ingest/archive.ts";
import {
  permanentIngestionError,
  retryableIngestionError,
} from "../ingest/errors.ts";
import type { IngestLimits } from "../ingest/limits.ts";
import { SNAPSHOT_OBJECT_NAME } from "../ingest/persist-snapshot.ts";
import { createIngestWorkDir, removeIngestWorkDir } from "../ingest/workdir.ts";
import type { SnapshotFileMap } from "../modules/graph.ts";

const tracer = getTracer("@fluxora/workers");

export const DEFAULT_ANALYSIS_TIMEOUT_MS = 180_000;

export function loadAnalysisTimeoutMs(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.FLUXORA_ANALYSIS_TIMEOUT_MS;
  if (raw === undefined || raw.trim().length === 0) {
    return DEFAULT_ANALYSIS_TIMEOUT_MS;
  }

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error("FLUXORA_ANALYSIS_TIMEOUT_MS must be a positive integer");
  }

  return parsed;
}

export interface RepositoryAnalyzeDependencies {
  readonly pool: DbPool | (() => DbPool);
  readonly storage: ObjectStorageClient;
  readonly limits: IngestLimits;
  readonly analysisTimeoutMs?: number;
  readonly parserVersions?: Readonly<Record<string, string>>;
  readonly createWorkDir?: () => Promise<string>;
  readonly removeWorkDir?: (directory: string) => Promise<void>;
  /** Optional barrier hook invoked immediately before entering the finalization transaction (tests only). */
  readonly onBeforeFinalizeTx?: (context: {
    readonly snapshotId: string;
    readonly analysisRunId?: string;
  }) => Promise<void>;
  /** Optional hook invoked inside the finalization transaction after persistence and before COMMIT (tests only). */
  readonly onAfterPersistBeforeCommit?: (context: {
    readonly snapshotId: string;
  }) => Promise<void>;
}

export type RepositoryAnalyzeResult =
  | {
      readonly status: "completed";
      readonly organizationId: string;
      readonly repositoryId: string;
      readonly snapshotId: string;
      readonly analysisRunId: string;
      readonly stats: IncrementalAnalysisStats;
      readonly persistedGraph: PersistGraphBuildResult;
    }
  | {
      readonly status: "skipped_already_completed";
      readonly organizationId: string;
      readonly repositoryId: string;
      readonly snapshotId: string;
      readonly analysisRunId: string;
    }
  | {
      readonly status: "skipped_stale_snapshot";
      readonly organizationId: string;
      readonly repositoryId: string;
      readonly snapshotId: string;
    };

/**
 * Reads all extracted regular files from `root` into a deterministic `SnapshotFileMap`
 * keyed by normalized POSIX relative path.
 */
async function readExtractedSnapshotFiles(
  root: string,
  signal?: AbortSignal,
): Promise<SnapshotFileMap> {
  const files = new Map<string, string>();
  const relativePaths: string[] = [];

  async function walk(directory: string): Promise<void> {
    signal?.throwIfAborted();
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        continue;
      }

      if (entry.isDirectory()) {
        await walk(absolute);
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      const relative = path.relative(root, absolute).split(path.sep).join("/");
      if (relative.length > 0) {
        relativePaths.push(relative);
      }
    }
  }

  await walk(root);
  relativePaths.sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );

  for (const relativePath of relativePaths) {
    signal?.throwIfAborted();
    const content = await readFile(path.join(root, relativePath), "utf8");
    files.set(relativePath, content);
  }

  return files;
}

/**
 * Executes deterministic repository snapshot analysis for a `repository.analyze` job:
 * - Validates tenant & snapshot ownership under PostgreSQL RLS.
 * - Enforces idempotency (skips if snapshot already has a completed AnalysisRun).
 * - Enforces snapshot ordering (skips if a newer snapshot already has a completed AnalysisRun).
 * - Loads and checksum-verifies the immutable snapshot archive from ObjectStorage.
 * - Extracts safely with path-traversal and size/count/time limits.
 * - Runs incremental-first Phase 3 + Graph Projection + transactional persistence via
 *   `runAndPersistIncrementalAnalysis` (with automatic full-analysis fallback).
 */
export async function analyzeRepositorySnapshotJob(
  job: Job,
  deps: RepositoryAnalyzeDependencies,
  callerSignal?: AbortSignal,
): Promise<RepositoryAnalyzeResult> {
  callerSignal?.throwIfAborted();
  const payload = parseRepositoryAnalyzeJobPayload(job.payload);
  if (payload === null) {
    throw permanentIngestionError(
      "invalid_payload",
      "repository.analyze payload is invalid",
    );
  }

  const span = tracer.startSpan("fluxora.analyze.repository_snapshot", {
    attributes: {
      "fluxora.job.id": job.id,
      "fluxora.job.organization_id": job.organizationId,
      "fluxora.repository.id": payload.repositoryId,
      "fluxora.snapshot.id": payload.snapshotId,
    },
  });

  const createWorkDir = deps.createWorkDir ?? createIngestWorkDir;
  const removeWorkDir = deps.removeWorkDir ?? removeIngestWorkDir;
  const analysisTimeoutMs =
    deps.analysisTimeoutMs ?? DEFAULT_ANALYSIS_TIMEOUT_MS;
  let workDir: string | undefined;

  try {
    callerSignal?.throwIfAborted();
    const pool = typeof deps.pool === "function" ? deps.pool() : deps.pool;
    const snapshot = await getRepositorySnapshotById(
      pool,
      job.organizationId,
      payload.snapshotId,
    );

    if (snapshot === null || snapshot.repositoryId !== payload.repositoryId) {
      throw permanentIngestionError(
        "tenant_mismatch",
        "snapshot does not belong to the job organization or repository",
      );
    }

    if (
      payload.commitSha !== undefined &&
      payload.commitSha !== snapshot.commitSha
    ) {
      throw permanentIngestionError(
        "invalid_payload",
        "payload commitSha does not match the persisted snapshot",
      );
    }

    callerSignal?.throwIfAborted();
    const existingRuns = await listAnalysisRuns(
      pool,
      job.organizationId,
      snapshot.id,
    );
    const completedRun = existingRuns.find((run) => run.status === "completed");
    if (completedRun !== undefined) {
      span.setAttribute("fluxora.analysis.skipped", "already_completed");
      markSpanSuccess(span);
      return {
        status: "skipped_already_completed",
        organizationId: job.organizationId,
        repositoryId: snapshot.repositoryId,
        snapshotId: snapshot.id,
        analysisRunId: completedRun.id,
      };
    }

    callerSignal?.throwIfAborted();
    const hasNewerCompleted = await hasNewerCompletedAnalysisRunForSnapshot(
      pool,
      job.organizationId,
      snapshot.repositoryId,
      snapshot.id,
    );
    if (hasNewerCompleted) {
      span.setAttribute("fluxora.analysis.skipped", "stale_snapshot");
      markSpanSuccess(span);
      return {
        status: "skipped_stale_snapshot",
        organizationId: job.organizationId,
        repositoryId: snapshot.repositoryId,
        snapshotId: snapshot.id,
      };
    }

    callerSignal?.throwIfAborted();
    const objectKey = snapshotObjectKey(
      job.organizationId,
      snapshot.repositoryId,
      snapshot.id,
      SNAPSHOT_OBJECT_NAME,
    );

    let archiveBytes: Uint8Array;
    try {
      const exists = await deps.storage.exists(objectKey);
      if (!exists) {
        throw retryableIngestionError(
          "object_storage",
          "snapshot archive is missing from object storage",
        );
      }
      archiveBytes = await deps.storage.get(objectKey);
    } catch (error) {
      if (error instanceof Error && error.name === "IngestionError") {
        throw error;
      }
      throw retryableIngestionError(
        "object_storage",
        "failed to load snapshot archive from object storage",
      );
    }

    const actualSha256 = createHash("sha256")
      .update(archiveBytes)
      .digest("hex");
    if (actualSha256 !== snapshot.sha256) {
      throw permanentIngestionError(
        "unsafe_archive",
        "snapshot archive checksum mismatch",
      );
    }

    callerSignal?.throwIfAborted();
    workDir = await createWorkDir();

    const timeoutSignal = AbortSignal.timeout(analysisTimeoutMs);
    const signal =
      callerSignal !== undefined
        ? AbortSignal.any([timeoutSignal, callerSignal])
        : timeoutSignal;

    await extractTarGz(
      Readable.from(archiveBytes),
      workDir,
      {
        ...deps.limits,
        timeoutMs: analysisTimeoutMs,
      },
      signal,
      { stripRoot: false },
    );

    const files = await readExtractedSnapshotFiles(workDir, signal);

    signal.throwIfAborted();
    const stillHasNewer = await hasNewerCompletedAnalysisRunForSnapshot(
      pool,
      job.organizationId,
      snapshot.repositoryId,
      snapshot.id,
    );
    if (stillHasNewer) {
      span.setAttribute("fluxora.analysis.skipped", "stale_snapshot");
      markSpanSuccess(span);
      return {
        status: "skipped_stale_snapshot",
        organizationId: job.organizationId,
        repositoryId: snapshot.repositoryId,
        snapshotId: snapshot.id,
      };
    }

    const result = await runAndPersistIncrementalAnalysis({
      pool,
      organizationId: job.organizationId,
      repositoryId: snapshot.repositoryId,
      snapshotId: snapshot.id,
      files,
      ...(deps.parserVersions !== undefined
        ? { parserVersions: deps.parserVersions }
        : {}),
      cacheStorage: deps.storage,
      analysisTimeoutMs,
      signal,
      ...(deps.onBeforeFinalizeTx !== undefined
        ? {
            onBeforeFinalizeTx: () =>
              deps.onBeforeFinalizeTx!({ snapshotId: snapshot.id }),
          }
        : {}),
      ...(deps.onAfterPersistBeforeCommit !== undefined
        ? {
            onAfterPersistBeforeCommit: () =>
              deps.onAfterPersistBeforeCommit!({ snapshotId: snapshot.id }),
          }
        : {}),
    });

    if (result.status === "skipped_already_completed") {
      span.setAttribute("fluxora.analysis.skipped", "already_completed");
      markSpanSuccess(span);
      return {
        status: "skipped_already_completed",
        organizationId: job.organizationId,
        repositoryId: snapshot.repositoryId,
        snapshotId: snapshot.id,
        analysisRunId: result.analysisRunId,
      };
    }

    if (result.status === "skipped_stale_snapshot") {
      span.setAttribute("fluxora.analysis.skipped", "stale_snapshot");
      markSpanSuccess(span);
      return {
        status: "skipped_stale_snapshot",
        organizationId: job.organizationId,
        repositoryId: snapshot.repositoryId,
        snapshotId: snapshot.id,
      };
    }

    span.setAttributes({
      "fluxora.analysis_run.id": result.analysisRunId,
      "fluxora.analysis.mode": result.stats.mode,
      "fluxora.analysis.files_parsed": result.stats.filesParsed,
      "fluxora.analysis.cached_files_reused": result.stats.cachedFilesReused,
    });
    markSpanSuccess(span);

    return {
      status: "completed",
      organizationId: job.organizationId,
      repositoryId: snapshot.repositoryId,
      snapshotId: snapshot.id,
      analysisRunId: result.analysisRunId,
      stats: result.stats,
      persistedGraph: result.persistedGraph!,
    };
  } catch (error) {
    markSpanError(span, error);
    throw error;
  } finally {
    if (workDir !== undefined) {
      await removeWorkDir(workDir).catch(() => undefined);
    }
    span.end();
  }
}
