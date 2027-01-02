# 17. Detailed Implementation Roadmap

Broken into phases; each phase's features are further broken into small, sequential engineering steps sized for implementation with an AI pair-programmer (Claude Code / Cursor) — each step should be completable and reviewable independently.

---

## Phase 0 — Architecture (this package)

**Goal:** Lock the design before writing product code.
**Acceptance criteria:** This document set exists, reviewed, and treated as the reference for all following phases.
**Demo outcome:** N/A (planning phase).

---

## Phase 1 — Foundation

**Goal:** A deployable skeleton: auth, tenancy, empty data model, CI/CD, observability wired up — nothing product-specific yet.

**Steps:**
1. Scaffold monorepo (`apps/api`, `apps/web`, `apps/workers`, `packages/shared-types`, `packages/db`).
2. Set up Postgres + migration tooling; implement `Organization`, `User` tables + RLS policies.
3. Integrate auth provider (GitHub OAuth login), issue JWTs, implement session middleware.
4. Scaffold Next.js app with the auth flow (`/`, `/login`, empty org dashboard).
5. Set up Redis, object storage (S3/minio), and the secrets-manager client abstraction.
6. Implement the Postgres-backed job queue table + a minimal worker harness (`claim job`, `mark complete/failed`, idempotency-key enforcement).
7. Wire up OpenTelemetry (traces/metrics/logs) end to end for one dummy endpoint, confirm data reaches the observability backend.
8. Set up CI (lint, typecheck, unit test) and CD to a preview environment per PR.
9. Write the local-dev `docker-compose` + seed script skeleton.

**Database changes:** `Organization`, `User`, `audit_log`, `jobs` tables.
**Testing:** Unit tests for auth middleware and RLS policies (cross-tenant read attempt returns empty). Integration test for job claim/complete/idempotency.
**Security:** RLS enabled from the first migration; secrets never in env files committed to the repo.
**Acceptance criteria:** A user can log in via GitHub, see an empty dashboard, and the whole stack deploys through CI/CD to a preview environment automatically.
**Demo outcome:** "Here's the skeleton — auth works, multi-tenant from day one, full CI/CD pipeline live."
**Dependencies:** none.
**Risks:** Over-building foundation before product validation. *Mitigation:* strict scope — no product features in this phase, timebox it.

---

## Phase 2 — Repository ingestion

**Goal:** Connect a real GitHub repo and pull down an immutable snapshot.

