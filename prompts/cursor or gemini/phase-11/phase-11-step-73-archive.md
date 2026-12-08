# Phase 11, Step 73 — Permanent Prompt Archive

This archive records the engineering prompts, constraints, verified outcomes, and prompt-engineering lessons for **Global Step 73 (Incremental Analysis Optimization)** (`docs/architecture/17-implementation-roadmap.md`, `docs/architecture/16-cost-model.md §16.3`).

> [!NOTE]
> **Provenance & Integrity Policy:** All five prompts in this archive were recovered verbatim from the local Antigravity conversation transcripts in which Step 73 was implemented, audited, integrated, and documented. No prompts are reconstructed or paraphrased; secrets, credentials, and environment-specific wrappers are excluded.

---

## Prompt 1 — Original Step 73 Incremental-Analysis Implementation

- **Verbatim Status:** **Verbatim** (recovered from Step 73 implementation session `2b40ce36-94f3-4cfc-b1f7-fae1c9af58e4`).
- **Purpose & Engineering Problem Addressed:**
  Eliminate redundant full-repository AST re-parsing on every push by introducing deterministic, file-level incremental analysis with safe full-analysis fallbacks, while preserving 100% semantic parity with a fresh full Phase 3 + Graph Projection run and maintaining strict tenant isolation and `AnalysisRun` immutability.

### Complete Verbatim Prompt Text

````text
# Fluxora — Global Step 73: Incremental Analysis Optimization

Implement **Phase 11, Step 2** from `docs/architecture/17-implementation-roadmap.md`.

Read these documents first:
- `docs/architecture/17-implementation-roadmap.md` — Phase 11, Step 2.
- `docs/architecture/16-cost-model.md` — §16.3.
- `docs/architecture/05-component-responsibilities.md` — especially the parser, normalizer, and graph-builder responsibilities.
- `docs/architecture/06-database-schema.md`.
- `docs/architecture/12-testing-strategy.md`.
- `docs/DESIGN.md` and the existing Step 72 implementation report.

## Objective

Avoid fully re-parsing a repository on every push.

Compare the new immutable repository snapshot against the previous compatible, successfully completed `AnalysisRun`. Reprocess only:
1. Added files.
2. Modified files.
3. Deleted files (remove their obsolete analysis contributions).
4. Direct dependents of changed files, identified through the previous dependency information.

Reuse valid analysis results for unaffected files.

## Critical preconditions

Before editing:
- Verify Step 72 is committed and the working tree is clean. If not, stop and report the blocker; do not mix Step 72 and Step 73.
- Inspect the actual current implementation and trace the complete ingestion → snapshot → Phase 3 → normalization → graph projection → PostgreSQL persistence flow.
- Identify where previous per-file analysis results and dependency relationships can be retrieved.
- Determine which stages are genuinely file-local and which require repository-wide context.

Do not assume that existing graph rows alone contain enough information to reconstruct all parser outputs.

## Architectural requirements

Preserve Fluxora's existing architecture and invariants:

- The Phase 3 pipeline remains deterministic and independent of AI.
- Existing full-analysis behavior remains available as a correctness fallback.
- Use content-based SHA-256 comparison and normalized relative file paths, never modification timestamps.
- Treat renames as removal plus addition.
- Changes to global parser configuration, `tsconfig.json`, relevant workspace/package manifests, parser versions, or other global dependencies must invalidate the appropriate cached results and trigger a full rebuild when correctness requires it.
- Missing, incompatible, incomplete, or corrupt previous analysis artifacts must trigger a safe full-analysis fallback.
- Recompute repository-wide resolution/normalization where necessary without unnecessarily repeating expensive per-file parsing.
- Cached artifacts must be versioned and safely scoped to the correct repository, tenant, snapshot, and parser configuration.
- Preserve PostgreSQL RLS and tenant isolation.
- Never mutate a previously completed `AnalysisRun`.
- Every new run must produce a complete, internally consistent graph and evidence set associated with its own `analysisRunId`.
- Regenerate graph projection and evidence with the new run's identity. Never reuse old run-specific graph/evidence IDs or leave stale contributions from deleted files.
- Preserve transactional graph persistence and existing `EvidenceWriter` guarantees.

Prefer existing persistence and storage abstractions. Introduce migrations or new durable cache structures only when the existing architecture genuinely requires them. Document the rationale.

## Scope

Implement the smallest complete production-quality incremental-analysis path.

Include:
- Deterministic file-diff calculation.
- Direct-dependent invalidation.
- Reuse of unaffected per-file analysis results.
- Correct handling of additions, modifications, deletions, renames, and configuration changes.
- Safe fallback to full analysis.
- Minimal, useful execution statistics, such as total files, changed files, dependent files reprocessed, cached files reused, and fallback reason.

Do not implement read-replica routing, Redis graph-query caching, worker autoscaling, cost dashboards, or unrelated Phase 11 work. Those are separate roadmap concerns.

## Testing and acceptance criteria

Add focused unit and integration tests covering:

