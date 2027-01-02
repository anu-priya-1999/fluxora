import {
  emitDummyTelemetryLog,
  markSpanError,
  markSpanSuccess,
  tracer,
  recordDummyTelemetryCall,
  recordHttpServerRequest,
  type HttpRouteGroup,
} from "@fluxora/observability";

import http from "node:http";

import {
  checkReadReplicaHealth,
  getPool,
  getUserById,
  provisionGithubUser,
  UserNotFoundError,
  type ReadReplicaHealthStatus,
} from "@fluxora/db";
import { S3ObjectStorage } from "@fluxora/infrastructure";
import { isCanonicalGithubId, type User } from "@fluxora/shared-types";

import {
  authenticateClerkToken,
  getClerkGithubIdentity,
} from "../auth/clerk.ts";
import { loadGithubAppConfig, type GithubAppConfig } from "../github/config.ts";
import { redactForLog } from "../github/redact.ts";
import {
  corsHeadersForAllowedOrigin,
  githubInstallationPreflight,
  loadAllowedWebOrigins,
  rejectedCorsOriginForLog,
} from "./cors.ts";
import {
  handleCompleteGithubInstallation,
  isGithubInstallationPath,
} from "./github-installations.ts";
import { handleConnectRepository } from "./repositories.ts";
import { isRepositoryConnectPath } from "./repository-request.ts";
import {
  handleGraphQuery,
  type GraphQueryHandlerDependencies,
} from "./graph-query.ts";
import { isGraphQueryPath } from "./graph-query-request.ts";
import {
  handleGithubWebhook,
  isGithubWebhookPath,
  type GithubWebhookHandlerDependencies,
} from "./github-webhooks.ts";
import {
  handleAnalyzePullRequestImpact,
  handleGetImpactAnalysis,
  type ImpactAnalysisHandlerDependencies,
} from "./impact-analysis.ts";
import {
  handleGetAIAnalysis,
  type AIAnalysisHandlerDependencies,
} from "./ai-analysis.ts";
import {
  handleChatQuery,
  isChatQueryPath,
  type ChatQueryHandlerDependencies,
} from "./chat-query.ts";
import {
  handleTelemetryIngest,
  type TelemetryIngestHandlerDependencies,
} from "./telemetry-ingest.ts";
import {
  handleGetOrganizationCosts,
  isCostDashboardPath,
  type CostDashboardHandlerDependencies,
} from "./costs.ts";
import {
  isTelemetryIngestPath,
  matchTelemetryIngestPath,
} from "./telemetry-ingest-request.ts";
import {
  isAIAnalysisGetPath,
  isImpactAnalysisGetPath,
  isPullRequestAnalyzeImpactPath,
  matchAIAnalysisGetPath,
  matchImpactAnalysisGetPath,
  matchPullRequestAnalyzeImpactPath,
} from "./impact-analysis-request.ts";
import {
  handleCreateScenario,
  handleGetSimulation,
  handleGetSimulationResults,
  handleRunScenario,
  type SimulationHandlerDependencies,
} from "./simulation.ts";
import {
  isScenarioRunPath,
  isScenariosPath,
  isSimulationGetPath,
  isSimulationResultsGetPath,
  matchScenarioRunPath,
  matchSimulationGetPath,
  matchSimulationResultsGetPath,
} from "./simulation-request.ts";
import {
  setupWebSocketServer,
  type FluxoraWsServer,
  type FluxoraWsServerOptions,
} from "../ws/server.ts";
import type { OrganizationRateLimiter } from "../rate-limit/limiter.ts";
import { getApiRateLimiter } from "../rate-limit/redis.ts";

export interface ReadinessDependencies {
  checkPrimaryDb?: () => Promise<void>;
  checkRedis?: () => Promise<boolean>;
  checkS3?: () => Promise<boolean | "not_configured">;
  checkReadReplica?: () => Promise<ReadReplicaHealthStatus>;
  timeoutMs?: number;
}

export interface ApiDrainOptions {
  drainTimeoutMs?: number;
  wsDrainTimeoutMs?: number;
}

export const DEFAULT_API_DRAIN_TIMEOUT_MS = 15_000;
export const DEFAULT_READINESS_CHECK_TIMEOUT_MS = 2_000;

interface ApiServerLifecycle {
  wsServer: FluxoraWsServer;
  isDraining: () => boolean;
  setDraining: (draining: boolean) => void;
  drainPromise: Promise<void> | undefined;
}

