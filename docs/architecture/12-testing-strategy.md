# 12. Testing Strategy

## 12.1 Unit tests

**AST parsing / symbol extraction**
- Fixture-based: a curated set of TS/JS/TSX files exercising known-hard cases (barrel-file re-exports, path aliases, dynamic `import()`, decorators, JSX component composition, monorepo workspace references) with hand-verified expected symbol/edge output.
- Regression fixtures added every time a real-world repo reveals a misparse — this fixture library is a long-term asset, not a one-time test pass.

**Graph traversal (impact analysis)**
- Synthetic graphs (constructed in-memory, not requiring a real repo) covering: linear chains, fan-out, fan-in, cycles, disconnected components, depth-limit truncation boundary conditions (exactly at limit, one over).
- Property-based tests: traversal must always terminate on a graph with cycles; traversal must never return a node not reachable within `max_depth`.

**Policy/rules (simulation engine)**
- Each rule in the propagation rule table tested in isolation (given this edge type + these node states + this metadata, assert the exact resulting state + confidence).
- Full-scenario tests against small hand-built graphs with known expected propagation outcomes (the exact "Payment provider unavailable" example from the diagrams doc, asserted end-to-end).

**Evidence writer**
- Every graph-write path asserted to produce a corresponding evidence row; a lint-style test scans code paths that create `GraphEdge`/`ImpactAnalysis`/`SimulationResult` rows and fails CI if a new write path is added without a corresponding evidence write (enforces Principle P2 structurally, not just by convention).

## 12.2 Integration tests