1. First analysis has no previous baseline and performs a full analysis.
2. Identical snapshot reuses unaffected results without unnecessary parsing.
3. A modified file and its direct dependents are reprocessed.
4. Added and deleted files correctly update the final graph.
5. Renames do not leave obsolete symbols, nodes, edges, or evidence.
6. Changes to global configuration trigger appropriate invalidation or full analysis.
7. Missing, incompatible, or corrupt cached data safely falls back to full analysis.
8. Tenant isolation prevents cross-tenant cache or artifact reuse.
9. Repeated incremental executions are deterministic and idempotent.
10. Incremental output is semantically equivalent to a fresh full analysis of the same snapshot, including normalized symbols, relationships, graph projection, evidence coverage, and record counts.

Use synthetic fixtures and the existing golden fixture. Do not introduce network-dependent tests.

Demonstrate that a controlled small file change actually reduces the number of files parsed compared with a full analysis. Report measured results rather than inventing performance claims.

## Documentation

- Extend `docs/DESIGN.md` without deleting or rewriting historical implementation notes.
- Add `learning/implementations/phase-11/step-73-incremental-analysis-optimization.md`.
- Add a concise learning note explaining file invalidation, reverse dependency tracking, cache validity, deterministic equivalence, and fallback decisions.
- Record new architectural decisions as ADRs only if a genuinely new decision is required.

## Validation

Run the relevant targeted tests, followed by:

```powershell
pnpm --filter @fluxora/workers test
pnpm -r typecheck
pnpm lint
pnpm test
pnpm build
git diff --check
```

Do not skip or weaken existing tests to obtain a passing result.

## Completion report

Report:
- Exact files changed and architectural choices.
- How file hashes, cache keys, and invalidation work.
- How direct dependents are identified.
- How deleted/renamed files and global configuration changes are handled.
- Full-analysis fallback conditions.
- Incremental-versus-full semantic parity test results.
- Number of files parsed versus reused, with measured timings.
- Migration and RLS implications, if any.
- Commands executed and actual results.
- Remaining limitations and interview-level engineering learnings.

Do not stage, commit, or push. Stop after Step 73 is implemented, validated, documented, and reported.
````

- **Why Constraints & Acceptance Criteria Mattered:**
  - Requiring SHA-256 content hashing over normalized relative POSIX paths (never `mtime`) prevents false cache hits across ephemeral worker containers.
  - Requiring repository-wide Step 18 (stack detection), Step 20 (module specifier resolution), Step 25 (normalization), and Graph Projection guarantees barrel re-exports, cycle counts, and `EvidenceWriter` provenance match a fresh full run without drift.
  - Requiring versioned, tenant-prefixed cache keys (`incremental-analysis-cache-v1`) and explicit fallback reasons (`no_previous_run`, `previous_run_incomplete`, `cache_missing`, `cache_corrupt`, `cache_incompatible`, `global_config_changed`, `missing_cached_file_entry`) ensures cache corruption or parser upgrades never silently corrupt graph truth.
- **Verified Changes in Codebase:**
  - `apps/workers/src/incremental/types.ts`, `cache.ts`, `runner.ts`, `index.ts`
  - `apps/workers/src/modules/graph.ts`, `routes/detector.ts`, `events/detector.ts`, `database/detector.ts` (per-file extraction exports)
  - `packages/db/src/repositories/graph.ts` (`getLatestCompletedAnalysisRunForRepository`) and `packages/db/src/repositories/graph-storage.test.ts`
  - `apps/workers/src/incremental/incremental.test.ts` (9 unit + `shadcn-ui/taxonomy` golden fixture parity tests)
  - `apps/workers/src/incremental/incremental-pg.integration.test.ts` (PostgreSQL + RLS + `FilesystemObjectStorage` test)
- **Verification Status:**
  - Verified locally: `incremental.test.ts` (9 passed) and `incremental-pg.integration.test.ts` (1 passed) against local PostgreSQL + `FilesystemObjectStorage`.
  - Not verified: Live S3 object storage (`OBJECT_STORAGE_DRIVER=s3`) or cloud deployment.
- **Reusable Prompt Lessons:**
  1. **Specify semantic parity as a hard assertion:** Requiring `assert.deepEqual` against a fresh full run catches subtle barrel-resolution or deleted-file bugs immediately.
  2. **Enumerate fallback reasons explicitly:** Defining an explicit union (`IncrementalFallbackReason`) forces every failure mode (corrupt JSON, missing file entry, config change, parser mismatch) to be handled and tested.

---

## Prompt 2 — Final Integration Audit (Pre-Activation Reachability Check)

- **Verbatim Status:** **Verbatim** (recovered from session `a0b9b655-5055-402c-af91-ca5e663638af`).
- **Purpose & Engineering Problem Addressed:**
  Verify whether `runIncrementalPhase3Analysis` and `runAndPersistIncrementalAnalysis` were actually reachable from the production `repository.ingest` pipeline or whether a missing production orchestration boundary existed, without inventing unrequested infrastructure.

### Complete Verbatim Prompt Text

````text
# Fluxora Step 73 — Final Integration Audit

The Step 73 incremental analysis engine has been implemented and locally validated. Do not rewrite the existing implementation.

One remaining limitation was reported: `runIncrementalPhase3Analysis` and `runAndPersistIncrementalAnalysis` are exported composable functions but are not connected to the repository-analysis execution path.

## Objective