const apiServerLifecycles = new WeakMap<http.Server, ApiServerLifecycle>();

export interface CreateApiServerOptions {
  wsOptions?: FluxoraWsServerOptions;
  graphQueryDeps?: GraphQueryHandlerDependencies;
  githubWebhookDeps?: GithubWebhookHandlerDependencies;
  impactAnalysisDeps?: ImpactAnalysisHandlerDependencies;
  simulationDeps?: SimulationHandlerDependencies;
  aiAnalysisDeps?: AIAnalysisHandlerDependencies;
  chatQueryDeps?: ChatQueryHandlerDependencies;
  telemetryIngestDeps?: TelemetryIngestHandlerDependencies;
  costDashboardDeps?: CostDashboardHandlerDependencies;
  readinessDeps?: ReadinessDependencies;
  rateLimiter?: OrganizationRateLimiter | undefined;
  githubAppConfig?: GithubAppConfig | null | undefined;
}

export function classifyHttpRouteGroup(path: string): HttpRouteGroup {
  if (path === "/livez" || path === "/readyz" || path === "/healthz") {
    return "health";
  }
  if (path === "/api/v1/telemetry/dummy") {
    return "telemetry_dummy";
  }
  if (path === "/api/v1/auth/me") {
    return "auth";
  }
  if (isGraphQueryPath(path)) {
    return "graph_query";
  }
  if (isGithubInstallationPath(path)) {
    return "github_installation";
  }
  if (isRepositoryConnectPath(path)) {
    return "repository_connect";
  }
  if (isGithubWebhookPath(path)) {
    return "github_webhook";
  }
  if (isPullRequestAnalyzeImpactPath(path) || isImpactAnalysisGetPath(path)) {
    return "impact_analysis";
  }
  if (isAIAnalysisGetPath(path)) {
    return "ai_analysis";
  }
  if (
    isScenariosPath(path) ||
    isScenarioRunPath(path) ||
    isSimulationGetPath(path) ||
    isSimulationResultsGetPath(path)
  ) {
    return "simulation";
  }
  if (isChatQueryPath(path)) {
    return "chat_query";
  }
  if (isTelemetryIngestPath(path)) {
    return "telemetry_ingest";
  }
  if (isCostDashboardPath(path)) {
    return "costs";
  }
  return "other";
}

export function createApiServer(
  optionsOrWs?: FluxoraWsServerOptions | CreateApiServerOptions,
): http.Server {
  const wsOptions =
    optionsOrWs && "wsOptions" in optionsOrWs
      ? optionsOrWs.wsOptions
      : (optionsOrWs as FluxoraWsServerOptions | undefined);
  const graphQueryDeps =
    optionsOrWs && "graphQueryDeps" in optionsOrWs
      ? optionsOrWs.graphQueryDeps
      : undefined;
  const githubWebhookDeps =
    optionsOrWs && "githubWebhookDeps" in optionsOrWs
      ? optionsOrWs.githubWebhookDeps
      : undefined;
  const impactAnalysisDeps =
    optionsOrWs && "impactAnalysisDeps" in optionsOrWs
      ? optionsOrWs.impactAnalysisDeps
      : undefined;
  const simulationDeps =
    optionsOrWs && "simulationDeps" in optionsOrWs
      ? optionsOrWs.simulationDeps
      : undefined;
  const aiAnalysisDeps =
    optionsOrWs && "aiAnalysisDeps" in optionsOrWs
      ? optionsOrWs.aiAnalysisDeps
      : undefined;
  const chatQueryDeps =
    optionsOrWs && "chatQueryDeps" in optionsOrWs
      ? optionsOrWs.chatQueryDeps
      : undefined;
  const telemetryIngestDeps =
    optionsOrWs && "telemetryIngestDeps" in optionsOrWs
      ? optionsOrWs.telemetryIngestDeps
      : undefined;
  const costDashboardDeps =
    optionsOrWs && "costDashboardDeps" in optionsOrWs
      ? optionsOrWs.costDashboardDeps
      : undefined;
  const readinessDeps =
    optionsOrWs && "readinessDeps" in optionsOrWs
      ? optionsOrWs.readinessDeps
      : undefined;
  const rateLimiter =
    optionsOrWs && "rateLimiter" in optionsOrWs && optionsOrWs.rateLimiter !== undefined
      ? optionsOrWs.rateLimiter
      : getApiRateLimiter();

  const githubAppConfig =
    optionsOrWs &&
    "githubAppConfig" in optionsOrWs &&
    optionsOrWs.githubAppConfig !== undefined
      ? optionsOrWs.githubAppConfig
      : loadGithubAppConfig();
  const allowedWebOrigins = loadAllowedWebOrigins();

  let draining = false;

  const server = http.createServer((req, res) => {
    const requestStartedAt = performance.now();
    const requestPath = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    const routeGroup = classifyHttpRouteGroup(requestPath);
    const method = req.method ?? "GET";

    res.once("finish", () => {
      recordHttpServerRequest(performance.now() - requestStartedAt, {
        routeGroup,
        method,
        statusCode: res.statusCode,
      });
    });

    void handleRequest(
      req,
      res,
      githubAppConfig,
      allowedWebOrigins,
      graphQueryDeps,
      githubWebhookDeps,
      impactAnalysisDeps,
      simulationDeps,
      aiAnalysisDeps,
      chatQueryDeps,
      telemetryIngestDeps,
      costDashboardDeps,
      readinessDeps,
      () => draining,
      rateLimiter,
    ).catch(
      (error: unknown) => {
        if (res.headersSent) {
          return;
        }

        logUnexpected(error);

        sendJson(res, 500, {
          error: {
            code: "internal_error",
            message: "Internal server error.",
          },
        });
      },
    );
  });

  const wsServer = setupWebSocketServer(server, wsOptions);
  apiServerLifecycles.set(server, {
    wsServer,
    isDraining: () => draining,
    setDraining: (value: boolean) => {
      draining = value;
    },
    drainPromise: undefined,
  });

  return server;
}

