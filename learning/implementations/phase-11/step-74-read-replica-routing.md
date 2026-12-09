# Global Step 74 — Implementation Report: Production-Grade PostgreSQL Read-Replica Routing

## 1. Summary

Global Step 74 (`docs/architecture/17-implementation-roadmap.md` Phase 11, Step 3; `docs/architecture/15-scaling-strategy.md §15.2`) introduces explicit, tenant-isolated PostgreSQL read-replica routing for eligible graph-query traffic while preserving primary-only writes, Step 73 transactional analysis finalization, and strong read-after-write consistency for control and orchestration paths.

---

## 2. Database Architecture Audit & Routing Classification

### 2.1 Original Architecture
- `packages/db/src/pool.ts` managed a single process-local `pg.Pool` (`max: 10`), configured lazily via `getPool()` (`DATABASE_URL` / `fluxora_app`) or explicitly via `configurePool(getWorkerDatabaseUrl())` (`WORKER_DATABASE_URL` / `fluxora_worker` in `apps/workers/src/run.ts`).
- `packages/db/src/tenant.ts` enforced multi-tenancy via `withTenant(pool, organizationId, fn)`, opening `BEGIN`, optionally applying `SET LOCAL ROLE` (`FLUXORA_DATABASE_ROLE`), setting `app.current_org_id` via `set_config($1, $2, true)`, and committing or rolling back.
- `apps/api/src/server.ts` and `apps/workers/src/run.ts` both probed `await getPool().query("SELECT 1")` on startup and called `closePool()` on `SIGINT`/`SIGTERM`.

### 2.2 Call-Site Classification

| Category | Production Call Sites | Rationale |
| --- | --- | --- |
| **Replica-eligible reads** (`consistency: "eventual"`) | `apps/api/src/http/graph-query.ts` (`handleGraphQuery` -> `traverseGraph`); `apps/workers/src/ai/chat/tools.ts` (`resolveNodeInRun` -> `getGraphNodeById` / `getGraphNodeByCanonicalId`, `executeQueryGraphTool` -> `traverseGraph`, `executeGetEvidenceTool` -> `getEvidenceById`) | Target already-completed, immutable `analysisRunId` graph/evidence rows; high read-amplification recursive CTE traversals; matches `15-scaling-strategy.md §15.2`. |
| **Primary-required reads** (`consistency: "primary"`) | `apps/workers/src/analyze/analyze.ts` (`listAnalysisRuns`, `hasNewerCompletedAnalysisRunForSnapshot`), `apps/workers/src/incremental/runner.ts` (`getLatestCompletedAnalysisRunForRepository`), `apps/api/src/http/chat-query.ts` & `apps/workers/src/ai/chat/orchestrator.ts` (`getAnalysisRunById`), `apps/api/src/http/simulation.ts` (pre-mutation validation), `packages/db/src/repositories/impact-analysis-engine.ts` (`traverseGraph`), `provisionGithubUser` / `getUserById` | Require latest committed state or read-after-write guarantees (Step 73 baseline/staleness checks, job-creation validation, PR impact analysis persistence, user provisioning). |
| **Transaction-bound reads** | `apps/workers/src/incremental/runner.ts` (`hasNewerCompletedAnalysisRunForSnapshotTx`, `getLatestCompletedAnalysisRunForRepositoryTx`, `lockRepositoryForAnalysisFinalizationTx`), `packages/db/src/repositories/simulation-engine.ts` (`getGraphStateForAnalysisRunTx`), `packages/db/src/repositories/graph-diff.ts` (`*Tx` helpers) | Execute on a caller-supplied primary `pg.PoolClient` inside an active write or consistency-sensitive transaction. |
| **Mutations** | `createAnalysisRun`, `updateAnalysisRunStatus`, `createGraphNode`, `batchCreateGraphNodes`, `createGraphEdge`, `batchCreateGraphEdges`, `persistGraphBuild`, `EvidenceWriter`, `createScenario`, `createSimulation`, `executeSimulation`, `enqueueJob` | Primary-only; guarded by `assertPrimaryPool()` and `ReplicaWriteForbiddenError`. |

---

## 3. Implemented Components

1. **Configuration (`packages/db/src/config.ts`):**
   - `getReadReplicaDatabaseUrl()` validates optional `READ_REPLICA_DATABASE_URL` (`postgres://` or `postgresql://`, non-empty hostname) without leaking credentials in error messages.
   - Bounded pool settings: `getReadReplicaPoolMax()` (`READ_REPLICA_MAX_POOL_SIZE`, `1..50`, default `10`), `getReadReplicaConnectionTimeoutMs()` (`READ_REPLICA_CONNECTION_TIMEOUT_MS`, `100..60000`, default `5000`), `getReadReplicaIdleTimeoutMs()` (`READ_REPLICA_IDLE_TIMEOUT_MS`, `1000..300000`, default `30000`).
2. **Pool Lifecycle & Write Guard (`packages/db/src/pool.ts`):**
   - `createReadReplicaPool`, `configureReadReplicaPool`, `getReadReplicaPool`, `getConfiguredReadReplicaPoolUrl`, `hasReadReplicaPool`, `checkReadReplicaHealth`, `assertPrimaryPool`, `ReplicaWriteForbiddenError`.
   - `closePool()` closes both primary and replica pools concurrently.