Determine whether Step 73 is actually reachable during normal repository analysis and, where an existing orchestration path exists, integrate the incremental engine without inventing unnecessary architecture.

## Instructions

1. Trace every production and internal call site of:
   - `runPhase3Pipeline`
   - `buildGraphProjection`
   - `persistGraphBuild`
   - `runIncrementalPhase3Analysis`
   - `runAndPersistIncrementalAnalysis`

2. Identify the actual execution path from a newly ingested repository snapshot to Phase 3 analysis and graph persistence.

3. Determine whether a production analysis orchestrator or queue handler already exists.

4. If an existing execution path exists:
   - Integrate the incremental runner at the correct boundary.
   - Preserve the full-analysis fallback.
   - Preserve tenant isolation, RLS, cancellation, idempotency, job lifecycle, transactional persistence, events, and error handling.
   - Do not duplicate analysis logic or create parallel competing pipelines.
   - Add an integration test proving that two sequential snapshots use incremental analysis through the actual execution path.
   - Verify semantic equivalence with a fresh full analysis.

5. If no production analysis orchestration path exists:
   - Do not invent a `repository.analyze` job or expand product scope just to claim integration.
   - Show the call graph and identify the exact missing architectural boundary.
   - Explain whether this is an existing roadmap limitation or a new prerequisite.
   - Document the incremental engine as a validated, reusable capability that is not yet activated in production.

## Non-goals

- Do not change Steps 1–72.
- Do not add read replicas, Redis graph caching, or worker autoscaling.
- Do not weaken existing tests.
- Do not stage, commit, or push.

## Final report

Clearly distinguish:
- Incremental engine implemented.
- Incremental engine tested.
- Incremental engine integrated into normal execution.
- Remaining prerequisites, if any.

Run only the additional validation needed for any integration changes, followed by the relevant worker tests, typecheck, lint, evidence lint, and `git diff --check`.

Stop after the audit and any justified integration are complete.
````

- **Why Constraints & Acceptance Criteria Mattered:**
  - Prohibiting speculative job invention during an audit forced an honest call-graph trace first: `repository.ingest` ended at `createRepositorySnapshot` + `repository.indexed` (UI notification), confirming that no production `repository.analyze` job existed yet.
- **Verified Outcome:**
  - Confirmed `runIncrementalPhase3Analysis` and `runAndPersistIncrementalAnalysis` were implemented and locally tested, but not yet wired into live `JobWorker` dispatch—directly motivating Prompt 3.
- **Reusable Prompt Lessons:**
  1. **Separate reachability auditing from feature building:** Asking the agent to trace call sites and stop if no orchestrator exists prevents premature, unreviewed architectural changes.

---

## Prompt 3 — Production Integration and Activation

- **Verbatim Status:** **Verbatim** (recovered from session `5f78dec0-e29f-4e19-af8a-9ca94cce792e`).
- **Purpose & Engineering Problem Addressed:**
  Wire the incremental analysis engine into the live `JobWorker` execution pipeline (`repository.ingest` → `repository.analyze` → `persistGraphBuildTx` → `graph.updated` outbox event) with durable transactional job handoff, least-privilege worker database grants, archive checksum/path-traversal verification, atomic finalization, and per-repository concurrency/out-of-order protection.

### Complete Verbatim Prompt Text

````text
# Fluxora — Step 73 Production Integration and Activation

## Objective

Complete Step 73 by integrating the already-implemented incremental-analysis engine into Fluxora's real production repository-analysis workflow.

The current implementation has reusable and tested incremental-analysis capabilities, but the final integration audit confirmed that neither `runIncrementalPhase3Analysis` nor `runAndPersistIncrementalAnalysis` is called by the production repository workflow.

Implement the missing production orchestration. Do not rewrite the incremental-analysis engine or build a parallel architecture.

## Phase 1 — Inspect before changing anything

Inspect the current repository state, recent commits, and working tree.

Trace and document the real call paths for:

- `repository.ingest`
- `createRepositoryIngestHandler`
- `ingestRepository`
- snapshot creation and object-storage persistence
- worker job registration and dispatch
- the existing Phase 3 analysis pipeline
- `runIncrementalPhase3Analysis`
- `runAndPersistIncrementalAnalysis`
- full graph construction and persistence
- AnalysisRun creation and lifecycle
- outbox/event publication
- worker retries, leases, cancellation, and idempotency

Inspect existing queue/job types, database constraints, tenant context helpers, runtime database roles, storage APIs, archive extraction safeguards, and event contracts.

Identify the narrowest production integration boundary consistent with the existing architecture.

Do not assume that `repository.indexed` is a durable analysis trigger. Verify its actual consumers and reliability guarantees.

## Phase 2 — Implement production orchestration

Implement the smallest coherent production path that:

1. Enqueues durable analysis work for a specific repository snapshot after successful ingestion.
2. Preserves reliable handoff between snapshot persistence and analysis-job creation. Use the existing transactional outbox or queue patterns where appropriate.
3. Ensures duplicate ingestion events or job retries cannot create duplicate effective analyses.
4. Loads the exact immutable snapshot referenced by the job from existing object storage.
5. Safely extracts and validates the archive using existing limits, path protections, and workspace conventions.
6. Constructs the existing analysis pipeline's expected snapshot/file-map input without weakening validation.
7. Creates and manages the correct AnalysisRun lifecycle, avoiding duplicate creation if existing runner functions already own that responsibility.
8. Finds the previous compatible completed AnalysisRun using the existing tenant-scoped database query.
9. Invokes the incremental-analysis path when its cache and compatibility requirements are satisfied.
10. Executes the established full-analysis path for the first run or whenever the incremental engine requires fallback.
11. Persists graph nodes, edges, and evidence using existing persistence boundaries and tenant/RLS protections.
12. Marks the AnalysisRun successful only after all required persistence operations succeed.
13. Publishes the graph/analysis completion event only after successful persistence.
14. Handles retries, cancellation, lease loss, and failures without corrupting the previous successful analysis.

Use the existing `WORKER_DATABASE_URL` and worker runtime identity where appropriate. Do not grant administrative privileges to runtime roles.

## Phase 3 — Protect correctness

Preserve these invariants:

- Deterministic graph construction and analysis.
- Tenant isolation and RLS enforcement.
- Immutable historical AnalysisRuns.
- Fresh run-scoped graph/evidence identities.
- No cross-tenant cache or artifact access.
- No partial graph being advertised as successfully completed.
- A failed analysis must not replace the last successful graph.
- An older snapshot's delayed job must not overwrite a newer successful snapshot.
- No AI involvement in determining graph truth.
- Incremental results must remain semantically equivalent to a full analysis of the same snapshot.

Do not weaken existing validation, authorization, or failure handling to make integration tests pass.

## Phase 4 — End-to-end tests

Add tests using the real worker/queue/database/storage integration boundaries where practical.

At minimum prove:

1. First snapshot: ingestion schedules analysis; worker performs a full analysis; AnalysisRun and graph/evidence persist successfully.
2. Second unchanged snapshot: incremental path is used and unaffected file parsing is reused.
3. Modified file: changed file and its required direct dependents are reprocessed.
4. Added and deleted files: resulting graph matches a full-analysis baseline.
5. Rename: handled as delete plus add.
6. Incompatible configuration or parser version: safe full-analysis fallback.
7. Missing/corrupt cache artifact: safe full-analysis fallback.
8. Duplicate job delivery: no duplicate effective graph or AnalysisRun.
9. Worker retry after failure: safe recovery without corrupting prior successful analysis.
10. Cross-tenant access: repository, snapshot, and cache isolation is enforced.
11. Out-of-order jobs: an older snapshot cannot replace a newer successful result.
12. Incremental-vs-full semantic parity for the same snapshot.

Test actual production handler dispatch and execution. Unit-testing a helper alone does not prove production integration.

## Phase 5 — Documentation and reporting

Update `docs/DESIGN.md`, the Step 73 learning/implementation documents, and the implementation roadmap to reflect what is actually integrated and validated.

Document:

- the production call graph;
- job lifecycle and idempotency;
- snapshot-to-file-map handling;
- full versus incremental selection;
- cache fallback behavior;
- persistence and event publication boundaries;
- failure/retry/concurrency behavior;
- end-to-end test evidence;
- known limitations.

Do not mark Step 73 complete merely because the engine or individual tests pass. Mark it complete only when the real production path is integrated and the required acceptance tests pass.

## Scope restrictions

- Do not implement Step 74 read-replica routing.
- Do not add Redis, unrelated caching, autoscaling, dashboards, or new AI features.
- Do not replace the existing job system or object-storage abstraction.
- Do not redesign unrelated ingestion or graph architecture.
- Do not duplicate existing pipeline functionality.
- Preserve existing documentation; update rather than delete it.
- Do not stage, commit, or push changes.

## Required final report

Report:

1. Exact production call graph before and after.
2. Files changed and reason for each change.
3. Job type, idempotency strategy, and retry semantics.
4. How full and incremental analysis are selected.
5. How graph/evidence persistence and completion publication are protected.
6. Tests added and exact commands/results.
7. Full workspace validation results.
8. Any failures, skipped tests, environmental limitations, or unresolved gaps.
9. Explicit verdict for each status: implemented, integrated, tested, production-verified.

Be precise. Never report a production capability as integrated unless the production execution path actually invokes it.
````

- **Why Constraints & Acceptance Criteria Mattered:**
  - Separating `repository.indexed` (UI/WebSocket notification) from `repository.analyze` (durable job enqueued transactionally with `repository_snapshots`) prevents lost analysis triggers if a notification fails.
  - Enforcing least-privilege `fluxora_worker` grants via Migration `0036` (`SELECT, INSERT` on `public.jobs` under `FORCE ROW LEVEL SECURITY`) preserves runtime identity separation.
  - Requiring real `JobWorker` + PostgreSQL + `ObjectStorageClient` E2E tests across 12 explicit scenarios prevents unit-test-only false confidence.