export function isApiServerDraining(server: http.Server): boolean {
  return apiServerLifecycles.get(server)?.isDraining() ?? false;
}

export function drainApiServer(
  server: http.Server,
  options?: ApiDrainOptions,
): Promise<void> {
  const lifecycle = apiServerLifecycles.get(server);
  if (lifecycle?.drainPromise !== undefined) {
    return lifecycle.drainPromise;
  }

  const drainTimeoutMs =
    options?.drainTimeoutMs !== undefined &&
    Number.isFinite(options.drainTimeoutMs) &&
    options.drainTimeoutMs >= 0
      ? options.drainTimeoutMs
      : DEFAULT_API_DRAIN_TIMEOUT_MS;
  const wsDrainTimeoutMs =
    options?.wsDrainTimeoutMs !== undefined &&
    Number.isFinite(options.wsDrainTimeoutMs) &&
    options.wsDrainTimeoutMs >= 0
      ? options.wsDrainTimeoutMs
      : Math.min(5_000, drainTimeoutMs);

  lifecycle?.setDraining(true);

  const deadline = Date.now() + drainTimeoutMs;
  const promise = (async () => {
    if (lifecycle !== undefined) {
      await lifecycle.wsServer.close({ timeoutMs: wsDrainTimeoutMs });
    }

    const remainingMs = Math.max(0, deadline - Date.now());
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve();
      };

      const timer = setTimeout(() => {
        server.closeAllConnections?.();
        finish();
      }, remainingMs);
      timer.unref?.();

      if (!server.listening) {
        finish();
        return;
      }

      server.close(() => {
        finish();
      });
    });
  })();

  if (lifecycle !== undefined) {
    lifecycle.drainPromise = promise;
  }

  return promise;
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  githubAppConfig: GithubAppConfig | null,
  allowedWebOrigins: readonly string[],
  graphQueryDeps?: GraphQueryHandlerDependencies,
  githubWebhookDeps?: GithubWebhookHandlerDependencies,
  impactAnalysisDeps?: ImpactAnalysisHandlerDependencies,
  simulationDeps?: SimulationHandlerDependencies,
  aiAnalysisDeps?: AIAnalysisHandlerDependencies,
  chatQueryDeps?: ChatQueryHandlerDependencies,
  telemetryIngestDeps?: TelemetryIngestHandlerDependencies,
  costDashboardDeps?: CostDashboardHandlerDependencies,
  readinessDeps?: ReadinessDependencies,
  isDraining: () => boolean = () => false,
  rateLimiter: OrganizationRateLimiter = getApiRateLimiter(),
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const path = url.pathname;
  const method = req.method ?? "GET";

  if (path === "/livez" && method === "GET") {
    livenessCheck(res);
    return;
  }

  if (path === "/readyz" && method === "GET") {
    await readinessCheck(res, rateLimiter, isDraining(), readinessDeps);
    return;
  }

  if (path === "/healthz" && method === "GET") {
    await healthCheck(res, isDraining(), readinessDeps);
    return;
  }

  if (path === "/api/v1/telemetry/dummy" && method === "GET") {
    await handleDummyTelemetry(req, res, sendJson);
    return;
  }

  if (path === "/api/v1/auth/me" && method === "GET") {
    await currentUser(req, res);
    return;
  }

  if (isGraphQueryPath(path)) {
    const origin = headerValue(req.headers.origin);
    const corsHeaders = corsHeadersForAllowedOrigin(origin, allowedWebOrigins);

    if (method === "OPTIONS") {
      const preflight = githubInstallationPreflight(origin, allowedWebOrigins);
      applyCorsHeaders(res, preflight.headers);
      res.writeHead(preflight.status, responseHeaders({}));
      res.end();
      return;
    }

    applyCorsHeaders(res, corsHeaders);

    if (method === "POST") {
      await handleGraphQuery(req, res, sendJson, {
        ...graphQueryDeps,
        rateLimiter: graphQueryDeps?.rateLimiter ?? rateLimiter,
      });
      return;
    }
  }

  if (isGithubInstallationPath(path) || isRepositoryConnectPath(path)) {
    const origin = headerValue(req.headers.origin);
    const corsHeaders = corsHeadersForAllowedOrigin(origin, allowedWebOrigins);
    const rejectedOrigin = rejectedCorsOriginForLog(origin, allowedWebOrigins);
    if (rejectedOrigin !== undefined) {
      console.error(`github installation origin rejected: ${rejectedOrigin}`);
    }

    if (method === "OPTIONS") {
      const preflight = githubInstallationPreflight(origin, allowedWebOrigins);
      applyCorsHeaders(res, preflight.headers);
      res.writeHead(preflight.status, responseHeaders({}));
      res.end();
      return;
    }

    applyCorsHeaders(res, corsHeaders);

    if (method === "POST") {
      if (isGithubInstallationPath(path)) {
        await handleCompleteGithubInstallation(
          req,
          res,
          githubAppConfig,
          sendJson,
        );
        return;
      }

      await handleConnectRepository(req, res, githubAppConfig, sendJson, {
        rateLimiter,
      });
      return;
    }
  }

  if (isGithubWebhookPath(path)) {
    if (method === "POST") {
      const effectiveWebhookDeps: GithubWebhookHandlerDependencies | undefined =
        githubWebhookDeps?.getWebhookSecret !== undefined ||
        githubAppConfig?.webhookSecret === undefined
          ? githubWebhookDeps
          : {
              ...githubWebhookDeps,
              getWebhookSecret: () => githubAppConfig.webhookSecret,
            };
      await handleGithubWebhook(req, res, sendJson, effectiveWebhookDeps);
      return;
    }
  }

  if (isPullRequestAnalyzeImpactPath(path)) {
    const origin = headerValue(req.headers.origin);
    const corsHeaders = corsHeadersForAllowedOrigin(origin, allowedWebOrigins);

    if (method === "OPTIONS") {
      const preflight = githubInstallationPreflight(origin, allowedWebOrigins);
      applyCorsHeaders(res, preflight.headers);
      res.writeHead(preflight.status, responseHeaders({}));
      res.end();
      return;
    }

    applyCorsHeaders(res, corsHeaders);

    if (method === "POST") {
      const match = matchPullRequestAnalyzeImpactPath(path);
      if (match !== null) {
        await handleAnalyzePullRequestImpact(
          req,
          res,
          match.pullRequestId,
          sendJson,
          {
            ...impactAnalysisDeps,
            rateLimiter: impactAnalysisDeps?.rateLimiter ?? rateLimiter,
          },
        );
        return;
      }
    }
  }

  if (isImpactAnalysisGetPath(path)) {
    const origin = headerValue(req.headers.origin);
    const corsHeaders = corsHeadersForAllowedOrigin(origin, allowedWebOrigins);

    if (method === "OPTIONS") {
      const preflight = githubInstallationPreflight(origin, allowedWebOrigins);
      applyCorsHeaders(res, preflight.headers);
      res.writeHead(preflight.status, responseHeaders({}));
      res.end();
      return;
    }

    applyCorsHeaders(res, corsHeaders);

    if (method === "GET") {
      const match = matchImpactAnalysisGetPath(path);
      if (match !== null) {
        await handleGetImpactAnalysis(
          req,
          res,
          match.impactAnalysisId,
          sendJson,
          impactAnalysisDeps,
        );
        return;
      }
    }
  }

  if (isAIAnalysisGetPath(path)) {
    const origin = headerValue(req.headers.origin);
    const corsHeaders = corsHeadersForAllowedOrigin(origin, allowedWebOrigins);

    if (method === "OPTIONS") {
      const preflight = githubInstallationPreflight(origin, allowedWebOrigins);
      applyCorsHeaders(res, preflight.headers);
      res.writeHead(preflight.status, responseHeaders({}));
      res.end();
      return;
    }

    applyCorsHeaders(res, corsHeaders);

    if (method === "GET") {
      const match = matchAIAnalysisGetPath(path);
      if (match !== null) {
        await handleGetAIAnalysis(
          req,
          res,
          match.aiAnalysisId,
          sendJson,
          aiAnalysisDeps,
        );
        return;
      }
    }
  }

  if (isScenariosPath(path)) {
    const origin = headerValue(req.headers.origin);
    const corsHeaders = corsHeadersForAllowedOrigin(origin, allowedWebOrigins);

    if (method === "OPTIONS") {
      const preflight = githubInstallationPreflight(origin, allowedWebOrigins);
      applyCorsHeaders(res, preflight.headers);
      res.writeHead(preflight.status, responseHeaders({}));
      res.end();
      return;
    }

    applyCorsHeaders(res, corsHeaders);

    if (method === "POST") {
      await handleCreateScenario(req, res, sendJson, {
        ...simulationDeps,
        rateLimiter: simulationDeps?.rateLimiter ?? rateLimiter,
      });
      return;
    }
  }

  if (isScenarioRunPath(path)) {
    const origin = headerValue(req.headers.origin);
    const corsHeaders = corsHeadersForAllowedOrigin(origin, allowedWebOrigins);

    if (method === "OPTIONS") {
      const preflight = githubInstallationPreflight(origin, allowedWebOrigins);
      applyCorsHeaders(res, preflight.headers);
      res.writeHead(preflight.status, responseHeaders({}));
      res.end();
      return;
    }

    applyCorsHeaders(res, corsHeaders);

    if (method === "POST") {
      const match = matchScenarioRunPath(path);
      if (match !== null) {
        await handleRunScenario(
          req,
          res,
          match.scenarioId,
          sendJson,
          {
            ...simulationDeps,
            rateLimiter: simulationDeps?.rateLimiter ?? rateLimiter,
          },
        );
        return;
      }
    }
  }

  if (isSimulationResultsGetPath(path)) {
    const origin = headerValue(req.headers.origin);
    const corsHeaders = corsHeadersForAllowedOrigin(origin, allowedWebOrigins);

    if (method === "OPTIONS") {
      const preflight = githubInstallationPreflight(origin, allowedWebOrigins);
      applyCorsHeaders(res, preflight.headers);
      res.writeHead(preflight.status, responseHeaders({}));
      res.end();
      return;
    }

    applyCorsHeaders(res, corsHeaders);

    if (method === "GET") {
      const match = matchSimulationResultsGetPath(path);
      if (match !== null) {
        await handleGetSimulationResults(
          req,
          res,
          match.simulationId,
          sendJson,
          simulationDeps,
        );
        return;
      }
    }
  }

  if (isSimulationGetPath(path)) {
    const origin = headerValue(req.headers.origin);
    const corsHeaders = corsHeadersForAllowedOrigin(origin, allowedWebOrigins);

    if (method === "OPTIONS") {
      const preflight = githubInstallationPreflight(origin, allowedWebOrigins);
      applyCorsHeaders(res, preflight.headers);
      res.writeHead(preflight.status, responseHeaders({}));
      res.end();
      return;
    }

    applyCorsHeaders(res, corsHeaders);

    if (method === "GET") {
      const match = matchSimulationGetPath(path);
      if (match !== null) {
        await handleGetSimulation(
          req,
          res,
          match.simulationId,
          sendJson,
          simulationDeps,
        );
        return;
      }
    }
  }

  if (isChatQueryPath(path)) {
    const origin = headerValue(req.headers.origin);
    const corsHeaders = corsHeadersForAllowedOrigin(origin, allowedWebOrigins);

    if (method === "OPTIONS") {
      const preflight = githubInstallationPreflight(origin, allowedWebOrigins);
      applyCorsHeaders(res, preflight.headers);
      res.writeHead(preflight.status, responseHeaders({}));
      res.end();
      return;
    }

    applyCorsHeaders(res, corsHeaders);

    if (method === "POST") {
      await handleChatQuery(req, res, sendJson, {
        ...chatQueryDeps,
        rateLimiter: chatQueryDeps?.rateLimiter ?? rateLimiter,
      });
      return;
    }
  }

  if (isTelemetryIngestPath(path)) {
    const origin = headerValue(req.headers.origin);
    const corsHeaders = corsHeadersForAllowedOrigin(origin, allowedWebOrigins);

    if (method === "OPTIONS") {
      const preflight = githubInstallationPreflight(origin, allowedWebOrigins);
      applyCorsHeaders(res, preflight.headers);
      res.writeHead(preflight.status, responseHeaders({}));
      res.end();
      return;
    }

    applyCorsHeaders(res, corsHeaders);

    if (method === "POST") {
      const match = matchTelemetryIngestPath(path);
      if (match !== null) {
        await handleTelemetryIngest(
          req,
          res,
          match.telemetrySourceId,
          sendJson,
          {
            ...telemetryIngestDeps,
            rateLimiter: telemetryIngestDeps?.rateLimiter ?? rateLimiter,
          },
        );
        return;
      }
    }
  }

  if (isCostDashboardPath(path)) {
    const origin = headerValue(req.headers.origin);
    const corsHeaders = corsHeadersForAllowedOrigin(origin, allowedWebOrigins);

    if (method === "OPTIONS") {
      const preflight = githubInstallationPreflight(origin, allowedWebOrigins);
      applyCorsHeaders(res, preflight.headers);
      res.writeHead(preflight.status, responseHeaders({}));
      res.end();
      return;
    }

    applyCorsHeaders(res, corsHeaders);

    if (method === "GET") {
      await handleGetOrganizationCosts(req, res, url, sendJson, {
        ...costDashboardDeps,
        rateLimiter: costDashboardDeps?.rateLimiter ?? rateLimiter,
      });
      return;
    }
  }

  if (isKnownPath(path)) {
    sendJson(res, 405, {
      error: {
        code: "method_not_allowed",
        message: "Method not allowed.",
      },
    });
    return;
  }

  sendJson(res, 404, {
    error: {
      code: "not_found",
      message: "Not found.",
    },
  });
}

