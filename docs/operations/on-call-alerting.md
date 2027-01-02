# On-Call & Alerting Thresholds Policy

> **Status:** Documented operational policy (Global Step 77 / Phase 11 Step 6).
> **Alert Delivery Status:** **Not live.** No OpenTelemetry Collector, Prometheus/Alertmanager, Grafana, PagerDuty, or notification routing is provisioned in this repository (`docker-compose.yml` provisions PostgreSQL, Redis, and MinIO only). All thresholds below are **provisional initial alert thresholds** requiring production baseline calibration and external collector/alert-backend deployment before paging is operational.

---

## 1. Purpose & Architectural Boundaries

This document formalizes Fluxora's on-call severity model, evidence-based metric inventory, provisional alerting thresholds, incident-response runbooks, and observability coverage gaps using only signals actually emitted by the codebase (`packages/observability/src/signals.ts`, `packages/observability/src/sdk.ts`, `apps/api/`, `apps/workers/`, and `packages/db/`).

### Key Principles
1. **Alert thresholds vs. SLOs:** Fluxora has **not** yet calibrated production Service Level Objectives (SLOs) or error budgets. All numeric thresholds in this document are provisional starting points with minimum-sample protections to prevent low-traffic noise.
2. **Low-cardinality dimensions only:** Never add `organizationId`, `userId`, `repositoryId`, secrets, or raw request payloads to metric attributes or alert grouping dimensions.
3. **Semantic accuracy:** Expected caller cancellations (`aborted` on configured-replica `AbortSignal` aborts or `AbortError` via `classifyReplicaError`), mock AI provider calls (`ai.is_mock = "true"`), normal tenant rate-limit rejections (`429` / `rate_limit.outcome = "rejected"`), and successful bounded replica-to-primary fallbacks must not be misclassified as infrastructure outages. However, cancellation markers are not emitted uniformly across all DB paths, and PostgreSQL `57014` (`query_canceled`) is **not** excluded from `DbRoutingErrorsHigh` because it can also result from `statement_timeout` or `lock_timeout` (see Section 3.2 and Section 5).

---

## 2. Telemetry Export & Runtime Bootstrap Status

| Runtime Process | Entrypoint / Bootstrap | OTel Service Name | Export Endpoint Config | Status |
|---|---|---|---|---|
| **API (`@fluxora/api`)** | `node --experimental-strip-types --import ./src/telemetry.ts src/server.ts` | `OTEL_SERVICE_NAME` (default `@fluxora/api`) | `OTEL_EXPORTER_OTLP_ENDPOINT` (default `http://localhost:4318`) | Wired; flushes via `shutdownTelemetry()` on `SIGINT`/`SIGTERM`. |
| **Workers (`@fluxora/workers`)** | `node --experimental-strip-types --import ./src/telemetry.ts src/run.ts` | `OTEL_SERVICE_NAME` (default `@fluxora/workers`) | `OTEL_EXPORTER_OTLP_ENDPOINT` (default `http://localhost:4318`) | Wired in Step 77; flushes via `shutdownTelemetry()` after `worker.run` and `closePool()` on `SIGINT`/`SIGTERM`. |
| **Web (`@fluxora/web`)** | Next.js 16 app | N/A | N/A | No OpenTelemetry SDK instrumentation wired. |

> **Important:** `packages/observability/src/sdk.ts` configures OTLP/HTTP protobuf exporters (`OTLPTraceExporter`, `OTLPMetricExporter`, `OTLPLogRecordProcessor`) targeting `http://localhost:4318/v1/{traces,metrics,logs}` by default. Without a reachable OTLP Collector, exports fail silently/log errors in-process and no metrics are stored or evaluated.

---

## 3. Evidence-Based Metric Inventory

### 3.1 AI Gateway & Orchestration (`@fluxora/workers`)

