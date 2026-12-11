# 15. Scaling Strategy: 1 Repo → 100 Repos → 10,000 Repos

## 15.1 At 1 repository (MVP / portfolio-demo scale)

- Single Postgres instance, no read replica needed.
- Worker pool of 1–3 instances per worker type, mostly idle.
- No caching layer strictly required, though Redis is present from day one for correctness (rate limiting, job locks) even if load doesn't demand it.
- Graph queries hit Postgres directly with no pre-aggregation; a single repo's graph (thousands of nodes) renders fine client-side without clustering.
- Cost is dominated by LLM API calls, not infrastructure (`16-cost-model.md`).

**Bottleneck at this scale: none, by design.** This tier exists to prove correctness, not to be stressed.

## 15.2 At ~100 repositories (early customers / small team usage)

- **Database:** still single Postgres instance is fine for OLTP load, but introduce a **read replica** for graph-query-heavy read traffic (Architecture Explorer views) to isolate read load from ingestion/analysis write load.
- **Workers:** autoscaling on queue depth becomes meaningful — analysis jobs are bursty (a customer connects 10 repos at once) and the worker pool should scale from ~3 to ~15 instances transiently rather than being sized for peak at all times.
- **Caching:** graph-query results for "hot" analysis runs (the latest run per repo, viewed repeatedly) get a Redis cache layer with invalidation on `graph.updated` — meaningfully cuts repeated-traversal DB load.
- **LLM cost control becomes real:** response caching (`16-cost-model.md`) for repeated identical questions/impact explanations becomes worth the engineering investment at this volume.
- **Introduce per-tenant rate limiting enforcement in practice** (was architected from day one, but this is the scale where a single noisy tenant could actually affect others).

**Bottleneck emerging: analysis worker throughput during connect-many-repos bursts**, addressed by worker autoscaling + a fair-scheduling policy in the job queue (round-robin across organizations rather than strict FIFO, so one org's 50-repo bulk-connect doesn't starve another org's single urgent PR analysis).

## 15.3 At ~10,000 repositories (production, many-tenant scale)

- **Database:** single Postgres, even with a read replica, becomes the real constraint — both on write throughput (constant ingestion/analysis/impact writes across many tenants) and on graph-table size (tens of millions of `GraphNode`/`GraphEdge`/`Evidence` rows).
  - **Sharding strategy:** shard by `organization_id` — this works cleanly because Fluxora's queries are almost always tenant-scoped already (Principle P9's multi-tenancy-from-day-one pays off directly here: there is no cross-tenant query pattern to break when sharding). A router layer directs queries to the correct shard based on `organization_id`.
  - **Alternative/complementary:** move the graph specifically to a dedicated graph engine at this point if the concrete triggers in `06-database-schema.md §6.1` have been hit (which, at 10k repos, they likely have — cross-tenant analytics, or per-tenant graphs large enough that traversal latency has become a measured problem).
- **Search:** Postgres full-text search is replaced by a dedicated search index (OpenSearch) for symbol/evidence search across this volume.
- **Object storage:** no architectural change needed — S3-compatible storage scales horizontally by design; only lifecycle/retention policy tuning to control cost (`16-cost-model.md`).
- **Workers:** worker fleets are large and genuinely need sophisticated autoscaling (predictive/scheduled scaling for known bulk-onboarding events, not just reactive queue-depth scaling) and possibly geographic/regional distribution if customers are latency-sensitive and globally distributed.
- **Job queue:** the Postgres-backed queue (`08-event-schema.md §8.1`, `05-component-responsibilities.md §5.16`) is replaced by a managed queue (SQS) or Kafka at this point — the trigger conditions from `08-event-schema.md §8.1` are met (event volume, need for external consumers/webhooks at scale).
- **Multi-region:** becomes a real consideration for latency and data-residency requirements (some enterprise customers will require EU data residency) — Postgres-per-region with tenant-to-region assignment at onboarding.

## 15.4 What does *not* change across all three scales

- The deterministic-core/AI-edge separation (Principle P1).
- The evidence model and its schema.
- The event catalog (only its transport changes, not its shape, per `08-event-schema.md §8.5`).
- The API contract (internal scaling changes are invisible to API consumers, by design — this is exactly what the BFF/API layer exists to insulate against).

This is the intended payoff of the architecture principles: scaling from 1 to 10,000 repos is a story about swapping *implementations* behind stable interfaces (storage engine, queue transport, search engine), not about redesigning the product's core model.

## 15.5 Measured Analysis Pipeline Capacity & Worker Sizing (Step 72)

