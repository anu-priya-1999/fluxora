import {
  getPool,
  getRepositoryByGithubRepoId,
  savePullRequestWithFiles,
} from "@fluxora/db";
import type { SecretsClient } from "@fluxora/infrastructure";
import {
  PULL_REQUEST_WEBHOOK_JOB_TYPE,
  type Job,
} from "@fluxora/shared-types";

import type { JobHandler, JobHandlerContext } from "../handlers.ts";
import {
  createGithubIngestClient,
  type GithubPullRequestClient,
} from "../github/client.ts";
import {
  loadGithubAppConfig,
  loadGithubAppConfigFromSecrets,
  type GithubAppConfig,
} from "../github/config.ts";
import {
  permanentIngestionError,
  retryableIngestionError,
} from "../ingest/errors.ts";
import { loadPullRequestLimits } from "./limits.ts";
import {
  processPullRequestJob,
  type PullRequestProcessorDependencies,
} from "./processor.ts";

export interface ProductionPullRequestDependenciesOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly secretsClient?: SecretsClient | undefined;
  readonly githubAppConfig?: GithubAppConfig | null | undefined;
}

export function createProductionPullRequestDependencies(
  envOrOptions: NodeJS.ProcessEnv | ProductionPullRequestDependenciesOptions = process.env,
): PullRequestProcessorDependencies {
  const isOptionsObject =
    "env" in envOrOptions ||
    "secretsClient" in envOrOptions ||
    "githubAppConfig" in envOrOptions;
  const options: ProductionPullRequestDependenciesOptions = isOptionsObject
    ? (envOrOptions as ProductionPullRequestDependenciesOptions)
    : { env: envOrOptions as NodeJS.ProcessEnv };
  const env = options.env ?? process.env;

  let github: GithubPullRequestClient;
  if (options.githubAppConfig !== undefined) {
    github =
      options.githubAppConfig === null
        ? missingGithubConfigClient()
        : createGithubIngestClient({ config: options.githubAppConfig });
  } else if (options.secretsClient !== undefined) {
    github = createSecretsBackedGithubPullRequestClient(options.secretsClient, env);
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
      async getRepositoryByGithubRepoId(organizationId, githubRepoId) {
        return getRepositoryByGithubRepoId(getPool(), organizationId, githubRepoId);
      },
    },
    github,
    storage: {
      async savePullRequestWithFiles(input) {
        return savePullRequestWithFiles(getPool(), input);
      },
    },
    limits: loadPullRequestLimits(env),
  };
}

export function createPullRequestWebhookHandler(
  deps: PullRequestProcessorDependencies,
): JobHandler {
  return async (job: Job, context?: JobHandlerContext): Promise<void> => {
    if (job.type !== PULL_REQUEST_WEBHOOK_JOB_TYPE) {
      throw permanentIngestionError(
        "invalid_payload",
        `handler received unexpected job type ${job.type}`,
      );
    }

    context?.signal.throwIfAborted();
    await processPullRequestJob(job, deps, context?.signal);
  };
}

function missingGithubConfigClient(): GithubPullRequestClient {
  const missing = (): never => {
    throw retryableIngestionError(
      "misconfigured",
      "GitHub App credentials are not configured on the worker",
    );
  };

  return {
    mintInstallationToken: missing,
    getPullRequest: missing,
    getPullRequestFiles: missing,
  };
}

function missingProductionSecretsGithubClient(): GithubPullRequestClient {
  const missing = async (): Promise<never> => {
    throw retryableIngestionError(
      "misconfigured",
      "SecretsClient is required to resolve GitHub App credentials in production",
    );
  };

  return {
    mintInstallationToken: missing,
    getPullRequest: missing,
    getPullRequestFiles: missing,
  };
}

function createSecretsBackedGithubPullRequestClient(
  secretsClient: SecretsClient,
  env: NodeJS.ProcessEnv,
): GithubPullRequestClient {
  let cachedPromise: Promise<GithubPullRequestClient> | undefined;

  const resolveClient = async (): Promise<GithubPullRequestClient> => {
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
    async getPullRequest(token, fullName, pullNumber, signal) {
      return (await resolveClient()).getPullRequest(
        token,
        fullName,
        pullNumber,
        signal,
      );
    },
    async getPullRequestFiles(token, fullName, pullNumber, options) {
      return (await resolveClient()).getPullRequestFiles(
        token,
        fullName,
        pullNumber,
        options,
      );
    },
  };
}