| Metric Name | Instrument | Measures | Call Sites | Attributes & Cardinality | Export Wired | Alertable? | Limitations & Semantic Notes |
|---|---|---|---|---|---|---|---|
| `fluxora.ai.gateway.requests` | Counter (`{request}`) | Completed AI model gateway requests | `apps/workers/src/ai/gateway.ts` (`recordRequestSuccessTelemetry`, `recordRequestFailureTelemetry`) | `ai.provider`, `ai.model`, `ai.task_type`, `ai.prompt_version`, `ai.outcome` (`success` \| `error` \| `aborted`), `ai.used_fallback` (`"true"` \| `"false"`), `ai.is_mock` (`"true"` \| `"false"`), optional `ai.error_category` (low cardinality) | Yes (`@fluxora/workers`) | **Yes** | Exclude `ai.outcome = "aborted"` and `ai.is_mock = "true"` from provider-failure alerts. `ai.used_fallback` indicates secondary **model** fallback inside the gateway, not deterministic fallback. |
| `fluxora.ai.gateway.attempts` | Counter (`{attempt}`) | Individual AI provider invocation attempts | `apps/workers/src/ai/gateway.ts` (`recordAttemptTelemetry`) | `ai.provider`, `ai.model`, `ai.task_type`, `ai.attempt_number`, `ai.attempt_outcome` (`success` \| `retryable_error` \| `fatal_error` \| `timeout` \| `aborted`), `ai.is_fallback`, `ai.is_mock`, optional `ai.error_category` | Yes (`@fluxora/workers`) | Supporting | Useful for diagnosing retry storms and timeout spikes during `fluxora.ai.gateway.requests` incidents. |
| `fluxora.ai.gateway.latency` | Histogram (`ms`) | End-to-end AI gateway request latency (including retries/backoff) | `apps/workers/src/ai/gateway.ts` | `ai.provider`, `ai.model`, `ai.task_type` (low cardinality) | Yes (`@fluxora/workers`) | **Yes** (with caveats) | Does **not** carry `ai.is_mock` or `ai.outcome`; if mock and real providers share a collector, filter by `ai.provider != "mock"`. |
| `fluxora.ai.attempt.latency` | Histogram (`ms`) | Single provider attempt latency | `apps/workers/src/ai/gateway.ts` | `ai.provider`, `ai.model`, `ai.is_fallback` | Yes (`@fluxora/workers`) | Supporting | Isolates upstream provider latency from gateway retry backoff. |
| `fluxora.ai.fallback.executions` | Counter (`1`) | Deterministic fallback explanations/narrations executed after AI/validation failure | `apps/workers/src/ai/orchestrator.ts`, `apps/workers/src/ai/simulation-orchestrator.ts` | `ai.task_type`, `ai.fallback_reason`, `ai.fallback_abstained` (boolean) | Yes (`@fluxora/workers`) | **Yes** | Distinct from gateway model fallback: this fires when LLM output is unavailable or fails grounding/schema validation and Fluxora falls back to deterministic narration. |
| `fluxora.ai.tokens.input` | Counter (`{token}`) | Input tokens reported by AI provider on success | `apps/workers/src/ai/gateway.ts` | `ai.provider`, `ai.model` | Yes (`@fluxora/workers`) | Informational / Cost | Recorded only when `inputTokens > 0` on successful requests. |
| `fluxora.ai.tokens.output` | Counter (`{token}`) | Output tokens reported by AI provider on success | `apps/workers/src/ai/gateway.ts` | `ai.provider`, `ai.model` | Yes (`@fluxora/workers`) | Informational / Cost | Recorded only when `outputTokens > 0` on successful requests. |
| `fluxora.ai.cost.usd` | Histogram (`USD`) | Estimated USD cost of successful AI requests | `apps/workers/src/ai/gateway.ts` | `ai.provider`, `ai.model` | Yes (`@fluxora/workers`) | Informational / Cost | Recorded only when `costUsd !== null && costUsd >= 0` (omits mock/unpriced models). |

### 3.2 Database Routing & Pool (`@fluxora/api` and `@fluxora/workers`)

