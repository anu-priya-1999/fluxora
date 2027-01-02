# Step 85 — Liveness/Readiness/Dependency Health Checks & Graceful HTTP/WebSocket Drain

## Overview

Global Step 85 separates process liveness (`/livez`) from dependency readiness (`/readyz`), adds non-fatal PostgreSQL read-replica WAL replay lag inspection (`pg_last_xact_replay_timestamp()`), hardens API WebSocket/HTTP graceful drain on `SIGINT`/`SIGTERM` (closing active WebSockets with `1001` and draining HTTP within 15s), and adds worker `/livez` and `/readyz` health probing (`$0.00` AWS spend; Staging ALB target-group health checks and ECS `stopTimeout` validation remain deferred to Post-Step-96).

## Implemented Components

- **Read-Replica Lag Health Check (`packages/db/src/pool.ts`, `pool.test.ts`):**
  - Extended `ReadReplicaHealthStatus` with optional `inRecovery?: boolean` and `lagMs?: number | null`.
  - Updated `checkReadReplicaHealth(replicaPool?)` to query `pg_is_in_recovery()` and `pg_last_xact_replay_timestamp()`, computing non-negative rounded `lagMs` when the standby is in recovery and `null` otherwise.
  - Preserved non-fatal behavior and sanitized error reporting (`error.name` only; never connection strings, credentials, or stack traces).
- **API Liveness & Readiness Probes (`apps/api/src/http/server.ts`, `apps/api/src/rate-limit/limiter.ts`):**
  - Added `GET /livez`: returns `200 { status: "ok", service: "fluxora-api" }` without querying external dependencies, staying `200` even during graceful drain so orchestrators do not `SIGKILL` an actively draining process.
  - Added `GET /readyz`: checks drain state (returns `503 { status: "draining" }` immediately once shutdown begins), primary PostgreSQL (`SELECT 1`), Redis (`OrganizationRateLimiter.ping()`), S3 (`S3ObjectStorage.exists("__fluxora_readyz_probe__")` when configured, or `"not_configured"` when unconfigured), and non-fatal read-replica lag (`checkReadReplicaHealth()`). Each dependency check is bounded by a 2000ms timeout (`DEFAULT_READINESS_CHECK_TIMEOUT_MS`).
  - Preserved `GET /healthz` for backward compatibility (now drain-aware).
  - Enforced strict output and log sanitization: `/readyz` only returns bounded status codes and `"timeout"` / `"unavailable"` reasons, never URLs, credentials, or stack traces.
- **Graceful WebSocket & HTTP Drain (`apps/api/src/ws/server.ts`, `apps/api/src/http/server.ts`, `apps/api/src/shutdown.ts`, `apps/api/src/server.ts`):**
  - Updated `FluxoraWsServer.close({ timeoutMs })` to stop `PostgresEventListener`, reject new `upgrade` requests with `503`, send WebSocket close code `1001` (`"Server shutting down"`) to open clients, and terminate remaining sockets if the bounded timeout (`5000ms` default) expires.
  - Added `drainApiServer(server, { drainTimeoutMs: 15_000 })` and `isApiServerDraining(server)` via a `WeakMap<http.Server, ApiServerLifecycle>`, keeping `createApiServer(...)` backward-compatible.
  - Extracted idempotent `createApiShutdownHandler` in `apps/api/src/shutdown.ts` and wired `SIGINT`/`SIGTERM` in `apps/api/src/server.ts` to drain HTTP/WS within 15s (calling `server.closeAllConnections?.()` on timeout) before closing `SecretsClient`, Redis, PostgreSQL pools, and OpenTelemetry.
- **Worker Health Probing (`apps/workers/src/health.ts`, `apps/workers/src/run.ts`, `apps/workers/src/shutdown.ts`, `apps/workers/src/health.test.ts`):**
  - Added `resolveWorkerHealthPort` and `startWorkerHealthServer` exposing `GET /livez` and `GET /readyz` (and `/healthz` alias) on `WORKER_HEALTH_PORT` when configured.
  - `/livez` stays `200` while the worker process is alive; `/readyz` checks `!shutdown.signal.aborted` and primary DB `SELECT 1` (bounded 2000ms timeout, sanitized failure reasons).
  - Wired `closeHealthServer` into `createWorkerShutdownHandler` for idempotent cleanup on `SIGINT`/`SIGTERM`.

## Trade-offs & Remaining Limitations

- **Opt-in `WORKER_HEALTH_PORT`:** `startWorkerHealthServer` starts only when `WORKER_HEALTH_PORT` is set, preventing port collisions when multiple worker pools run on the same host locally; container task definitions should set `WORKER_HEALTH_PORT` explicitly.
- **Pre-Step-96 Boundary:** Local integration tests verify `/livez`, `/readyz`, `503` fail-closed behavior, WebSocket `1001` close, and `< 15s` HTTP drain. Live AWS ALB target-group health checks, ECS `stopTimeout` rolling deployments, and physical RDS standby WAL lag remain deferred to Post-Step-96.