- **Verified Changes in Codebase:**
  - `packages/shared-types/src/jobs.ts` (`REPOSITORY_ANALYZE_JOB_TYPE`, `RepositoryAnalyzeJobPayload`, `repositoryAnalyzeIdempotencyKey`, `parseRepositoryAnalyzeJobPayload`)
  - `packages/db/src/repositories/repository-snapshot.ts` (`createRepositorySnapshotAndEnqueueAnalysis`) & `packages/db/src/index.ts`
  - `packages/db/migrations/0036_worker_analysis_enqueue_grants.sql`
  - `packages/db/src/repositories/graph.ts` (`hasNewerCompletedAnalysisRunForSnapshot`, `getLatestCompletedAnalysisRunForRepository` snapshot ordering)
  - `apps/workers/src/ingest/handler.ts`, `persist-snapshot.ts`, `snapshot-store.ts`, `archive.ts` (`{ stripRoot?: boolean }`)
  - `apps/workers/src/analyze/analyze.ts`, `handler.ts`, `apps/workers/src/handlers.ts`, `apps/workers/src/index.ts`
  - `apps/workers/src/analyze/analyze.test.ts` and `apps/workers/src/analyze/analyze-e2e.integration.test.ts`
- **Verification Status:**
  - Verified locally: `analyze.test.ts` (5 passed) and `analyze-e2e.integration.test.ts` against local PostgreSQL (`FORCE ROW LEVEL SECURITY` with `fluxora_worker` / `fluxora_app`) and `FilesystemObjectStorage`.
  - Not verified: Live cloud deployment, S3-backed object storage (`OBJECT_STORAGE_DRIVER=s3`), or `10,000`-file / `100 MiB` production scale runs.
- **Reusable Prompt Lessons:**
  1. **Require transactional handoff invariants:** Always pair state persistence (`repository_snapshots`) and downstream job enqueue (`repository.analyze`) in one DB transaction.
  2. **Explicitly prohibit shortcutting via UI events:** Calling out `repository.indexed` by name prevented misusing a pub/sub notification as a durable queue.

---

## Prompt 4 — Final Transaction, Concurrency and Correctness Audit

- **Verbatim Status:** **Verbatim** (recovered from session `52542595-447f-417d-bf63-87c676635807`).
- **Purpose & Engineering Problem Addressed:**
  Audit and harden two subtle distributed-systems boundaries discovered after initial production integration: (1) whether `persistGraphBuild` and `updateAnalysisRunStatus(..., "completed")` were truly atomic with `graph.updated`, and (2) whether pre-persistence `hasNewerCompletedAnalysisRunForSnapshot` checks were vulnerable to concurrent out-of-order snapshot races.

### Complete Verbatim Prompt Text

````text
# Fluxora Step 73 — Final Transaction, Concurrency and Correctness Audit

The Step 73 production analysis integration has been implemented. Do not redesign it or add unrelated features.

Before declaring Step 73 complete, perform a focused audit of the actual code, especially the following two correctness boundaries.

## 1. Analysis completion and graph.updated atomicity

Inspect the exact transaction boundaries in:

- `apps/workers/src/incremental/runner.ts`
- `packages/db/src/repositories/graph.ts`
- the EvidenceWriter implementation
- AnalysisRun status update helpers
- event/outbox persistence and dispatch

The current implementation report states that `persistGraphBuild` commits graph nodes, edges, evidence, and `graph.updated`, and only afterwards calls `updateAnalysisRunStatus(..., "completed")`.

Determine whether this creates a window where the completion event can be published while the AnalysisRun remains incomplete.

Preferred invariant:

Graph nodes + edges + evidence + AnalysisRun completed status + graph.updated outbox event must be committed atomically within the appropriate tenant-scoped transaction.

Inspect whether existing transaction helpers can support this without nested transactions or bypassing RLS.

If necessary, refactor the persistence boundary to accept an existing transaction client. Preserve EvidenceWriter semantics, tenant context, authorization, and existing callers.

Do not simply move code around without understanding the transaction and outbox guarantees.

Add a failure-injection test proving that failure during finalization cannot leave a misleading `graph.updated` event or a partially completed analysis.

## 2. Concurrent and out-of-order analysis protection

Inspect:

- `hasNewerCompletedAnalysisRunForSnapshot`
- `getLatestCompletedAnalysisRunForRepository`
- snapshot ordering semantics
- AnalysisRun creation and status transitions
- repository graph selection/query paths
- persistence transaction boundaries

Determine whether checking for a newer completed AnalysisRun before persistence actually prevents an older job from becoming the effective result when two snapshots are processed concurrently.

If the protection is vulnerable to a race, implement the narrowest correct solution using existing database locking, conditional updates, or another established concurrency-control mechanism.

The solution must preserve tenant isolation and avoid serializing unrelated organizations or repositories unnecessarily.

Add a genuinely concurrent PostgreSQL integration test with controlled barriers:

1. Start analysis for an older snapshot.
2. Start analysis for a newer snapshot.
3. Allow the newer analysis to finish successfully.
4. Resume the older analysis at the critical persistence boundary.
5. Verify that the older analysis cannot replace the newer effective result or publish a misleading latest-result event.

Also test the reverse completion order.

## 3. Idempotency and test coverage audit

Verify that duplicate delivery and concurrent execution cannot create duplicate effective AnalysisRuns or graph results.

Map each of the 12 previously specified acceptance scenarios to its exact test name and the assertion that proves it. Do not count a scenario as covered merely because it runs through a shared test helper.

