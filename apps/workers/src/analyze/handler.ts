import { getPool } from "@fluxora/db";
import type { ObjectStorageClient } from "@fluxora/infrastructure";
import {
  REPOSITORY_ANALYZE_JOB_TYPE,
  type Job,
} from "@fluxora/shared-types";

import type { JobHandler, JobHandlerContext } from "../handlers.ts";
import {
  permanentIngestionError,
  retryableIngestionError,
} from "../ingest/errors.ts";
import { loadIngestLimits } from "../ingest/limits.ts";
import {
  createObjectStorageClient,
  loadObjectStorageConfig,
} from "../ingest/storage-config.ts";
import {
  analyzeRepositorySnapshotJob,
  loadAnalysisTimeoutMs,
  type RepositoryAnalyzeDependencies,
} from "./analyze.ts";

export function createProductionAnalyzeDependencies(
  env: NodeJS.ProcessEnv = process.env,
): RepositoryAnalyzeDependencies {
  const storageConfig = loadObjectStorageConfig(env);
  const storage =
    storageConfig === null
      ? missingObjectStorageClient()
      : createObjectStorageClient(storageConfig);

  return {
    pool: () => getPool(),
    storage,
    limits: loadIngestLimits(env),
    analysisTimeoutMs: loadAnalysisTimeoutMs(env),
  };
}

export function createRepositoryAnalyzeHandler(
  deps: RepositoryAnalyzeDependencies,
): JobHandler {
  return async (job: Job, context?: JobHandlerContext): Promise<void> => {
    if (job.type !== REPOSITORY_ANALYZE_JOB_TYPE) {
      throw permanentIngestionError(
        "invalid_payload",
        `handler received unexpected job type ${job.type}`,
      );
    }

    context?.signal.throwIfAborted();
    const result = await analyzeRepositorySnapshotJob(
      job,
      deps,
      context?.signal,
    );

    if (result.status === "completed") {
      console.info(
        `[repository.analyze] completed job=${job.id} org=${result.organizationId} repo=${result.repositoryId} snapshot=${result.snapshotId} run=${result.analysisRunId} mode=${result.stats.mode} fallback=${result.stats.fallbackReason ?? "none"} parsed=${result.stats.filesParsed} reused=${result.stats.cachedFilesReused}`,
      );
    } else {
      console.info(
        `[repository.analyze] ${result.status} job=${job.id} org=${result.organizationId} repo=${result.repositoryId} snapshot=${result.snapshotId}`,
      );
    }
  };
}

function missingObjectStorageClient(): ObjectStorageClient {
  const missing = async (): Promise<never> => {
    throw retryableIngestionError(
      "misconfigured",
      "object storage is not configured on the worker",
    );
  };

  return {
    put: missing,
    get: missing,
    exists: missing,
    delete: missing,
    close: async () => undefined,
  };
}
