# Phase 11, Global Step 74 — Prompt Archive: Production-Grade PostgreSQL Read-Replica Routing

## Metadata
- **Phase / Step:** Phase 11, Step 3 (`docs/architecture/17-implementation-roadmap.md`) / Global Step 74
- **Date:** 2026-12-08
- **Purpose:** Implement production-grade PostgreSQL read-replica routing for eligible graph-query traffic while preserving tenant isolation (`FORCE ROW LEVEL SECURITY`), strong consistency for read-after-write paths, primary-only writes, Step 73 transactional finalization, and bounded observable fallback.
- **Engineering Constraints:**
  - Do not introduce a second database architecture or blindly route all `SELECT` statements to a replica.
  - Do not alter Step 73 incremental analysis or finalization semantics.
  - Preserve least-privilege role boundaries (`fluxora_app`, `fluxora_worker`, `fluxora_migrator`, `fluxora_read_replica`).
  - Do not introduce Redis or dashboards/alerting platforms.
  - Do not stage, commit, or push changes.

---

## Original Prompt (Verbatim)

```markdown
# Fluxora — Global Step 74: Production-Grade PostgreSQL Read-Replica Routing

## Objective

Implement production-grade PostgreSQL read-replica routing for eligible graph-query traffic.

The objective is to reduce primary-database read load while preserving:

- Tenant isolation and PostgreSQL Row-Level Security.
- Strong consistency for operations requiring read-after-write guarantees.
- Primary-only graph and evidence persistence.
- Step 73's transactional analysis-finalization guarantees.
- Explicit, observable behavior during replica lag, connection failure, and fallback.

Follow the existing architecture and roadmap. Do not introduce a second database architecture or blindly route all SELECT statements to a replica.

### Authoritative references

Read these before implementation:

- `docs/architecture/15-scaling-strategy.md`, particularly §15.2.
- `docs/architecture/17-implementation-roadmap.md`.
- `docs/architecture/16-cost-model.md`.
- `docs/DESIGN.md`.
- Existing database pool, configuration, tenant, and transaction implementations.
- Existing graph repositories and their production callers.
- Existing observability conventions.
- Step 73 implementation and its finalization/concurrency tests.

Start by confirming the repository is clean and checking the most recent commit. Step 73 is already committed and pushed. Do not modify or rewrite its completed implementation unnecessarily.

---

## Phase 1 — Complete database architecture audit

Inspect the actual code before designing the routing abstraction.

### A. Database connection architecture

Identify:

1. How the primary PostgreSQL pool is initialized.
2. Where `getPool()` is used and how its lifecycle is managed.
3. How database connection URLs and environment variables are validated.
4. Whether multiple pools or replica abstractions already exist.
5. How pool size, connection timeout, idle timeout, and shutdown work.
6. How API and worker processes initialize database connections.
7. How runtime database roles are established.
8. How `withTenant`, `setTenantOnClient`, and `localDatabaseRole` enforce tenant context.
9. Whether transactions have any configured isolation-level overrides.
10. How tests construct disposable PostgreSQL databases and restricted roles.

### B. Graph-query call-site audit

Trace all production callers of graph-related repository functions.

Classify actual operations into four groups:

**1. Replica-eligible reads**

Read-only graph queries that can tolerate the documented replica-consistency model.

**2. Primary-required reads**

Queries requiring the latest committed state, including relevant read-after-write paths.

**3. Transaction-bound reads**

Reads performed as part of a write transaction or an existing consistency-sensitive transaction.

These must remain associated with their primary transaction client.

**4. Mutations**

Graph nodes, graph edges, evidence, AnalysisRuns, snapshots, events, and other writes must remain on the primary.

For each graph-query candidate, record its actual production call sites and why it belongs in its selected category.

Do not classify a function as replica-safe based only on its name or SQL being a SELECT.

### C. Consistency requirements

Document:

- Where eventual consistency is acceptable.
- Where strong consistency is required.
- Which operations must observe newly persisted graph data.
- How a caller explicitly requests primary consistency.
- How stale replica results could affect graph selection, impact analysis, or repository views.

Produce a routing and consistency design before modifying implementation files.

---

## Phase 2 — Design the replica-aware database abstraction

Implement the smallest abstraction consistent with the existing database architecture.

### Primary connection

The existing primary pool remains authoritative for:

- All mutations and persistence.
- AnalysisRun lifecycle transitions.
- Graph/evidence persistence.
- Transactional outbox writes.
- Migration and administrative work.
- Consistency-sensitive reads.

Do not change existing primary behavior when replica configuration is absent.

### Read-replica connection

Support an independently configured replica pool using the repository's established environment/configuration conventions.

Do not invent configuration names before inspecting existing conventions and §15.2.

Requirements:

- Independent connection lifecycle.
- Validated configuration.
- Bounded pool sizing.
- Connection timeout and idle timeout.
- Explicit health/failure state where appropriate.
- Graceful application shutdown.
- No migrations or administrative operations through the replica.
- No accidental use of the replica as a write fallback.

If no replica is configured, existing primary-only behavior must remain fully functional.

### Explicit query routing

Introduce an explicit and testable routing boundary.

A query should not silently move to a replica simply because it uses SELECT.

Use clear APIs or routing options that express whether an operation needs:

- Replica-eligible eventual consistency.
- Primary/strong consistency.
- An existing primary transaction client.

Do not create a generic database proxy that attempts to infer safety from SQL strings.

### Read-only transactions

Replica transactions must be explicitly read-only where supported.

Preserve the existing tenant-context setup and role activation order.

Verify whether `SET LOCAL ROLE` and `set_config(..., true)` function correctly with the selected read-only transaction setup.

Do not weaken RLS or bypass tenant context to make replica reads work.

---

## Phase 3 — PostgreSQL RLS and runtime security

This is a critical acceptance requirement.

The replica must enforce the same effective tenant isolation as the primary.

Inspect the actual runtime database roles and existing migrations.

Requirements:

1. Replica reads execute under an appropriately restricted read-only runtime role.
2. The role must not have SUPERUSER or BYPASSRLS privileges.
3. FORCE ROW LEVEL SECURITY remains effective.
4. Tenant context is established for every tenant-scoped replica query.
5. Cross-tenant reads remain denied.
6. Replica transactions cannot perform graph writes.
7. No application code can accidentally use migration/admin credentials for replica queries.
8. Schema privileges and table grants remain least-privilege.
9. No credentials or SQL parameters are written to logs.
10. Existing `fluxora_worker`, `fluxora_app`, and `fluxora_migrator` role boundaries remain intact.

Do not blindly duplicate grants or policies. Inspect migration and deployment behavior to establish how replica roles and schema permissions are maintained.

Document how role and policy changes propagate to a physical or logical replica, according to the actual replication architecture selected.

---

## Phase 4 — Replica lag and fallback semantics

Define the operational policy before activating any query routes.

### Replica lag

A replica may lag behind the primary.

Design explicitly for this.

Requirements:

- Strong-consistency queries must always use the primary.
- A caller must have a clear way to request primary consistency.
- Replica-eligible queries must have documented eventual-consistency behavior.
- Do not silently claim that a replica read returns the latest graph.
- Do not use an older replica result to overwrite newer authoritative state.
- Do not cache replica reads in a way that bypasses existing consistency guarantees.

Do not introduce an elaborate distributed consistency system unless the existing architecture genuinely requires it.

### Replica unavailable

Inspect the fallback expectations in §15.2.

Where fallback to primary is appropriate:

- Fallback must be bounded.
- It must be observable.
- It must not create infinite retries.
- It must not retry non-transient database errors.
- It must preserve the requested tenant context.
- It must not alter the original query semantics.

Where fallback is inappropriate, fail explicitly rather than silently violating consistency requirements.

Never route a write to the replica.

---

## Phase 5 — Integrate only eligible graph-query call sites

Use the Phase 1 classification.

Route only explicitly approved graph reads through the replica-aware abstraction.

Potential candidates must be determined from actual call-site inspection, not guessed from generic repository names.

For each integrated query:

- Identify its callers.
- Document its consistency requirement.
- Explain why replica routing is safe.
- Identify any existing read-after-write dependency.
- Preserve existing result types and behavior.
- Preserve tenant-scoped access.
- Keep transactional reads on their existing transaction client.

Do not modify Step 73 incremental analysis selection, graph finalization, or persistence semantics merely to increase replica usage.

Keep writes and consistency-sensitive reads on the primary.

---

## Phase 6 — Observability and diagnostics

Use existing `@fluxora/observability` and logging conventions.

Add appropriate visibility into:

- Primary versus replica query routing.
- Replica connection availability.
- Replica query latency.
- Primary fallback counts.
- Pool acquisition latency.
- Pool exhaustion and connection errors.
- Read-replica health when supportable.
- Query routing errors.

Use bounded, low-cardinality metric labels.

Never include:

- Database passwords or connection URLs.
- SQL parameter values.
- Sensitive tenant information.
- Full SQL statements containing sensitive values.

Do not build dashboards or a new alerting platform; those belong to their own roadmap scope.

---

## Phase 7 — Testing

Tests must prove routing behavior and security, not merely that the new pool can connect.

### A. Unit tests

Test:

1. No replica configuration preserves existing primary behavior.
2. Explicitly eligible graph reads choose the replica.
3. Primary-consistency reads choose the primary.
4. Existing transaction-bound reads remain on their supplied primary client.
5. Writes cannot select the replica.
6. Pool initialization is lazy or otherwise consistent with the existing lifecycle.
7. Pool shutdown closes all initialized pools.
8. Replica connection errors trigger the documented fallback behavior.
9. Non-retryable query errors do not trigger inappropriate fallback.
10. Routing remains correct under concurrent requests.

### B. PostgreSQL integration tests

Where practical, use separate primary and restricted read-only runtime roles.

Prove:

1. Replica-role SELECT succeeds.
2. Replica-role writes are denied.
3. Tenant context is established on replica connections.
4. FORCE RLS prevents cross-tenant graph reads.
5. Strong-consistency operations use the primary.
6. Graph persistence and evidence writes continue to use the primary.
7. Existing Step 73 transactional finalization remains unchanged.
8. Missing replica configuration does not break existing database tests.
9. Pool and transaction cleanup work correctly.

### C. Replication tests and honest limitations

Do not claim replica lag, replication delay, failover, or physical standby behavior has been tested unless the environment genuinely exercises PostgreSQL replication.

A read-only role on a single local database can test routing, privileges, and RLS, but it does not prove replication behavior.

Do not require paid cloud infrastructure merely to pass local tests.

Do not assume Docker is available or necessary.

---

## Phase 8 — Documentation, prompt archive, and interview preparation

Preserve the existing Step 73 learning materials.

Create permanent Step 74 documentation following the existing project conventions.

Update:

- `docs/DESIGN.md`
- `docs/architecture/15-scaling-strategy.md`
- `docs/architecture/17-implementation-roadmap.md`
- A dedicated Step 74 implementation report.
- A dedicated Step 74 learning note.
- A dedicated Step 74 prompt archive.
- A standalone Step 74 Senior/Staff interview guide.

### Prompt archive

Archive this complete prompt verbatim.

Also preserve important additional prompts actually used during implementation, clearly distinguishing original prompts from any reconstructed material.

Include prompt purpose, engineering constraints, acceptance criteria, verified outcomes, and reusable lessons.

### Interview guide

Prepare a substantial source-grounded interview guide covering:

1. PostgreSQL primary/replica architecture.
2. Physical versus logical replication, where relevant to the implementation.
3. Streaming replication fundamentals.
4. WAL and replication lag.
5. Read-after-write consistency.
6. Eventual versus strong consistency.
7. Query classification and explicit routing.
8. PostgreSQL connection pooling.
9. Read-only roles and permissions.
10. RLS across primary and replica environments.
11. Tenant context propagation.
12. Transaction boundaries.
13. Replica failure and fallback.
14. Pool saturation and capacity planning.
15. Observability and operational diagnostics.
16. Consistency-sensitive application workflows.
17. Architectural alternatives and trade-offs.

Include:

- A 2-minute project explanation.
- A 5-minute architecture walkthrough.
- At least 25 technical interview questions with detailed answers.
- At least 10 deep-dive follow-up questions.
- At least 5 failure/debugging scenarios.
- At least 5 senior/staff-level design challenges.
- Practical discussion of what was implemented, tested, and not deployment-verified.

Answers must refer to actual Fluxora source files and functions. Avoid generic textbook-only explanations.
```

