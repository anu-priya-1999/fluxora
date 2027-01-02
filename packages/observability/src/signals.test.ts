import assert from "node:assert/strict";
import { metrics } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";

describe("Step 86 operational telemetry signals", () => {
  let exporter: InMemoryMetricExporter;
  let meterProvider: MeterProvider;
  let signals: typeof import("./signals.ts");

  beforeAll(async () => {
    exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const reader = new PeriodicExportingMetricReader({
      exporter,
      exportIntervalMillis: 60_000,
    });
    meterProvider = new MeterProvider({
      readers: [reader],
    });
    metrics.setGlobalMeterProvider(meterProvider);
    signals = await import("./signals.ts");
  });

  beforeEach(() => {
    exporter.reset();
  });

  afterAll(async () => {
    await meterProvider.shutdown();
    metrics.disable();
  });

  async function collectMetricNamesAndPoints() {
    await meterProvider.forceFlush();
    const resourceMetrics = exporter.getMetrics();
    const byName = new Map<
      string,
      Array<{ value: unknown; attributes: Record<string, unknown> }>
    >();
    for (const rm of resourceMetrics) {
      for (const sm of rm.scopeMetrics) {
        for (const metric of sm.metrics) {
          const list = byName.get(metric.descriptor.name) ?? [];
          for (const dp of metric.dataPoints) {
            list.push({
              value: dp.value,
              attributes: dp.attributes as Record<string, unknown>,
            });
          }
          byName.set(metric.descriptor.name, list);
        }
      }
    }
    return byName;
  }

  it("records bounded HTTP server requests and durations without dynamic paths", async () => {
    signals.recordHttpServerRequest(42, {
      routeGroup: "graph_query",
      method: "post",
      statusCode: 200,
    });
    signals.recordHttpServerRequest(15, {
      routeGroup: "simulation",
      method: "CUSTOM_WEIRD_METHOD",
      statusCode: 503,
    });

    const collected = await collectMetricNamesAndPoints();
    const reqPoints = collected.get("fluxora.http.server.requests");
    assert.ok(reqPoints && reqPoints.length === 2);
    assert.deepEqual(reqPoints[0]?.attributes, {
      "http.route_group": "graph_query",
      "http.request.method": "POST",
      "http.response.status_class": "2xx",
    });
    assert.deepEqual(reqPoints[1]?.attributes, {
      "http.route_group": "simulation",
      "http.request.method": "OTHER",
      "http.response.status_class": "5xx",
    });
    assert.ok(collected.has("fluxora.http.server.duration"));
  });

  it("records read-replica health state and lag", async () => {
    signals.recordDbReplicaHealthState({
      configured: true,
      available: true,
      latencyMs: 12,
      inRecovery: true,
      lagMs: 35,
    });

    const collected = await collectMetricNamesAndPoints();
    const upPoints = collected.get("fluxora.db.replica.up");
    const lagPoints = collected.get("fluxora.db.replica.lag_ms");
    assert.equal(upPoints?.[0]?.value, 1);
    assert.deepEqual(upPoints?.[0]?.attributes, { configured: true });
    assert.equal(lagPoints?.[0]?.value, 35);
    assert.deepEqual(lagPoints?.[0]?.attributes, { in_recovery: true });
    assert.ok(collected.has("fluxora.db.replica.health_check.latency"));
  });

  it("records job queue depth, oldest pending age, and monitor errors without tenant IDs", async () => {
    signals.recordJobQueueDepth(7, {
      jobType: "repository.ingest",
      status: "pending",
    });
    signals.recordJobQueueOldestPendingAge(120.5, {
      jobType: "repository.ingest",
    });
    signals.recordJobQueueMonitorError("QueryTimeout");

    const collected = await collectMetricNamesAndPoints();
    const depthPoints = collected.get("fluxora.jobs.queue.depth");
    assert.equal(depthPoints?.[0]?.value, 7);
    assert.deepEqual(depthPoints?.[0]?.attributes, {
      "job.type": "repository.ingest",
      "job.status": "pending",
    });
    const agePoints = collected.get("fluxora.jobs.queue.oldest_pending_age");
    assert.equal(agePoints?.[0]?.value, 120.5);
    assert.deepEqual(agePoints?.[0]?.attributes, {
      "job.type": "repository.ingest",
    });
    const errPoints = collected.get("fluxora.jobs.queue.monitor.errors");
    assert.equal(errPoints?.[0]?.value, 1);
  });

  it("records worker outcomes and lease-loss events", async () => {
    signals.recordWorkerJobOutcome(250, {
      jobType: "impact.analyze",
      workerPool: "impact",
      outcome: "completed",
    });
    signals.recordWorkerLeaseLost({
      jobType: "impact.analyze",
      workerPool: "impact",
    });

    const collected = await collectMetricNamesAndPoints();
    const jobPoints = collected.get("fluxora.worker.jobs");
    assert.equal(jobPoints?.[0]?.value, 1);
    assert.deepEqual(jobPoints?.[0]?.attributes, {
      "job.type": "impact.analyze",
      "worker.pool": "impact",
      "job.outcome": "completed",
    });
    assert.ok(collected.has("fluxora.worker.job.duration"));
    assert.ok(collected.has("fluxora.worker.lease_lost"));
  });

  it("records Redis and S3 operations, latency, and errors", async () => {
    signals.recordRedisOperation("increment_with_window", "error", 5, "ECONNREFUSED");
    signals.recordS3Operation("put", "error", 18, "AccessDenied");
    signals.recordS3Operation("exists", "not_found", 4);

    const collected = await collectMetricNamesAndPoints();
    assert.ok(collected.has("fluxora.redis.operations"));
    assert.ok(collected.has("fluxora.redis.operation.latency"));
    const redisErrs = collected.get("fluxora.redis.errors");
    assert.deepEqual(redisErrs?.[0]?.attributes, {
      "redis.operation": "increment_with_window",
      error_type: "ECONNREFUSED",
    });

    assert.ok(collected.has("fluxora.s3.operations"));
    assert.ok(collected.has("fluxora.s3.operation.latency"));
    const s3Errs = collected.get("fluxora.s3.errors");
    assert.deepEqual(s3Errs?.[0]?.attributes, {
      "s3.operation": "put",
      error_type: "AccessDenied",
    });
  });
});
