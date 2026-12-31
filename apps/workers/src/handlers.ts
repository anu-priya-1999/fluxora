import type { SecretsClient } from "@fluxora/infrastructure";
import type { Job } from "@fluxora/shared-types";
import {
  CHAT_QUERY_JOB_TYPE,
  PULL_REQUEST_IMPACT_ANALYSIS_JOB_TYPE,
  PULL_REQUEST_WEBHOOK_JOB_TYPE,
  REPOSITORY_ANALYZE_JOB_TYPE,
  REPOSITORY_INGEST_JOB_TYPE,
  SIMULATION_NARRATION_JOB_TYPE,
  TELEMETRY_ENRICH_JOB_TYPE,
} from "@fluxora/shared-types";

import { testEchoHandler } from "./handlers/test-echo.ts";
import type { GithubAppConfig } from "./github/config.ts";
import {
  createProductionIngestDependencies,
  createRepositoryIngestHandler,
} from "./ingest/handler.ts";
import {
  createProductionAnalyzeDependencies,
  createRepositoryAnalyzeHandler,
} from "./analyze/handler.ts";
import {
  createProductionPullRequestDependencies,
  createPullRequestWebhookHandler,
} from "./pull-request/handler.ts";
import {
  createProductionPullRequestImpactDependencies,
  createPullRequestImpactAnalysisHandler,
} from "./pull-request/impact-handler.ts";
import {
  createProductionSimulationNarrationDependencies,
  createSimulationNarrationHandler,
} from "./simulation/narration-handler.ts";
import {
  createChatQueryHandler,
  createProductionChatQueryDependencies,
} from "./ai/chat/job-handler.ts";
import {
  createProductionTelemetryEnrichDependencies,
  createTelemetryEnrichHandler,
} from "./telemetry/enrich-handler.ts";

import {
  getAllowedJobTypesForPool,
  type WorkerPool,
} from "./pools.ts";

export interface JobHandlerContext {
  readonly signal: AbortSignal;
}

export type JobHandler = (
  job: Job,
  context?: JobHandlerContext,
) => Promise<void>;

export type JobHandlerRegistry = Readonly<Record<string, JobHandler>>;

export const pullRequestWebhookJobHandler: JobHandler =
  createPullRequestWebhookHandler(createProductionPullRequestDependencies());

export const pullRequestImpactAnalysisJobHandler: JobHandler =
  createPullRequestImpactAnalysisHandler(
    createProductionPullRequestImpactDependencies(),
  );

export const simulationNarrationJobHandler: JobHandler =
  createSimulationNarrationHandler(
    createProductionSimulationNarrationDependencies(),
  );

export const chatQueryJobHandler: JobHandler =
  createChatQueryHandler(createProductionChatQueryDependencies());

export const telemetryEnrichJobHandler: JobHandler =
  createTelemetryEnrichHandler(createProductionTelemetryEnrichDependencies());

export function createDefaultJobHandlers(options?: {
  ingestHandler?: JobHandler;
  analyzeHandler?: JobHandler;
  pullRequestWebhookHandler?: JobHandler;
  pullRequestImpactAnalysisHandler?: JobHandler;
  simulationNarrationHandler?: JobHandler;
  chatQueryHandler?: JobHandler;
  telemetryEnrichHandler?: JobHandler;
  pool?: WorkerPool;
  secretsClient?: SecretsClient;
  githubAppConfig?: GithubAppConfig | null;
}): JobHandlerRegistry {
  if (
    (options?.pool === "analysis" ||
      options?.pool === "impact" ||
      options?.pool === "simulation") &&
    (options.secretsClient !== undefined || options.githubAppConfig !== undefined)
  ) {
    throw new Error(
      `Security violation: SecretsClient and GitHub credentials cannot be injected into the "${options.pool}" worker pool.`,
    );
  }
  if (options?.pool === "ai" && options.githubAppConfig !== undefined) {
    throw new Error(
      'Security violation: GitHub credentials cannot be injected into the "ai" worker pool.',
    );
  }
  const ingestDepsOptions = {
    ...(options?.secretsClient !== undefined
      ? { secretsClient: options.secretsClient }
      : {}),
    ...(options?.githubAppConfig !== undefined
      ? { githubAppConfig: options.githubAppConfig }
      : {}),
  };
  const factories: Record<string, () => JobHandler> = {
    [REPOSITORY_INGEST_JOB_TYPE]: () =>
      options?.ingestHandler ??
      createRepositoryIngestHandler(
        createProductionIngestDependencies(ingestDepsOptions),
      ),
    [REPOSITORY_ANALYZE_JOB_TYPE]: () =>
      options?.analyzeHandler ??
      createRepositoryAnalyzeHandler(createProductionAnalyzeDependencies()),
    [PULL_REQUEST_WEBHOOK_JOB_TYPE]: () =>
      options?.pullRequestWebhookHandler ??
      createPullRequestWebhookHandler(
        createProductionPullRequestDependencies(ingestDepsOptions),
      ),
    [PULL_REQUEST_IMPACT_ANALYSIS_JOB_TYPE]: () =>
      options?.pullRequestImpactAnalysisHandler ??
      createPullRequestImpactAnalysisHandler(
        createProductionPullRequestImpactDependencies(),
      ),
    [SIMULATION_NARRATION_JOB_TYPE]: () =>
      options?.simulationNarrationHandler ??
      createSimulationNarrationHandler(
        createProductionSimulationNarrationDependencies(
          options?.secretsClient !== undefined
            ? { secretsClient: options.secretsClient }
            : undefined,
        ),
      ),
    [CHAT_QUERY_JOB_TYPE]: () =>
      options?.chatQueryHandler ??
      createChatQueryHandler(
        createProductionChatQueryDependencies(
          options?.secretsClient !== undefined
            ? { secretsClient: options.secretsClient }
            : undefined,
        ),
      ),
    [TELEMETRY_ENRICH_JOB_TYPE]: () =>
      options?.telemetryEnrichHandler ??
      createTelemetryEnrichHandler(createProductionTelemetryEnrichDependencies()),
  };

  if (options?.pool !== undefined) {
    const allowed = new Set(getAllowedJobTypesForPool(options.pool));
    const filtered: Record<string, JobHandler> = {};
    for (const [jobType, makeHandler] of Object.entries(factories)) {
      if (allowed.has(jobType)) {
        filtered[jobType] = makeHandler();
      }
    }
    return filtered;
  }

  const all: Record<string, JobHandler> = {
    "test.echo": testEchoHandler,
  };
  for (const [jobType, makeHandler] of Object.entries(factories)) {
    all[jobType] = makeHandler();
  }
  return all;
}
