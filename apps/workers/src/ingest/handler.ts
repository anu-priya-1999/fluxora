import {
  createEvent,
  createRepositorySnapshot,
  createRepositorySnapshotAndEnqueueAnalysis,
  getGithubInstallationByOrganizationId,
  getPool,
  getRepositoryById,
  updateRepository,
} from "@fluxora/db";
import type { ObjectStorageClient, SecretsClient } from "@fluxora/infrastructure";
import {
  REPOSITORY_INGEST_JOB_TYPE,
  type Job,
} from "@fluxora/shared-types";

import type { JobHandler, JobHandlerContext } from "../handlers.ts";
import { createGithubIngestClient } from "../github/client.ts";
import {
  loadGithubAppConfig,
  loadGithubAppConfigFromSecrets,
  type GithubAppConfig,
} from "../github/config.ts";
import { redactForLog } from "../github/redact.ts";
import { retryableIngestionError, permanentIngestionError } from "./errors.ts";
import { ingestRepositoryJob } from "./ingest.ts";
import type { RepositoryIngestDependencies } from "./ingest.ts";
import { loadIngestLimits } from "./limits.ts";
import {
  createObjectStorageClient,
  loadObjectStorageConfig,
  objectStorageUri,
} from "./storage-config.ts";
import { removeIngestWorkDir } from "./workdir.ts";

export interface ProductionIngestDependenciesOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly secretsClient?: SecretsClient | undefined;
  readonly githubAppConfig?: GithubAppConfig | null | undefined;
}

export function createProductionIngestDependencies(
  envOrOptions: NodeJS.ProcessEnv | ProductionIngestDependenciesOptions = process.env,
): RepositoryIngestDependencies {
  const isOptionsObject =
    "env" in envOrOptions ||
    "secretsClient" in envOrOptions ||
    "githubAppConfig" in envOrOptions;
  const options: ProductionIngestDependenciesOptions = isOptionsObject
    ? (envOrOptions as ProductionIngestDependenciesOptions)
    : { env: envOrOptions as NodeJS.ProcessEnv };
  const env = options.env ?? process.env;
  const storageConfig = loadObjectStorageConfig(env);
  const storage =
    storageConfig === null
      ? missingObjectStorageClient()
      : createObjectStorageClient(storageConfig);

  let github: RepositoryIngestDependencies["github"];
  if (options.githubAppConfig !== undefined) {
    github =
      options.githubAppConfig === null
        ? missingGithubConfigClient()
        : createGithubIngestClient({ config: options.githubAppConfig });
  } else if (options.secretsClient !== undefined) {
    github = createSecretsBackedGithubIngestClient(options.secretsClient, env);
  } else if (env.NODE_ENV === "production") {
    github = missingProductionSecretsGithubClient();
  } else {
    const config = loadGithubAppConfig(env);
    github =
      config === null
        ? missingGithubConfigClient()
        : createGithubIngestClient({ config });
  }

  return {
    lookup: {
      async getRepositoryById(organizationId, repositoryId) {
        return getRepositoryById(getPool(), organizationId, repositoryId);
      },
      async getGithubInstallationId(organizationId) {
        const installation = await getGithubInstallationByOrganizationId(
          getPool(),
          organizationId,
        );
        return installation === null ? null : installation.githubInstallationId;
      },
      async updateConnectionStatus(organizationId, repositoryId, status) {
        await updateRepository(getPool(), organizationId, repositoryId, {
          connectionStatus: status,
        });
      },
    },
    github,
    limits: loadIngestLimits(env),
    storage,
    objectStorageUri: (key) => {
      if (storageConfig === null) {
        throw retryableIngestionError(
          "misconfigured",
          "object storage is not configured on the worker",
        );
      }

      return objectStorageUri(storageConfig, key);
    },
    snapshots: {
      create(input) {
        return createRepositorySnapshot(getPool(), input);
      },
      createAndEnqueueAnalysis(input) {
        return createRepositorySnapshotAndEnqueueAnalysis(getPool(), input);
      },
    },
    events: {
      async publish(input) {
        return createEvent(getPool(), input);
      },
    },
  };
}

export function createRepositoryIngestHandler(
  deps: RepositoryIngestDependencies,
): JobHandler {
  const removeWorkDir = deps.removeWorkDir ?? removeIngestWorkDir;

  return async (job: Job, context?: JobHandlerContext): Promise<void> => {
    if (job.type !== REPOSITORY_INGEST_JOB_TYPE) {
      throw permanentIngestionError(
        "invalid_payload",
        `handler received unexpected job type ${job.type}`,
      );
    }

    context?.signal.throwIfAborted();
    const result = await ingestRepositoryJob(job, deps, context?.signal);
    try {
      context?.signal.throwIfAborted();
      console.info(
        redactForLog(
          `[repository.ingest] completed job=${result.jobId} org=${result.organizationId} repo=${result.repositoryId} ref=${result.ref} commit=${result.commitSha} snapshot=${result.snapshotId} files=${result.fileCount} bytes=${result.sizeBytes}${result.event !== undefined ? ` event=${result.event.id}` : ""}`,
        ),
      );
    } finally {
      await removeWorkDir(result.workDir);
    }
  };
}

function missingGithubConfigClient(): RepositoryIngestDependencies["github"] {
  const missing = (): never => {
    throw retryableIngestionError(
      "misconfigured",
      "GitHub App credentials are not configured on the worker",
    );
  };

  return {
    mintInstallationToken: missing,
    getRepository: missing,
    resolveCommit: missing,
    downloadTarball: missing,
  };
}

function missingProductionSecretsGithubClient(): RepositoryIngestDependencies["github"] {
  const missing = async (): Promise<never> => {
    throw retryableIngestionError(
      "misconfigured",
      "SecretsClient is required to resolve GitHub App credentials in production",
    );
  };

  return {
    mintInstallationToken: missing,
    getRepository: missing,
    resolveCommit: missing,
    downloadTarball: missing,
  };
}

function createSecretsBackedGithubIngestClient(
  secretsClient: SecretsClient,
  env: NodeJS.ProcessEnv,
): RepositoryIngestDependencies["github"] {
  let cachedPromise: Promise<RepositoryIngestDependencies["github"]> | undefined;

  const resolveClient = async (): Promise<RepositoryIngestDependencies["github"]> => {
    if (!cachedPromise) {
      cachedPromise = loadGithubAppConfigFromSecrets({ secretsClient, env }).then(
        (config) =>
          config === null
            ? missingGithubConfigClient()
            : createGithubIngestClient({ config }),
      );
    }
    return cachedPromise;
  };

  return {
    async mintInstallationToken(installationId, signal) {
      return (await resolveClient()).mintInstallationToken(installationId, signal);
    },
    async getRepository(token, githubRepoId, signal) {
      return (await resolveClient()).getRepository(token, githubRepoId, signal);
    },
    async resolveCommit(token, fullName, ref, signal) {
      return (await resolveClient()).resolveCommit(token, fullName, ref, signal);
    },
    async downloadTarball(token, fullName, commitSha, limits, signal) {
      return (await resolveClient()).downloadTarball(
        token,
        fullName,
        commitSha,
        limits,
        signal,
      );
    },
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