Identify missing coverage and add only tests that are necessary.

## 4. Final validation

Run the relevant targeted tests first, followed by:

- `pnpm lint`
- `pnpm lint:evidence`
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
- `git diff --check`

Do not stage, commit, or push.

## Documentation

Update the Step 73 documentation only after the implementation and tests establish the guarantees. Record any remaining limits accurately.

## Required final report

Report:

1. Whether graph/evidence persistence, AnalysisRun completion, and event publication are atomic.
2. Exact concurrency-control mechanism and why it prevents stale results.
3. Results of the controlled concurrent PostgreSQL tests.
4. Duplicate delivery/idempotency guarantees.
5. A 12-row acceptance-test-to-test-name mapping.
6. Exact validation command results.
7. Any remaining limitations.

Give an honest verdict: implemented, production-integrated, locally integration-tested, and production-deployment-verified are distinct statuses. Do not claim the last status without an actual deployment verification.
````

- **Why Constraints & Acceptance Criteria Mattered:**
  - Checking `hasNewerCompletedAnalysisRunForSnapshot` only *before* `withTenant` left a TOCTOU race window; requiring `FOR NO KEY UPDATE` on `repositories` plus in-transaction re-checks (`getCompletedAnalysisRunForSnapshotTx`, `hasNewerCompletedAnalysisRunForSnapshotTx`) and single-transaction `persistGraphBuildTx(..., { completeAnalysisRun })` closed both atomicity and concurrency gaps.
  - Requiring deterministic Promise barriers (`onBeforeFinalizeTx`, `onAfterPersistBeforeCommit`) instead of `sleep` made both completion orders and rollback atomicity reproducible.
- **Verified Changes in Codebase:**
  - `packages/db/src/repositories/graph.ts` (`lockRepositoryForAnalysisFinalizationTx`, `getCompletedAnalysisRunForSnapshotTx`, `hasNewerCompletedAnalysisRunForSnapshotTx`, `getLatestCompletedAnalysisRunForRepositoryTx`, `persistGraphBuildTx` with `completeAnalysisRun`)
  - `apps/workers/src/incremental/runner.ts` (single `withTenant` finalization transaction, `AbortSignal` checks, post-commit cache upload)
  - `apps/workers/src/analyze/analyze-e2e.integration.test.ts` (added tests `13`, `14`, `15`, and `16`)
- **Verification Status:**
  - Verified locally: All 10 `it(...)` E2E tests in `analyze-e2e.integration.test.ts` (covering scenarios 1–16) and full workspace validation (`pnpm lint`, `pnpm lint:evidence`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `git diff --check`).
- **Reusable Prompt Lessons:**
  1. **Test concurrency with deterministic barriers, not `sleep`:** Injecting `onBeforeFinalizeTx` and `onAfterPersistBeforeCommit` test hooks turns flaky race conditions into deterministic, reproducible PostgreSQL tests.
  2. **Require single-transaction atomicity proofs:** Asking for a failure-injection test inside the persistence boundary proves rollback behavior rather than assuming it.

---

## Prompt 5 — Final Correctness Audit, Prompt Archive & Interview Preparation

- **Verbatim Status:** **Verbatim** (recovered from session `58f27117-5c9e-4ba3-bb2f-552d2b2cd604`).
- **Purpose & Engineering Problem Addressed:**
  Perform a comprehensive final correctness audit of Step 73's transaction boundaries, concurrency/out-of-order protections, and idempotency/acceptance-test coverage; produce the permanent prompt archive and a Senior/Staff-level interview preparation guide; align all documentation; and run the full repository verification suite without staging or committing.

### Complete Verbatim Prompt Text

````text
# Fluxora Step 73 — Final Correctness Audit, Prompt Archive and Interview Preparation

The Step 73 production analysis integration has been implemented. Complete a focused correctness audit and produce the missing learning, prompt-history, and interview-preparation materials.

Do not redesign the feature or add unrelated functionality.

## 1. Analysis completion and graph.updated atomicity

Inspect the exact transaction boundaries in:

- `apps/workers/src/incremental/runner.ts`
- `packages/db/src/repositories/graph.ts`
- EvidenceWriter
- AnalysisRun status update helpers
- Event/outbox persistence and dispatch

Determine whether graph persistence and `graph.updated` publication can succeed while AnalysisRun completion fails.

Preferred invariant:

Graph nodes + edges + evidence + AnalysisRun completed status + graph.updated outbox event must be committed atomically within the appropriate tenant-scoped transaction.

If necessary, refactor the persistence boundary to accept an existing transaction client. Preserve EvidenceWriter semantics, tenant context, RLS, and existing callers.

Add failure-injection tests proving that failure during finalization cannot leave a misleading completion event or partially completed analysis.

## 2. Concurrent and out-of-order analysis protection

Inspect:

- `hasNewerCompletedAnalysisRunForSnapshot`
- `getLatestCompletedAnalysisRunForRepository`
- Snapshot ordering semantics
- AnalysisRun creation and status transitions
- Graph selection/query paths
- Persistence transaction boundaries

Determine whether the current checks prevent races between concurrent snapshots.

If necessary, implement the narrowest correct solution using database locking, conditional updates, or another established mechanism.