Benchmarked sequentially in-process against `shadcn-ui/taxonomy` (157 files, 0.60 MiB), `nestjs/nest` (2,824 files, 10.01 MiB), and `typeorm/typeorm` (3,806 files, 12.46 MiB) on a constrained Windows host (Intel Core i3-4005U @ 1.70 GHz, 4 logical CPUs, 11.93 GiB RAM, Node.js v24.18.0) using `pnpm --filter @fluxora/workers bench:analysis` (and re-verified on `shadcn-ui/taxonomy` with 2 sequential in-process runs producing identical 490 nodes / 888 edges / 1,378 evidence records):

- **Sequential in-process throughput:** `66.1–81.7` files/sec (`0.234–0.312` MiB/sec) on subsequent in-process runs; first in-process Run 1 wall time reached `71.29s` on `nestjs/nest` and `67.98s` on `typeorm/typeorm`.
- **Sampled memory footprint:** Checkpoint-sampled peak RSS remained at `154.9 MiB` (`taxonomy`), `392.7 MiB` (`nest`, 10,457 nodes / 20,479 edges / 30,936 evidence rows), and `353.4 MiB` (`typeorm`, 13,774 nodes / 34,277 edges / 48,051 evidence rows).
- **Provisional worker sizing:** Keep `JobWorker` concurrency at **1 job per worker process** because Phase 3 AST parsing (`ts.createSourceFile` and `web-tree-sitter` WASM) is synchronous and CPU-bound on the Node.js event loop. Two-process concurrent benchmarking (`JobWorker` + PostgreSQL queue using the benchmark-specific `benchmark.analyze` handler and benchmark-only 300s lease) on `nestjs/nest` + `typeorm/typeorm` achieved `114.48 files/s` aggregate throughput (`158.5%` CPU utilization, `771.52 MiB` sum-of-per-worker peak RSS: `340.60 MiB` + `430.92 MiB`; per-worker RSS budget is cooperative, not an OS-enforced hard limit), validating multi-process horizontal scaling over intra-process concurrency. Provisionally target **1 worker process per vCPU** with **1.0–1.5 GiB memory limit per worker** (and external process/container memory/timeout enforcement, since in-process guards are cooperative). Repositories near the `10,000`-file / `100 MiB` ingestion cap and >2-worker contention remain unmeasured.
- **Database persistence & queue lease findings:** Benchmarking `persistGraphBuild` (`fluxora_app` RLS, `rolsuper = false`, `rolbypassrls = false`) wrote `2,756` rows (`taxonomy`) in `7.43s` (`371.2 rows/s`) and `61,872` rows (`nestjs/nest`) in `96.19s` (`643.3 rows/s`) due to row-by-row sequential `INSERT` statements inside `withTenant` (historical `projectionDurationMs` combined Phase 3, `AnalysisRun` creation, and projection; now split into separate stages with per-workload provenance). Furthermore, `JobWorker`'s hardcoded `60s` claim lease expired when `nestjs/nest` ran for `64.87s`. Production `JobWorker` now preserves the `60s` default lease while renewing active leases via an independent `worker_threads` heartbeat (`fluxora_renew_job_lease`, Migration `0033`, ADR-026) so synchronous CPU-bound work cannot starve renewal; batching `persistGraphBuild` writes remains a high-leverage optimization.
- **Limit policy:** `DEFAULT_INGEST_LIMITS` (`10,000` files, `100 MiB` extracted, `50 MiB` archive, `60s` ingestion timeout) and traversal depth caps (`DEFAULT_MAX_TRAVERSAL_DEPTH = 5`, `HARD_MAX_TRAVERSAL_DEPTH = 20`, verified on 25-node chains and cycles under `fluxora_app` RLS) remain unchanged.

## 15.6 PostgreSQL Read-Replica Routing Policy (Step 74)

- **Explicit consistency routing (`packages/db/src/routing.ts`):** Graph reads are never routed to a replica implicitly by SQL inspection. Callers declare `consistency: "eventual"` (eligible for replica routing inside `BEGIN READ ONLY`) or `consistency: "primary"` (default, always primary).
- **Approved replica-eligible production paths:**
  - `POST /api/v1/graph/query` (`apps/api/src/http/graph-query.ts` -> `traverseGraph`) for Architecture Explorer traversals against completed `analysisRunId` snapshots.
  - `chat.query` worker read-only tools (`apps/workers/src/ai/chat/tools.ts` -> `getGraphNodeById`, `getGraphNodeByCanonicalId`, `traverseGraph`, `getEvidenceById`).