| Metric Name | Instrument | Measures | Call Sites | Attributes & Cardinality | Export Wired | Alertable? | Limitations & Semantic Notes |
|---|---|---|---|---|---|---|---|
| `fluxora.db.queries` | Counter (`{query}`) | Completed routed read transactions via `withRoutedTenantRead` | `packages/db/src/routing.ts` | `target` (`primary` \| `replica`), `consistency` (`primary` \| `eventual`), `operation`, optional `reason` (`replica_unconfigured` \| `replica_fallback`) | Yes (API & Workers) | Denominator | Only covers `withRoutedTenantRead` call sites; direct `withTenant` / `pool.query` calls are not counted here. |
| `fluxora.db.query.latency` | Histogram (`ms`) | Transaction duration for completed `withRoutedTenantRead` calls | `packages/db/src/routing.ts` | `target`, `consistency`, `operation` | Yes (API & Workers) | **Yes** | Excludes failed/aborted transactions and unrouted `withTenant` write transactions. |
| `fluxora.db.pool.acquire.latency` | Histogram (`ms`) | `pool.connect()` acquisition latency | `packages/db/src/tenant.ts` (`withTenant`, `withTenantReadOnly`) | `mode` (`read_write` \| `read_only`) | Yes (API & Workers) | **Yes** | Actively recorded on every `withTenant` and `withTenantReadOnly` call. High p95 indicates pool saturation (`max: 10` primary, `READ_REPLICA_MAX_POOL_SIZE` replica). |
| `fluxora.db.replica.fallbacks` | Counter (`{fallback}`) | Bounded single-attempt replica-to-primary fallbacks on transient errors | `packages/db/src/routing.ts` | `reason` (PG/system error code), `operation` | Yes (API & Workers) | **Yes** | A fallback is **not** a failed user request when primary succeeds, but sustained fallback volume indicates replica degradation or replication conflict storms (`40001`). |
| `fluxora.db.routing.errors` | Counter (`{error}`) | Unrecovered errors in `withRoutedTenantRead` and idle pool client errors | `packages/db/src/routing.ts`, `packages/db/src/pool.ts` | `routing.ts`: `target`, `error_type`, `operation`; `pool.ts`: `target`, `reason` | Yes (API & Workers) | **Yes** | Cancellation markers vary by path: `routing.ts` emits `error_type="aborted"` only on configured-replica `AbortSignal` aborts, while primary/unconfigured-replica/fallback paths emit `classifyReplicaError(error)` (`"AbortError"` for `AbortSignal` without `.code`, or `"57014"` for PG `query_canceled`). `pool.ts` emits `reason` instead of `error_type`. Note that PostgreSQL `57014` can also reflect `statement_timeout` or `lock_timeout`, not solely caller cancellation, so `"57014"` remains included in `DbRoutingErrorsHigh`. |
| `fluxora.db.replica.health_checks` | Counter (`{check}`) | Explicit and periodic `checkReadReplicaHealth()` probes | `packages/db/src/pool.ts` | `configured` (boolean), `available` (boolean) | Yes (API & Workers when replica configured) | Supporting | Emitted on both `/readyz` and `startReadReplicaHealthMonitor()`. |
| `fluxora.db.replica.up` | Gauge (`1`) | Read-replica availability (`1` = up, `0` = down) | `packages/db/src/pool.ts` (`recordDbReplicaHealthState`) | `configured` (boolean) | Yes (API & Workers when replica configured) | **Yes** | Updated periodically by `startReadReplicaHealthMonitor()` and `/readyz`. |
| `fluxora.db.replica.lag_ms` | Gauge (`ms`) | Read-replica WAL replay lag in milliseconds | `packages/db/src/pool.ts` (`recordDbReplicaHealthState`) | `in_recovery` (boolean) | Yes (API & Workers when replica configured) | **Yes** | Recorded when `available = true` and `lagMs` is non-null. |
| `fluxora.db.replica.health_check.latency` | Histogram (`ms`) | Read-replica health probe duration | `packages/db/src/pool.ts` (`recordDbReplicaHealthState`) | `configured`, `available` | Yes (API & Workers when replica configured) | Supporting | Bounded by `2000ms` probe timeout in `startReadReplicaHealthMonitor()`. |

### 3.3 Rate Limiting (`@fluxora/api`)

| Metric Name | Instrument | Measures | Call Sites | Attributes & Cardinality | Export Wired | Alertable? | Limitations & Semantic Notes |
|---|---|---|---|---|---|---|---|
| `fluxora.rate_limit.decisions` | Counter (`{request}`) | Per-organization rate-limit evaluations | `apps/api/src/rate-limit/limiter.ts` | `rate_limit.policy` (7 bounded route names), `rate_limit.outcome` (`allowed` \| `rejected` \| `error`) | Yes (`@fluxora/api`) | **Yes** | `outcome = "error"` indicates Redis/limiter failure causing **fail-closed HTTP 503** (or OTLP gRPC `14`). `outcome = "rejected"` is normal `429` enforcement and must **never** trigger a service outage alert. |

### 3.4 HTTP Server, Job Queue, Worker, Redis, and S3 Telemetry (Global Step 86)