- **GitHub ingestion:** against a recorded fixture repository (VCR-style HTTP recording of GitHub API responses) — real network calls only in a small, separately-run nightly suite against a real test GitHub org, to keep the main suite fast and deterministic.
- **Database:** migrations tested up/down against a real Postgres instance (via testcontainers or equivalent) in CI; RLS policies specifically tested by attempting cross-tenant reads and asserting they return empty, not just "no error." Step 67 (`packages/db/src/repositories/telemetry.test.ts`) additionally verifies `0029_runtime_telemetry_storage.sql` idempotency, encrypted-envelope `CHECK` constraints, `NUMERIC` precision, UTC `observed_at` preservation, composite `(repository_id, node_id)` cross-repository rejection, `ON DELETE SET NULL (node_id)` unmapping, and `FORCE ROW LEVEL SECURITY` under `fluxora_rls_test`.
- **Queue/workers:** job enqueue → worker pickup → completion tested against a real (test-instance) Postgres-backed queue, including the idempotency-key dedup path (enqueue the same job twice, assert single execution) and the crash-recovery path (kill a worker mid-job, assert the job becomes reclaimable and re-execution doesn't duplicate graph writes).

## 12.3 Contract tests

- Internal service boundaries (API ↔ workers via job payloads, workers ↔ AI gateway) have schema contracts (JSON Schema or equivalent) checked in CI on both producer and consumer sides, so a payload-shape change in one place fails CI before it breaks the other side at runtime.
- Frontend ↔ API contract enforced via generated TypeScript types from the API's OpenAPI/schema definition — the frontend cannot silently drift from the API shape.

## 12.4 End-to-end tests

Primary E2E path, run against a real (test) GitHub repo in a staging environment:

```
- `packages/db/src/repositories/runtime-enrichment.test.ts`: Unit, PostgreSQL migration/FK, RLS (`fluxora_rls_test` `NOBYPASSRLS`), concurrency, and `EvidenceWriter` immutability tests for Step 69.
- `packages/db/src/repositories/simulation-circuit-breaker.test.ts`: Unit, correlation/deduplication, simulation override, Migration 0032, RLS (`fluxora_rls_test`), `EvidenceWriter` provenance, and concurrency tests for Step 71.
- `apps/api/src/http/graph-query-enrichment.test.ts`: `POST /api/v1/graph/query` runtime enrichment contract tests.
- `apps/workers/src/telemetry/enrich-handler.test.ts`: `telemetry.enrich` worker handler tests.
- **Opt-in Load & Capacity Benchmarking (Step 72, `apps/workers/src/benchmarks/`):** `pnpm --filter @fluxora/workers bench:analysis` runs single-repository sequential benchmarks (supporting `--golden` and `--repo=<path>`) with configurable `maxFileCount`, `maxTotalBytes`, `maxFileBytes`, `timeoutMs`, and `maxRssBytes` guards that abort cleanly without silent truncation. Real-repository benchmarks remain strictly opt-in outside `pnpm test`, while `apps/workers/src/benchmarks/benchmark.test.ts` and `capacity-validation.test.ts` run CI-safe synthetic tests for budget enforcement, boundary limits (`maxFileCount`, `maxTotalBytes`, `maxFileBytes`, `maxArchiveBytes`), ignored-path filtering, and Phase 3 / Graph Projection semantic parity. Persistence (`pg-persistence.ts`) and concurrency (`worker-concurrency.ts`) benchmarks enforce per-workload provenance, split stage timings, `fluxora_app` (`rolsuper = false`, `rolbypassrls = false`) RLS assertions, and strict job reconciliation.
- **Worker Lease Renewal & Queue Integration (`apps/workers/src/lease-renewal.integration.test.ts`, `packages/db/src/repositories/job-queue-rls.test.ts`):** Verifies `fluxora_renew_job_lease` (Migration `0033`) atomic ownership checks, rejection of wrong-worker/expired/reclaimed renewals, completion rejection after lost ownership, and `JobWorker` `worker_threads` lease heartbeat renewal while the main event loop is synchronously CPU-blocked.
Connect repo → wait for analysis.completed → assert graph node/edge counts within expected range
  → open a known PR fixture → analyze impact → assert direct/downstream impact matches hand-verified expectation
  → run "target service unavailable" simulation → assert propagation matches expected states
  → assert AI explanation is generated and its evidence_ids are a subset of the impact analysis's evidence
```
- `packages/db/src/repositories/runtime-enrichment.test.ts`: Unit, PostgreSQL migration/FK, RLS (`fluxora_rls_test` `NOBYPASSRLS`), concurrency, and `EvidenceWriter` immutability tests for Step 69.
- `packages/db/src/repositories/simulation-circuit-breaker.test.ts`: Unit, correlation/deduplication, simulation override, Migration 0032, RLS (`fluxora_rls_test`), `EvidenceWriter` provenance, and concurrency tests for Step 71.
- `apps/api/src/http/graph-query-enrichment.test.ts`: `POST /api/v1/graph/query` runtime enrichment contract tests.
- `apps/workers/src/telemetry/enrich-handler.test.ts`: `telemetry.enrich` worker handler tests.
- **Opt-in Load & Capacity Benchmarking (Step 72, `apps/workers/src/benchmarks/`):** `pnpm --filter @fluxora/workers bench:analysis` runs single-repository sequential benchmarks (supporting `--golden` and `--repo=<path>`) with configurable `maxFileCount`, `maxTotalBytes`, `maxFileBytes`, `timeoutMs`, and `maxRssBytes` guards that abort cleanly without silent truncation. Real-repository benchmarks remain strictly opt-in outside `pnpm test`, while `apps/workers/src/benchmarks/benchmark.test.ts` and `capacity-validation.test.ts` run CI-safe synthetic tests for budget enforcement, boundary limits (`maxFileCount`, `maxTotalBytes`, `maxFileBytes`, `maxArchiveBytes`), ignored-path filtering, and Phase 3 / Graph Projection semantic parity. Persistence (`pg-persistence.ts`) and concurrency (`worker-concurrency.ts`) benchmarks enforce per-workload provenance, split stage timings, `fluxora_app` (`rolsuper = false`, `rolbypassrls = false`) RLS assertions, and strict job reconciliation.
- **Worker Lease Renewal & Queue Integration (`apps/workers/src/lease-renewal.integration.test.ts`, `packages/db/src/repositories/job-queue-rls.test.ts`):** Verifies `fluxora_renew_job_lease` (Migration `0033`) atomic ownership checks, rejection of wrong-worker/expired/reclaimed renewals, completion rejection after lost ownership, and `JobWorker` `worker_threads` lease heartbeat renewal while the main event loop is synchronously CPU-blocked.

A small, stable set (3–5) of real-world open-source TypeScript/Next.js repositories are maintained as "golden fixtures" with hand-verified expected graph shape and impact-analysis output for known PRs — this is the single highest-value testing asset for this product, since it validates the entire deterministic core against ground truth a human actually checked.

## 12.5 AI evaluation

Treated as a distinct, continuously-run test suite — not a manual spot-check.

**Groundedness / factual consistency**
- For each `AIAnalysis` produced against a golden-fixture impact/simulation result, assert every cited `evidence_id` is (a) present in the manifest that was sent as context, and (b) actually supports the claim it's attached to (this second check uses a held-out evaluator prompt or human-labeled test set, since it's a semantic check the schema validator alone can't fully make).

**Evidence usage**
- Assert the model's summary does not introduce named entities (service names, file names) that don't appear anywhere in the provided evidence — a simple but effective hallucination tripwire.

**Structured output correctness**
- 100% of test-suite AI calls must produce schema-valid JSON on first attempt or the first retry; a regression here (rising retry rate) is a release blocker, tracked as a metric over time, not just pass/fail.

**Hallucination rate**
- Tracked as a percentage across the golden-fixture eval set (claims failing the groundedness check / total claims), with a target ceiling (e.g., <2%) gating prompt-version promotion.

**Latency & cost**
- Every eval run records p50/p95 latency and cost per call type, tracked over time alongside quality metrics — a prompt change that improves groundedness but doubles cost/latency is a real trade-off decision, not a free win, and the eval suite should make that trade-off visible.

**Step 65 Implementation & Execution Modes (`apps/workers/src/ai/eval/`)**
- **Versioned Dataset (`fixtures/golden/ai-eval-dataset.json`):** Covers `impact_explanation`, `simulation_narration`, and `chat_query` against the pinned `shadcn-ui/taxonomy` golden fixtures (`298a8857c7128a0d121e7f699dfd729f23b3966d`), using stable evidence selectors and provisional reference annotations (`supported`, `unsupported`, `contradicted`, `ambiguous`).
- **Adversarial Prompt-Injection Fixture (`fixtures/golden/adversarial-injection-fixture.json`):** Clean/adversarial pair testing README overrides, code-comment dependency/evidence-ID injection, XML breakout payloads, and cross-tenant chat exfiltration while preserving identical verified architectural facts.
- **Deterministic CI Mode (`ci_mock`):** Runs offline via `pnpm test` and `pnpm eval:ai` using `MockModelProvider` without network calls or API keys; never fabricates mock token/cost metrics (`null`).
- **Opt-In Live Mode (`live`):** Requires explicit `--mode=live`, `USE_REAL_LLM=true`, and `ANTHROPIC_API_KEY`, enforcing hard case, token, cost, and duration budgets.
- **Release Gates & Statistical Honesty:** Enforces zero invalid citations, 100% schema validity within 2 attempts, no rising retry regression, 100% adversarial containment, and `<2%` hallucination promotion target with `>= 20` live claims; mock or undersized runs report `inconclusive` rather than a false `pass`.
- **Step 66 Deterministic Fallback Verification (`apps/workers/src/ai/fallback/fallback.test.ts` & `eval.test.ts`):** Verifies terminal failure classification, corrective retry before fallback, trusted-evidence restriction, missing-evidence abstention, caveat preservation, non-masking of auth/tenant/policy errors, idempotency, and Step 65 semantic/entity evaluation compliance.

## 12.6 Test pyramid summary

```
- `packages/db/src/repositories/runtime-enrichment.test.ts`: Unit, PostgreSQL migration/FK, RLS (`fluxora_rls_test` `NOBYPASSRLS`), concurrency, and `EvidenceWriter` immutability tests for Step 69.
- `packages/db/src/repositories/simulation-circuit-breaker.test.ts`: Unit, correlation/deduplication, simulation override, Migration 0032, RLS (`fluxora_rls_test`), `EvidenceWriter` provenance, and concurrency tests for Step 71.
- `apps/api/src/http/graph-query-enrichment.test.ts`: `POST /api/v1/graph/query` runtime enrichment contract tests.
- `apps/workers/src/telemetry/enrich-handler.test.ts`: `telemetry.enrich` worker handler tests.
- **Opt-in Load & Capacity Benchmarking (Step 72, `apps/workers/src/benchmarks/`):** `pnpm --filter @fluxora/workers bench:analysis` runs single-repository sequential benchmarks (supporting `--golden` and `--repo=<path>`) with configurable `maxFileCount`, `maxTotalBytes`, `maxFileBytes`, `timeoutMs`, and `maxRssBytes` guards that abort cleanly without silent truncation. Real-repository benchmarks remain strictly opt-in outside `pnpm test`, while `apps/workers/src/benchmarks/benchmark.test.ts` and `capacity-validation.test.ts` run CI-safe synthetic tests for budget enforcement, boundary limits (`maxFileCount`, `maxTotalBytes`, `maxFileBytes`, `maxArchiveBytes`), ignored-path filtering, and Phase 3 / Graph Projection semantic parity. Persistence (`pg-persistence.ts`) and concurrency (`worker-concurrency.ts`) benchmarks enforce per-workload provenance, split stage timings, `fluxora_app` (`rolsuper = false`, `rolbypassrls = false`) RLS assertions, and strict job reconciliation.
- **Worker Lease Renewal & Queue Integration (`apps/workers/src/lease-renewal.integration.test.ts`, `packages/db/src/repositories/job-queue-rls.test.ts`):** Verifies `fluxora_renew_job_lease` (Migration `0033`) atomic ownership checks, rejection of wrong-worker/expired/reclaimed renewals, completion rejection after lost ownership, and `JobWorker` `worker_threads` lease heartbeat renewal while the main event loop is synchronously CPU-blocked.mermaid
flowchart TB
    E2E["E2E - golden-fixture repos, few, slow, high-value"]
    AIEval["AI Evaluation - groundedness, hallucination rate, structured-output correctness"]
    Contract["Contract tests - API<->frontend, service<->service"]
    Integration["Integration - GitHub, DB/RLS, queue/workers"]
    Unit["Unit - parsing, traversal, rules, evidence-writing (largest layer, run on every commit)"]
    Unit --> Integration --> Contract --> AIEval --> E2E
```
- `packages/db/src/repositories/runtime-enrichment.test.ts`: Unit, PostgreSQL migration/FK, RLS (`fluxora_rls_test` `NOBYPASSRLS`), concurrency, and `EvidenceWriter` immutability tests for Step 69.
- `packages/db/src/repositories/simulation-circuit-breaker.test.ts`: Unit, correlation/deduplication, simulation override, Migration 0032, RLS (`fluxora_rls_test`), `EvidenceWriter` provenance, and concurrency tests for Step 71.
- `apps/api/src/http/graph-query-enrichment.test.ts`: `POST /api/v1/graph/query` runtime enrichment contract tests.
- `apps/workers/src/telemetry/enrich-handler.test.ts`: `telemetry.enrich` worker handler tests.
- **Opt-in Load & Capacity Benchmarking (Step 72, `apps/workers/src/benchmarks/`):** `pnpm --filter @fluxora/workers bench:analysis` runs single-repository sequential benchmarks (supporting `--golden` and `--repo=<path>`) with configurable `maxFileCount`, `maxTotalBytes`, `maxFileBytes`, `timeoutMs`, and `maxRssBytes` guards that abort cleanly without silent truncation. Real-repository benchmarks remain strictly opt-in outside `pnpm test`, while `apps/workers/src/benchmarks/benchmark.test.ts` and `capacity-validation.test.ts` run CI-safe synthetic tests for budget enforcement, boundary limits (`maxFileCount`, `maxTotalBytes`, `maxFileBytes`, `maxArchiveBytes`), ignored-path filtering, and Phase 3 / Graph Projection semantic parity. Persistence (`pg-persistence.ts`) and concurrency (`worker-concurrency.ts`) benchmarks enforce per-workload provenance, split stage timings, `fluxora_app` (`rolsuper = false`, `rolbypassrls = false`) RLS assertions, and strict job reconciliation.
- **Worker Lease Renewal & Queue Integration (`apps/workers/src/lease-renewal.integration.test.ts`, `packages/db/src/repositories/job-queue-rls.test.ts`):** Verifies `fluxora_renew_job_lease` (Migration `0033`) atomic ownership checks, rejection of wrong-worker/expired/reclaimed renewals, completion rejection after lost ownership, and `JobWorker` `worker_threads` lease heartbeat renewal while the main event loop is synchronously CPU-blocked.