**Steps:**
1. Register a GitHub App (dev credentials), implement the App installation flow in the frontend.
2. Implement `Repository`, `RepositorySnapshot`, `Commit` tables.
3. Implement the Ingestion Worker: given a repo + ref, fetch content via GitHub API (or git clone via the App's installation token), extract to a working directory.
4. Implement snapshot packaging + upload to S3, with size/time limits enforced (`11-security-architecture.md §11.10`).
5. Implement `POST /api/v1/repositories/connect` → enqueue `repository.ingest` job.
6. Implement the `repository.indexed` event + WS push to the frontend showing ingestion progress.
7. Handle failure paths: revoked access, oversized repo, GitHub rate limiting (backoff, not failure).
8. Record the first golden-fixture repository (a real, moderate-complexity open-source Next.js/TS repo) for use in later phases' tests.

**Database changes:** `Repository`, `RepositorySnapshot`, `Commit`.
**Frontend work:** Connect-repo flow, ingestion-progress UI.
**Testing:** Integration tests against recorded GitHub API fixtures; failure-path tests (revoked token, oversized repo).
**Security:** Sandboxed extraction (path-traversal/zip-bomb protections, `§11.10`); encrypted credential storage.
**Acceptance criteria:** A real repository can be connected and its content lands in object storage as an immutable, checksum-verified snapshot, with the user seeing live progress.
**Demo outcome:** "Watch a real repo get connected and ingested end to end."
**Dependencies:** Phase 1.
**Risks:** GitHub API rate limits during development/demo. *Mitigation:* recorded fixtures for automated tests, real calls reserved for manual demo runs.

---

## Phase 3 — Code intelligence

**Goal:** Turn a snapshot into extracted symbols and candidate dependency edges.

**Steps:**
1. Implement language/framework detection (`§5.2`).
2. Integrate ts-morph / TypeScript Compiler API; implement per-file symbol extraction (functions, classes, exports).
3. Implement import/export graph extraction, including path-alias resolution via `tsconfig.json`.
4. Implement Next.js API-route detection (file-based routing pattern matching) and Express-router detection.
5. Implement event producer/consumer pattern detection (common pub/sub client call shapes) — start with a small, explicit pattern library, expand iteratively.
6. Implement DB-reference detection (common ORM call shapes) — same iterative-pattern-library approach.
7. Implement the tree-sitter fallback pass for files the compiler-based pass can't handle.
8. Implement the Normalizer (barrel-file resolution, symbol dedup).
9. Run the full pipeline against the golden-fixture repo from Phase 2; hand-verify a sample of extracted symbols/edges against the actual source.

**Database changes:** `File`, `Symbol`, `AnalysisRun`.
**Testing:** The fixture-based unit test suite (`12-testing-strategy.md §12.1`) built out here, alongside this phase's implementation — not after.
**Acceptance criteria:** Given the golden-fixture repo, the extracted symbol/import data matches hand-verified expectations for a representative sample of files.
**Demo outcome:** "Here's the raw extracted symbol data for a real repo — before it's even a graph yet."
**Dependencies:** Phase 2.
**Risks:** Real-world TS/JS syntax diversity (monorepos, decorators, complex generics) breaking naive parsing. *Mitigation:* the fixture library is explicitly built to include hard cases early, not discovered late.

---

## Phase 4 — Graph

**Goal:** Persist the extracted data as a queryable, typed graph with evidence.

**Steps:**
1. Implement `GraphNode`, `GraphEdge`, `Evidence` tables with indexes (`06-database-schema.md §6.2–6.3`).
2. Implement the Graph Builder: normalized edges → persisted graph, scoped to an `AnalysisRun`, transactional (`§5.7`).
3. Implement the Evidence Writer, wired into every graph-write path; add the CI lint check enforcing every write path produces evidence (`12-testing-strategy.md §12.1`).
4. Implement bounded-depth recursive-CTE graph traversal as a reusable internal query function.
5. Implement `POST /api/v1/graph/query` (`07-api-architecture.md §7.2`).
6. Implement `graph.updated` event + diff summary computation (node/edge delta vs. previous run).
7. Re-run against the golden-fixture repo; hand-verify graph shape for a subset of known relationships.

**Database changes:** `GraphNode`, `GraphEdge`, `Evidence`.
**Testing:** Graph-traversal unit tests (synthetic graphs, cycles, depth limits — `§12.1`); evidence-coverage lint check.
**Acceptance criteria:** The golden-fixture repo produces a graph that a human familiar with the repo agrees is "basically right" for direct relationships (per the product-scope success criterion).
**Demo outcome:** Raw graph query results (JSON) for a real repo — still pre-UI, but the deterministic core is now functionally complete.
**Dependencies:** Phase 3.
**Risks:** Graph explosion on large repos slowing traversal. *Mitigation:* depth caps and indexing validated against a deliberately large fixture, not just small demo repos.

---

## Phase 5 — Architecture UI

**Goal:** The Architecture Explorer — the flagship visual screen.

**Steps:**
1. Integrate react-flow; implement `GraphCanvas`, per-node-type `NodeRenderer`.
2. Implement `/repositories/[repoId]/explorer` route, fetching via `POST /graph/query`.
3. Implement `NodeInspectorPanel` (evidence, dependencies, consumers) and `EvidenceTrail` shared component.
4. Implement `GraphFilters` (node-type, edge-type, confidence filters).
5. Implement clustering/level-of-detail for large graphs (`10-frontend-architecture.md §10.4`).
6. Wire up WS live updates (`graph.updated` → cache invalidation → re-render).
7. Polish: loading states, empty states, error states for partial/failed analysis.

**Frontend work:** the bulk of this phase.
**Testing:** Component tests for graph rendering with fixture data; E2E test (connect repo → see graph render with expected node count).
**Acceptance criteria:** A user can visually explore the real dependency graph of a connected repository, inspect any node, and see its evidence.
**Demo outcome:** "Here's the live, interactive architecture map of a real codebase." — first genuinely demo-able milestone.
**Dependencies:** Phase 4.
**Risks:** Graph layout readability at scale. *Mitigation:* clustering built and tested against the large synthetic fixture (`14-local-development.md §14.3`), not deferred until it's a production problem.

---

## Phase 6 — PR impact analysis

**Goal:** Blast-radius computation for a real pull request.

**Steps:**
1. Implement GitHub webhook handling for `pull_request.opened/synchronize`.
2. Implement `PullRequest` table + changed-file/diff storage.
3. Implement the Impact Analysis Engine (`§5.9`): changed files → changed symbols → bounded traversal → direct/downstream/affected-APIs/affected-events output.
4. Implement `ImpactAnalysis` persistence + evidence linking.
5. Implement `POST /pull-requests/:id/analyze-impact` and `GET /impact-analyses/:id`.
6. Implement change-mode overlay in the frontend (highlight changed/affected nodes on the existing GraphCanvas).
7. Test against a real PR from the golden-fixture repo with hand-verified expected impact.

**Database changes:** `PullRequest`, `ImpactAnalysis`.
**Testing:** Golden-fixture PR test (`12-testing-strategy.md §12.4`) — the core acceptance test for this phase.
**Acceptance criteria:** Given a real PR, Fluxora's direct + one-hop downstream impact matches what an experienced maintainer of that repo would identify.
**Demo outcome:** "Here's a real PR, and here's exactly what it will affect, visualized." — the product's core value proposition, now demo-able without AI narration yet.
**Dependencies:** Phase 5.
**Risks:** False negatives (missed real dependencies) undermining trust. *Mitigation:* the golden-fixture PR test set is the primary defense; expand it before claiming this phase "done."

---

## Phase 7 — Evidence engine (hardening pass)

**Goal:** The evidence layer, already present since Phase 4, gets a dedicated hardening pass — this phase exists to explicitly stress-test the trust mechanism rather than assume it's solid because it "exists."

**Steps:**
1. Audit every conclusion-producing code path (graph edges, impact findings) for evidence completeness; close any gaps found.
2. Implement the clickable evidence-citation UI end-to-end (`EvidenceCitation` component jumping from a claim to the exact graph node + underlying file/line).
3. Add confidence-based visual weighting throughout the UI (low-confidence edges rendered distinctly, per Principle P3).
4. Add an "analysis coverage" view — what fraction of files parsed successfully, what was skipped and why (`§6.3 AnalysisRun.coverage_summary`), surfaced in the product, not just internal logs.

**Testing:** The evidence-coverage lint check (Phase 4) becomes a hard CI gate; add tests specifically asserting confidence propagates correctly through traversal (a 3-hop finding should show meaningfully lower confidence than a 1-hop finding).
**Acceptance criteria:** Every user-facing claim in the Architecture Explorer and Impact Report is clickable through to concrete evidence; analysis coverage/gaps are visible, not hidden.
**Demo outcome:** "Click any claim — here's exactly why Fluxora believes it." This phase is what separates Fluxora from "a chatbot attached to GitHub" (per the product thesis).
**Dependencies:** Phase 6.
**Risks:** Low — mostly a polish/rigor pass on existing infrastructure.

---

## Phase 8 — Simulation

**Goal:** Rule-based scenario propagation.

**Steps:**
1. Implement `Scenario`, `Simulation`, `SimulationResult` tables.
2. Design and implement the initial rule table (infra-unavailable and latency-degradation rules only, per MVP scope — `02-product-scope.md`).
3. Implement the Simulation Engine (`§5.10`, propagation loop with convergence check, `04-system-architecture-diagrams.md §4.7`).
4. Implement `POST /scenarios`, `POST /scenarios/:id/run`, `GET /simulations/:id`.
5. Implement simulation-mode overlay in the frontend (state-colored graph, assumptions panel).
6. Rule-table unit tests (`12-testing-strategy.md §12.1`) — build alongside the rule table, not after.
7. Validate against the golden-fixture repo with a hand-designed scenario and manually sanity-checked expected propagation (Completed — Global Step 58, golden simulation test suite and ADR-012).

**Database changes:** `Scenario`, `Simulation`, `SimulationResult`.
**Testing:** Rule-isolation tests + full-scenario tests against synthetic and golden-fixture graphs.
**Acceptance criteria:** A rule-based scenario produces internally consistent propagation matching the rule table's logic, with every state change linked to evidence (which edge/rule caused it).
**Demo outcome:** "What happens if the payments API goes down?" — animated propagation across the real graph.
**Dependencies:** Phase 7 (relies on mature evidence infrastructure).
**Risks:** Rule table oversimplifying real failure dynamics. *Mitigation:* rules explicitly surface their assumptions (`§5.10`) rather than presenting output as certain — this is a feature of the design, not a gap to hide.

---

## Phase 9 — AI reasoning

**Goal:** Ground the deterministic outputs in natural-language explanation.

**Steps:**
1. [x] Implement the Model Gateway (`§9.2`) with Claude integration, retry/fallback logic, cost/latency logging (Global Step 59).
2. [x] Implement the Context Assembler (`§9.4`) for the impact-explanation task type first (Global Step 60).
3. [x] Implement structured-output schemas + the Validator (`§9.6`), including the grounding check against the evidence-id manifest (Global Step 61).
4. [x] Wire impact-analysis completion → AI explanation generation → `AIExplanationPanel` in the UI (Global Step 62).
5. [x] Repeat 2–4 for simulation narration (Global Step 63).
6. [x] Implement the tool-calling free-form chat interface (`§9.5`) with the `query_graph`/`get_evidence`/`run_simulation` tool set (Global Step 64).
7. [x] Build the initial AI evaluation suite (`12-testing-strategy.md §12.5`) against the golden-fixture repo's impact analyses, establish baseline groundedness/hallucination-rate metrics (Global Step 65).
8. [x] Implement the deterministic-fallback explanation path for when AI generation fails validation after retries (Global Step 66).

**Database changes:** `AIAnalysis`.
**AI work:** the bulk of this phase — prompt template design per task type, schema design, eval-suite construction.
**Testing:** AI eval suite as the primary acceptance gate for this phase, not just unit tests.
**Security:** Prompt-injection mitigations (`11-security-architecture.md §11.9`) implemented and specifically tested (adversarial fixture: a repo with injection-attempt content in a comment/README, assert the AI layer's factual claims are unaffected).
**Acceptance criteria:** AI explanations for the golden-fixture repo's impact analyses pass the groundedness/hallucination-rate eval thresholds (`12-testing-strategy.md §12.5`); an adversarial prompt-injection fixture does not alter factual output.
**Demo outcome:** The full MVP loop, narrated: "Here's what this PR affects, and here's why, in plain English, with every claim clickable to evidence." **This is the MVP-complete milestone.**
**Dependencies:** Phase 8 (needs both impact and simulation results to narrate).
**Risks:** This is the highest-risk phase for the product's core trust proposition. *Mitigation:* the entire architecture (P1, P2, §9.4, §9.6) exists specifically to de-risk this phase — treat any eval-suite regression here as a release blocker, not a nice-to-fix.

---

## Phase 10 — Runtime telemetry (post-MVP)

**Goal:** Connect real observability data to ground/enrich the static graph.

**Steps (high-level, this phase is intentionally less granular since it follows MVP validation):**
1. [x] Implement `TelemetrySource`, `Observation` tables (Global Step 67 — Migration 0029, `@fluxora/shared-types` & `@fluxora/db` persistence foundation; ingestion/correlation deferred to Steps 68+).
2. [x] Build an OpenTelemetry-compatible ingestion endpoint; map incoming trace/metric data to existing `GraphNode`s where identifiable (service-name matching, with confidence, since this mapping is itself imperfect and should be evidence-tagged like everything else). (Global Step 68 — `POST /api/v1/telemetry/sources/:id/ingest`, deterministic `service.name` correlation, `EvidenceWriter` `telemetry_correlation` provenance).
3. [x] Use runtime-observed call data to *upgrade* the confidence of statically-inferred edges (an edge seen both in static analysis and in real traffic gets `provenance: runtime-observed` and higher confidence) and to *surface* dynamically-only-discoverable edges static analysis missed (flagged distinctly, since they weren't code-verified). (Global Step 69 — Migration `0031`, `runtime_edge_enrichments`, deterministic span reconstruction & bounded confidence policy `runtime-enrichment-v1`, `EvidenceWriter` `runtime_edge_enrichment` provenance, `POST /api/v1/graph/query` enrichment fields, and `telemetry.enrich` worker).
4. [x] Feed real latency/error-rate data into the Simulation Engine's rule table as optional overrides to the static assumptions (e.g., "this call has historically had a circuit breaker trip N times" informs the propagation rule more accurately than the static "no fallback detected" default). (Global Step 70 implements opt-in runtime telemetry evidence enrichment via `runtime-simulation-v1` and `use_runtime_telemetry`; Global Step 71 adds Migration 0032, OTLP `fluxora.dependency.service` and `metric.unit` preservation, deterministic `fluxora.circuit_breaker.trip_count` correlation/deduplication, opt-in `runtime_telemetry.enable_rule_overrides` in-memory `calls.circuit_breaker` rule-input overlays under `runtime-circuit-breaker-override-v1`, and `EvidenceWriter` provenance while preserving static graph truth and `ADR-024`.)

**Acceptance criteria:** Connecting a real OTel-instrumented service measurably improves graph confidence and simulation realism versus static-only analysis, without ever making telemetry a silent source of *new unverified* claims — it's additive evidence, following Principle P2/P3 exactly like every other evidence source.
**Dependencies:** Phase 9 (MVP complete).
**Risks:** Telemetry data volume/cost; service-name-to-node mapping ambiguity. *Mitigation:* confidence-scored mapping, human-correctable in the UI.

---

## Phase 11 — Production hardening

**Goal:** Everything needed to run this for real, multi-tenant customers at meaningful scale.

**Steps:**
1. [x] Load-test the analysis pipeline against large real-world repositories (not just the golden fixtures); tune worker sizing and depth/size caps against real data. (Global Step 72 — opt-in `bench:analysis` harness, multi-process `JobWorker` concurrency benchmark, `persistGraphBuild` PostgreSQL persistence benchmark with per-workload provenance and RLS/count assertions, boundary/depth/resource-guard validation in `apps/workers/src/benchmarks/`, and production `worker_threads` job lease renewal via Migration `0033` / `ADR-026`, load-tested against `shadcn-ui/taxonomy`, `nestjs/nest`, and `typeorm/typeorm`, documented in `15-scaling-strategy.md`, `ADR-025`, and `ADR-026`; `10,000`-file / `100 MiB` upper-bound execution remains untested.)
2. [x] Implement the incremental-analysis optimization (`16-cost-model.md §16.3`). (Global Step 73 — SHA-256 content-diff & reverse-dependency invalidation, versioned tenant/repo/snapshot/run-scoped per-file cache artifacts in `ObjectStorageClient`, `getLatestCompletedAnalysisRunForRepository` & `hasNewerCompletedAnalysisRunForSnapshot` under PostgreSQL RLS, safe full-analysis fallbacks, transactional `repository.ingest` -> `repository.analyze` job handoff via `createRepositorySnapshotAndEnqueueAnalysis` and Migration `0036`, `createRepositoryAnalyzeHandler` registered in `createDefaultJobHandlers`, atomic `persistGraphBuildTx` + `FOR NO KEY UPDATE` per-repository finalization lock, 100% semantic parity verified on synthetic fixtures and `shadcn-ui/taxonomy`, end-to-end `JobWorker` + PostgreSQL + RLS + `ObjectStorageClient` integration tests in `apps/workers/src/analyze/`, and Step 73 prompt archive / interview guide in `prompts/cursor or gemini/phase-11/phase-11-step-73-archive.md` and `learning/interviews/73. Step 73 Incremental Analysis Optimization Interview CheatSheet.md`.)
3. [x] Implement read-replica routing for graph-query traffic (`15-scaling-strategy.md §15.2`). (Global Step 74 — optional `READ_REPLICA_DATABASE_URL` pool lifecycle with bounded `max`/timeouts, safe idle-pool `error` listeners, and graceful `closePool()` shutdown, explicit `withRoutedTenantRead` & `BEGIN READ ONLY` `withTenantReadOnly` routing, `WeakSet`-backed `assertPrimaryPool` write guard including `EvidenceWriter.writeEvidence` / `writeEvidenceBatch`, Migration `0037_read_replica_role.sql` fail-closed prerequisites & least-privilege `fluxora_read_replica` grants under `FORCE ROW LEVEL SECURITY`, bounded single-attempt transient fallback to primary, `@fluxora/observability` routing metrics, production integration and routing regression tests in `apps/api/src/http/graph-query.ts` and `apps/workers/src/ai/chat/tools.ts`, unit/migration/PostgreSQL integration tests in `packages/db/src/routing.test.ts`, `packages/db/src/pool.test.ts`, `packages/db/src/migrate/read-replica-role-migration.test.ts`, and `packages/db/src/read-replica.integration.test.ts`, and Step 74 documentation, prompt archive, and interview guide.)
4. [ ] Full security review pass against `11-security-architecture.md` as a checklist; penetration-test the sandboxed analysis execution path specifically. (Global Step 75 — code-level remediations & penetration tests implemented and hardened: secret-stripped `--max-old-space-size` `SIGKILL`-terminable analysis subprocess with abort/cleanup race fixes, bounded config validation, and runtime untrusted-output schema validation in `apps/workers/src/analyze/sandbox.ts`; pre-strip archive path/compression/metadata/duplicate hardening in `apps/workers/src/ingest/archive.ts`; iterative Tree-sitter traversal; separated `READ_ROLES`/`MUTATION_ROLES`/`ADMIN_ROLES` API RBAC checks in `apps/api/src/auth/rbac.ts`; transactional durable audit logging + explicit role-prerequisite `0038_audit_log.sql` migration; expanded log redaction, Redis key-delimiter validation, and AI orchestrator limit clamping; **remains `[ ]` / NOT READY FOR PRODUCTION** because OS-level container/network/filesystem sandboxing per §11.7 and KMS envelope encryption per §11.2/§11.3 are not yet deployed or verified.)
5. [x] Build out cost dashboards (`16-cost-model.md §16.6`) and per-organization rate limiting enforcement. (Global Step 76 — tenant-scoped `BEGIN READ ONLY` + PostgreSQL RLS cost aggregation in `packages/db/src/repositories/cost.ts`, `DefaultModelPricingRegistry` preservation + worker `costUnavailable` metadata in `apps/workers/src/ai/`, configurable infrastructure rates without invented prices, owner/admin-only `GET /api/v1/costs` + `/dashboard/costs` UI, atomic Redis Lua `incrementWithWindow` in `packages/infrastructure`, fail-closed per-organization rate limiting across expensive API routes with `Retry-After` / OTLP `RESOURCE_EXHAUSTED`, bounded OTel metrics, and unit/PostgreSQL RLS/API/web tests.)
6. [x] Formalize on-call/alerting thresholds from the observability metrics already being collected since Phase 1. (Global Step 77 — resolved worker OpenTelemetry SDK bootstrap gap via `apps/workers/src/telemetry.ts`, `apps/workers/src/shutdown.ts`, `apps/workers/src/run.ts`, `apps/workers/package.json`, and `apps/workers/src/telemetry.test.ts` reusing `@fluxora/observability`; verified actual metric call sites across AI gateway, DB routing/pool, and rate limiting; formalized provisional alert matrix, severity model, critical runbooks, and explicit observability/alert-delivery coverage gaps in `docs/operations/on-call-alerting.md` and `docs/architecture/13-deployment-architecture.md`; production alert evaluation and paging remain unprovisioned/external.)
7. [x] Disaster-recovery drill: restore from backup, replay job queue from outbox, verify data consistency. (Global Step 78 — Migration `0039_outbox_replay_ledger.sql`, `packages/db/src/repositories/outbox-replay.ts` with explicit `repository.indexed` -> `repository.analyze` allowlist, isolated local DR drill `scripts/disaster-recovery/drill.ts` using `pg_dump`/`pg_restore` + `FilesystemObjectStorage` SHA-256 verification + `JobWorker` + `fluxora_app`/`fluxora_worker` RLS verification; chronological isolated local-drill RTOs: `4,948 ms` original drill [historical, `2,872 ms` `pg_restore`], `4,861 ms` first corrective drill [historical], and `4,782 ms` latest successful end-to-end drill [`2026-12-13`] on PostgreSQL `18.6` with `234,210`-byte archive, `461` archive TOC entries, `3` snapshot objects verified, `39` schema migrations, `1` recovered job processed, `0` duplicate job/event keys, `0` invalid running leases, `0` inconsistent job timestamps, `fluxora_app` and `fluxora_worker` RLS verified, `2,650 ms` restore-only duration, `1,423 ms` backup duration, `1,431 ms` fixture-to-backup-completion elapsed time, and `localRpoMeasured: false`; documented in `docs/operations/disaster-recovery.md`. Production guarantees, scheduled backups, PITR, and S3 versioning/CRR remain unconfigured.)

**Acceptance criteria:** The system survives a load test at ~10x the expected initial customer volume without correctness regressions; security checklist fully passed; DR drill succeeds within target RTO/RPO.
**Dependencies:** Phase 10 (or can run partially in parallel with it).
**Risks:** Standard production-readiness risks; mitigated by treating this as a dedicated phase with explicit acceptance criteria rather than "hardening as we go."

---

## Phase 12 — Production Readiness & Launch (Pre-AWS Engineering & Local Verification)

**Goal:** Close every P0 launch blocker and P1 operational/validation gap at the **cloud-independent application, container, IaC-definition, and local-verification layer** so Fluxora is ready for post-Step-96 AWS provisioning under [`ADR-027`](ADR-027-production-architecture.md) and [`docs/operations/production-readiness-assessment.md`](../operations/production-readiness-assessment.md).

**Non-Negotiable Sequencing & Invariants:**
- **All 96 Global Steps (Phase 12 Steps 79–91 + Phase 13 Steps 92–96) MUST complete before beginning AWS provisioning or live AWS integration.**
- **Before Global Step 96 (`$0.00` AWS spend):** No AWS infrastructure provisioning, no paid AWS resources, no live AWS KMS integration, no live ECS/Fargate deployment, no AWS-dependent production integration, and no AWS experiments that create billable resources. Steps 80–91 deliver cloud-independent application abstractions, security controls, local providers, deterministic/adversarial tests, simulations, and statically validated IaC/container definitions.
- **Remediation Dependencies (A, B, C):**
  - **Remediation A (Secure Broker/Task Auth — Step 82)** & **Remediation B (Untrusted Analysis Workload Isolation — Step 82):** Workload isolation requires zero-credential execution in the `analysis` boundary, which depends on secure task-specific broker/task mutual authentication so no reusable bearer secrets or inherited credentials are needed in `containerOverrides`.
  - **Remediation C (Envelope Encryption — Step 83)** & **Remediations A/B:** Trusted broker/worker credential protection (`telemetry_sources`, GitHub/LLM secrets) depends on the cloud-independent `KeyProvider` / envelope encryption contract, and least-privilege key-use authorization explicitly excludes the isolated `analysis` workload from any key-provider access.
- Historical steps 1–78 remain intact. Deterministic core, `EvidenceWriter`, and `FORCE ROW LEVEL SECURITY` invariants remain unchanged.

**Steps:**

1. **Global Step 79 — `ADR-027`: Production Architecture and Infrastructure Decisions:**
   - **Objective:** Establish the complete, evidence-backed production architecture, three-option comparison, AWS credit budget ($195 ceiling / $156 planned / $39 reserve), workload cost models, health-check contract, and measurable launch gates before provisioning or coding cloud integrations.
   - **Files/Packages:** `docs/architecture/ADR-027-production-architecture.md`, `docs/architecture/18-decision-log.md`, `docs/architecture/17-implementation-roadmap.md`, `docs/operations/production-readiness-assessment.md`, `docs/DESIGN.md`.
   - **Scope / Non-Goals:** Architecture research, cost modeling, and roadmap finalization only; **no** AWS provisioning, Paid Plan upgrades, or application code changes.
   - **Dependencies:** Completed production-readiness assessment (`docs/operations/production-readiness-assessment.md`) and Step 78 DR baseline.
   - **External Infrastructure:** None provisioned (owner review/approval required for `ADR-027` items).
   - **Estimated AWS Credit Consumption:** `$0.00` (research & documentation only).
   - **Estimated Operating-Cost Impact:** Establishes Option B (~$224.73/mo Small Initial Prod ARM baseline in `us-east-1`, vs. ~$260.74/mo in `ap-south-1`, post-credits).
   - **Acceptance Criteria:** `ADR-027` authored with `Proposed` status for all 23 decisions, credit/plan restrictions documented, and all 96 Global Steps finalized without duplicates or gaps.
   - **Security Invariants:** Preserves deterministic core, `EvidenceWriter`, `FORCE RLS`, and zero credential exposure.
   - **Test / Verification Commands:** `git diff --check`.
   - **Operational Verification:** Architecture & budget review sign-off by owner.
   - **Completion Evidence:** Merged `ADR-027-production-architecture.md` and updated roadmap/audit docs.

2. **Global Step 80 — Production IaC, IAM & Network Policy Definitions (Pre-AWS Static Validation Only):**
   - **Objective:** Author reproducible Terraform IaC modules (`envs/staging`, `envs/production`, `scripts/teardown-staging.ps1`) defining VPC/private subnets, S3 Gateway Endpoint, Route 53 Resolver DNS Firewall, Fargate 1.4+ VPC Interface Endpoints (`ecr.api`, `ecr.dkr`, `logs`), ALB/WAF, least-privilege IAM Task/Execution Roles (`ecs:RunTask`/`ecs:DescribeTasks` scoped to Trusted Broker), ECR, RDS PostgreSQL 18 (`fluxora_app`, `fluxora_worker`, `fluxora_read_replica`, `fluxora_queue`), ElastiCache Valkey, and S3 buckets—validated **statically only** (`$0.00` AWS spend).
   - **Files/Packages:** `infra/` (Terraform modules + `envs/staging` + `envs/production` + `scripts/teardown-staging.ps1`), `docs/architecture/13-deployment-architecture.md`.
   - **Scope / Non-Goals:** Static IaC, IAM, and network policy definitions + `terraform validate`/`tfsec`/`checkov`; **no** `terraform apply`, **no** AWS account provisioning, and **no** billable resources before Step 96.
   - **Dependencies:** Global Step 79 (`ADR-027`).
   - **External Infrastructure:** None provisioned before Step 96 (AWS apply deferred to Post-Step-96 AWS Phase).
   - **Estimated AWS Credit Consumption:** `$0.00` before Step 96 (post-Step-96 Staging validation estimated at `~$5.00`).
   - **Estimated Operating-Cost Impact:** Models base VPC/RDS/Valkey/ALB footprint (~$155/mo in Prod Multi-AZ; incurred only post-Step-96).
   - **Acceptance Criteria:** `terraform fmt -check`, `terraform validate`, and `tfsec`/`checkov` pass locally with 0 high/critical findings.
   - **Security Invariants:** Private data-tier subnets (no public RDS/Valkey), zero long-lived IAM keys, `FORCE RLS` runtime roles non-superuser.
   - **Test / Verification Commands:** `terraform fmt -check`, `terraform validate`, `tfsec .` / `checkov`.
   - **Operational Verification:** Deferred to Post-Step-96 AWS Phase (Staging `terraform apply` + resource inventory + `teardown-staging.ps1`).
   - **Completion Evidence:** Clean local IaC validation and security scan logs.
   - **Status (`[x]` — Final Acceptance Review Passed; Deferred Future Dependencies Tracked):** `infra/` modules, `envs/staging`, `envs/production`, and `scripts/teardown-staging.ps1` (fixed `$PSScriptRoot` default in `param()` body; preview mode verified local-only `exit 0` and `-Execute` / production guards fail-closed `exit 1`) verified statically (`$0.00` AWS spend): `terraform fmt -check -recursive infra/`, `terraform validate` (`staging` & `production`), `.terraform.lock.hcl` (`windows_amd64` + `linux_amd64`, `hashicorp/aws v5.100.0`), PowerShell AST parse (`0` errors), and `git diff --check` all **passed**. `ecs:DescribeTasks` is scoped to `arn:aws:ecs:<region>:<account>:task/<cluster>/*` + `ecs:cluster` condition; CloudWatch Logs IAM policies (`trusted_execution`, `analysis_execution`, `flow_logs_permissions`, `logs_endpoint`) are narrowed to explicit Fluxora service/VPC log groups and `:log-stream:*` (`aws_cloudwatch_log_group.flow_logs.arn` for `logs:DescribeLogStreams`, and an isolated `Resource: "*"` statement for `logs:DescribeLogGroups` per AWS CloudWatch Logs Service Authorization Reference); `read_replica` enforces `deletion_protection = var.deletion_protection`; `waf_logs` wires `kms_key_id = var.kms_key_arn`; `db_engine_version` (`18.7`) and `cache_engine_version` (`8.1` / `valkey8`; `8.2` assessed as compatible `valkey8` minor upgrade; `9.1`/`valkey9` deferred pending app compatibility) are explicit environment variables. Raw scanner outputs and 59 individual triage records (`original_severity: null` preserved for Checkov) are in `infra/evidence/`: `checkov` (`3.4.15`) reports `488 passed, 30 failed, 0 skipped` (`0` unresolved High/Critical Step 80 defects; `CKV_AWS_356` High resolved in Step 80; `CKV2_AWS_5` has 3 verified cross-module false positives [`alb`, `database`, `cache`] and 5 deferred to **Steps 81–82**; `CKV_AWS_21`/`144`/`CKV2_AWS_61` deferred to **Step 87**; `CKV_AWS_118`/`91`/`18`/`CKV2_AWS_62` deferred to **Steps 86–87**; `CKV_AWS_378` tracked to **Step 84**/Post-Step-96; staging cost defaults to Post-Step-96; `CKV_AWS_260`/`CKV2_AWS_76` intentional/mitigated). `tfsec` (`v1.28.14`, SHA256-verified) ran on `envs/staging` (`14` findings) and `envs/production` (`12` findings) with all 6 `HIGH` findings independently assessed as `Info` (intentional public WAF/TLS-1.3 ALB and CloudWatch Logs stream scoping), while `tfsec infra/ --force-all-dirs` **failed with panic** (`panic: value is unknown` in `defsec v0.84.1` on standalone `modules/storage`). Production readiness remains `false` pending Steps 81–96 and Post-Step-96 AWS provisioning.

3. **Global Step 81 — Production Containerization, Local Image Security & Next.js Security Configuration:**
   - **Objective:** Build hardened, reproducible non-root multi-stage container images for API, Web, Workers, and Analysis Sandbox, plus `apps/web/next.config.ts` production security headers (`standalone` output, CSP, HSTS, `X-Frame-Options`, `X-Content-Type-Options`), verified locally (`$0.00` AWS spend).
   - **Files/Packages:** `apps/api/Dockerfile`, `apps/workers/Dockerfile`, `apps/web/Dockerfile`, `apps/web/next.config.ts`, `.dockerignore`, `package.json`.
   - **Scope / Non-Goals:** Local container builds, non-root UID enforcement, local Trivy vulnerability scanning, and Next.js security headers; **no** ECR push or Fargate deployment before Step 96.
   - **Dependencies:** Global Steps 79, 80.
   - **External Infrastructure:** None before Step 96 (ECR push & Fargate smoke boot deferred to Post-Step-96 AWS Phase).
   - **Estimated AWS Credit Consumption:** `$0.00` before Step 96 (post-Step-96 ECR/Fargate smoke estimated at `~$1.00`).
   - **Estimated Operating-Cost Impact:** `$0.00` before Step 96.
   - **Acceptance Criteria:** All images build deterministically locally, run as non-root (`id -u != 0`), contain zero `.env` files/secrets, and pass local Trivy high/critical scan.
   - **Security Invariants:** Secrets never baked into image layers (`13-deployment-architecture.md §13.6`).
   - **Test / Verification Commands:** `docker build`, `trivy image`, `pnpm build`, `pnpm typecheck`, `pnpm lint`.
   - **Operational Verification:** Deferred to Post-Step-96 AWS Phase (ECR push + Staging Fargate smoke boot).
   - **Completion Evidence:** Passing local container build logs, Trivy scan output, and non-root UID assertion.
   - **Status (`[x]` — Local Builds, Security Headers & Trivy Scans Passed in WSL; Live Multi-Service Runtime & Post-Step-96 AWS Deferred):** Authored `.dockerignore`, `apps/api/Dockerfile`, `apps/workers/Dockerfile` (separate `analysis-sandbox` and `workers` targets), `apps/web/Dockerfile`, `apps/web/next.config.ts` (`output: "standalone"`, `outputFileTracingRoot`, CSP, HTTPS-gated HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`), `apps/web/src/security/headers.ts`, `apps/web/src/security/headers.test.ts`, `@fluxora/evidence` (`packages/evidence`), `projection.ts`, `analysis.ts`, and `tar@^8.1.9` / `next@16.5.2` / `sharp@0.35.6` upgrades (`$0.00` AWS spend). Remediated Alpine `3.25.1` `CVE-2026-124747` (`busybox`, `busybox-binsh`, `ssl_client` `1.38.0-r9` -> `1.38.0-r13`, fixed in `>= 1.38.0-r12`) in the shared `base` stage of all three Dockerfiles via `apk add --no-cache --upgrade busybox busybox-binsh ssl_client` while retaining the pinned `node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f` multi-platform index digest (since no newer official `node:24-alpine` digest was available). Reproducibility scope: base-image identity is digest-pinned and application dependencies are lockfile-pinned via `pnpm-lock.yaml` (`--frozen-lockfile`), whereas those three Alpine packages resolve dynamically at build time (verified `1.38.0-r13` in all four final images), so the build is **not** full bit-for-bit reproducible (nor is bit-for-bit reproducibility required by Step 81). Local `pnpm build`, `pnpm lint`, `pnpm lint:evidence`, `pnpm typecheck`, and `@fluxora/web` tests (`21` files, `330` tests) **passed**. In Ubuntu 24.04.1 WSL, all four images (`fluxora-api:step81`, `fluxora-web:step81`, `fluxora-workers:step81`, `fluxora-analysis-sandbox:step81`) rebuilt sequentially, verified non-root `fluxora` (`UID 10001`), zero `.env*` files, and `1.38.0-r13` BusyBox packages in each final image, and passed Trivy `HIGH,CRITICAL` (`0` findings) and secret (`0` findings) scans within selected scope (noting Yarn `v1.22.22` remains in `node:24-alpine` base); `fluxora-web:step81` returned `HTTP/1.1 307` -> `/sign-in` with CSP/security headers on `127.0.0.1:3100/login` (with dummy Clerk env; real Clerk auth not verified), and `analysis-sandbox` passed a representative synthetic TypeScript `stdin`/`stdout` smoke test. Live multi-service boot of `api`/`workers` against RDS/Redis/S3/Clerk, enforced runtime sandbox isolation (Step 82), and Post-Step-96 AWS ECR/ECS deployment remain explicitly deferred. Documentation reorganized into `learning/notes/81.*`, `learning/interviews/81.*`, `prompts/cursor or gemini/phase-12/phase-12-step-81-archive.md`, and `learning/implementations/phase-12/step-81-*.md`.

4. **Global Step 82 — Remediation A & B: Secure Broker/Task Auth & Untrusted Analysis Workload Isolation (Pre-AWS):**
   - **Objective:** Split worker pools (`FLUXORA_WORKER_POOL`: `ingest`, `analysis`, `impact`, `simulation`, `ai`) and implement **Remediation A** (cloud-independent `BrokerAuthProtocol` mutual-authentication bootstrap replacing reusable `FLUXORA_TASK_TOKEN` env overrides, binding task identity to `organizationId`/`taskId`/`workloadType`/permitted operations, short-lived credentials, atomic replay prevention & revocation, credential redaction/logging restrictions) and **Remediation B** (isolated `analysis` execution boundary with no shared process/boundary with trusted API/broker/workers, non-privileged execution, read-only base filesystem where feasible, bounded `/tmp/analysis` scratch, CPU/memory/process-count/output/`<= 16 MiB`/time limits, strict egress policy contracts, zero inherited credentials, reliable termination/cleanup, and fail-closed production guard).
   - **Files/Packages:** `apps/workers/src/analyze/sandbox.ts`, `apps/workers/src/analyze/sandbox-worker.ts`, `apps/workers/src/analyze/broker-auth.ts` (new), `apps/workers/src/handlers.ts`, `apps/workers/src/run.ts`, `apps/workers/src/analyze/sandbox-pentest.test.ts`.
   - **Scope / Non-Goals:** Application-level broker/task auth protocol, worker pool separation, and local/Docker adversarial verification; **does not** alter Phase 3 AST parsing semantics, and **does not** claim local tests prove deployed Fargate microVM/VPC isolation (live Fargate/VPC/DNS Firewall validation is deferred to Post-Step-96 AWS Phase).
   - **Dependencies:** Global Steps 80, 81 (and coordinates with Step 83 `KeyProvider` least-privilege exclusion so `analysis` has zero key-provider access).
   - **External Infrastructure:** None before Step 96 (ECS Fargate `analysis` task, SG allowlisting, and Route 53 DNS Firewall deferred to Post-Step-96 AWS Phase).
   - **Estimated AWS Credit Consumption:** `$0.00` before Step 96 (post-Step-96 Fargate adversarial runs estimated at `~$2.50`).
   - **Estimated Operating-Cost Impact:** `$0.00` before Step 96.
   - **Acceptance Criteria:** Local security tests pass for **forged identity, cross-tenant access, replay, expiry, and revocation** (Remediation A); local/containerized adversarial tests pass for **filesystem access, process isolation, network access, resource exhaustion, and cross-tenant isolation** (Remediation B); `repository.analyze` fails closed in `NODE_ENV=production` if OS isolation is unverified.
   - **Security Invariants:** Customer repository code is never executed (`AGENTS.md §6`); `EvidenceWriter` and `FORCE RLS` preserved; zero reusable bearer tokens in env overrides.
   - **Test / Verification Commands:** `pnpm --filter @fluxora/workers test`, `sandbox-pentest.test.ts`, local Docker `--network=none` + `--read-only` adversarial tests.
   - **Operational Verification:** Deferred to Post-Step-96 AWS Phase (live Staging ECS Fargate `analysis` task escape & DNS Firewall verification).
   - **Completion Evidence:** Passing local broker-auth security tests and containerized adversarial test report (explicitly scoped as local/application verification).
   - **Status (`[x]` — Local/Application, PostgreSQL Direct LOGIN & WSL Docker Verification Passed; Live AWS/RDS/Fargate Deferred to Post-Step-96):** Implemented `FLUXORA_WORKER_POOL` (`ingest`, `analysis`, `impact`, `simulation`, `ai`) in `apps/workers/src/pools.ts`, atomic PostgreSQL claiming (`0040` `fluxora_claim_next_job_for_types`), forward-only pool isolation & scoped broker revocation (`0042`), final DB identity hardening (`packages/db/migrations/0043_worker_pool_login_and_legacy_role_retirement.sql`) enabling `LOGIN NOINHERIT` for all five pool roles without embedded passwords, retiring legacy `fluxora_worker` (`NOLOGIN NOINHERIT`, revoking `EXECUTE` on claim and broker auth functions), and making `fluxora_claim_next_job_for_types` fail closed (`42501`) on unrecognized callers, and worker-pool lifecycle authorization (`packages/db/migrations/0044_worker_pool_lifecycle_authorization.sql` + forward-only remediation `packages/db/migrations/0045_strict_worker_lifecycle_identity.sql` + `0046_lifecycle_resolver_internal_only.sql`) binding `fluxora_complete_job`, `fluxora_fail_job`, `fluxora_retry_failed_job`, and `fluxora_renew_job_lease` exclusively to authenticated `session_user` + `FOR UPDATE` row-locked job-type authorization—removing the `fluxora_rls_test` bypass and `current_setting('role')` fallback, revoking lifecycle `EXECUTE` from `fluxora_rls_test`, `fluxora_worker`, and `PUBLIC`, auditing all five pool roles' attributes/memberships, and verifying all `28` authorized operations and `112` cross-pool rejections with per-operation zero-mutation proofs using pre-provisioned `WORKER_<POOL>_DATABASE_URL` direct `LOGIN` connections (no cluster-wide password mutation). Extended `packages/db/src/testing/test-database.ts` (`setupIsolatedTestDatabase`, `cleanupOrphanTestDatabases`) with unique `fluxora_it_YYYYMMDD_<12hex>` databases per suite, deterministic session-level advisory locks, `public.fluxora_test_db_ownership` marker verification, non-`FORCE` teardown, and safe orphan cleanup, and migrated `analyze-e2e.integration.test.ts` (`10/10`) and `lease-renewal.integration.test.ts` (`6/6`) off `prepareBenchDatabase()` (`fluxora_step72_bench_test` remains separate for Step 72 benchmarks). Updated `verifyWorkerDatabaseIdentity` (`packages/db/src/config.ts`) to require `session_user = current_user = expectedRole`, `LOGIN`, `NOINHERIT`, and zero `fluxora_queue`/`fluxora_worker`/cross-pool memberships; removed legacy all-pools startup and `WORKER_DATABASE_URL` fallback from `apps/workers/src/run.ts`; blocked `FLUXORA_DATABASE_ROLE` overrides in production and pool mode (`packages/db/src/tenant.ts`); and documented interactive local `\password` provisioning in `.env.example` and `docs/architecture/13-deployment-architecture.md` (live AWS RDS/Secrets Manager credentials deferred to Post-Step-96, `$0.00` AWS spend; local tests do not prove hardware attestation or independent container identity verification).

5. **Global Step 83 — Remediation C: Envelope Encryption Interface, Local Test Provider & Secrets Client Wiring (Pre-AWS):**
   - **Objective:** Implement **Remediation C** via a cloud-independent `KeyProvider` / `EnvelopeEncryptor` interface in `packages/infrastructure`, AES-256-GCM authenticated encryption (`kms:v1:...`), per-operation DEK generation & encrypted-DEK storage contract, tenant/resource-bound AAD (`organizationId`, `resourceType`, `purpose`, `keyVersion`), key identifier/metadata tracking, key rotation & `re-encrypt` strategy, least-privilege key-use authorization contract (excluding `analysis`), plaintext DEK zeroing, fail-closed handling of unavailable providers/failed decryption/tampered ciphertext, a deterministic `LocalTestKeyProvider` for local testing (explicitly **not** proof of AWS KMS integration), and wire `SecretsClient` bootstrap into API/workers (skipping `.env` in production).
   - **Files/Packages:** `packages/infrastructure/src/kms/` (new), `packages/infrastructure/src/secrets/`, `packages/db/src/repositories/telemetry.ts`, `apps/api/src/server.ts`, `apps/api/src/env.ts`, `apps/workers/src/run.ts`, `apps/workers/src/env.ts`, `apps/workers/src/ai/config.ts`.
   - **Scope / Non-Goals:** Cloud-independent envelope encryption, `LocalTestKeyProvider`, rotation CLI/utility, cryptographic `audit_log` events, and `SecretsClient` startup wiring; **no** live AWS KMS CMK provisioning or AWS Secrets Manager API calls before Step 96.
   - **Dependencies:** Global Step 80 (IAM/key-policy contracts) and coordinates with Step 82 (least-privilege exclusion of `analysis` pool).
   - **External Infrastructure:** None before Step 96 (AWS KMS CMK & AWS Secrets Manager deferred to Post-Step-96 AWS Phase).
   - **Estimated AWS Credit Consumption:** `$0.00` before Step 96 (post-Step-96 KMS/Secrets validation estimated at `~$5.40`).
   - **Estimated Operating-Cost Impact:** `$0.00` before Step 96.
   - **Acceptance Criteria:** `telemetry_sources.connection_config` encrypts/decrypts via `EnvelopeEncryptor` + `LocalTestKeyProvider` with tenant AAD; deterministic tests pass for **wrong-tenant context, incorrect keys, tampering, rotation, and access denial**; API/workers boot cleanly with `SecretsClient` in local tests without `.env`.
   - **Security Invariants:** Plaintext credentials/DEKs never persisted or logged (`11-security-architecture.md §11.2/§11.3`); fail closed on provider outage.
   - **Test / Verification Commands:** `pnpm --filter @fluxora/infrastructure test`, `pnpm --filter @fluxora/db test`, `pnpm typecheck`, `pnpm lint`.
   - **Operational Verification:** Deferred to Post-Step-96 AWS Phase (real AWS KMS CMK encrypt/decrypt, key rotation drill, and `.env`-free Fargate Secrets Manager boot).
   - **Completion Evidence:** Passing local crypto/rotation/access-denial test suite (explicitly scoped as `LocalTestKeyProvider`, not live AWS KMS proof).
   - **Status (`[x]` — Local Envelope Encryption, Telemetry DB Integration & SecretsClient Bootstrap Passed; Live AWS KMS & Secrets Manager Deferred to Post-Step-96):** Implemented cloud-independent `KeyProvider`, `EnvelopeEncryptor` (`kms:v1:...` AES-256-GCM with per-operation 32-byte DEKs, fresh 12-byte IVs, canonical AAD `["fluxora:aad:v1", organizationId, resourceType, purpose, keyVersion]`, and `finally` `fill(0)` DEK zeroing), `LocalTestKeyProvider` (refusing `NODE_ENV=production` and static fallbacks), default-deny `authorizeKeyOperation` / `AuthorizedKeyProvider` (unconditionally excluding `analysis`), and `rotateEnvelope` (`packages/infrastructure/src/kms/`). Added `bootstrapSecretsClient` and `CachedSecretsClient.close()` (`packages/infrastructure/src/secrets/`), skipped `.env` loading in `NODE_ENV=production` in both `apps/api/src/env.ts` and `apps/workers/src/env.ts`, removed silent `ANTHROPIC_API_KEY` env fallback in `apps/workers/src/ai/config.ts`, wired `SecretsClient` into `apps/api/src/server.ts` and `apps/workers/src/run.ts` (never injected into `analysis`), and integrated `createEncryptedTelemetrySource`, `updateEncryptedTelemetrySource`, `decryptTelemetrySourceConfig`, `rotateTelemetrySourceKeysForTenant`, `rotate-telemetry-keys.ts` CLI, and `recordCryptoAuditEvent` into `packages/db` (`$0.00` AWS spend; live AWS KMS CMK and Secrets Manager calls remain deferred to Post-Step-96).

6. **Global Step 84 — TLS in Transit & Encryption-at-Rest Enforcement (Pre-AWS Application Guards):**
   - **Objective:** Enforce production TLS verification (`rejectUnauthorized: true` / RDS CA for PostgreSQL, `rediss://` for Redis) and S3 `ServerSideEncryption: "aws:kms"` + `SSEKMSKeyId` in code, failing closed on insecure endpoints (`$0.00` AWS spend).
   - **Files/Packages:** `packages/db/src/pool.ts`, `packages/db/src/config.ts`, `packages/infrastructure/src/redis/node-redis.ts`, `packages/infrastructure/src/object-storage/s3.ts`, `packages/infrastructure/src/infrastructure.test.ts`.
   - **Scope / Non-Goals:** Application-level fail-closed TLS/SSE checks & unit tests; preserves local unencrypted `docker-compose.yml` dev ergonomics; **no** live AWS RDS/Valkey/S3 calls before Step 96.
   - **Dependencies:** Global Steps 80, 83.
   - **External Infrastructure:** None before Step 96 (Staging RDS TLS, ElastiCache Valkey TLS, and S3 KMS bucket policy deferred to Post-Step-96 AWS Phase).
   - **Estimated AWS Credit Consumption:** `$0.00` before Step 96 (post-Step-96 Staging verification estimated at `~$1.00`).
   - **Estimated Operating-Cost Impact:** `$0.00` before Step 96.
   - **Acceptance Criteria:** `NODE_ENV=production` rejects non-TLS Postgres/Redis URLs in unit tests; `S3ObjectStorage.put` sends `aws:kms` + `SSEKMSKeyId` in mocked/unit tests.
   - **Security Invariants:** `11-security-architecture.md §11.8` encryption in transit and at rest; no URL/credential leakage in errors.
   - **Test / Verification Commands:** `pnpm --filter @fluxora/infrastructure test`, `pnpm --filter @fluxora/db test`, `pnpm typecheck`.
   - **Operational Verification:** Deferred to Post-Step-96 AWS Phase (Staging TLS handshake & S3 `HeadObject` KMS check).
   - **Completion Evidence:** Passing unit tests for fail-closed TLS and S3 SSE parameters.
   - **Status (`[x]` — Pre-AWS Application TLS & SSE-KMS Guards Passed; Live AWS Handshake/HeadObject Deferred to Post-Step-96):** Implemented `resolvePostgresSslOptions` (`packages/db/src/config.ts`, `pool.ts`) enforcing `rejectUnauthorized: true`, explicit TLS `sslmode` (`require`/`verify-ca`/`verify-full`), CA bundle loading (`DATABASE_SSL_CA` / `DATABASE_SSL_CA_PATH` / `PGSSLROOTCERT`), and rejecting `sslmode=disable|allow|prefer|no-verify`, `sslrejectunauthorized=false`, and `NODE_TLS_REJECT_UNAUTHORIZED=0` in `NODE_ENV=production` without leaking credentials in error messages. Implemented `validateRedisConnectionUrl` and `RedisAdapter` TLS enforcement (`packages/infrastructure/src/redis/node-redis.ts`, `apps/api/src/rate-limit/redis.ts`) requiring `rediss://`, `rejectUnauthorized: true`, optional CA (`REDIS_TLS_CA` / `REDIS_TLS_CA_PATH`), and rejecting `NODE_TLS_REJECT_UNAUTHORIZED=0` and non-TLS `redis://` in production. Implemented `S3ObjectStorage` KMS + HTTPS enforcement (`packages/infrastructure/src/object-storage/s3.ts`, `apps/workers/src/ingest/storage-config.ts`), `FilesystemObjectStorage` production prohibition (`packages/infrastructure/src/object-storage/filesystem.ts`), and `githubApiBaseUrl` production `https://` enforcement (`apps/api/src/github/config.ts`, `apps/workers/src/github/config.ts`). Verified via `@fluxora/infrastructure` (`3` files, `32/32`), `@fluxora/db` (`44` files, `572/572`), `@fluxora/api` (`22` files, `269/269`), `@fluxora/workers` (`726/727` on Windows, with the Docker adversarial test independently passing in WSL; no single-environment `727/727` workers run was performed), `pnpm typecheck`, `pnpm lint`, `pnpm lint:evidence`, and `git diff --check` (`$0.00` AWS spend; live RDS/Valkey TLS handshakes and S3 KMS bucket policy checks remain deferred to Post-Step-96).

7. **Global Step 85 — Liveness/Readiness/Dependency Health Checks & Graceful HTTP/WebSocket Drain:**
   - **Objective:** Separate `/livez` (process alive) and `/readyz` (primary DB, Redis, S3 + non-fatal replica lag status), wire `FluxoraWsServer.close()` with bounded drain timeout on `SIGINT`/`SIGTERM`, and add worker health probing (`$0.00` AWS spend).
   - **Files/Packages:** `apps/api/src/http/server.ts`, `apps/api/src/server.ts`, `apps/api/src/ws/server.ts`, `apps/workers/src/run.ts`, `apps/workers/src/shutdown.ts`, `packages/db/src/pool.ts`.
   - **Scope / Non-Goals:** Probe separation, `pg_last_xact_replay_timestamp()` replica lag check, and bounded WS/HTTP drain; preserves existing API auth/RBAC routes.
   - **Dependencies:** Global Steps 80, 81.
   - **External Infrastructure:** None before Step 96 (Staging ALB target-group health checks + ECS `stopTimeout` deferred to Post-Step-96 AWS Phase).
   - **Estimated AWS Credit Consumption:** `$0.00` before Step 96 (post-Step-96 Staging rolling-drain test estimated at `~$1.50`).
   - **Estimated Operating-Cost Impact:** `$0.00` before Step 96.
   - **Acceptance Criteria:** Simulated DB/Redis failure flips `/readyz` to `503` while `/livez` stays `200`; `SIGTERM` closes WebSockets (`1001`) and drains HTTP within 15s in local integration tests.
   - **Security Invariants:** `/readyz` never leaks connection strings, credentials, or stack traces.
   - **Test / Verification Commands:** `pnpm --filter @fluxora/api test`, `pnpm --filter @fluxora/workers test`, `pnpm typecheck`.
   - **Operational Verification:** Deferred to Post-Step-96 AWS Phase (Staging ECS rolling deployment under active HTTP/WS traffic).
   - **Completion Evidence:** Passing local API/WS drain integration tests.
   - **Status (`[x]` — Pre-AWS Health Probes, Replica Lag & Bounded HTTP/WS Drain Passed; Live ECS/ALB Rolling Drain Deferred to Post-Step-96):** Extended `checkReadReplicaHealth` (`packages/db/src/pool.ts`) with `pg_is_in_recovery()` and `pg_last_xact_replay_timestamp()` WAL lag measurement (`inRecovery`, `lagMs`); separated `/livez` and `/readyz` (primary DB, Redis, S3 + non-fatal replica lag, drain-aware `503`, sanitized error reasons) while preserving `/healthz` (`apps/api/src/http/server.ts`, `apps/api/src/rate-limit/limiter.ts`); hardened `FluxoraWsServer.close()` with WebSocket `1001` close and bounded drain timeout (`apps/api/src/ws/server.ts`) and wired `drainApiServer` (`15s` bound) + idempotent `createApiShutdownHandler` on `SIGINT`/`SIGTERM` (`apps/api/src/shutdown.ts`, `apps/api/src/server.ts`); and added worker `/livez`/`/readyz` health probing (`apps/workers/src/health.ts`, `apps/workers/src/run.ts`, `apps/workers/src/shutdown.ts`). Verified via `@fluxora/db` (`44` files, `575/575`), `@fluxora/api` (`23` files, `274/274`), `@fluxora/workers` (`64` files, `730/730`), `pnpm typecheck`, `pnpm lint`, `pnpm lint:evidence`, and `git diff --check` (`$0.00` AWS spend; live ALB/ECS `stopTimeout` rolling-drain validation remains deferred to Post-Step-96).

8. **Global Step 86 — Operational Telemetry, OTel Collector Config & Alert Rules (Pre-AWS):**
   - **Objective:** Close telemetry coverage gaps in `docs/operations/on-call-alerting.md §7` (route 5xx, queue depth/age, worker outcomes/lease-loss, periodic replica lag, S3/Redis errors) and author OTel Collector, Grafana dashboard, and alert rule definitions verified locally (`$0.00` AWS spend).
   - **Files/Packages:** `packages/observability/src/signals.ts`, `apps/api/src/http/server.ts`, `apps/workers/src/worker.ts`, `packages/db/src/pool.ts`, `packages/infrastructure/src/object-storage/s3.ts`, `packages/infrastructure/src/redis/node-redis.ts`, `infra/`, `docs/operations/on-call-alerting.md`.
   - **Scope / Non-Goals:** Low-cardinality OTel instruments (never `organizationId` in metric labels) + local Collector/alert/dashboard configs; live Grafana/PagerDuty/CloudWatch deployment deferred to Post-Step-96 AWS Phase.
   - **Dependencies:** Global Steps 80, 85.
   - **External Infrastructure:** None before Step 96 (live OTel Collector on Fargate, Grafana Cloud, PagerDuty/Opsgenie, dead-man's switch deferred to Post-Step-96 AWS Phase).
   - **Estimated AWS Credit Consumption:** `$0.00` before Step 96 (post-Step-96 Collector/CloudWatch validation estimated at `~$3.60`).
   - **Estimated Operating-Cost Impact:** `$0.00` before Step 96.
   - **Acceptance Criteria:** All §7 OTel instruments emit expected low-cardinality metrics locally; Collector and alert rule configs validate cleanly.
   - **Security Invariants:** Low-cardinality dimensions only (`on-call-alerting.md §1`).
   - **Test / Verification Commands:** `pnpm --filter @fluxora/observability test`, `pnpm test`, `pnpm typecheck`.
   - **Operational Verification:** Deferred to Post-Step-96 AWS Phase (live Staging alert-firing and PagerDuty/Opsgenie delivery receipt).
   - **Completion Evidence:** Unit test results and validated Collector/alert rule definitions.
   - **Status (`[x]` — Pre-AWS Operational Telemetry, Collector, Dashboard & Alert Rules Passed; Live AWS/Grafana Deployment Deferred to Post-Step-96):** Added bounded low-cardinality OTel instruments in `packages/observability/src/signals.ts` (`fluxora.http.server.requests`, `fluxora.http.server.duration`, `fluxora.db.replica.up`, `fluxora.db.replica.lag_ms`, `fluxora.db.replica.health_check.latency`, `fluxora.jobs.queue.depth`, `fluxora.jobs.queue.oldest_pending_age`, `fluxora.jobs.queue.monitor.errors`, `fluxora.worker.jobs`, `fluxora.worker.job.duration`, `fluxora.worker.lease_lost`, `fluxora.redis.*`, `fluxora.s3.*`); wired route-group HTTP telemetry in `apps/api/src/http/server.ts`; added bounded periodic replica health/lag monitoring (`packages/db/src/pool.ts`) and least-privilege `fluxora_queue`-owned `fluxora_get_job_queue_metrics()` (`0050`) + `startJobQueueMonitor` (`packages/db/src/queue-monitor.ts`) wired into API/worker lifecycles with clean timer shutdown; instrumented `JobWorker` outcomes and lease-loss events (`apps/workers/src/worker.ts`) and `S3ObjectStorage` / `RedisAdapter` (`packages/infrastructure`); authored `infra/observability/{otel-collector-config.yaml,grafana-dashboard.json,alert-rules.yaml}` and updated `docs/operations/on-call-alerting.md` (`$0.00` AWS spend; live Collector/Grafana/PagerDuty deployment remains deferred to Post-Step-96).

9. **Global Step 87 — Backup/PITR/Object-Lock Automation & Local DR Drill Hardening (Pre-AWS):**
   - **Objective:** Author RDS backup/WAL/PITR, cross-region snapshot copy, S3 Versioning + Object Lock + CRR IaC/automation scripts and dry-run verification against `ADR-027` targets (`RTO <= 1h`, `RPO <= 5m`), verified locally (`$0.00` AWS spend).
   - **Files/Packages:** `infra/`, `scripts/disaster-recovery/`, `docs/operations/disaster-recovery.md`.
   - **Scope / Non-Goals:** DR automation scripts, retention/Object Lock definitions, and local DR drill tests; live AWS RDS PITR / S3 CRR / Object Lock provisioning and live Staging PITR drill deferred to Post-Step-96 AWS Phase.
   - **Dependencies:** Global Steps 80, 84, 86.
   - **External Infrastructure:** None before Step 96 (RDS PITR, `us-west-2` S3 Object Lock vault & CRR bucket deferred to Post-Step-96 AWS Phase).
   - **Estimated AWS Credit Consumption:** `$0.00` before Step 96 (post-Step-96 Staging PITR/CRR drill estimated at `~$5.50`).
   - **Estimated Operating-Cost Impact:** `$0.00` before Step 96.
   - **Acceptance Criteria:** `pnpm dr:drill --dry-run` and local DR test suite pass with 0 duplicate jobs or RLS regressions.
   - **Security Invariants:** `outbox_replay_records` idempotency, SHA-256 snapshot verification, `FORCE RLS` verified post-restore.
   - **Test / Verification Commands:** `pnpm dr:drill --dry-run`, `pnpm --filter @fluxora/db test`.
   - **Operational Verification:** Deferred to Post-Step-96 AWS Phase (signed-off Staging PITR + outbox replay drill under concurrent writes).
   - **Completion Evidence:** Passing local DR dry-run/test logs and validated IaC/automation scripts.

10. **Global Step 88 — Worker Concurrency, Connection-Pool Tuning, Retries & Dependency Resilience:**
    - **Objective:** Make primary DB pool size configurable (`DATABASE_MAX_POOL_SIZE`), add bounded concurrent job slots with backpressure in `JobWorker`, and add explicit timeouts/retries/circuit-breaker bounds on Redis and S3 clients (`$0.00` AWS spend).
    - **Files/Packages:** `packages/db/src/pool.ts`, `packages/db/src/config.ts`, `apps/workers/src/worker.ts`, `packages/infrastructure/src/redis/node-redis.ts`, `packages/infrastructure/src/object-storage/s3.ts`.
    - **Scope / Non-Goals:** Pool/concurrency tuning and dependency resilience; preserves `JobLeaseLostError` abort semantics and fail-closed `503` rate limiting.
    - **Dependencies:** Global Steps 82, 85.
    - **External Infrastructure:** None before Step 96 (Staging RDS & ElastiCache Valkey verification deferred to Post-Step-96 AWS Phase).
    - **Estimated AWS Credit Consumption:** `$0.00` before Step 96 (post-Step-96 Staging verification estimated at `~$1.60`).
    - **Estimated Operating-Cost Impact:** `$0.00` before Step 96.
    - **Acceptance Criteria:** Simulated S3/Redis latency spikes time out cleanly in local tests without hanging worker event loops or exhausting DB `max_connections`.
    - **Security Invariants:** Fail-closed rate limiting (`503`) preserved; `JobLeaseLostError` aborts in-flight work.
    - **Test / Verification Commands:** `pnpm --filter @fluxora/db test`, `pnpm --filter @fluxora/workers test`, `pnpm --filter @fluxora/infrastructure test`.
    - **Operational Verification:** Deferred to Post-Step-96 AWS Phase (Staging verification under simulated Redis/S3 latency).
    - **Completion Evidence:** Passing local concurrency and dependency-timeout test logs.

11. **Global Step 89 — CI/CD Security Gates & Deployment/Rollback Workflow Definitions (Pre-AWS):**
    - **Objective:** Harden `.github/workflows/ci.yml` (`pnpm audit`, CodeQL/Semgrep SAST, secret scanning, Trivy container scan, Redis CI service, `dr-drill.test.ts`, `eval:ai`) and author CD workflow definitions (`.github/workflows/cd-staging.yml`, `cd-production.yml` via GitHub Actions OIDC) with migration gating, smoke tests, and auto-rollback (`$0.00` AWS spend).
    - **Files/Packages:** `.github/workflows/ci.yml`, `.github/workflows/cd-staging.yml` (new), `.github/workflows/cd-production.yml` (new), `vitest.config.ts`.
    - **Scope / Non-Goals:** CI security gates and CD workflow definitions; live AWS OIDC deploy/rollback execution deferred to Post-Step-96 AWS Phase.
    - **Dependencies:** Global Steps 80, 81, 85, 86.
    - **External Infrastructure:** None before Step 96 (GitHub Actions OIDC IAM role & ECS deploy permissions deferred to Post-Step-96 AWS Phase).
    - **Estimated AWS Credit Consumption:** `$0.00` before Step 96 (post-Step-96 Staging CD deploy/rollback rehearsal estimated at `~$1.80`).
    - **Estimated Operating-Cost Impact:** `$0.00` (GitHub Actions standard minutes).
    - **Acceptance Criteria:** PRs fail on high/critical CVEs or leaked secrets; CI runs `dr-drill.test.ts` and Redis integration tests; CD workflow syntax validates cleanly.
    - **Security Invariants:** Zero long-lived AWS keys in GitHub Secrets (OIDC only); `pnpm lint:evidence` hard gate preserved.
    - **Test / Verification Commands:** `pnpm lint`, `pnpm lint:evidence`, `pnpm typecheck`, `pnpm test`, `pnpm audit`.
    - **Operational Verification:** Deferred to Post-Step-96 AWS Phase (live Staging CD deploy + rehearsed rollback workflow run).
    - **Completion Evidence:** Passing CI security run and validated CD workflow files.

12. **Global Step 90 — Local E2E, Load, Stress, Endurance & Failure-Injection Harnesses (Pre-AWS):**
    - **Objective:** Build and validate Playwright E2E, load/soak, and failure-injection test harnesses locally against Docker Compose (Redis outage -> `503` recovery, worker `SIGKILL`, `LocalTestKeyProvider` key rotation, `10,000`-file / `100 MiB` local analysis) (`$0.00` AWS spend).
    - **Files/Packages:** `tests/e2e/` (new), `scripts/load-tests/` (new), `docs/operations/production-readiness-assessment.md`.
    - **Scope / Non-Goals:** Local/CI E2E, load, and chaos test suites; live AWS Staging load/soak/chaos deferred to Post-Step-96 AWS Phase.
    - **Dependencies:** Global Steps 82–89.
    - **External Infrastructure:** None before Step 96 (scaled AWS Staging environment deferred to Post-Step-96 AWS Phase).
    - **Estimated AWS Credit Consumption:** `$0.00` before Step 96 (post-Step-96 AWS Staging run estimated at `~$6.00`).
    - **Estimated Operating-Cost Impact:** `$0.00` before Step 96.
    - **Acceptance Criteria:** Local E2E, load, and failure-injection harnesses pass with zero cross-tenant leakage or `EvidenceWriter` gaps.
    - **Security Invariants:** Zero cross-tenant leakage, zero `EvidenceWriter` gaps, deterministic results under simulated load/faults.
    - **Test / Verification Commands:** Playwright E2E, k6/autocannon local load scripts, local chaos injection scripts.
    - **Operational Verification:** Deferred to Post-Step-96 AWS Phase (live Staging load/soak/chaos/E2E report).
    - **Completion Evidence:** Passing local E2E/load/chaos harness results (explicitly scoped as local pre-AWS verification).

13. **Global Step 91 — Pre-AWS Readiness Audit & Gate Preparation (Pre-AWS Sign-Off):**
    - **Objective:** Conduct pre-AWS Launch Readiness audit verifying all pre-Step-96 application security controls (Remediations A, B, C), local/containerized adversarial tests, CI gates, and AWS account eligibility/pricing checklists are complete, preparing for Phase 13 (Steps 92–96) and the Post-Step-96 AWS Phase (`$0.00` AWS spend).
    - **Files/Packages:** `docs/operations/production-readiness-assessment.md`, `docs/DESIGN.md`.
    - **Scope / Non-Goals:** Pre-AWS gate audit and readiness checklist; **no** AWS provisioning, **no** Paid Plan activation, and **no** production launch sign-off before Step 96 and the Post-Step-96 AWS Phase.
    - **Dependencies:** Global Steps 79–90.
    - **External Infrastructure:** None before Step 96 (Production environment deferred until after Step 96 and Post-Step-96 AWS validation).
    - **Estimated AWS Credit Consumption:** `$0.00` before Step 96 (post-Step-96 final smoke verification estimated at `~$1.00`).
    - **Estimated Operating-Cost Impact:** `$0.00` before Step 96.
    - **Acceptance Criteria:** 100% of pre-Step-96 application, local security, and CI gates pass; all deferred AWS gates remain explicitly marked pending Post-Step-96 AWS Phase.
    - **Security Invariants:** Local RLS, `EnvelopeEncryptor`, fail-closed TLS/SSE, and sandbox isolation contracts verified.
    - **Test / Verification Commands:** `pnpm lint`, `pnpm lint:evidence`, `pnpm typecheck`, `pnpm test`, `pnpm build`.
    - **Operational Verification:** Deferred to Post-Step-96 AWS Phase (live production `/readyz`, telemetry heartbeat, KMS/Fargate/RLS verification).
    - **Completion Evidence:** Pre-AWS readiness audit record in `docs/operations/production-readiness-assessment.md`.

### Production Launch Gates (Mandatory Before General Availability)

Fluxora **must not** be declared production-ready merely because unit tests pass or documentation exists. All five gates below must pass with observed operational evidence:

1. **Gate 1 — Security & Tenant Isolation:** OS-level sandbox (`--network=none`/restrictive egress-allowlisted SG + no-NAT isolation, RO rootfs, non-root UID, cgroups) + adversarial escape tests pass; tenant authorization & `FORCE RLS` validated; KMS encrypt/decrypt + key rotation + revocation + cross-tenant AAD tamper test pass; TLS/SSE enforced; Secrets Manager live; CI security scans (`pnpm audit`, SAST, secret scan, Trivy) pass with 0 critical/high findings.
2. **Gate 2 — Data Durability & Disaster Recovery:** Automated RDS backups + WAL/PITR, encrypted off-site immutable Object Lock backups, S3 Versioning + CRR active; outbox replay correctness & **Staging PITR drill under concurrent writes** meets `ADR-027` targets (`RTO <= 1h`, `RPO <= 5m`) with 0 RLS or checksum errors (preserving Step 78's finding that local RPO was not measured and local RTO was an isolated fixture drill).
3. **Gate 3 — Observability & Incident Response:** Live OTel Collector, operational dashboards, alert evaluation, dead-man's switch, PagerDuty/Opsgenie paging verified via a live test page, and assigned on-call runbooks/escalation.
4. **Gate 4 — Reliability & Scale Validation:** Workload-specific Staging validation: sustained concurrency (100 req/s API + concurrent `repository.analyze` including `10,000`-file / `100 MiB` repo), multi-hour endurance (4h+ soak with flat RSS), throughput, p50/p95/p99 latency (`< 250ms` p95 API reads, `< 1000ms` p99), error rate (`< 0.1%`), queue backlog/DB pool limits, and chaos recovery (RDS failover, Redis outage -> `503` recovery, worker `SIGKILL`).
5. **Gate 5 — Release Safety & Rollback:** Reproducible CD pipeline passes `/livez`, `/readyz`, expand/contract migrations, smoke tests, Playwright E2E, and a rehearsed rollback in Staging with zero unintended production data loss.

**Dependencies:** Phase 11 (Steps 72–78).
**Risks:** AWS Free Plan service restrictions, credit exhaustion beyond $156, or KMS/sandbox runtime constraints delaying downstream IaC and validation steps. *Mitigation:* Lock `ADR-027` in Step 79, enforce pre-provisioning cost reviews before every step, and use ephemeral Staging with automated teardown.

---

## Phase 13 — Portfolio/demo polish *(shifted from unstarted Phase 12)*

**Goal:** Package the MVP (Phases 1–9, plus whichever of 10/11 are relevant) as a compelling portfolio artifact.

**Steps:**
1. Select and polish 2–3 real, recognizable open-source repositories as permanent demo fixtures (more impressive than a toy example — see `21-demo-script.md`).
2. Record the demo script (`21-demo-script.md`) as both a live-demo runbook and a backup screen-recording.
3. Write the case-study narrative: the problem, the architecture decisions and *why* (especially the deterministic-core/AI-edge separation — this is the single most interview-worthy decision in the whole system), what was hard, what you'd do differently at scale.
4. Clean up the public repo: README, architecture diagrams (reuse this package's Mermaid diagrams), a "how to run it locally" guide (`14-local-development.md`) that actually works for a stranger.
5. Prepare answers to the senior interview question set (`20-interview-questions.md`) — not memorized, but genuinely understood, since you built the reasoning behind each decision.

**Acceptance criteria:** `22-definition-of-done.md` fully satisfied.
**Demo outcome:** The `21-demo-script.md` runs cleanly, live, in front of an interviewer.
**Dependencies:** Phase 9 minimum; 10/11 strengthen the story but aren't required for a compelling demo.

---

## Deferred Post-Step-96 Phase — AWS Provisioning, Live Integration & Production Validation

> **Status:** `Deferred` (Must **NOT** begin until all **96 Global Steps**—including Phase 12 Steps 79–91 and Phase 13 Steps 92–96—are completed).
>
> **Credit & Plan Guardrail:** Governed by the **US$195.00** AWS credit ceiling (**$156.00** planned validation budget / **$39.00** protected reserve; **$35.90** line-item active spend + **$74.10** idle/debugging buffer = **$110.00** planned total). Requires pre-provisioning cost checks and explicit owner approval before Paid Plan activation or resource creation.

**Deferred AWS Workstreams (Post-Step-96 Only):**
1. [ ] **Account Eligibility & Pricing Verification:** Owner verifies all `Owner verification required` items in `ADR-027 §2.2` (Fargate launch eligibility, RDS PostgreSQL 18 Free Tier, ElastiCache 12-month Free Tier, KMS CMKs, Secrets Manager, ALB/Route 53/WAF), confirms credit balance, and approves Paid Plan upgrade where required.
2. [ ] **AWS Infrastructure Provisioning (`terraform apply`):** Provision Staging/Production VPC, private subnets, S3 Gateway Endpoint, Fargate 1.4+ VPC Interface Endpoints (`ecr.api`, `ecr.dkr`, `logs`), ALB/WAF, ECR, RDS PostgreSQL 18, ElastiCache Valkey, S3 buckets, and AWS Budgets ($78/$125/$156 alerts), verifying `teardown-staging.ps1` cleanup.
3. [ ] **AWS KMS Provisioning & Real Integration:** Provision AWS KMS CMKs and AWS Secrets Manager secrets, swap `LocalTestKeyProvider` for the real `AwsKmsKeyProvider`, verify `telemetry_sources` encryption/decryption, cross-tenant AAD tamper rejection, key rotation, and `.env`-free Fargate startup.
4. [ ] **ECS/Fargate Workload Deployment & Isolation Validation:** Push container images to ECR, deploy split worker pools (`ingest`, `analysis`, `impact`, `simulation`, `ai`), and execute adversarial escape tests inside a real Fargate `analysis` Firecracker microVM (`readonlyRootFilesystem: true`, non-root UID, zero `taskRoleArn`, `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` unset, cgroups).
5. [ ] **Broker/Task Authentication Integration:** Validate the Remediation A mutual-auth bootstrap protocol on live ECS `RunTask`, `ecs:DescribeTasks` / CloudTrail redaction, ENI-IP binding, short TTL, atomic replay prevention, and post-exit revocation.
6. [ ] **VPC Endpoints, DNS Firewall & Network Validation:** Validate `analysis` Security Group egress allowlisting (Broker `8443` + scoped VPC endpoints `443` only), no-NAT/no-IGW routing, and **Route 53 Resolver DNS Firewall** (`AmazonProvidedDNS` filtering returning `NXDOMAIN` for unauthorized domains).
7. [ ] **Production Deployment, Monitoring & Disaster Recovery Validation:** Execute live `/readyz` rolling HTTP/WS drain behind ALB, OTel Collector -> Grafana Cloud + PagerDuty live test page, RDS PITR + S3 CRR/Object Lock concurrent-write DR drill (`RTO <= 1h`, `RPO <= 5m`), Staging load/soak/chaos validation, and final Launch Readiness Review sign-off.

---

## Phase 14 — SaaS Billing & Monetization

> **Status:** `Planned (Not Started)` — Scheduled **after completion of Global Step 96 / Phase 13 completion gate**.
>
> **Identifier Convention:** `BILL-01` through `BILL-06` are **independently tracked workstream identifiers, NOT Global Step numbers**. Existing Global Steps `1–96` (Phases `1–13`) are preserved unchanged without renumbering or insertion.
>
> **Sequencing & Safety Guardrails:**
> - **Pre-Step-96 Isolation:** Phase 14 does **not** disrupt Global Steps `81–96` or weaken the rule that production AWS provisioning is blocked until all original Global Steps `1–96` are complete.
> - **Post-Step-96 Local/Sandbox Execution:** After Global Step 96 completes, Phase 14 may support local development and provider sandbox testing without requiring immediate live AWS deployment.
> - **Live Charge Gate:** Actual live customer charges must remain gated on production readiness (Phase 12 Launch Gates), merchant approval, security verification, and commercial launch approval.
> - **Product Scope Boundary:** Covers **Fluxora SaaS subscriptions only** (organizations subscribing to Fluxora). Does **not** include Nimphy billing, shared billing databases/services, or processing payments on behalf of Fluxora customers (marketplace/escrow/split settlements/payouts).

### Payment Strategy Direction (Owner-Approved for Investigation — Not Confirmed Availability)

The following payment-provider direction is documented for technical and commercial investigation; it does **not** represent confirmed provider availability, merchant approval, or completed provider selection:

- **Indian Customers (Recurring Subscriptions):**
  - **Method:** **UPI AutoPay** for recurring monthly/annual subscriptions. (A static UPI QR payment is **not** equivalent to UPI AutoPay and must not be treated as a recurring mandate.)
  - **Initial Provider Candidate:** **Razorpay** (for investigation).
  - **Lifecycle Scope:** Mandate creation, customer authorization, mandate status tracking, recurring debit/collection events, failed collection handling, customer/merchant cancellation, and mandate revocation.
- **International Customers (Recurring Subscriptions):**
  - **Method & Initial Provider Candidate:** **PayPal** recurring subscriptions (for investigation).
  - **Pre-Implementation Eligibility Gate:** Explicitly investigate whether an Indian merchant account can access the required PayPal recurring subscription APIs and whether Fluxora's business category, supported currencies, settlement rules, and cross-border compliance requirements are supported. PayPal merchant and API eligibility must be treated as a **pre-implementation decision gate**—never assume approval or availability.
- **Provider-Independent & Extensible Architecture:**
  - The billing domain (`BILL-02`) must remain independent of any specific payment provider so additional providers or payment methods can be added behind `BILL-03` without rewriting core subscription or entitlement logic.
  - **Unverified External Facts:** Provider fees, transaction limits, supported currencies, settlement timelines, regulatory/tax conclusions, and merchant eligibility are **not** invented here and require current provider documentation, legal/accounting review, and direct merchant confirmation.

### Workstream Summary (`BILL-01` – `BILL-06`)

| ID | Work Item | Status | Dependencies | Scope |
|---|---|---|---|---|
| `BILL-01` | Pricing & Commercial Model | Planned (Not Started) | Global Step 96 gate | Customer segments, subscription tiers, monthly/annual billing, pricing structure, trials/free-tier policy, and commercial decisions. |
| `BILL-02` | Billing Domain & Entitlements | Planned (Not Started) | `BILL-01` | Billing customers, plans, prices, subscriptions, entitlement enforcement, subscription lifecycle, tenant isolation, and authorization. |
| `BILL-03` | Payment Provider Architecture | Planned (Not Started) | `BILL-01`, `BILL-02` | Provider-independent integration boundary, merchant onboarding/eligibility gates, supported payment methods, currencies, and failure handling. |
| `BILL-04` | Checkout, Recurring Payments & Webhooks | Planned (Not Started) | `BILL-02`, `BILL-03` | Subscription checkout, recurring collection, mandate lifecycle, signed webhooks, idempotency, retries, event ordering, and reconciliation. |
| `BILL-05` | Billing Experience & Operations | Planned (Not Started) | `BILL-02`, `BILL-04` | Customer billing management, subscription changes, cancellation, invoices/receipts, refunds, payment history, and administrative workflows. |
| `BILL-06` | Billing Verification & Commercial Readiness | Planned (Not Started) | `BILL-01`–`BILL-05`, Production Launch Gates | Sandbox testing, security review, failure scenarios, reconciliation, operational monitoring, merchant approvals, and paid-launch readiness. |

---

### Detailed Work Items

#### `BILL-01` — Pricing & Commercial Model `[ ] Planned (Not Started)`
- **Objective:** Lock Fluxora's commercial packaging, tier entitlements, billing intervals, and unresolved owner policy decisions before domain and provider implementation.
- **Scope:**
  - Define target paying customer segments (e.g., individual/team/organization tiers) and map configurable feature/usage entitlements (e.g., connected repositories, analysis frequency, AI explanation quotas, telemetry sources) without hardcoding invented prices.
  - Define monthly and annual billing cadence rules, currency strategy (INR for domestic / international currency options pending PayPal/merchant eligibility), trial/free-tier policy, and upgrade/downgrade/proration/grace-period/cancellation/refund policies.
  - Identify legal, tax (e.g., GST/export invoicing), and accounting questions requiring professional/owner sign-off.
- **Dependencies:** Global Step 96 / Phase 13 completion gate.
- **Implementation Boundaries:** Documentation and configuration-schema decisions only; no hardcoded prices or billing code; commercial policies requiring owner judgment are explicitly flagged as unresolved decisions.
- **Measurable Acceptance Criteria:**
  1. Written commercial specification approved by the owner covering tier definitions, configurable entitlement keys, and billing intervals.
  2. Every policy decision affecting entitlements (trials, failed renewals, grace periods, cancellations, refunds, disputes, plan changes) is explicitly resolved and recorded in `18-decision-log.md`.
  3. Zero invented provider fees, transaction limits, currency rules, or tax conclusions remain unflagged.

#### `BILL-02` — Billing Domain & Entitlements `[ ] Planned (Not Started)`
- **Objective:** Design and implement Fluxora's provider-independent, organization-scoped billing domain and deterministic entitlement enforcement.
- **Scope:**
  - Conceptual and relational model for `BillingCustomer`, `BillingPlan`, `BillingPrice`, `Subscription`, `EntitlementSnapshot` (or plan-derived entitlements), and subscription lifecycle states (`trialing`, `active`, `past_due`, `grace_period`, `canceled`, `expired`, etc. per `BILL-01`).
  - Organization/tenant isolation (`organization_id` ownership, PostgreSQL `FORCE ROW LEVEL SECURITY`, `ADMIN_ROLES` authorization for billing mutations).
  - Deterministic server-side entitlement checks integrated with API/worker boundaries (`packages/db`, `apps/api`, `apps/workers`) without LLM involvement.
- **Dependencies:** `BILL-01`.
- **Implementation Boundaries:** Must remain completely independent of Razorpay, PayPal, or any specific provider SDK; must not store raw card numbers or sensitive payment credentials; must preserve Fluxora-only tenant boundaries (no Nimphy sharing).
- **Measurable Acceptance Criteria:**
  1. Billing domain tables enforce `FORCE ROW LEVEL SECURITY` and cross-tenant isolation tests return empty/denied for unauthorized organizations.
  2. Entitlement enforcement deterministically gates configured features/quotas and transitions cleanly across all `BILL-01` lifecycle states.
  3. Non-admin organization roles (`member`, `viewer`) are rejected (`403`) on billing mutation endpoints.

#### `BILL-03` — Payment Provider Architecture `[ ] Planned (Not Started)`
- **Objective:** Establish the provider-independent integration boundary, complete merchant eligibility gates, and isolate provider credentials and failure handling.
- **Scope:**
  - Define a clean `PaymentProvider` adapter interface (checkout/subscription initiation, mandate/subscription status sync, cancellation/revocation, refund initiation, webhook signature verification, event normalization).
  - Execute pre-implementation merchant eligibility investigations: Razorpay UPI AutoPay onboarding/mandate capabilities for India, and PayPal Indian merchant eligibility for recurring subscription APIs, supported currencies, business category, and cross-border settlement.
  - Wire provider API keys and webhook secrets exclusively through Fluxora's `SecretsClient` / secrets-manager abstraction (`11-security-architecture.md §11.3`, `13-deployment-architecture.md §13.6`), with strict environment separation (local/sandbox vs. production).
- **Dependencies:** `BILL-01`, `BILL-02`.
- **Implementation Boundaries:** No provider-specific types leak into `BILL-02` domain entities or API responses; PayPal implementation is blocked until the Indian merchant eligibility gate is explicitly resolved; zero live credentials or live payment requests during development/sandbox phases.
- **Measurable Acceptance Criteria:**
  1. Documented merchant eligibility sign-off for Razorpay (UPI AutoPay) and PayPal (or documented fallback/alternative if PayPal Indian merchant eligibility is unsupported).
  2. Provider adapter contract supports adding a new provider without modifying core `Subscription` or entitlement logic.
  3. All provider secrets are resolved via `SecretsClient` with zero secrets in source control, container images, or logs.

#### `BILL-04` — Checkout, Recurring Payments & Webhooks `[ ] Planned (Not Started)`
- **Objective:** Implement secure server-verified subscription checkout, recurring collection/mandate lifecycle handling, and resilient, idempotent webhook processing and reconciliation.
- **Scope:**
  - Server-side checkout session / mandate creation and customer authorization initiation.
  - **Server-side truth invariant:** Browser redirects or frontend success messages **never** grant paid access; access is granted only after authenticated, signature-verified provider webhooks or server-side provider API verification.
  - UPI AutoPay mandate lifecycle (creation, authorization, active, paused/revoked, recurring debit success/failure, cancellation).
  - Signed webhook ingestion (`POST /api/v1/billing/webhooks/:provider`): cryptographic signature verification, raw payload preservation for verification, idempotent deduplication (`provider_event_id` uniqueness), out-of-order event handling, retry/backoff, replay safety, durable `audit_log` / `ProviderEvent` recording, and scheduled/on-demand reconciliation jobs for missed or delayed events.
- **Dependencies:** `BILL-02`, `BILL-03`.
- **Implementation Boundaries:** Webhook handlers must fail closed on invalid/missing signatures; duplicate or replayed webhooks must be safe no-ops; raw card/sensitive payment instruments are never stored by Fluxora.
- **Measurable Acceptance Criteria:**
  1. Browser redirect / client-tampered success payload without verified server/webhook confirmation grants zero paid entitlements.
  2. Automated tests verify signature rejection (`401`/`400`), duplicate webhook idempotency, out-of-order event handling, and reconciliation recovery from missed webhooks.
  3. Sandbox tests pass for UPI AutoPay mandate creation, authorization, recurring collection, failed collection, and mandate revocation (plus PayPal sandbox lifecycle if approved in `BILL-03`).

#### `BILL-05` — Billing Experience & Operations `[ ] Planned (Not Started)`
- **Objective:** Deliver customer self-service billing management and internal operational/administrative billing workflows.
- **Scope:**
  - Customer UI (`/settings/billing` per `10-frontend-architecture.md`) for viewing current plan/entitlements, initiating checkout/mandate authorization, switching plans, canceling subscriptions/mandates, viewing payment history, and accessing invoices/receipts.
  - Backend workflows for subscription upgrades/downgrades, cancellation, refunds, dispute/chargeback state handling, and auditable admin/support interventions.
  - Full `audit_log` coverage for all customer and operator billing mutations, plus OTel metrics/alerts for billing failures, webhook errors, and reconciliation drift.
- **Dependencies:** `BILL-02`, `BILL-04`.
- **Implementation Boundaries:** Billing UI/operations restricted to authorized `ADMIN_ROLES` (`owner`/`admin`) within the tenant; all state changes emit structured audit records and low-cardinality OTel telemetry (never logging PII/payment secrets or `organizationId` in metric labels).
- **Measurable Acceptance Criteria:**
  1. Organization `owner`/`admin` can view plan status, payment history, and invoices/receipts, and initiate plan changes or cancellation end-to-end in sandbox.
  2. Every billing mutation (`checkout`, `plan_change`, `cancel`, `refund`, `dispute`, `manual_reconcile`) writes an immutable `audit_log` entry.
  3. Billing OTel metrics and alert thresholds are integrated into `docs/operations/on-call-alerting.md`.

#### `BILL-06` — Billing Verification & Commercial Readiness `[ ] Planned (Not Started)`
- **Objective:** Validate end-to-end billing security, reliability, reconciliation, observability, and merchant/compliance readiness before enabling live customer charges.
- **Scope:**
  - End-to-end sandbox verification across happy paths and failure scenarios (webhook spoofing, duplicate/out-of-order delivery, failed recurring debits, mandate revocation, grace-period expiry, refund/dispute entitlement revocation, cross-tenant isolation).
  - Security review of webhook endpoints, secret rotation, RBAC, RLS, and audit trails.
  - Production reconciliation dry-runs, operational runbooks, live merchant account approvals, and formal commercial launch sign-off.
- **Dependencies:** `BILL-01` through `BILL-05`, plus completion of all Global Steps `1–96` and Phase 12 Production Launch Gates.
- **Implementation Boundaries:** Live customer charges remain strictly disabled until all verification checks, merchant approvals, and launch sign-offs pass.
- **Measurable Acceptance Criteria:**
  1. 100% of billing security, idempotency, RLS, and failure-injection tests pass in sandbox/staging.
  2. Reconciliation job demonstrates zero unrecovered drift across simulated missed-webhook scenarios.
  3. Written merchant approval, legal/tax readiness confirmation, and owner commercial launch sign-off are recorded prior to enabling live billing.