| Metric Name | Instrument | Measures | Call Sites | Attributes & Cardinality | Export Wired | Alertable? | Limitations & Semantic Notes |
|---|---|---|---|---|---|---|---|
| `fluxora.http.server.requests` | Counter (`{request}`) | Completed HTTP server requests | `apps/api/src/http/server.ts` (`res.once("finish")`) | `http.route_group` (14 bounded groups), `http.request.method`, `http.response.status_class` (`2xx`–`5xx`) | Yes (`@fluxora/api`) | **Yes** | No dynamic URL paths, query strings, or tenant IDs. |
| `fluxora.http.server.duration` | Histogram (`ms`) | HTTP server request duration | `apps/api/src/http/server.ts` | `http.route_group`, `http.request.method`, `http.response.status_class` | Yes (`@fluxora/api`) | Supporting | Recorded on every completed HTTP response. |
| `fluxora.jobs.queue.depth` | Gauge (`{job}`) | PostgreSQL `jobs` count by type and status | `packages/db/src/queue-monitor.ts` (`fluxora_get_job_queue_metrics()`) | `job.type`, `job.status` | Yes (`@fluxora/api`) | **Yes** | Executed via `SECURITY DEFINER` function owned by `fluxora_queue` (`0050`); never exposes `organizationId`. |
| `fluxora.jobs.queue.oldest_pending_age` | Gauge (`s`) | Age in seconds of oldest pending job per type | `packages/db/src/queue-monitor.ts` | `job.type` | Yes (`@fluxora/api`) | **Yes** | Recorded for `status = "pending"`. |
| `fluxora.jobs.queue.monitor.errors` | Counter (`{error}`) | Errors polling queue metrics | `packages/db/src/queue-monitor.ts` | `error_type` | Yes (`@fluxora/api`) | Supporting | Bounded error name only; safe under DB outages. |
| `fluxora.worker.jobs` | Counter (`{job}`) | `JobWorker` execution outcomes | `apps/workers/src/worker.ts` | `job.type`, `worker.pool`, `job.outcome` (`completed` \| `retried` \| `failed` \| `lease_lost` \| `heartbeat_unavailable` \| `completion_error`) | Yes (`@fluxora/workers`) | **Yes** | Preserves `JobLeaseLostError` abort semantics. |
| `fluxora.worker.job.duration` | Histogram (`ms`) | `JobWorker` execution duration | `apps/workers/src/worker.ts` | `job.type`, `worker.pool`, `job.outcome` | Yes (`@fluxora/workers`) | Supporting | Covers `executeJob()` wall-clock duration. |
| `fluxora.worker.lease_lost` | Counter (`{event}`) | Lease-loss events detected by heartbeat | `apps/workers/src/worker.ts` | `job.type`, `worker.pool` | Yes (`@fluxora/workers`) | **Yes** | Emitted on both threaded and in-process lease heartbeats. |
| `fluxora.redis.operations` | Counter (`{operation}`) | `RedisAdapter` operations | `packages/infrastructure/src/redis/node-redis.ts` | `redis.operation`, `outcome` (`success` \| `error`) | Yes (API/Workers) | Supporting | Never logs keys, URLs, or credentials. |
| `fluxora.redis.operation.latency` | Histogram (`ms`) | `RedisAdapter` operation latency | `packages/infrastructure/src/redis/node-redis.ts` | `redis.operation`, `outcome` | Yes (API/Workers) | Supporting | Covers `get`, `set`, `delete`, `set_if_absent`, `increment`, `increment_with_window`, `expire`, `ping`. |
| `fluxora.redis.errors` | Counter (`{error}`) | `RedisAdapter` errors | `packages/infrastructure/src/redis/node-redis.ts` | `redis.operation`, `error_type` | Yes (API/Workers) | **Yes** | Bounded error code/name only. |
| `fluxora.s3.operations` | Counter (`{operation}`) | `S3ObjectStorage` operations | `packages/infrastructure/src/object-storage/s3.ts` | `s3.operation` (`put` \| `get` \| `exists` \| `delete`), `outcome` (`success` \| `not_found` \| `error`) | Yes (API/Workers) | Supporting | Preserves Step 84 TLS and SSE-KMS enforcement. |
| `fluxora.s3.operation.latency` | Histogram (`ms`) | `S3ObjectStorage` operation latency | `packages/infrastructure/src/object-storage/s3.ts` | `s3.operation`, `outcome` | Yes (API/Workers) | Supporting | Never logs buckets, keys, or signed URLs. |
| `fluxora.s3.errors` | Counter (`{error}`) | `S3ObjectStorage` errors | `packages/infrastructure/src/object-storage/s3.ts` | `s3.operation`, `error_type` | Yes (API/Workers) | **Yes** | Bounded AWS error code/name/HTTP status only. |

### 3.5 Diagnostic, Traces, and Logs

- **`fluxora.telemetry.dummy.calls`** (Counter, `apps/api/src/http/server.ts`): Smoke-test metric for `GET /api/v1/telemetry/dummy`. Not for production alerting.
- **HTTP Auto-Instrumentation (`@opentelemetry/instrumentation-http`):** Registered in `packages/observability/src/sdk.ts` and hooked in `apps/api/src/telemetry.ts`. Emits standard HTTP server/client spans and OTel HTTP metrics in `@fluxora/api`, but Fluxora does not yet define custom route-level SLO counters.
- **Traces:** `JobWorker` job spans (`apps/workers/src/worker.ts`), `fluxora.ai.orchestrate_impact_explanation`, `fluxora.ai.gateway.request`, `fluxora.ai.provider.attempt`, `fluxora.telemetry.dummy`. Trace spans may include `fluxora.organization_id` for incident debugging; never promote tenant IDs to metric labels.
- **Structured Logs:** `emitAiGatewayLog`, `emitDbRoutingLog`, `emitDummyTelemetryLog` (`@opentelemetry/api-logs` `BatchLogRecordProcessor`).

