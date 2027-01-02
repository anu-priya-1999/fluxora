import {
  metrics,
  trace,
  type Attributes,
  type Counter,
  type Gauge,
  type Histogram,
} from "@opentelemetry/api";

import { logs, SeverityNumber } from "@opentelemetry/api-logs";

const tracer = trace.getTracer("@fluxora/observability");
const meter = metrics.getMeter("@fluxora/observability");
const logger = logs.getLogger("@fluxora/observability");

const dummyRequestCounter: Counter = meter.createCounter(
  "fluxora.telemetry.dummy.calls",
  {
    description: "Number of calls to the Fluxora dummy telemetry endpoint.",
    unit: "{call}",
  },
);

export function recordDummyTelemetryCall(attributes: Attributes = {}): void {
  dummyRequestCounter.add(1, attributes);
}

export function emitDummyTelemetryLog(
  body: string,
  attributes: Attributes = {},
): void {
  logger.emit({
    body,
    severityNumber: SeverityNumber.INFO,
    severityText: "INFO",
    attributes,
    eventName: "fluxora.telemetry.dummy.request",
  });
}

// ---------------------------------------------------------------------------
// Dedicated AI Gateway Telemetry Instruments (Phase 9)
// ---------------------------------------------------------------------------

const aiRequestsCounter: Counter = meter.createCounter(
  "fluxora.ai.gateway.requests",
  {
    description: "Total number of completed AI model gateway requests.",
    unit: "{request}",
  },
);

const aiAttemptsCounter: Counter = meter.createCounter(
  "fluxora.ai.gateway.attempts",
  {
    description: "Total number of AI provider invocation attempts.",
    unit: "{attempt}",
  },
);

const aiInputTokensCounter: Counter = meter.createCounter(
  "fluxora.ai.tokens.input",
  {
    description: "Total count of input tokens reported by AI providers.",
    unit: "{token}",
  },
);

const aiOutputTokensCounter: Counter = meter.createCounter(
  "fluxora.ai.tokens.output",
  {
    description: "Total count of output tokens reported by AI providers.",
    unit: "{token}",
  },
);

const aiCostHistogram: Histogram = meter.createHistogram(
  "fluxora.ai.cost.usd",
  {
    description: "Estimated cost of AI provider requests in USD.",
    unit: "USD",
  },
);

const aiRequestLatencyHistogram: Histogram = meter.createHistogram(
  "fluxora.ai.gateway.latency",
  {
    description: "Total end-to-end latency of AI gateway requests in milliseconds.",
    unit: "ms",
  },
);

const aiAttemptLatencyHistogram: Histogram = meter.createHistogram(
  "fluxora.ai.attempt.latency",
  {
    description: "Latency of individual AI provider attempts in milliseconds.",
    unit: "ms",
  },
);

const aiFallbackExecutionsCounter: Counter = meter.createCounter(
  "fluxora.ai.fallback.executions",
  {
    description: "Total number of deterministic AI fallback explanations executed.",
  },
);

export function recordAiFallbackExecution(attributes: Attributes = {}): void {
  aiFallbackExecutionsCounter.add(1, attributes);
}

export function recordAiGatewayRequest(attributes: Attributes = {}): void {
  aiRequestsCounter.add(1, attributes);
}

export function recordAiGatewayAttempt(attributes: Attributes = {}): void {
  aiAttemptsCounter.add(1, attributes);
}

export function recordAiTokenUsage(
  inputTokens: number,
  outputTokens: number,
  attributes: Attributes = {},
): void {
  if (inputTokens > 0) {
    aiInputTokensCounter.add(inputTokens, attributes);
  }
  if (outputTokens > 0) {
    aiOutputTokensCounter.add(outputTokens, attributes);
  }
}

export function recordAiCost(
  costUsd: number,
  attributes: Attributes = {},
): void {
  if (costUsd >= 0) {
    aiCostHistogram.record(costUsd, attributes);
  }
}