- **Primary-retained paths:** All mutations, Step 73 incremental baseline/staleness checks and `FOR NO KEY UPDATE` finalization (`apps/workers/src/analyze/analyze.ts`, `apps/workers/src/incremental/runner.ts`), `getAnalysisRunById` validation in `chat-query.ts` / `orchestrator.ts`, `impact-analysis-engine.ts` traversals, and `*Tx` transaction-bound reads.
- **Least-privilege role & RLS:** Replica queries execute under pre-provisioned `fluxora_read_replica` (`NOSUPERUSER`, `NOBYPASSRLS`, `NOREPLICATION`, `SELECT`-only on graph/lineage tables via Migration `0037_read_replica_role.sql`) with `FORCE ROW LEVEL SECURITY` and `set_config('app.current_org_id', ..., true)` preserved. Migration `0037` fails explicitly if `fluxora_read_replica` is missing, has elevated attributes, or if the migrator lacks authority to grant `EXECUTE` on the tenant-guard functions.
- **Pool error handling, write guards & health checks:** Both primary and replica pools attach safe `error` event listeners (`@fluxora/observability/signals`, bounded metadata only), `assertPrimaryPool` (`WeakSet<pg.Pool>`) blocks writes—including `EvidenceWriter.writeEvidence` and `EvidenceWriter.writeEvidenceBatch`—on any replica-designated pool, and `checkReadReplicaHealth()` probes `SELECT 1` connectivity (it does not measure WAL replication lag or standby promotion state).
- **Replica lag & bounded fallback:** Eventual-consistency queries accept bounded replication lag on immutable `analysisRunId` graph data. Transient connection failures (`08xxx`, `57P01`–`57P03`, `53300`, `ECONNREFUSED`/`ETIMEDOUT`) and replica-originated physical hot-standby recovery conflicts (`40001` in `BEGIN READ ONLY` `READ COMMITTED`) fall back at most once to the primary pool in a fresh `withTenant` transaction with OpenTelemetry metrics (`fluxora.db.replica.fallbacks`), while non-transient SQL/RLS/validation errors, primary-originated `40001`, and caller cancellations (`AbortSignal`, `57014`) fail immediately without retry. (Local tests simulated `40001` in `packages/db/src/routing.test.ts`; actual physical standby recovery-conflict cancellation, WAL lag, promotion, and failover were not exercised.)

## 15.7 Per-Organization API Rate Limiting (Step 76)

- **Atomic Redis fixed-window enforcement (`packages/infrastructure/src/redis/`, `apps/api/src/rate-limit/`):** `RedisClient.incrementWithWindow(key, windowSeconds)` executes an atomic Lua `INCR` + `EXPIRE` script in `RedisAdapter` (and an atomic synchronous equivalent in `InMemoryRedisAdapter`) keyed by `rateLimitKey(organizationId, policy)`.
- **Tenant derivation & execution order:** `organizationId` is derived exclusively from authenticated Clerk JWT + GitHub identity + `provisionGithubUser` / `getUserById`. Rate limits are enforced after authentication, tenant resolution, and RBAC checks, and before expensive DB traversals, ingestion writes, GitHub API calls, or job enqueueing.
- **Default route policies (60s window, configurable via `FLUXORA_RATE_LIMIT_<POLICY>_MAX` / `_WINDOW_SECONDS`):** `chat_query` (`20`), `repository_connect` (`10`), `impact_analysis` (`20`), `simulation_run` (`30`), `telemetry_ingest` (`120`), `graph_query` (`120`), `cost_read` (`60`).
- **Fail-closed production behavior:** `createApiRedisClient()` requires `REDIS_URL` when `NODE_ENV === "production"` (refusing process-local fallback). Runtime Redis failures fail closed with HTTP `503` (`rate_limiter_unavailable`, or gRPC `14` on OTLP telemetry ingestion). Rate-limited requests return HTTP `429` with `Retry-After` and `X-RateLimit-*` headers (or OTLP `RESOURCE_EXHAUSTED` `code: 8` on telemetry ingestion).
- **Observability:** `fluxora.rate_limit.decisions` records only bounded labels (`rate_limit.policy`, `rate_limit.outcome`), never `organizationId`.
- **Production validation status:** Multi-instance rate-limiter coordination was tested using a shared `InMemoryRedisAdapter` across two `createApiServer` instances. This validates shared-adapter behaviour, not real Redis networking or cluster semantics. Live Redis-backed multi-node behaviour—including cluster failover, network partitions, and recovery—has not been tested. Production high-availability behaviour remains unverified.