---

## 4. Severity Model

| Severity | Definition | Expected Response |
|---|---|---|
| **Critical** | Sustained customer-facing availability degradation, fail-closed API rejections (`503`), or total loss of a core capability (AI explanations or database access) in production. | Immediate primary on-call acknowledgement and triage; escalate if unmitigated within 15–30 minutes. |
| **Warning** | Measurable degradation, elevated latency, or resilience-mechanism activation (e.g., replica fallbacks, AI retries/deterministic fallbacks) that has not yet caused widespread failures. | Investigate during active engineering hours or before the condition escalates to Critical. |
| **Informational** | Expected operational events or non-urgent trends (e.g., elevated `429` rate-limit rejections, telemetry smoke tests, cost/token growth). | Review asynchronously; no immediate intervention required. |

---

## 5. Actionable Alert Matrix (Provisional Thresholds)

> **Calibration Notice:** Every threshold below is **provisional** and includes minimum-sample protections to avoid paging on low-traffic noise. Re-evaluate after 14–30 days of production baseline telemetry.

| Alert | Signal | Condition | Window | Severity | Impact | Response | Recovery | Limitations |
|---|---|---|---|---|---|---|---|---|
| **RateLimiterRedisFailure** | `fluxora.rate_limit.decisions` | `rate(fluxora.rate_limit.decisions{rate_limit.outcome="error"}[5m]) > 0` AND `sum(increase(fluxora.rate_limit.decisions{rate_limit.outcome="error"}[5m])) >= 3` | 5m evaluation, sustained 2m | **Critical** | Protected API routes fail closed with HTTP `503` (`rate_limiter_unavailable`) or OTLP gRPC `14`. | Inspect `REDIS_URL` connectivity, Redis health/memory, and API logs (`apps/api/src/rate-limit/redis.ts`). | `error` count returns to `0` for 10m and affected routes return `200`/`429`. | Does not distinguish single-instance network blip from cluster-wide Redis outage without Redis host metrics. |
| **AiGatewayErrorRateHigh** | `fluxora.ai.gateway.requests` | `sum(rate(fluxora.ai.gateway.requests{ai.outcome="error",ai.is_mock="false"}[10m])) / sum(rate(fluxora.ai.gateway.requests{ai.outcome!="aborted",ai.is_mock="false"}[10m])) > 0.15` AND total non-aborted, non-mock requests `>= 20` in 10m | 10m evaluation, sustained 5m | **Critical** | AI impact explanations, simulation narrations, and chat queries fail or degrade to deterministic fallbacks. | Inspect `ai.error_category` (`AUTHENTICATION_ERROR`, `RATE_LIMIT_ERROR`, `PROVIDER_UNAVAILABLE`, `TIMEOUT_ERROR`), `emitAiGatewayLog`, and upstream LLM provider status. | Non-aborted error ratio `< 0.05` for 15m. | Low-volume periods (`< 20` req/10m) are suppressed by sample guard; `aborted` is excluded. |
| **AiDeterministicFallbackSpike** | `fluxora.ai.fallback.executions` | `sum(increase(fluxora.ai.fallback.executions[15m])) >= 10` OR ratio vs `fluxora.ai.gateway.requests{ai.outcome="success",ai.is_mock="false"}` `> 0.25` (min 15 requests) | 15m evaluation, sustained 5m | **Warning** | Users receive deterministic template explanations instead of rich LLM narration (core deterministic graph remains intact). | Check `ai.fallback_reason` (`provider_unavailable`, `validation_failed`, etc.) and `fluxora.ai.gateway.attempts` for retry/validation errors. | Fallback executions drop below threshold for 15m. | Separate from gateway secondary-model fallback (`ai.used_fallback="true"`). |
| **AiGatewayLatencyHigh** | `fluxora.ai.gateway.latency` | `p95(fluxora.ai.gateway.latency{ai.provider!="mock"}) > 30000` ms (`30s`) with `>= 20` samples in 15m | 15m evaluation, sustained 10m | **Warning** | Slow AI explanation/chat completion and worker slot occupancy. | Compare `fluxora.ai.gateway.latency` vs `fluxora.ai.attempt.latency` to separate provider slowness from retry backoff. | `p95 < 20000` ms for 15m. | Histogram lacks `ai.outcome`; aborted or failed calls also record latency. |
| **DbRoutingErrorsHigh** | `fluxora.db.routing.errors` | `sum(increase(fluxora.db.routing.errors{error_type!~"^(aborted|AbortError)$",reason!~"^(aborted|AbortError)$"}[5m])) >= 5` | 5m evaluation, sustained 5m | **Critical** | Graph Explorer queries (`POST /api/v1/graph/query`) or worker AI chat tool reads fail, or idle pool client errors occur. | Inspect `target`, `error_type`, `reason` (for idle pool errors), `operation`, and `emitDbRoutingLog` logs. | Qualifying `fluxora.db.routing.errors` count falls below `5` in the rolling 5m window. | **Provisional count-based operational threshold, not an error-rate SLO:** `fluxora.db.queries` only counts completed `withRoutedTenantRead` queries (not failed attempts), so it cannot serve as a total-attempt denominator. Expected cancellations are excluded via `aborted` and `AbortError` (`routing.ts` emits `error_type`; `pool.ts` emits `reason` without `error_type`). PostgreSQL `57014` (`query_canceled`) is intentionally **included** because current instrumentation cannot distinguish caller cancellation from `statement_timeout` or `lock_timeout`. |
| **DbPoolAcquireLatencyHigh** | `fluxora.db.pool.acquire.latency` | `p95(fluxora.db.pool.acquire.latency) > 250` ms with `>= 50` samples in 5m | 5m evaluation, sustained 5m | **Warning** (escalate to **Critical** if `> 1000` ms) | Connection pool exhaustion (`max: 10` primary, `READ_REPLICA_MAX_POOL_SIZE` replica) stalls API and worker transactions. | Check active Postgres connections (`pg_stat_activity`), long-running `persistGraphBuild` / traversal queries, and `mode` (`read_write` vs `read_only`). | `p95 < 100` ms for 10m. | Recorded in `withTenant` / `withTenantReadOnly`; direct `pool.query()` calls bypass it. |
| **DbQueryLatencyHigh** | `fluxora.db.query.latency` | `p95(fluxora.db.query.latency) > 2000` ms with `>= 30` samples in 10m | 10m evaluation, sustained 5m | **Warning** | Slow Architecture Explorer traversals and chat tool queries. | Group by `target` and `operation` to isolate replica vs primary slowness or large-graph traversal regressions. | `p95 < 1000` ms for 15m. | Covers `withRoutedTenantRead` only; does not include `persistGraphBuild` write latency. |
| **DbReplicaFallbackRateHigh** | `fluxora.db.replica.fallbacks` | `sum(rate(fluxora.db.replica.fallbacks[10m])) / sum(rate(fluxora.db.queries{consistency="eventual"}[10m])) > 0.10` AND fallbacks `>= 10` in 10m | 10m evaluation, sustained 5m | **Warning** | Read-replica instability shifts eventual-consistency read load onto the primary database. | Inspect `reason` (`40001`, `ECONNREFUSED`, `57P01`, `connect_timeout`), replica health, and primary CPU/connections. | Fallback ratio `< 0.02` for 15m. | Does not mean requests failed if primary fallback succeeded; monitor primary load concurrently. |
| **RateLimitRejectionsSpike** | `fluxora.rate_limit.decisions` | `sum(increase(fluxora.rate_limit.decisions{rate_limit.outcome="rejected"}[15m])) >= 200` on a single `rate_limit.policy` | 15m evaluation | **Informational** | One or more tenants are hitting configured `429` quotas (expected enforcement). | Review `rate_limit.policy` and sanitized API access logs to distinguish abusive client loops from legitimate tenant growth. | Rejection rate normalizes. | Never page as an outage; `organizationId` is intentionally absent from metric labels. |
| **ApiHttp5xxRateHigh** | `fluxora.http.server.requests` | `sum(rate(fluxora.http.server.requests{http.response.status_class="5xx"}[5m])) / sum(rate(fluxora.http.server.requests[5m])) > 0.05` AND `>= 20` requests in 5m | 5m evaluation, sustained 5m | **Critical** | API routes are returning elevated HTTP 5xx errors. | Inspect `http.route_group`, API logs, and `/readyz` dependency status. | 5xx ratio `< 0.01` for 10m. | Provisional threshold; excludes route-level traffic under 20 req/5m. |
| **JobQueueBacklogHigh** | `fluxora.jobs.queue.depth` | `sum by (job.type) (fluxora.jobs.queue.depth{job.status="pending"}) >= 100` | 10m sustained | **Warning** | Pending job backlog is accumulating faster than workers drain it. | Check worker health (`/readyz`), pool scaling, and `fluxora.worker.jobs`. | Pending depth `< 50` for 10m. | Provisional threshold; depends on tenant ingestion burst size. |
| **JobQueueOldestPendingAgeHigh** | `fluxora.jobs.queue.oldest_pending_age` | `max by (job.type) (fluxora.jobs.queue.oldest_pending_age) > 600` | 5m sustained | **Warning** | Oldest pending job has waited > 10 minutes (starvation or worker outage). | Inspect worker pool liveness and DB lock contention. | Oldest pending age `< 120s`. | Provisional threshold; `0` when no pending jobs exist. |
| **WorkerJobFailureRateHigh** | `fluxora.worker.jobs` | `rate(fluxora.worker.jobs{job.outcome=~"failed|completion_error"}[10m]) / rate(fluxora.worker.jobs[10m]) > 0.10` AND `>= 10` jobs in 10m | 10m evaluation, sustained 5m | **Critical** | Background ingestion, impact, or AI jobs are failing permanently. | Inspect worker logs, `job.type`, `worker.pool`, and downstream dependencies. | Failure rate `< 0.02` for 15m. | Provisional threshold with 10-job minimum sample guard. |
| **WorkerLeaseLossDetected** | `fluxora.worker.lease_lost` | `sum by (job.type, worker.pool) (increase(fluxora.worker.lease_lost[10m])) >= 3` | 10m evaluation, sustained 2m | **Warning** | Workers are losing job leases mid-execution (DB/GC stalls or heartbeat failure). | Inspect worker CPU/memory, DB latency, and `lease_expires_at` contention. | Zero lease-loss events for 15m. | Provisional threshold; `JobLeaseLostError` aborts execution safely. |
| **DbReplicaDown / DbReplicaLagHigh** | `fluxora.db.replica.up`, `fluxora.db.replica.lag_ms` | `min(fluxora.db.replica.up{configured="true"}) == 0` (3m) OR `max(fluxora.db.replica.lag_ms) > 5000` (5m) | 3m–5m sustained | **Warning** | Configured read replica is unreachable or lagging > 5s. | Inspect RDS replica status and `fluxora.db.replica.fallbacks`. | `up == 1` and `lag_ms < 1000`. | Only fires when `READ_REPLICA_DATABASE_URL` is configured. |
| **RedisOperationErrorsHigh** | `fluxora.redis.errors` | `sum(increase(fluxora.redis.errors[5m])) >= 5` | 5m evaluation, sustained 2m | **Critical** | Redis adapter operations are failing (impacts rate limiting and caching). | Inspect `redis.operation`, `error_type`, and Redis connectivity/TLS. | Error count `0` for 10m. | Provisional threshold; complements `RateLimiterRedisFailure`. |
| **S3OperationErrorsHigh** | `fluxora.s3.errors` | `sum(increase(fluxora.s3.errors[5m])) >= 5` | 5m evaluation, sustained 2m | **Warning** | S3 snapshot/object storage operations are failing. | Inspect `s3.operation`, `error_type`, IAM/KMS permissions, and S3 endpoint health. | Error count `0` for 10m. | Provisional threshold; `NotFound` (`404`) is classified as `not_found`, not `error`. |