export function recordAiRequestLatency(
  latencyMs: number,
  attributes: Attributes = {},
): void {
  if (latencyMs >= 0) {
    aiRequestLatencyHistogram.record(latencyMs, attributes);
  }
}

export function recordAiAttemptLatency(
  latencyMs: number,
  attributes: Attributes = {},
): void {
  if (latencyMs >= 0) {
    aiAttemptLatencyHistogram.record(latencyMs, attributes);
  }
}

export function emitAiGatewayLog(
  body: string,
  severity: "info" | "warn" | "error" = "info",
  attributes: Attributes = {},
): void {
  let severityNumber = SeverityNumber.INFO;
  let severityText = "INFO";

  if (severity === "warn") {
    severityNumber = SeverityNumber.WARN;
    severityText = "WARN";
  } else if (severity === "error") {
    severityNumber = SeverityNumber.ERROR;
    severityText = "ERROR";
  }

  logger.emit({
    body,
    severityNumber,
    severityText,
    attributes,
    eventName: `fluxora.ai.gateway.${severity === "error" ? "failed" : "event"}`,
  });
}

// ---------------------------------------------------------------------------
// Database Read-Replica & Query Routing Instruments (Phase 11 - Step 74)
// ---------------------------------------------------------------------------

const dbQueriesCounter: Counter = meter.createCounter("fluxora.db.queries", {
  description: "Total number of routed database queries by target and consistency.",
  unit: "{query}",
});

const dbQueryLatencyHistogram: Histogram = meter.createHistogram(
  "fluxora.db.query.latency",
  {
    description: "Latency of routed database transactions in milliseconds.",
    unit: "ms",
  },
);

const dbPoolAcquireLatencyHistogram: Histogram = meter.createHistogram(
  "fluxora.db.pool.acquire.latency",
  {
    description: "Pool connection acquisition latency in milliseconds.",
    unit: "ms",
  },
);

const dbReplicaFallbacksCounter: Counter = meter.createCounter(
  "fluxora.db.replica.fallbacks",
  {
    description: "Total number of bounded replica-to-primary fallbacks.",
    unit: "{fallback}",
  },
);

const dbRoutingErrorsCounter: Counter = meter.createCounter(
  "fluxora.db.routing.errors",
  {
    description: "Total number of database routing or connection errors.",
    unit: "{error}",
  },
);

const dbReplicaHealthChecksCounter: Counter = meter.createCounter(
  "fluxora.db.replica.health_checks",
  {
    description: "Total number of read-replica health checks executed.",
    unit: "{check}",
  },
);

export function recordDbQuery(attributes: Attributes = {}): void {
  dbQueriesCounter.add(1, attributes);
}

export function recordDbQueryLatency(
  latencyMs: number,
  attributes: Attributes = {},
): void {
  if (latencyMs >= 0) {
    dbQueryLatencyHistogram.record(latencyMs, attributes);
  }
}

export function recordDbPoolAcquireLatency(
  latencyMs: number,
  attributes: Attributes = {},
): void {
  if (latencyMs >= 0) {
    dbPoolAcquireLatencyHistogram.record(latencyMs, attributes);
  }
}

export function recordDbReplicaFallback(attributes: Attributes = {}): void {
  dbReplicaFallbacksCounter.add(1, attributes);
}

export function recordDbRoutingError(attributes: Attributes = {}): void {
  dbRoutingErrorsCounter.add(1, attributes);
}

export function recordDbReplicaHealthCheck(attributes: Attributes = {}): void {
  dbReplicaHealthChecksCounter.add(1, attributes);
}

