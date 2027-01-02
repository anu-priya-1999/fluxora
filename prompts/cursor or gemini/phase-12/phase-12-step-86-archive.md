# Phase 12 — Step 86 Archive

- **Step:** Global Step 86 — Operational Telemetry, OTel Collector Config & Alert Rules (Pre-AWS)
- **Base Commit:** `6b93cd1` — Step 85
- **Expected Commit Message:** `feat(observability): add operational telemetry and alerting`
- **Date:** 2027-01-02
- **AWS Spend:** `$0.00` (Pre-Step-96; no live AWS, managed observability, or paging provisioning)
- **Prompt Provenance:**
  - **Implementation Prompt:** **Reconstructed Implementation Prompt** (exact verbatim historical implementation prompt from the prior session is not present in this conversation; reconstructed from `docs/architecture/17-implementation-roadmap.md`, `docs/DESIGN.md`, and the Step 86 working tree diff).
  - **Final Audit Prompt:** Preserved checklist and reusable adversarial verification prompts from the Step 86 final audit task.

---

## Part 1: Reconstructed Implementation Prompt

### Objective

Close pre-AWS operational telemetry gaps identified in `docs/operations/on-call-alerting.md` by adding strictly low-cardinality OpenTelemetry instruments for HTTP, read replicas, PostgreSQL job queues, workers, Redis, and S3 — plus local/reference OTel Collector configuration, Grafana dashboard JSON, and provisional alert rules.

### Scope

1. **Observability instruments (`packages/observability/src/signals.ts`):**
   - HTTP: `fluxora.http.server.requests` (Counter), `fluxora.http.server.duration` (Histogram) with `http.route_group`, `http.request.method`, `http.response.status_class`.
   - Read replica: `fluxora.db.replica.up` (Gauge), `fluxora.db.replica.lag_ms` (Gauge), `fluxora.db.replica.health_check.latency` (Histogram).
   - Queue: `fluxora.jobs.queue.depth` (Gauge), `fluxora.jobs.queue.oldest_pending_age` (Gauge), `fluxora.jobs.queue.monitor.errors` (Counter) with `job.type` and `job.status`.
   - Workers: `fluxora.worker.jobs` (Counter), `fluxora.worker.job.duration` (Histogram), `fluxora.worker.lease_lost` (Counter) with `job.type`, `worker.pool`, `job.outcome`.
   - Redis: `fluxora.redis.operations`, `fluxora.redis.operation.latency`, `fluxora.redis.errors` with bounded `redis.operation`, `outcome`, `error_type`.
   - S3: `fluxora.s3.operations`, `fluxora.s3.operation.latency`, `fluxora.s3.errors` with bounded `s3.operation`, `outcome`, `error_type`.
   - Strict cardinality rule: never emit `organizationId`, `userId`, dynamic URL paths, object keys, or raw secrets as metric attributes.
2. **Migration 0050 & RLS (`packages/db/migrations/0050_job_queue_metrics_function.sql`):**
   - Create `public.fluxora_get_job_queue_metrics()` returning aggregate-only `(job_type, status, job_count, oldest_pending_age_seconds)`.
   - `SECURITY DEFINER`, owned by `fluxora_queue`, fixed `SET search_path = pg_catalog, public, pg_temp`, `REVOKE ALL ... FROM PUBLIC`, conditional `GRANT EXECUTE ... TO fluxora_app`.
   - Preserve `FORCE ROW LEVEL SECURITY` on `public.jobs`.
3. **Periodic monitors & lifecycle (`packages/db/src/pool.ts`, `packages/db/src/queue-monitor.ts`, `apps/api/src/server.ts`, `apps/workers/src/run.ts`):**
   - Add `startReadReplicaHealthMonitor` and `startJobQueueMonitor` with singleton handles, in-flight overlap prevention, 2,000 ms bounded probe timeouts, `Promise.race` timer cleanup, `unref()`, and idempotent stop wired into `closePool()` and API/worker shutdown.
4. **Instrumentation wiring (`apps/api/src/http/server.ts`, `apps/workers/src/worker.ts`, `packages/infrastructure/src/object-storage/s3.ts`, `packages/infrastructure/src/redis/node-redis.ts`):**
   - Classify HTTP paths into 14 bounded route groups and record on `res.once("finish", ...)`.
   - Record worker execution outcomes (`completed`, `retried`, `failed`, `lease_lost`, `heartbeat_unavailable`, `completion_error`) and lease-loss events.
   - Measure Redis and S3 adapter operations/latency/errors while preserving Step 84 TLS and SSE-KMS enforcement.
5. **Collector, Grafana dashboard & alert rules (`infra/observability/`):**
   - `otel-collector-config.yaml` (OTLP `:4317`/`:4318`, `memory_limiter`, `attributes/drop_high_cardinality`, `batch`, Prometheus exporter `:8889` with `add_metric_suffixes: false`).
   - `grafana-dashboard.json` (12 operational panels).
   - `alert-rules.yaml` (provisional rules with minimum-sample guards, excluding aborted/mock calls and separating informational 429 spikes from critical 503 Redis failures).
   - Update `docs/operations/on-call-alerting.md`, `docs/DESIGN.md`, `docs/architecture/17-implementation-roadmap.md`, and Step 86 learning materials.