---

## 6. Incident Response Runbooks (Critical Alerts)

> **Ownership:** Assign **Primary On-Call** and **Incident Commander / Escalation** roles in your external paging system before production launch. No individual names, phone numbers, or Slack channels are hardcoded here.

### 6.1 Runbook: Rate-Limiter Redis Failure (`RateLimiterRedisFailure`)
1. **Confirm:** Verify `fluxora.rate_limit.decisions{rate_limit.outcome="error"}` is incrementing alongside HTTP `503` (`rate_limiter_unavailable`) or OTLP gRPC `14` responses.
2. **Inspect:** Check API process logs for Redis connection errors (`apps/api/src/rate-limit/redis.ts`), verify `REDIS_URL` configuration, and check managed Redis health/memory/eviction metrics.
3. **Blast Radius:** Every rate-limited route (`chat_query`, `repository_connect`, `impact_analysis`, `simulation_run`, `telemetry_ingest`, `graph_query`, `cost_read`) fails closed across all tenants. Unauthenticated/non-rate-limited health checks remain unaffected.
4. **Immediate Mitigation:** Restore Redis connectivity, restart unhealthy Redis nodes, or scale Redis memory if `OOM` / max-clients is reached. **Do not** bypass fail-closed rate limiting in production.
5. **Escalate:** Escalate to Infrastructure / Platform owner if Redis remains unreachable for > 10 minutes.
6. **Recovery:** Confirm `rate_limit.outcome="error"` drops to `0` for 10 minutes and test a rate-limited endpoint returns `200`/`429` with `X-RateLimit-*` headers.
7. **Post-Incident Evidence:** Capture `fluxora.rate_limit.decisions` time series by policy, Redis error logs, and timeline of `503` duration.