export function emitDbRoutingLog(
  body: string,
  severity: "info" | "warn" | "error" = "info",
  attributes: Attributes = {},
): void {
  let severityNumber = SeverityNumber.INFO;
  let severityText = "INFO";

  if (severity === "warn") {
    severityNumber = SeverityNumber.WARN;
    severityText = "WARN";
  } else if (severity === "error") {
    severityNumber = SeverityNumber.ERROR;
    severityText = "ERROR";
  }

  logger.emit({
    body,
    severityNumber,
    severityText,
    attributes,
    eventName: `fluxora.db.routing.${severity}`,
  });
}

// ---------------------------------------------------------------------------
// Per-Organization Rate Limiting Instruments (Phase 11 - Step 76)
// ---------------------------------------------------------------------------

const rateLimitDecisionsCounter: Counter = meter.createCounter(
  "fluxora.rate_limit.decisions",
  {
    description: "Total rate-limit evaluations by bounded route policy and outcome.",
    unit: "{request}",
  },
);

/**
 * Records a rate-limit decision using strictly bounded attributes
 * (never high-cardinality organizationId or user identifiers).
 */
export function recordRateLimitDecision(
  policy: string,
  outcome: "allowed" | "rejected" | "error",
): void {
  rateLimitDecisionsCounter.add(1, {
    "rate_limit.policy": policy,
    "rate_limit.outcome": outcome,
  });
}

// ---------------------------------------------------------------------------
// HTTP Server Operational Telemetry (Phase 12 - Step 86)
// ---------------------------------------------------------------------------

export type HttpRouteGroup =
  | "health"
  | "telemetry_dummy"
  | "auth"
  | "graph_query"
  | "github_installation"
  | "repository_connect"
  | "github_webhook"
  | "impact_analysis"
  | "ai_analysis"
  | "simulation"
  | "chat_query"
  | "telemetry_ingest"
  | "costs"
  | "other";

export type HttpStatusClass = "2xx" | "3xx" | "4xx" | "5xx" | "other";

const ALLOWED_HTTP_METHODS = new Set([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "HEAD",
]);

function normalizeHttpMethod(method: string): string {
  const upper = method.trim().toUpperCase();
  return ALLOWED_HTTP_METHODS.has(upper) ? upper : "OTHER";
}

export function classifyHttpStatusClass(statusCode: number): HttpStatusClass {
  if (statusCode >= 200 && statusCode < 300) {
    return "2xx";
  }
  if (statusCode >= 300 && statusCode < 400) {
    return "3xx";
  }
  if (statusCode >= 400 && statusCode < 500) {
    return "4xx";
  }
  if (statusCode >= 500 && statusCode < 600) {
    return "5xx";
  }
  return "other";
}

const httpServerRequestsCounter: Counter = meter.createCounter(
  "fluxora.http.server.requests",
  {
    description:
      "Total completed HTTP server requests by bounded route group, method, and status class.",
    unit: "{request}",
  },
);

const httpServerDurationHistogram: Histogram = meter.createHistogram(
  "fluxora.http.server.duration",
  {
    description:
      "HTTP server request duration in milliseconds by bounded route group, method, and status class.",
    unit: "ms",
  },
);

export function recordHttpServerRequest(
  durationMs: number,
  options: {
    routeGroup: HttpRouteGroup;
    method: string;
    statusCode: number;
  },
): void {
  const attributes: Attributes = {
    "http.route_group": options.routeGroup,
    "http.request.method": normalizeHttpMethod(options.method),
    "http.response.status_class": classifyHttpStatusClass(options.statusCode),
  };
  httpServerRequestsCounter.add(1, attributes);
  if (Number.isFinite(durationMs) && durationMs >= 0) {
    httpServerDurationHistogram.record(durationMs, attributes);
  }
}

// ---------------------------------------------------------------------------
// Read-Replica Health & Lag Instruments (Phase 12 - Step 86)
// ---------------------------------------------------------------------------

const dbReplicaUpGauge: Gauge = meter.createGauge("fluxora.db.replica.up", {
  description: "Current read-replica availability (1 = available, 0 = unavailable).",
  unit: "1",
});