3. **Read-Only Tenant Transactions & Routing (`packages/db/src/tenant.ts`, `packages/db/src/routing.ts`):**
   - `withTenantReadOnly` executes `BEGIN READ ONLY`, optional `SET LOCAL ROLE` (`FLUXORA_READ_REPLICA_DATABASE_ROLE`), and `set_config('app.current_org_id', ..., true)`, with `AbortSignal` support and safe `ROLLBACK` cleanup (`client.release(true)` if rollback fails on a broken socket so original errors are preserved).
   - `withRoutedTenantRead` routes `"primary"` (default) to `withTenant` and `"eventual"` to `withTenantReadOnly` on the replica pool (or primary when no replica is configured).
   - `isTransientReplicaError` restricts bounded single-attempt primary fallback to transient connection/availability errors (`08xxx`, `57P01`–`57P03`, `53300`, `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, etc.) and physical hot-standby recovery conflicts (`40001` in `BEGIN READ ONLY` `READ COMMITTED`), retrying the callback in a fresh primary `withTenant` transaction. Non-transient SQL/RLS (`42501`), read-only (`25006`), primary-originated `40001`, caller cancellations (`AbortSignal` / `57014`), and validation errors never fall back.
4. **Least-Privilege Role Migration (`packages/db/migrations/0037_read_replica_role.sql`):**
   - Validates `fluxora_read_replica` attributes (`NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`, `NOREPLICATION`) when present, grants `USAGE` on `public`, grants `SELECT` only on `organizations`, `repositories`, `repository_snapshots`, `commits`, `analysis_runs`, `graph_nodes`, `graph_edges`, `evidence`, and `runtime_edge_enrichments`, revokes write privileges, and grants `EXECUTE` only on `fluxora_snapshot_in_current_tenant(uuid)` and `fluxora_analysis_run_in_current_tenant(uuid)`.
5. **Observability (`packages/observability/src/signals.ts`):**
   - `fluxora.db.queries`, `fluxora.db.query.latency`, `fluxora.db.pool.acquire.latency`, `fluxora.db.replica.fallbacks`, `fluxora.db.routing.errors`, `fluxora.db.replica.health_checks`, and `emitDbRoutingLog` with bounded low-cardinality labels.

---

## 4. Verification & Known Limitations

- **Unit tests (`packages/db/src/routing.test.ts`):** 15 tests covering unconfigured fallback, URL/pool validation, `BEGIN READ ONLY` + `SET LOCAL ROLE`, primary vs eventual selection, write-on-replica rejection, lazy lifecycle and `closePool()`, transient fallback (including replica `40001` recovery conflicts into a fresh primary transaction with tenant context), non-transient/primary-`40001`/cancellation (`AbortSignal`, `57014`) non-fallback, broken-rollback client cleanup, and concurrent mixed requests.
- **PostgreSQL integration tests (`packages/db/src/read-replica.integration.test.ts`):** 5 tests against an isolated PostgreSQL database with `fluxora_read_replica` and `FORCE ROW LEVEL SECURITY` verifying `SELECT` success, write denial (`25006` and `42501`), cross-tenant RLS denial, primary-consistency routing, write guard rejection, and health/pool cleanup.
- **Limitation:** Local integration tests validate routing, role privileges (via `SET LOCAL ROLE`), and `FORCE ROW LEVEL SECURITY` against a single local PostgreSQL instance rather than physical streaming replication across separate primary and standby hosts; `40001` recovery-conflict fallback was simulated in `packages/db/src/routing.test.ts`; `checkReadReplicaHealth()` only probes `SELECT 1` connectivity (not WAL lag or standby promotion); and actual physical standby recovery-conflict cancellation, WAL lag, standby promotion, and failover remain unverified in a live multi-node deployment.

---

## 5. Remediation & Production-Readiness Hardening

1. **Migration `0037_read_replica_role.sql` Prerequisites & Verification (`packages/db/src/migrate/read-replica-role-migration.test.ts`):**
   - Fails explicitly when `fluxora_read_replica` has not been pre-provisioned or has elevated attributes (`SUPERUSER`, `CREATEDB`, `CREATEROLE`, `BYPASSRLS`, `REPLICATION`).
   - Verifies the migrator has authority to grant `EXECUTE` on `fluxora_snapshot_in_current_tenant(uuid)` and `fluxora_analysis_run_in_current_tenant(uuid)` (superuser, inherited `fluxora_tenant_guard` membership, or `EXECUTE WITH GRANT OPTION`), raising an actionable exception instead of silently skipping grants, and verifies post-grant privileges so partial success is impossible.
2. **Safe Pool Error Listeners (`packages/db/src/pool.ts`, `packages/db/src/pool.test.ts`):**
   - Both `createPool` and `createReadReplicaPool` attach `error` event listeners immediately, logging only bounded metadata (`pool_role`, `error_name`, `error_code`) via `@fluxora/observability/signals` without connection URLs, credentials, SQL, or tenant IDs, and without swallowing normal query errors.
3. **WeakSet Primary-Pool Write Protection (`packages/db/src/pool.ts`, `packages/db/src/repositories/evidence-writer.ts`):**
   - `readReplicaPools` (`WeakSet<pg.Pool>`) tracks every pool created by `createReadReplicaPool`, so `assertPrimaryPool` rejects both the singleton `readReplicaPool` and independently created replica pools.
   - `EvidenceWriter.writeEvidence` and `EvidenceWriter.writeEvidenceBatch` now invoke `assertPrimaryPool`.
4. **API & Worker Routing Regression Assertions (`apps/api/src/http/graph-query.test.ts`, `apps/workers/src/ai/chat/chat-gateway-tools.test.ts`):**
   - Explicitly assert `consistency: "eventual"` and expected `operation` labels for `traverseGraph`, `getGraphNodeById`, `getGraphNodeByCanonicalId`, and `getEvidenceById`.