### 6.2 Runbook: AI Provider Degradation (`AiGatewayErrorRateHigh`)
1. **Confirm:** Check `fluxora.ai.gateway.requests{ai.outcome="error",ai.is_mock="false"}` and confirm `ai.outcome="aborted"` is excluded.
2. **Inspect:** Break down `ai.error_category` and inspect `emitAiGatewayLog` events + `fluxora.ai.gateway.request` / `fluxora.ai.provider.attempt` traces in `@fluxora/workers`.
3. **Blast Radius:** Determine whether failures affect all `ai.task_type` values or a specific `ai.model` / `ai.provider`. Confirm deterministic core (ingestion, static analysis, blast-radius calculation, simulation) remains unaffected.
4. **Immediate Mitigation:**
   - `AUTHENTICATION_ERROR` (401/403): Rotate/re-inject provider API key in secrets manager and restart workers.
   - `RATE_LIMIT_ERROR` (429): Reduce worker concurrency or verify provider quota/tier.
   - `PROVIDER_UNAVAILABLE` / `TIMEOUT_ERROR`: Verify secondary model fallback (`ai.used_fallback="true"`) and deterministic fallback (`fluxora.ai.fallback.executions`) are absorbing impact cleanly.
5. **Escalate:** Escalate to AI/Platform owner if `AUTHENTICATION_ERROR` persists or deterministic fallback fails to persist `AIAnalysis` records.
6. **Recovery:** Error ratio `< 5%` over 15 minutes with normal `fluxora.ai.gateway.latency`.
7. **Post-Incident Evidence:** Capture `ai.error_category` counts, `ai.used_fallback` vs `fluxora.ai.fallback.executions` counts, and sample sanitized trace IDs.