---

## Acceptance Criteria & Verified Outcomes
- **Explicit routing & primary-only safety:** `withRoutedTenantRead` (`packages/db/src/routing.ts`) defaults to `"primary"` and only routes `"eventual"` reads to `withTenantReadOnly` (`BEGIN READ ONLY`). `assertPrimaryPool` blocks writes on the replica pool.
- **Least-privilege role & RLS:** `packages/db/migrations/0037_read_replica_role.sql` configures `fluxora_read_replica` (`NOSUPERUSER`, `NOBYPASSRLS`, `SELECT`-only on graph/lineage tables, `EXECUTE` only on `fluxora_snapshot_in_current_tenant` and `fluxora_analysis_run_in_current_tenant`).
- **Integrated call sites:** `apps/api/src/http/graph-query.ts` (`traverseGraph`) and `apps/workers/src/ai/chat/tools.ts` (`getGraphNodeById`, `getGraphNodeByCanonicalId`, `traverseGraph`, `getEvidenceById`).
- **Reusable lessons:**
  1. Checking `0025_security_definer_hardening.sql` revealed `PUBLIC` execute had been revoked from `fluxora_analysis_run_in_current_tenant` and `fluxora_snapshot_in_current_tenant`, so `0037` explicitly grants `EXECUTE` on those two tenant helpers to `fluxora_read_replica`.
  2. Fixing `traverseGraph` at `maxDepth === 0` to query `evidence` on the same routed `client` instead of calling `listEvidenceForSubject(pool, ...)` prevented a routed replica traversal from opening a second primary connection.
  3. Remediation hardening: `0037` must fail explicitly when `fluxora_read_replica` is missing or the migrator lacks grant authority; `pg.Pool` instances require immediate `error` listeners logging only bounded metadata; `assertPrimaryPool` must track all replica pools via `WeakSet<pg.Pool>` and guard `EvidenceWriter` entry points; and API/worker tests must assert exact routing options (`consistency: "eventual"` and `operation` labels).