### Key Files & Tests

- `packages/observability/src/signals.ts`, `signals.test.ts`, `observability-configs.test.ts`
- `packages/db/migrations/0050_job_queue_metrics_function.sql`
- `packages/db/src/pool.ts`, `queue-monitor.ts`, `queue-monitor.test.ts`, `index.ts`
- `packages/infrastructure/package.json`, `src/object-storage/s3.ts`, `src/redis/node-redis.ts`, `src/telemetry.test.ts`
- `apps/api/src/http/server.ts`, `src/http/server-telemetry.test.ts`, `src/server.ts`
- `apps/workers/src/worker.ts`, `src/worker-telemetry.test.ts`, `src/run.ts`
- `infra/observability/{otel-collector-config.yaml,grafana-dashboard.json,alert-rules.yaml,README.md}`

### Deferred Live Integration

- Live OTel Collector deployment, Prometheus/Alertmanager scraping, Grafana Cloud dashboards, PagerDuty/Opsgenie paging, dead-man's switch (`absent()` heartbeat), container cgroup metrics, and production threshold calibration remain deferred until after Global Step 96.

---

## Part 2: Final Audit Checklist & Reusable Adversarial Verification Prompts

### Final Audit Checklist

- [ ] Base branch is `main`, HEAD is `6b93cd1`, working tree contains only Step 86 files + Step 84–86 archives.
- [ ] Migration 0050 preserves `FORCE ROW LEVEL SECURITY` on `public.jobs` and exposes only aggregate counts/ages.
- [ ] Periodic monitors are singletons with overlap guards, 2,000 ms bounded probes, `unref()`, and idempotent shutdown.
- [ ] All metric instruments use bounded, low-cardinality attributes with no tenant/user IDs or secrets.
- [ ] Collector config, Grafana dashboard, and alert rules are semantically consistent under `add_metric_suffixes: false`.
- [ ] Steps 83–85 security and operational guarantees remain intact.
- [ ] Focused and package tests, `pnpm typecheck`, `pnpm lint`, `pnpm lint:evidence`, and `git diff --check` executed and results accurately reported.
- [ ] Committed locally with `feat(observability): add operational telemetry and alerting`; no push performed.

### Reusable Adversarial Verification Prompts

1. **SECURITY DEFINER & PostgreSQL privilege audit:**
   > Inspect `packages/db/migrations/0050_job_queue_metrics_function.sql` alongside `0020_job_queue_least_privilege_rls.sql` and `0047_fluxora_app_least_privilege_grants.sql`. Verify `SECURITY DEFINER` necessity under `FORCE ROW LEVEL SECURITY`, owner role (`fluxora_queue`) attributes (`NOLOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`), fixed `search_path`, fully qualified object references, `REVOKE ALL ... FROM PUBLIC`, least-privilege `GRANT EXECUTE`, and aggregate-only return columns with zero cross-tenant payload or ID leakage. Test against live PostgreSQL roles when available.

2. **Metric cardinality & semantic correctness audit:**
   > Audit every metric instrument in `packages/observability/src/signals.ts` and every call site across `apps/api`, `apps/workers`, `packages/db`, and `packages/infrastructure`. Verify instrument type, unit, success/error classification (e.g. `not_found` vs `error`), latency boundaries, no accidental double counting, and strictly bounded attributes (`http.route_group`, `http.request.method`, `http.response.status_class`, `job.type`, `worker.pool`, `redis.operation`, `s3.operation`, `error_type`). Confirm zero `organizationId`, `userId`, dynamic paths, keys, or secrets.

3. **Prometheus / Grafana / alert expression consistency audit:**
   > Cross-check `infra/observability/otel-collector-config.yaml`, `grafana-dashboard.json`, and `alert-rules.yaml`. Verify `add_metric_suffixes: false` matches every exported metric name, histogram `_bucket`/`_count` usage, minimum-sample guards, exclusion of aborted/mock/429-rejection traffic from outage alerts, collector version compatibility, and honest documentation of missing-telemetry / dead-man's switch gaps. Run `otelcol validate` and `promtool check rules` whenever installed.

4. **Periodic monitor concurrency & shutdown audit:**
   > Audit `startReadReplicaHealthMonitor`, `startJobQueueMonitor`, `closePool()`, `apps/api/src/server.ts`, and `apps/workers/src/run.ts`. Verify singleton handles, `inFlight` overlap guards, bounded `2000ms` `Promise.race` timeouts with `clearTimeout` in `finally`, `unref()` on all timers, idempotent `stop()`, caught error recovery without unhandled rejections, and zero surviving timers after shutdown.

5. **Preservation of Steps 83–85 audit:**
   > Confirm Step 86 changes do not weaken Step 83 envelope encryption / KeyProvider authorization / `analysis` pool isolation, Step 84 PostgreSQL/Redis/S3 TLS and SSE-KMS enforcement, Step 85 `/livez` vs `/readyz` separation, WebSocket close code `1001`, bounded graceful drain, worker health server, `FORCE ROW LEVEL SECURITY`, `EvidenceWriter` enforcement, or `$0.00` AWS spend.