### 6.3 Runbook: Database Routing & Pool Failures (`DbRoutingErrorsHigh` / `DbPoolAcquireLatencyHigh`)
1. **Confirm:** Check `fluxora.db.routing.errors` (excluding expected cancellations `aborted` and `AbortError` on `error_type`/`reason`; PostgreSQL `57014` remains included because it can reflect `statement_timeout` or `lock_timeout` in addition to caller cancellation) and `fluxora.db.pool.acquire.latency` p95 across `@fluxora/api` and `@fluxora/workers`.
2. **Inspect:** Inspect `target` (`primary` vs `replica`), `error_type` / `reason`, `operation`, and `emitDbRoutingLog` structured logs (sanitized—never log connection strings or SQL parameters). Check PostgreSQL `pg_stat_activity` for lock contention or connection exhaustion.
3. **Blast Radius:** Determine whether only `replica` eventual-consistency reads (`graph-query`, `chat.tools`) are affected or `primary` writes/worker jobs are also stalled.
4. **Immediate Mitigation:**
   - If replica-only failure (`target="replica"`): Verify `withRoutedTenantRead` fallback is succeeding on primary; if replica is flapping and hurting latency, unset `READ_REPLICA_DATABASE_URL` and roll-restart API/workers to route cleanly to primary (capacity permitting).
   - If primary pool saturation (`mode="read_write"`): Check long-running `persistGraphBuild` or stuck transactions; pause non-urgent ingestion/worker scaling if primary CPU/connections are saturated.
5. **Escalate:** Escalate to Database/Platform owner if primary PostgreSQL is unreachable or connection limits are exhausted for > 10 minutes.
6. **Recovery:** Qualifying `fluxora.db.routing.errors` count falls below `5` in the rolling 5m window and `fluxora.db.pool.acquire.latency` p95 `< 100ms` for 10 minutes.
7. **Post-Incident Evidence:** Capture `db.routing.errors` by `target`/`error_type`, `db.replica.fallbacks` by `reason`, `pool.acquire.latency` p95, and `pg_stat_activity` snapshot.

---

## 7. Observability Coverage Gaps & Prerequisites

The following critical operational conditions **cannot** be alerted on from existing Fluxora metrics and must not be fabricated:

| Missing Signal / Gap | Operational Impact | Minimum Prerequisite to Close Gap |
|---|---|---|
| **Alert Evaluation & Paging Pipeline (Live Deployment)** | Documented thresholds and local configs (`infra/observability/`) are not yet deployed to a live Collector/Prometheus/Alertmanager/Grafana stack. | Deploy OpenTelemetry Collector + Prometheus/Grafana/Alertmanager in Post-Step-96 AWS Phase and configure `OTEL_EXPORTER_OTLP_ENDPOINT`. |
| **Process CPU, Memory & Container Exhaustion** | OOM kills or CPU throttling during large AST parses (`Step 72`) are invisible in application metrics. | Collect host/container cgroup metrics (CPU, RSS, `memory.peak`, OOM events) via the container platform or OTel hostmetrics receiver. |
| **Telemetry Exporter Self-Monitoring & Dead-Man's Switch** | If the OTLP Collector goes down or `OTEL_EXPORTER_OTLP_ENDPOINT` is misconfigured, alerts silently stop firing. | Enable collector internal health metrics (`otelcol_exporter_send_failed_*`) and configure an external "no data / heartbeat" alert per service (`@fluxora/api`, `@fluxora/workers`). |