export interface DummyTelemetryDependencies {
  authenticateClerkToken?: (authorization: string | undefined) => Promise<string>;
}

export async function handleDummyTelemetry(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  sendResponseJson: (res: http.ServerResponse, statusCode: number, body: unknown) => void = sendJson,
  deps?: DummyTelemetryDependencies,
): Promise<void> {
  const verifyClerk = deps?.authenticateClerkToken ?? authenticateClerkToken;
  try {
    await verifyClerk(headerValue(req.headers.authorization));
  } catch {
    sendResponseJson(res, 401, {
      error: {
        code: "invalid_session",
        message: "Authentication required.",
      },
    });
    return;
  }

  return tracer.startActiveSpan("fluxora.telemetry.dummy", async (span) => {
    try {
      recordDummyTelemetryCall({
        "fluxora.endpoint": "/api/v1/telemetry/dummy",
      });

      emitDummyTelemetryLog("Fluxora dummy telemetry endpoint invoked.", {
        "fluxora.endpoint": "/api/v1/telemetry/dummy",
      });

      sendResponseJson(res, 200, {
        ok: true,
        service: "fluxora-api",
      });

      markSpanSuccess(span);
    } catch (error) {
      markSpanError(span, error);
      throw error;
    } finally {
      span.end();
    }
  });
}