Add controlled PostgreSQL concurrency tests covering both completion orders:

1. Older analysis starts, newer analysis completes, older analysis resumes.
2. Newer analysis starts, older analysis completes first, newer analysis resumes.

Prove that a stale analysis cannot replace the effective graph or publish a misleading latest-result event.

## 3. Idempotency and acceptance-test audit

Verify duplicate delivery and concurrent execution cannot create duplicate effective AnalysisRuns or graph results.

Map all 12 previously specified acceptance scenarios to their exact test names and assertions. Add missing tests where necessary.

Do not count a scenario as covered merely because it uses a shared test helper.

## 4. Permanent prompt archive — mandatory

The implementation and audit prompts are part of the engineering learning record.

Inspect the existing `learning/` documentation structure and follow its conventions. Preserve existing prompt documents.

Create or update a dedicated Step 73 prompt archive containing:

1. The original Step 73 incremental-analysis implementation prompt.
2. The production-integration and activation prompt.
3. The final transaction/concurrency audit prompt.
4. Any additional focused prompts actually used to resolve important implementation or test failures, when they provide reusable engineering value.

For each prompt, record:

- Purpose and the engineering problem it addressed.
- The complete prompt text, not merely a summary.
- Why the constraints and acceptance criteria mattered.
- What the coding agent changed in response.
- Which parts of the agent's response were verified and which were not.
- Reusable lessons about writing effective prompts for large production codebases.

Do not fabricate prompts, agent responses, or results. Do not include API keys, credentials, environment secrets, or private information.

The archive must let me understand and reuse the prompts without needing to search old conversations.

## 5. Senior-level interview preparation — mandatory

Create a substantial, standalone Step 73 interview guide in the existing interview/learning documentation structure. If there is no established location, create an appropriately named document without moving or deleting existing files.

This must prepare me to explain, defend, and discuss the implementation in Senior Software Engineer, Senior Frontend/Full-stack, and Staff-level system-design interviews.

Include these sections:

### A. Project explanation

Write a technically credible 2-minute and 5-minute explanation of Step 73.

Explain the problem, why incremental analysis matters, the architecture, the production workflow, the technical choices, and the measurable outcome.

Clearly distinguish:
- What was implemented.
- What was production-integrated.
- What was locally tested.
- What was actually deployment-verified.

Never imply live cloud deployment or scale testing that was not performed.

### B. Architecture walkthrough

Explain the actual code and data flow:

- GitHub repository ingestion.
- Immutable repository snapshots.
- Object-storage persistence.
- Transactional enqueueing of `repository.analyze`.
- Worker registration and dispatch.
- Snapshot checksum verification and safe extraction.
- Snapshot file-map construction.
- AnalysisRun lifecycle.
- Previous compatible analysis lookup.
- Full versus incremental analysis selection.
- Content hashing and snapshot diffing.
- Direct-dependent invalidation.
- Cache artifact storage and validation.
- Graph construction and projection.
- EvidenceWriter and evidence provenance.
- Tenant-scoped persistence and RLS.
- Completion events and outbox.
- Retry, idempotency, cancellation, and concurrency.

For every major component, identify the actual source file, important function, its responsibility, and its interactions.

### C. Technical interview questions and model answers

Create a comprehensive question bank with technically detailed, accurate model answers.

Cover at least:

1. Why incremental analysis instead of full repository analysis?
2. How does file-level hashing work?
3. Why SHA-256 and normalized paths?
4. How are added, changed, deleted, and renamed files handled?
5. Why are direct dependents invalidated?
6. How are parser/configuration changes detected?
7. How does full-analysis fallback work?
8. How do you prevent cache corruption from affecting graph correctness?
9. Why store cache artifacts in object storage?
10. How is incremental output compared with full-analysis output?
11. How are immutable AnalysisRuns represented?
12. How does `repository.analyze` achieve durable execution?
13. Why is queue-level idempotency not sufficient by itself?
14. How does at-least-once delivery affect the design?
15. How does PostgreSQL RLS enforce tenant isolation?
16. How do database transactions protect graph and evidence persistence?
17. What is the transactional outbox pattern and why is it needed?
18. How do worker leases, retries, and cancellation interact?
19. How do you protect against out-of-order snapshot completion?
20. How do you prevent duplicate analysis and stale graph publication?
21. What happens when a worker crashes between persistence steps?
22. What happens when cache upload fails after successful analysis?
23. How would you debug a tenant-specific incremental-analysis failure?
24. How would you scale analysis for thousands of repositories?
25. What are the performance trade-offs and invalidation limitations?
26. What would you change before a live cloud production rollout?

Each answer must:
- Explain the underlying engineering concept.
- Explain how Fluxora implements it, with real code references.
- Discuss trade-offs and limitations.
- Include likely interviewer follow-up questions.
- Provide defensible answers to those follow-ups.

Do not generate generic textbook answers disconnected from the implementation.

### D. System-design discussion

Prepare a detailed system-design walkthrough for:

"Design a multi-tenant software intelligence platform that incrementally analyzes GitHub repositories and provides reliable graph-based impact analysis."

