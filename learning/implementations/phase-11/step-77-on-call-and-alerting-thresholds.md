# Global Step 77: On-Call & Alerting Thresholds

## 1. Scope
Implements Phase 11, Step 6 from `docs/architecture/17-implementation-roadmap.md`:
1. Audited all OpenTelemetry instruments in `packages/observability/src/signals.ts` against their actual runtime call sites.
2. Resolved the worker telemetry bootstrap gap so `@fluxora/workers` initializes and shuts down the shared `@fluxora/observability` SDK consistently with `@fluxora/api`.
3. Formalized `docs/operations/on-call-alerting.md` with an evidence-based metric inventory, severity model, provisional alert thresholds, critical runbooks, and explicit observability/alert-delivery coverage gaps.

## 2. Key Decisions
- **Reuse `@fluxora/observability` without a second SDK:** `apps/workers/src/telemetry.ts` loads `loadRootEnv()` and delegates to `loadObservabilityConfig("@fluxora/workers")`, `createOpenTelemetrySdk`, and `shutdownOpenTelemetrySdk`.
- **Graceful worker shutdown ordering:** `apps/workers/src/shutdown.ts` (`createWorkerShutdownHandler`) aborts `JobWorker`, waits for `worker.run` to settle, drains PostgreSQL pools via `closePool()`, and flushes OpenTelemetry via `shutdownTelemetry()`, preventing duplicate signal execution and premature termination.
- **No fabricated baselines or live-paging claims:** Every threshold in `docs/operations/on-call-alerting.md` is explicitly marked provisional with minimum-sample guards, and `docs/architecture/13-deployment-architecture.md` documents that an OTel Collector, alert backend, and paging integration are external prerequisites not provisioned in `docker-compose.yml`.

## 3. Known Gaps
- `fluxora.db.replica.health_checks` is only called in integration tests, not periodically in runtime processes.
- No job-queue depth/age gauge, worker job failure/lease-loss counter, container CPU/RSS metrics, or OTel exporter dead-man's switch exist yet.
- Phase 11 Step 4 security blockers (OS-level container sandboxing and KMS envelope encryption) remain open.