const dbReplicaLagMsGauge: Gauge = meter.createGauge(
  "fluxora.db.replica.lag_ms",
  {
    description: "Measured PostgreSQL read-replica replay lag in milliseconds.",
    unit: "ms",
  },
);

const dbReplicaHealthCheckLatencyHistogram: Histogram = meter.createHistogram(
  "fluxora.db.replica.health_check.latency",
  {
    description: "Latency of read-replica health checks in milliseconds.",
    unit: "ms",
  },
);

export function recordDbReplicaHealthState(status: {
  configured: boolean;
  available: boolean;
  latencyMs: number;
  inRecovery?: boolean | undefined;
  lagMs?: number | null | undefined;
}): void {
  dbReplicaUpGauge.record(status.available ? 1 : 0, {
    configured: status.configured,
  });

  if (Number.isFinite(status.latencyMs) && status.latencyMs >= 0) {
    dbReplicaHealthCheckLatencyHistogram.record(status.latencyMs, {
      configured: status.configured,
      available: status.available,
    });
  }

  if (
    status.available &&
    status.lagMs !== null &&
    status.lagMs !== undefined &&
    Number.isFinite(status.lagMs) &&
    status.lagMs >= 0
  ) {
    dbReplicaLagMsGauge.record(status.lagMs, {
      in_recovery: Boolean(status.inRecovery),
    });
  }
}

// ---------------------------------------------------------------------------
// PostgreSQL Job Queue Instruments (Phase 12 - Step 86)
// ---------------------------------------------------------------------------

const jobQueueDepthGauge: Gauge = meter.createGauge(
  "fluxora.jobs.queue.depth",
  {
    description: "Current job queue depth grouped by bounded job type and status.",
    unit: "{job}",
  },
);

const jobQueueOldestPendingAgeGauge: Gauge = meter.createGauge(
  "fluxora.jobs.queue.oldest_pending_age",
  {
    description: "Age in seconds of the oldest pending job per bounded job type.",
    unit: "s",
  },
);

const jobQueueMonitorErrorsCounter: Counter = meter.createCounter(
  "fluxora.jobs.queue.monitor.errors",
  {
    description: "Total errors encountered while polling PostgreSQL job queue metrics.",
    unit: "{error}",
  },
);

export function recordJobQueueDepth(
  depth: number,
  attributes: { jobType: string; status: string },
): void {
  if (Number.isFinite(depth) && depth >= 0) {
    jobQueueDepthGauge.record(depth, {
      "job.type": attributes.jobType,
      "job.status": attributes.status,
    });
  }
}

export function recordJobQueueOldestPendingAge(
  ageSeconds: number,
  attributes: { jobType: string },
): void {
  if (Number.isFinite(ageSeconds) && ageSeconds >= 0) {
    jobQueueOldestPendingAgeGauge.record(ageSeconds, {
      "job.type": attributes.jobType,
    });
  }
}

export function recordJobQueueMonitorError(errorType: string): void {
  jobQueueMonitorErrorsCounter.add(1, {
    error_type: errorType.trim() || "UnknownError",
  });
}

// ---------------------------------------------------------------------------
// Worker Execution & Lease-Loss Instruments (Phase 12 - Step 86)
// ---------------------------------------------------------------------------

export type WorkerJobOutcome =
  | "completed"
  | "retried"
  | "failed"
  | "lease_lost"
  | "heartbeat_unavailable"
  | "completion_error";

const workerJobsCounter: Counter = meter.createCounter("fluxora.worker.jobs", {
  description: "Total worker job executions by bounded job type, pool, and outcome.",
  unit: "{job}",
});

const workerJobDurationHistogram: Histogram = meter.createHistogram(
  "fluxora.worker.job.duration",
  {
    description: "Worker job execution duration in milliseconds.",
    unit: "ms",
  },
);

