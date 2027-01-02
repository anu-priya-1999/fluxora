import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const observabilityDir = path.join(repoRoot, "infra", "observability");

const EXPECTED_PROMETHEUS_METRICS = [
  "fluxora_http_server_requests",
  "fluxora_http_server_duration",
  "fluxora_db_replica_up",
  "fluxora_db_replica_lag_ms",
  "fluxora_db_replica_fallbacks",
  "fluxora_db_routing_errors",
  "fluxora_db_pool_acquire_latency",
  "fluxora_db_query_latency",
  "fluxora_jobs_queue_depth",
  "fluxora_jobs_queue_oldest_pending_age",
  "fluxora_worker_jobs",
  "fluxora_worker_lease_lost",
  "fluxora_redis_operations",
  "fluxora_redis_errors",
  "fluxora_s3_operations",
  "fluxora_s3_errors",
  "fluxora_rate_limit_decisions",
  "fluxora_ai_gateway_requests",
  "fluxora_ai_fallback_executions",
  "fluxora_ai_gateway_latency",
];

describe("infra/observability configuration validation (Step 86)", () => {
  it("validates otel-collector-config.yaml structure and high-cardinality attribute stripping", () => {
    const raw = readFileSync(
      path.join(observabilityDir, "otel-collector-config.yaml"),
      "utf8",
    );
    assert.match(raw, /^receivers:/m);
    assert.match(raw, /^processors:/m);
    assert.match(raw, /^exporters:/m);
    assert.match(raw, /^service:/m);
    assert.match(raw, /add_metric_suffixes:\s*false/);
    assert.match(raw, /key:\s*organizationId/);
    assert.match(raw, /key:\s*organization_id/);
    assert.match(raw, /pipelines:/);
    assert.match(raw, /metrics:/);
  });

  it("validates grafana-dashboard.json structure and metric consistency", () => {
    const raw = readFileSync(
      path.join(observabilityDir, "grafana-dashboard.json"),
      "utf8",
    );
    const dashboard = JSON.parse(raw) as {
      uid?: string;
      title?: string;
      panels?: Array<{ id: number; title: string; targets?: Array<{ expr?: string }> }>;
    };

    assert.equal(dashboard.uid, "fluxora-operational-overview");
    assert.ok(Array.isArray(dashboard.panels) && dashboard.panels.length >= 12);

    const allExprs = dashboard.panels
      .flatMap((panel) => panel.targets ?? [])
      .map((target) => target.expr ?? "")
      .join("\n");

    for (const metric of [
      "fluxora_http_server_requests",
      "fluxora_http_server_duration_bucket",
      "fluxora_jobs_queue_depth",
      "fluxora_jobs_queue_oldest_pending_age",
      "fluxora_worker_jobs",
      "fluxora_worker_lease_lost",
      "fluxora_db_replica_up",
      "fluxora_db_replica_lag_ms",
      "fluxora_redis_errors",
      "fluxora_s3_errors",
    ]) {
      assert.ok(
        allExprs.includes(metric),
        `Expected Grafana dashboard to reference ${metric}`,
      );
    }

    assert.equal(allExprs.includes("organizationId"), false);
    assert.equal(allExprs.includes("organization_id"), false);
  });

  it("validates alert-rules.yaml provisional rules and metric consistency", () => {
    const raw = readFileSync(
      path.join(observabilityDir, "alert-rules.yaml"),
      "utf8",
    );
    assert.match(raw, /^groups:/m);

    for (const alertName of [
      "ApiHttp5xxRateHigh",
      "RateLimiterRedisFailure",
      "JobQueueBacklogHigh",
      "JobQueueOldestPendingAgeHigh",
      "WorkerJobFailureRateHigh",
      "WorkerLeaseLossDetected",
      "DbRoutingErrorsHigh",
      "DbPoolAcquireLatencyHigh",
      "DbQueryLatencyHigh",
      "DbReplicaFallbackRateHigh",
      "DbReplicaDown",
      "DbReplicaLagHigh",
      "RedisOperationErrorsHigh",
      "S3OperationErrorsHigh",
      "AiGatewayErrorRateHigh",
      "AiDeterministicFallbackSpike",
      "AiGatewayLatencyHigh",
    ]) {
      assert.ok(raw.includes(`alert: ${alertName}`), `Missing alert ${alertName}`);
    }

    assert.ok(
      EXPECTED_PROMETHEUS_METRICS.some((m) => raw.includes(m)),
      "Alert rules must reference Fluxora Prometheus metrics",
    );
    assert.equal(raw.includes("organizationId"), false);
    assert.equal(raw.includes("organization_id"), false);
  });
});
