# Phase 12 — Step 85 Archive

- **Step:** Global Step 85 — Liveness/Readiness/Dependency Health Checks & Graceful HTTP/WebSocket Drain
- **Commit:** `6b93cd1` — `feat(ops): add liveness readiness and graceful drain`
- **Date:** 2027-01-02
- **AWS Spend:** `$0.00` (Pre-Step-96; no live AWS ALB, ECS, or RDS provisioning)
- **Prompt Provenance:** **Reconstructed Implementation Prompt** (exact verbatim historical implementation prompt could not be recovered from this session; reconstructed from `docs/architecture/17-implementation-roadmap.md`, `docs/DESIGN.md`, and commit `6b93cd1`).

---

## Reconstructed Implementation Prompt

### Objective

Separate container liveness from dependency readiness across `@fluxora/api` and `@fluxora/workers`, implement bounded graceful HTTP/WebSocket drain with WebSocket close code `1001`, and guarantee idempotent shutdown with sanitized health responses.

### Required Scope

1. **API `/livez` vs `/readyz` separation (`apps/api/src/http/server.ts`, `apps/api/src/server.ts`):**
   - `/livez`: lightweight process liveness check independent of external dependencies.
   - `/readyz`: dependency readiness checking primary PostgreSQL, Redis, and S3 with bounded timeouts.
   - Return non-fatal status for optional read-replica unavailability (replica issues must not take the API out of rotation when primary is healthy).
   - Flip readiness to draining/unhealthy immediately once graceful shutdown begins.
   - Sanitize all error details in health responses: no secrets, connection strings, or stack traces.
2. **Bounded HTTP/WebSocket graceful drain (`apps/api/src/http/server.ts`, `apps/api/src/ws/server.ts`, `apps/api/src/shutdown.ts`):**
   - Stop accepting new connections and close active WebSocket clients with close code `1001` ("Going Away").
   - Enforce bounded drain timeout (`DEFAULT_API_DRAIN_TIMEOUT_MS`) with timer cleanup and `unref()` so shutdown cannot hang indefinitely.
   - Idempotent shutdown handler closing server, secrets client, Redis client, DB pool, and telemetry in order.
3. **Worker health server & shutdown (`apps/workers/src/health.ts`, `apps/workers/src/run.ts`, `apps/workers/src/shutdown.ts`):**
   - Expose lightweight worker `/livez` and `/readyz` HTTP health server on a configurable port.
   - Ensure idempotent shutdown stopping job claiming, draining active work, closing health server, closing DB pool, and closing secrets client.
4. **DB pool health helper (`packages/db/src/pool.ts`, `packages/db/src/pool.test.ts`):**
   - Maintain clean singleton lifecycle and idempotent `closePool()`.
   - Preserve all Step 84 TLS guarantees.

### Key Implementation References

- `apps/api/src/http/server.ts`
- `apps/api/src/http/health-drain.test.ts`
- `apps/api/src/server.ts`
- `apps/api/src/ws/server.ts`
- `apps/api/src/shutdown.ts`
- `apps/api/src/rate-limit/limiter.ts`
- `apps/workers/src/health.ts`
- `apps/workers/src/health.test.ts`
- `apps/workers/src/run.ts`
- `apps/workers/src/shutdown.ts`
- `packages/db/src/pool.ts`
- `packages/db/src/pool.test.ts`

### Acceptance Criteria

- `/livez` returns HTTP 200 even when downstream dependencies are unavailable.
- `/readyz` returns HTTP 503 when primary DB, Redis, or S3 fails or times out, and during drain.
- Read-replica unavailability is surfaced as non-fatal in `/readyz` without failing API readiness.
- WebSocket connections receive close code `1001` during graceful drain.
- Repeated shutdown invocations are idempotent and clean up all timers.
- No secrets, DSNs, or stack traces leak from `/livez` or `/readyz`.
- All targeted and full package suites verified (per Step 85 commit record: `@fluxora/db` 44 files / 575 tests, `@fluxora/api` 23 files / 274 tests, `@fluxora/workers` 64 files / 730 tests), plus `pnpm typecheck`, `pnpm lint`, `pnpm lint:evidence`, and `git diff --check`.

### Verification Commands

```powershell
pnpm --filter @fluxora/api exec vitest run src/http/health-drain.test.ts
pnpm --filter @fluxora/workers exec vitest run src/health.test.ts
pnpm --filter @fluxora/db exec vitest run src/pool.test.ts
pnpm --filter @fluxora/api test
pnpm --filter @fluxora/workers test
pnpm --filter @fluxora/db test
pnpm typecheck
pnpm lint
pnpm lint:evidence
```

### Deferred Live Validation

- Live Staging ALB target-group health checks (`/readyz`) and deregistration delay alignment.
- Live ECS task `stopTimeout` rolling-deployment drain tests with active WebSocket traffic.
- Physical RDS standby WAL replay lag validation.