async function currentUser(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  try {
    const clerkUserId = await authenticateClerkToken(
      headerValue(req.headers.authorization),
    );

    const identity = await getClerkGithubIdentity(clerkUserId);

    if (!identity.ok) {
      sendJson(res, 403, {
        error: {
          code: identity.code,
          message: identity.message,
        },
      });
      return;
    }

    const githubUserId = Number(identity.githubUserId);
    if (
      !isCanonicalGithubId(identity.githubUserId) ||
      !Number.isSafeInteger(githubUserId)
    ) {
      sendJson(res, 403, {
        error: {
          code: "github_account_required",
          message: "A connected GitHub account is required.",
        },
      });
      return;
    }

    const provisioned = await provisionGithubUser(getPool(), {
      githubUserId,
      email: identity.email,
      organizationName: identity.organizationName,
    });

    let user: User;

    try {
      user = await getUserById(
        getPool(),
        provisioned.organizationId,
        provisioned.id,
      );
    } catch (error) {
      if (error instanceof UserNotFoundError) {
        sendJson(res, 403, {
          error: {
            code: "tenant_session_rejected",
            message: "The account could not be loaded for this organization.",
          },
        });
        return;
      }

      throw error;
    }

    sendJson(res, 200, {
      user: {
        userId: user.id,
        organizationId: user.organizationId,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error) {
    logUnexpected(error);

    sendJson(res, 401, {
      error: {
        code: "invalid_session",
        message: "Authentication required.",
      },
    });
  }
}

function isKnownPath(path: string): boolean {
  return (
    path === "/api/v1/auth/me" ||
    path === "/api/v1/telemetry/dummy" ||
    isGraphQueryPath(path) ||
    isGithubInstallationPath(path) ||
    isRepositoryConnectPath(path) ||
    isGithubWebhookPath(path) ||
    isPullRequestAnalyzeImpactPath(path) ||
    isImpactAnalysisGetPath(path) ||
    isScenariosPath(path) ||
    isScenarioRunPath(path) ||
    isSimulationGetPath(path) ||
    isSimulationResultsGetPath(path) ||
    isChatQueryPath(path) ||
    isTelemetryIngestPath(path) ||
    isCostDashboardPath(path)
  );
}

function applyCorsHeaders(
  res: http.ServerResponse,
  headers: Record<string, string> | undefined,
): void {
  if (headers === undefined) {
    return;
  }

  for (const [name, value] of Object.entries(headers)) {
    res.setHeader(name, value);
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }

  return value;
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  const headers: http.OutgoingHttpHeaders = {
    "content-type": "application/json; charset=utf-8",
  };

  if (statusCode === 401) {
    headers["www-authenticate"] = "Bearer";
  }

  res.writeHead(statusCode, responseHeaders(headers));
  res.end(JSON.stringify(body));
}

function responseHeaders(
  extra: http.OutgoingHttpHeaders,
): http.OutgoingHttpHeaders {
  return {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    ...extra,
  };
}

function logUnexpected(error: unknown): void {
  if (!(error instanceof Error)) {
    console.error("unexpected error");
    return;
  }

  const message = redactForLog(error.message);

  if (message.includes("gho_") || message.length === 0) {
    console.error(error.name);
    return;
  }

  console.error(message);
}

function livenessCheck(res: http.ServerResponse): void {
  sendJson(res, 200, {
    status: "ok",
    service: "fluxora-api",
  });
}

async function runWithTimeout<T>(
  operation: () => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("ReadinessCheckTimeout"));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function defaultCheckS3(): Promise<boolean | "not_configured"> {
  const driver = process.env.OBJECT_STORAGE_DRIVER?.trim().toLowerCase();
  const bucket = process.env.S3_BUCKET?.trim();
  const region = process.env.AWS_REGION?.trim();

  if (!bucket || !region) {
    if (driver === "s3") {
      return false;
    }
    return "not_configured";
  }

  const endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
  const forcePathStyle =
    process.env.S3_FORCE_PATH_STYLE?.trim().toLowerCase() === "true";
  const kmsKeyId =
    process.env.S3_KMS_KEY_ID?.trim() ||
    process.env.AWS_KMS_KEY_ID?.trim() ||
    undefined;

  const storage = new S3ObjectStorage({
    bucket,
    region,
    ...(endpoint !== undefined ? { endpoint } : {}),
    forcePathStyle,
    ...(kmsKeyId !== undefined ? { kmsKeyId } : {}),
  });

  try {
    await storage.exists("__fluxora_readyz_probe__");
    return true;
  } finally {
    await storage.close().catch(() => undefined);
  }
}

function sanitizeProbeFailureReason(error: unknown): string {
  if (error instanceof Error && error.message === "ReadinessCheckTimeout") {
    return "timeout";
  }
  return "unavailable";
}

async function readinessCheck(
  res: http.ServerResponse,
  rateLimiter: OrganizationRateLimiter,
  draining: boolean,
  deps?: ReadinessDependencies,
): Promise<void> {
  if (draining) {
    sendJson(res, 503, {
      status: "draining",
      service: "fluxora-api",
    });
    return;
  }

  const timeoutMs =
    deps?.timeoutMs !== undefined &&
    Number.isFinite(deps.timeoutMs) &&
    deps.timeoutMs > 0
      ? deps.timeoutMs
      : DEFAULT_READINESS_CHECK_TIMEOUT_MS;

  const checkPrimaryDb =
    deps?.checkPrimaryDb ??
    (async () => {
      await getPool().query("SELECT 1");
    });
  const checkRedis = deps?.checkRedis ?? (() => rateLimiter.ping());
  const checkS3 = deps?.checkS3 ?? defaultCheckS3;
  const checkReplica =
    deps?.checkReadReplica ?? (() => checkReadReplicaHealth());

  const [dbResult, redisResult, s3Result, replicaResult] = await Promise.all([
    runWithTimeout(checkPrimaryDb, timeoutMs)
      .then(() => ({ status: "ok" as const }))
      .catch((error: unknown) => {
        const reason = sanitizeProbeFailureReason(error);
        console.error("[readiness] dependency check failed", {
          dependency: "database",
          reason,
        });
        return {
          status: "unhealthy" as const,
          reason,
        };
      }),
    runWithTimeout(checkRedis, timeoutMs)
      .then((ok) =>
        ok
          ? { status: "ok" as const }
          : { status: "unhealthy" as const, reason: "unavailable" },
      )
      .catch((error: unknown) => {
        const reason = sanitizeProbeFailureReason(error);
        console.error("[readiness] dependency check failed", {
          dependency: "redis",
          reason,
        });
        return {
          status: "unhealthy" as const,
          reason,
        };
      }),
    runWithTimeout(checkS3, timeoutMs)
      .then((result) => {
        if (result === "not_configured") {
          return { status: "not_configured" as const };
        }
        return result
          ? { status: "ok" as const }
          : { status: "unhealthy" as const, reason: "unavailable" };
      })
      .catch((error: unknown) => {
        const reason = sanitizeProbeFailureReason(error);
        console.error("[readiness] dependency check failed", {
          dependency: "s3",
          reason,
        });
        return {
          status: "unhealthy" as const,
          reason,
        };
      }),
    runWithTimeout(checkReplica, timeoutMs)
      .then((replica) => ({
        status: !replica.configured
          ? ("not_configured" as const)
          : replica.available
            ? ("ok" as const)
            : ("unhealthy" as const),
        configured: replica.configured,
        available: replica.available,
        latencyMs: replica.latencyMs,
        ...(replica.inRecovery !== undefined
          ? { inRecovery: replica.inRecovery }
          : {}),
        ...(replica.lagMs !== undefined ? { lagMs: replica.lagMs } : {}),
        ...(replica.error !== undefined ? { reason: "unavailable" } : {}),
      }))
      .catch((error: unknown) => {
        const reason = sanitizeProbeFailureReason(error);
        console.error("[readiness] dependency check failed", {
          dependency: "readReplica",
          reason,
        });
        return {
          status: "unhealthy" as const,
          configured: true,
          available: false,
          reason,
        };
      }),
  ]);

  const ready =
    dbResult.status === "ok" &&
    redisResult.status === "ok" &&
    s3Result.status !== "unhealthy";

  sendJson(res, ready ? 200 : 503, {
    status: ready ? "ok" : "unhealthy",
    service: "fluxora-api",
    checks: {
      database: dbResult,
      redis: redisResult,
      s3: s3Result,
      readReplica: replicaResult,
    },
  });
}

async function healthCheck(
  res: http.ServerResponse,
  draining = false,
  deps?: ReadinessDependencies,
): Promise<void> {
  if (draining) {
    sendJson(res, 503, {
      status: "draining",
      service: "fluxora-api",
    });
    return;
  }

  try {
    if (deps?.checkPrimaryDb) {
      await deps.checkPrimaryDb();
    } else {
      await getPool().query("SELECT 1");
    }

    sendJson(res, 200, {
      status: "ok",
      service: "fluxora-api",
    });
  } catch (error) {
    console.error("[healthz] database check failed", {
      reason: sanitizeProbeFailureReason(error),
    });

    sendJson(res, 503, {
      status: "unhealthy",
      service: "fluxora-api",
    });
  }
}