const workerLeaseLostCounter: Counter = meter.createCounter(
  "fluxora.worker.lease_lost",
  {
    description: "Total worker job lease-loss events by bounded job type and pool.",
    unit: "{event}",
  },
);

export function recordWorkerJobOutcome(
  durationMs: number,
  attributes: {
    jobType: string;
    workerPool: string;
    outcome: WorkerJobOutcome;
  },
): void {
  const labels: Attributes = {
    "job.type": attributes.jobType,
    "worker.pool": attributes.workerPool,
    "job.outcome": attributes.outcome,
  };
  workerJobsCounter.add(1, labels);
  if (Number.isFinite(durationMs) && durationMs >= 0) {
    workerJobDurationHistogram.record(durationMs, labels);
  }
}

export function recordWorkerLeaseLost(attributes: {
  jobType: string;
  workerPool: string;
}): void {
  workerLeaseLostCounter.add(1, {
    "job.type": attributes.jobType,
    "worker.pool": attributes.workerPool,
  });
}

// ---------------------------------------------------------------------------
// Redis & S3 Adapter Instruments (Phase 12 - Step 86)
// ---------------------------------------------------------------------------

export type RedisOperationName =
  | "get"
  | "set"
  | "delete"
  | "set_if_absent"
  | "increment"
  | "increment_with_window"
  | "expire"
  | "ping";

export type S3OperationName = "put" | "get" | "exists" | "delete";

const redisOperationsCounter: Counter = meter.createCounter(
  "fluxora.redis.operations",
  {
    description: "Total Redis adapter operations by operation and outcome.",
    unit: "{operation}",
  },
);

const redisOperationLatencyHistogram: Histogram = meter.createHistogram(
  "fluxora.redis.operation.latency",
  {
    description: "Redis adapter operation latency in milliseconds.",
    unit: "ms",
  },
);

const redisErrorsCounter: Counter = meter.createCounter(
  "fluxora.redis.errors",
  {
    description: "Total Redis adapter errors by operation and bounded error type.",
    unit: "{error}",
  },
);

export function recordRedisOperation(
  operation: RedisOperationName,
  outcome: "success" | "error",
  latencyMs: number,
  errorType?: string,
): void {
  const labels: Attributes = {
    "redis.operation": operation,
    outcome,
  };
  redisOperationsCounter.add(1, labels);
  if (Number.isFinite(latencyMs) && latencyMs >= 0) {
    redisOperationLatencyHistogram.record(latencyMs, labels);
  }
  if (outcome === "error") {
    redisErrorsCounter.add(1, {
      "redis.operation": operation,
      error_type: errorType?.trim() || "UnknownError",
    });
  }
}

const s3OperationsCounter: Counter = meter.createCounter(
  "fluxora.s3.operations",
  {
    description: "Total S3 object storage operations by operation and outcome.",
    unit: "{operation}",
  },
);

const s3OperationLatencyHistogram: Histogram = meter.createHistogram(
  "fluxora.s3.operation.latency",
  {
    description: "S3 object storage operation latency in milliseconds.",
    unit: "ms",
  },
);

const s3ErrorsCounter: Counter = meter.createCounter("fluxora.s3.errors", {
  description: "Total S3 object storage errors by operation and bounded error type.",
  unit: "{error}",
});

export function recordS3Operation(
  operation: S3OperationName,
  outcome: "success" | "not_found" | "error",
  latencyMs: number,
  errorType?: string,
): void {
  const labels: Attributes = {
    "s3.operation": operation,
    outcome,
  };
  s3OperationsCounter.add(1, labels);
  if (Number.isFinite(latencyMs) && latencyMs >= 0) {
    s3OperationLatencyHistogram.record(latencyMs, labels);
  }
  if (outcome === "error") {
    s3ErrorsCounter.add(1, {
      "s3.operation": operation,
      error_type: errorType?.trim() || "UnknownError",
    });
  }
}

export { tracer, meter, logger };
