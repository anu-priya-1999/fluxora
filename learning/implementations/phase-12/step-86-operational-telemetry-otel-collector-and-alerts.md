# Global Step 86: Operational Telemetry, OTel Collector Config & Alert Rules

**Phase:** 12 — Pre-AWS Production Readiness & Hardening
**Status:** Complete (Pre-AWS Local Verification; Live Collector/Grafana/PagerDuty Deployment Deferred to Post-Step-96; `$0.00` AWS Spend)

## Summary

Closed the application observability gaps identified in `docs/operations/on-call-alerting.md` §7 and authored locally verifiable OpenTelemetry Collector, Grafana dashboard, and Prometheus/Grafana-compatible alert rule definitions.

## Key Changes

1. **Bounded OTel Instruments (`packages/observability/src/signals.ts`):**
   - HTTP server: `fluxora.http.server.requests` (Counter), `fluxora.http.server.duration` (Histogram) with `http.route_group`, `http.request.method`, `http.response.status_class`.
   - Read replica: `fluxora.db.replica.up` (Gauge), `fluxora.db.replica.lag_ms` (Gauge), `fluxora.db.replica.health_check.latency` (Histogram).
   - Job queue: `fluxora.jobs.queue.depth` (Gauge), `fluxora.jobs.queue.oldest_pending_age` (Gauge), `fluxora.jobs.queue.monitor.errors` (Counter) with `job.type`, `job.status` (never `organizationId`).
   - Worker: `fluxora.worker.jobs` (Counter), `fluxora.worker.job.duration` (Histogram), `fluxora.worker.lease_lost` (Counter) with `job.type`, `worker.pool`, `job.outcome`.
   - Redis & S3: `fluxora.redis.{operations,operation.latency,errors}` and `fluxora.s3.{operations,operation.latency,errors}`.
2. **HTTP Server (`apps/api/src/http/server.ts`):**
   - Added `classifyHttpRouteGroup(path)` mapping dynamic paths to 14 bounded route groups and recording request count/duration on `res.once("finish")`.
3. **Database & Queue Monitors (`packages/db/src/pool.ts`, `packages/db/src/queue-monitor.ts`, `packages/db/migrations/0050_job_queue_metrics_function.sql`):**
   - Added `startReadReplicaHealthMonitor` / `stopReadReplicaHealthMonitor` with singleton guard, overlap guard, `2000ms` bounded probe timeout, and automatic cleanup in `closePool()`.
   - Added `fluxora_queue`-owned `SECURITY DEFINER` function `public.fluxora_get_job_queue_metrics()` (preserving `FORCE ROW LEVEL SECURITY` on `public.jobs`) and `startJobQueueMonitor` wired into `apps/api/src/server.ts`.
4. **Worker, S3 & Redis (`apps/workers/src/worker.ts`, `packages/infrastructure/src/object-storage/s3.ts`, `packages/infrastructure/src/redis/node-redis.ts`):**
   - Instrumented `JobWorker` outcomes (`completed`, `retried`, `failed`, `lease_lost`, `heartbeat_unavailable`, `completion_error`) and lease-loss events while preserving `JobLeaseLostError` abort semantics.
   - Instrumented `S3ObjectStorage` and `RedisAdapter` with bounded error classification and latency histograms, preserving Step 84 TLS/SSE-KMS enforcement.
5. **Collector, Dashboard & Alerting (`infra/observability/`):**
   - `otel-collector-config.yaml` (OTLP `:4317`/`:4318`, `memory_limiter`, `attributes/drop_high_cardinality`, `prometheus` exporter `:8889` with `add_metric_suffixes: false`).
   - `grafana-dashboard.json` (12 operational panels matching emitted metrics).
   - `alert-rules.yaml` (provisional alert rules with minimum-sample guards aligned with `docs/operations/on-call-alerting.md`).
