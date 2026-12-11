# Global Step 76: Cost Dashboards & Per-Organization Rate Limiting

## 1. Scope
Implements Phase 11, Step 5 from `docs/architecture/17-implementation-roadmap.md`:
1. Per-organization operational cost visibility covering LLM spend, analysis compute, and snapshot storage.
2. Distributed, fail-closed per-organization API rate limiting using shared Redis infrastructure.

## 2. Cost Accounting Decisions
- **Reused sources:** `ai_analyses` (deduplicated by `(subject_type, subject_id)`), `analysis_runs` (`completed_at - started_at`), and `repository_snapshots.size_bytes`.
- **No invented rates or silent zeroing:** `DefaultModelPricingRegistry` remains the LLM pricing source; unpriced/mock AI calls record `costUnavailable: true` in `metadata` and surface as `null` (`unavailable` / `partial`). Infrastructure rates (`FLUXORA_COST_COMPUTE_USD_PER_SECOND` / `_HOUR`, `FLUXORA_COST_STORAGE_USD_PER_GIB_MONTH`) default to `null` (`unavailable`) until configured.
- **Security & isolation:** `GET /api/v1/costs` enforces Clerk auth, `ADMIN_ROLES` (`owner`/`admin`), server-derived `organizationId`, `BEGIN READ ONLY` (`withTenantReadOnly`), and PostgreSQL `FORCE ROW LEVEL SECURITY`.

## 3. Rate Limiting Decisions
- **Atomic Redis primitive:** `RedisClient.incrementWithWindow(key, windowSeconds)` uses an atomic Lua `INCR` + `EXPIRE` script in `RedisAdapter` (and synchronous atomic handling in `InMemoryRedisAdapter`) to eliminate the `INCR`/`EXPIRE` race.
- **Policies (60s default window):** `chat_query` (20), `repository_connect` (10), `impact_analysis` (20), `simulation_run` (30), `telemetry_ingest` (120), `graph_query` (120), `cost_read` (60).
- **Fail-closed production posture:** `NODE_ENV=production` requires `REDIS_URL`; runtime Redis errors return `503` (`rate_limiter_unavailable`, or gRPC `14` on OTLP); rate-limited requests return `429` with `Retry-After` and `X-RateLimit-*` headers (or OTLP `RESOURCE_EXHAUSTED` `code: 8`).
- **Observability:** `fluxora.rate_limit.decisions` emits bounded `rate_limit.policy` and `rate_limit.outcome` labels only (never `organizationId`).

## 4. Known Limitations
- **Compute accounting:** Compute duration uses `analysis_runs` wall-clock time (`completed_at - started_at`) rather than per-process CPU/memory cgroup accounting.
- **Storage accounting:** Storage cost reflects current stored `repository_snapshots.size_bytes` rather than historical byte-hour S3 billing logs.
- **Production Redis validation gap:** Multi-instance rate-limiter coordination was tested using a shared `InMemoryRedisAdapter` across two `createApiServer` instances. This validates shared-adapter behaviour, not real Redis networking or cluster semantics. Live Redis-backed multi-node behaviour—including cluster failover, network partitions, and recovery—has not been tested. Production high-availability behaviour remains unverified.
- **Phase 11 Step 4 blockers:** OS-level container sandboxing and KMS envelope encryption remain unresolved.