Include:
- Functional and non-functional requirements.
- Major components and responsibilities.
- Data model and relationships.
- Request and asynchronous execution flow.
- Storage and cache strategy.
- Idempotency and consistency.
- Tenant isolation.
- Failure handling and recovery.
- Concurrency and ordering.
- Scalability bottlenecks.
- Observability and operational metrics.
- Alternatives considered and trade-offs.

Include likely interviewer challenges and explain how the design handles them.

### E. Practical engineering and debugging questions

Include real-world scenarios such as:

- A cache entry is missing for one unchanged file.
- Parser version changes unexpectedly.
- A repository snapshot archive fails checksum validation.
- A worker loses its lease while analysis is running.
- Two snapshots are processed concurrently.
- A database transaction fails during graph persistence.
- A duplicate job is delivered.
- A tenant attempts to access another tenant's artifact.
- Incremental and full results differ.
- Object storage becomes temporarily unavailable.

For each scenario, explain how to diagnose, reproduce, test, and fix it using this implementation.

### F. Performance and measurement

Explain the available 157-file golden fixture measurement honestly.

The earlier report measured:
- Full: 157 files parsed.
- Incremental: 8 files parsed and 149 reused.
- Approximately 94.9% fewer files parsed in that fixture.

Explain what this measurement proves and what it does not prove.

Discuss the difference between fewer parsing operations, lower wall-clock time, lower infrastructure cost, and real production scalability.

Do not extrapolate fixture results into unsupported production claims.

### G. Interview practice

Include:
- 15 rapid-fire technical questions.
- 10 deep-dive questions.
- 5 system-design follow-ups.
- 5 failure/debugging scenarios.
- 5 questions designed to challenge architectural decisions.

Provide answer keys and explain the reasoning. Include common weak answers and how to improve them.

## 6. Documentation consistency

Update and cross-link:

- `docs/DESIGN.md`
- `docs/architecture/17-implementation-roadmap.md`
- `learning/implementations/phase-11/step-73-incremental-analysis-optimization.md`
- `learning/notes/Incremental-Analysis-Optimization.md`
- The Step 73 prompt archive.
- The Step 73 interview guide.

Do not delete previous notes or overwrite useful learning material.

The documentation must agree on the actual implementation status and limitations.

## 7. Final validation

Run targeted tests first, then:

- `pnpm lint`
- `pnpm lint:evidence`
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
- `git diff --check`

Do not stage, commit, or push.

## 8. Required final report

Report:

1. Whether graph/evidence persistence, AnalysisRun completion, and event publication are atomic.
2. Exact concurrency-control mechanism and controlled PostgreSQL test results.
3. Duplicate-delivery and idempotency guarantees.
4. A 12-row acceptance-test-to-test-name mapping.
5. Exact validation command results.
6. Prompt archive path and contents.
7. Interview guide path, question coverage, and source-code references.
8. Remaining limitations.
9. Separate verdicts for implemented, integrated, locally integration-tested, and production-deployment-verified.

Do not declare Step 73 complete until its engineering acceptance criteria, documentation, prompt archive, and interview preparation materials are present and verified.
````

- **Why Constraints & Acceptance Criteria Mattered:**
  - Requiring inspection of exact transaction boundaries, lock modes, and outbox triggers prevents assuming atomicity without proving it.
  - Requiring explicit mapping of all 12 acceptance scenarios to exact test names and assertions prevents false coverage claims.
  - Prohibiting fabrication of missing prompts or unverified deployment/scale claims keeps the engineering record auditable and interview-safe.
- **What the Coding Agent Changed in Response:**
  - Audited `apps/workers/src/incremental/runner.ts`, `packages/db/src/repositories/graph.ts`, `evidence-writer.ts`, `event.ts`, `graph-diff.ts`, `apps/workers/src/analyze/analyze.ts`, and `analyze-e2e.integration.test.ts` — confirmed atomicity, `FOR NO KEY UPDATE` per-repository serialization, and all acceptance/concurrency/failure-injection tests were implemented and passing.
  - Created this permanent prompt archive (`prompts/cursor or gemini/phase-11/phase-11-step-73-archive.md`) and the standalone Senior/Staff interview guide (`learning/interviews/73. Step 73 Incremental Analysis Optimization Interview CheatSheet.md`).
  - Updated and cross-linked `docs/DESIGN.md`, `docs/architecture/17-implementation-roadmap.md`, `learning/implementations/phase-11/step-73-incremental-analysis-optimization.md`, and `learning/notes/73. Incremental-Analysis-Optimization.md`.
- **Verification Status:**
  - Verified: Targeted Step 73 tests (`incremental.test.ts`, `incremental-pg.integration.test.ts`, `analyze.test.ts`, `analyze-e2e.integration.test.ts`), `pnpm lint`, `pnpm lint:evidence`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and `git diff --check`.
  - Not verified: Live cloud deployment, S3-backed `ObjectStorageClient`, and `10,000`-file / `100 MiB` upper-bound production load tests.
- **Reusable Prompt Lessons:**
  1. **Separate "implemented", "integrated", "locally tested", and "deployment-verified":** Asking for distinct verdicts prevents overstating local integration tests as cloud production validation.
  2. **Require exact file/symbol/test-name citations:** Forces every architectural claim to be grounded in verified source code.
