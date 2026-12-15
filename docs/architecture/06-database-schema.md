# 6. Database Schema

## 6.1 Storage-engine placement decision

**Decision: PostgreSQL for everything in the MVP, including the graph.** Not Neo4j/dedicated graph DB on day one.

### Why Postgres is sufficient for MVP graph modeling

- Software dependency graphs for a single repo (even a large one) are typically 1k–50k nodes and 5k–200k edges — well within what Postgres handles comfortably with proper indexing.
- Impact analysis traversals are **bounded-depth** (default 5 hops, see `05-component-responsibilities.md §5.9`), not unbounded shortest-path/community-detection queries where a native graph engine's traversal algorithms would meaningfully outperform recursive CTEs.
- Recursive CTEs (`WITH RECURSIVE`) handle bounded-depth traversal well when edges are properly indexed (`(source_id, edge_type)` and `(target_id, edge_type)` composite indexes).
- Keeping one storage engine drastically simplifies transactional consistency between graph writes and evidence writes (Principle P4/P7) — a cross-database transaction between Postgres and Neo4j is a real distributed-transactions problem you don't want in MVP.
- Team/solo-dev velocity: one query language, one backup/restore story, one place to reason about tenant isolation (Row-Level Security).

### Concrete triggers for introducing a dedicated graph database

Move to a dedicated graph engine (Neo4j, Memgraph, or a managed graph DB) when **any** of these become true:
1. Cross-repository / cross-organization graph federation is needed (queries spanning millions of edges across many tenants simultaneously).
2. Simulation/impact queries require unbounded shortest-path, centrality, or community-detection algorithms as a core product feature (not just bounded BFS).
3. p95 traversal latency on Postgres recursive CTEs exceeds target (e.g., >500ms) after indexing and query optimization have been exhausted, at realistic production graph sizes (100k+ nodes for a single tenant view).
4. Historical/time-travel graph queries (Phase 9+) require efficient temporal graph traversal that Postgres modeling makes awkward.

At that point, Postgres remains the system of record for entities/evidence/tenancy; the graph engine becomes a derived, rebuildable read-optimized projection — not a second source of truth.

### Engine placement summary

| Data | Engine | Why |
|---|---|---|
| Tenancy, users, repos, PRs, commits, jobs, evidence, impact/simulation results | PostgreSQL | Transactional, relational, needs joins with tenancy/RLS |
| Graph nodes/edges | PostgreSQL (adjacency-list tables + recursive CTE) | See above; MVP scale fits comfortably |
| Full-text/semantic search over symbols, files, evidence | Postgres full-text search (MVP) → OpenSearch/pgvector for semantic search (later) | MVP scale doesn't need a separate search cluster |
| Session/job-lock/rate-limit state | Redis | Ephemeral, high-churn, doesn't need durability guarantees of Postgres |
| Raw repository snapshots, large AST artifacts | S3-compatible object storage | Large binary/blob data, not queried relationally |
| AI response cache (identical context → identical explanation) | Redis (short TTL) + Postgres (durable `AIAnalysis` record) | Cost control without losing the durable audit trail |

## 6.2 Entity-relationship diagram

```mermaid
erDiagram
    Organization ||--o{ User : has
    Organization ||--o{ Repository : owns
    Repository ||--o{ RepositorySnapshot : has
    Repository ||--o{ Commit : has
    Repository ||--o{ PullRequest : has
    RepositorySnapshot ||--o{ File : contains
    RepositorySnapshot ||--o{ AnalysisRun : produces
    AnalysisRun ||--o{ Symbol : extracts
    AnalysisRun ||--o{ GraphNode : produces
    AnalysisRun ||--o{ GraphEdge : produces
    File ||--o{ Symbol : declares
    Symbol ||--o{ GraphNode : "represented by"
    GraphNode ||--o{ Application : "typed as"
    GraphNode ||--o{ Service : "typed as"
    GraphNode ||--o{ Package : "typed as"
    GraphNode ||--o{ API : "typed as"
    GraphNode ||--o{ Event : "typed as"
    GraphNode ||--o{ DatabaseResource : "typed as"
    GraphEdge }o--|| GraphNode : source
    GraphEdge }o--|| GraphNode : target
    GraphEdge ||--o{ Evidence : "supported by"
    GraphNode ||--o{ Evidence : "supported by"
    PullRequest ||--o{ ImpactAnalysis : triggers
    ImpactAnalysis ||--o{ Evidence : cites
    ImpactAnalysis ||--o| AIAnalysis : explained_by
    Scenario ||--o{ Simulation : instantiates
    Simulation ||--o{ SimulationResult : produces
    SimulationResult ||--o{ Evidence : cites
    Simulation ||--o| AIAnalysis : explained_by
    Repository ||--o{ TelemetrySource : "connects to"
    TelemetrySource ||--o{ Observation : emits
    Organization ||--o{ Dependency : "external packages"
```

## 6.3 Entity definitions

### Organization
`id, name, github_org_id, plan_tier, created_at`
Tenant boundary. Every other table (directly or transitively via `organization_id`) is scoped to this. Enforced via Postgres Row-Level Security, not just application-layer `WHERE` clauses.

### User
`id, organization_id, email, github_user_id, role (owner/admin/member/viewer), created_at`

### Repository
`id, organization_id, github_repo_id, name, default_branch, connection_status (pending/active/needs_reauth/error), last_indexed_at, created_at`

### RepositorySnapshot
`id, repository_id, commit_sha, ref, storage_uri (S3 path), file_count, size_bytes, created_at`
Immutable. A new snapshot per analyzed commit/ref, not overwritten.

### Commit
`id, repository_id, sha, author, message, committed_at, parent_shas (array)`

### PullRequest
`id, repository_id, github_pr_number, title, base_sha, head_sha, status (open/merged/closed), changed_files (JSONB: [{path, additions, deletions, patch_summary}]), created_at`

### File
`id, snapshot_id, path, language, size_bytes, sha256`

### AnalysisRun
`id, snapshot_id, status (pending/running/completed/partial/failed), parser_versions (JSONB), started_at, completed_at, coverage_summary (JSONB: files_parsed, files_skipped, skip_reasons)`
Versioned — each run is immutable once completed; the graph is queried "as of" a given `AnalysisRun`.

### Symbol
`id, analysis_run_id, file_id, kind (function/class/interface/variable/component), name, exported (bool), line_start, line_end`

### Application / Service / Package (all share a shape, distinguished by `node_type`)
Modeled as **typed `GraphNode` rows** (see 6.4 rationale) rather than separate tables, to keep the graph traversal logic uniform across node types.

### API
Represented as a `GraphNode` with `node_type='api'` and `metadata JSONB` containing `{method, route_pattern, framework}`.

### Event
`GraphNode` with `node_type='event'`, `metadata: {event_name, transport (kafka/sqs/in-process/etc, where detectable)}`.

### DatabaseResource
`GraphNode` with `node_type='database'`, `metadata: {engine_guess, table_names_if_detectable}`.

### Dependency
`id, organization_id, repository_id, package_name, version, ecosystem (npm), is_dev_dependency` — external package dependencies, distinct from internal `GraphNode`/`GraphEdge` relationships.

### GraphNode
`id, analysis_run_id, node_type (application/service/package/module/symbol/api/event/database), name, path, metadata (JSONB), confidence (0.0–1.0)`

### GraphEdge
`id, analysis_run_id, source_node_id, target_node_id, edge_type (IMPORTS/CALLS/EXTENDS/EXPOSES_ROUTE/EMITS_EVENT/CONSUMES_EVENT/QUERIES_DB/WRITES), confidence, provenance (static-analysis/inferred/ai-hypothesis/runtime-observed)`
Indexes: `(source_node_id, edge_type)`, `(target_node_id, edge_type)`, `(analysis_run_id)`.

### Evidence
`id, subject_type (graph_edge/graph_node/impact_finding/simulation_state), subject_id, file_path, symbol_id (nullable), line_start, line_end, relationship_description, analysis_run_id, confidence, created_at`
Append-only. Never updated in place — a re-analysis produces new Evidence rows tied to the new `AnalysisRun`.

### ImpactAnalysis
`id, pull_request_id, analysis_run_id (graph version used), status, direct_impact (JSONB node list), downstream_impact (JSONB node list w/ hop distance), affected_apis (JSONB), affected_events (JSONB), workflow_impact_summary (JSONB), truncated (bool), created_at`

### Scenario
`id, organization_id, repository_id, name, target_node_id, failure_type (unavailable/latency/capacity/removal), parameters (JSONB), created_by, created_at`

### Simulation
`id, scenario_id, analysis_run_id, status, created_at`

### SimulationResult
`id, simulation_id, node_id, resulting_state (healthy/degraded/at_risk/failed), propagation_path (JSONB), rule_applied, assumptions (JSONB), confidence`

### AIAnalysis (Migration 0028)
`id (UUID PK), organization_id (UUID FK -> organizations), subject_type (impact_analysis/simulation/chat_query), subject_id (VARCHAR(255)), status (pending/completed/rejected/failed), model_used (nullable VARCHAR(255)), prompt_version (VARCHAR(100)), input_evidence_ids (TEXT[]), output_text (nullable TEXT), output_structured (nullable JSONB), validation_status (nullable passed/rejected), token_count (INT default 0), cost_usd (NUMERIC(10,6) default 0.000000), latency_ms (INT default 0), metadata (JSONB default '{}'), error_message (nullable TEXT), created_at (TIMESTAMPTZ default NOW()), updated_at (TIMESTAMPTZ default NOW())`
- **Constraints & Indexes**:
  - `UNIQUE (organization_id, subject_type, subject_id)` (guarantees idempotent one-record-per-subject per tenant)
  - `FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE`
  - `idx_ai_analyses_org_subject ON (organization_id, subject_type, subject_id)`
  - `idx_ai_analyses_org_created ON (organization_id, created_at DESC)`
- **RLS & Isolation**:
  - `ENABLE ROW LEVEL SECURITY` & `FORCE ROW LEVEL SECURITY`
  - Strict tenant policy checking `organization_id = NULLIF(current_setting('app.current_org_id', true), '')::UUID`
- **Output Invariants**:
  - `output_text` and `output_structured` are strictly populated only on `status = 'completed'` and `validation_status = 'passed'`.
  - On `status = 'rejected'` or `status = 'failed'`, `output_text` and `output_structured` remain `null`, storing only sanitized error diagnostics in `error_message` or `metadata`.

### TelemetrySource (Migration 0029 — Step 67)
`id (UUID PK), repository_id (UUID FK -> repositories ON DELETE CASCADE), provider (datadog/otel/newrelic), connection_config (TEXT opaque encrypted envelope ^(enc|kms):v[0-9]+:[^\s]+$), status (pending/active/error/disabled, default pending), created_at (TIMESTAMPTZ), updated_at (TIMESTAMPTZ)`
- **Constraints & Indexes**:
  - `UNIQUE (repository_id, id)` (supports composite FK from `observations`)
  - `telemetry_sources_repository_id_idx ON (repository_id)`
  - `telemetry_sources_repository_provider_idx ON (repository_id, provider)`
  - `telemetry_sources_repository_status_idx ON (repository_id, status)`
  - Immutability trigger preventing `repository_id` mutation on `UPDATE`.
- **RLS & Isolation**: `ENABLE ROW LEVEL SECURITY` & `FORCE ROW LEVEL SECURITY` using `fluxora_repository_in_current_tenant(repository_id)` for `SELECT`, `INSERT`, `UPDATE`, `DELETE`.
- **Security**: Plaintext credentials/JSON are rejected at both repository and DB `CHECK` boundaries; KMS envelope encryption in `packages/infrastructure` must be wired before storing real provider credentials in later Phase 10 steps.

### Observation (Migrations 0029, 0030 & 0032 — Steps 67–68, 71)
`id (UUID PK), telemetry_source_id (UUID), repository_id (UUID FK -> repositories ON DELETE CASCADE), node_id (nullable UUID), metric_name (TEXT 1..255 trimmed), value (NUMERIC finite), observed_at (TIMESTAMPTZ UTC), created_at (TIMESTAMPTZ), service_name (nullable TEXT), dependency_service_name (nullable TEXT 1..255 trimmed), metric_unit (nullable TEXT 1..64 trimmed), signal_type (nullable TEXT: 'metric' | 'trace'), metric_kind (nullable TEXT: 'gauge' | 'sum'), aggregation_temporality (nullable TEXT: 'delta' | 'cumulative'), is_monotonic (nullable BOOLEAN), trace_id (nullable TEXT), span_id (nullable TEXT), parent_span_id (nullable TEXT), span_kind (nullable TEXT: 'unspecified' | 'internal' | 'server' | 'client' | 'producer' | 'consumer'), span_status_code (nullable TEXT: 'unset' | 'ok' | 'error'), span_status_message (nullable TEXT), start_time (nullable TIMESTAMPTZ), end_time (nullable TIMESTAMPTZ)`
- **Constraints & Indexes**:
  - `FOREIGN KEY (repository_id, telemetry_source_id) REFERENCES telemetry_sources (repository_id, id) ON DELETE CASCADE`
  - `FOREIGN KEY (repository_id, node_id) REFERENCES graph_nodes (repository_id, id) ON DELETE SET NULL (node_id)` (nullable `node_id` supports unmapped observations prior to correlation and unmaps cleanly if a `GraphNode` is pruned; prevents cross-repository and cross-tenant node linking)
  - Metric semantic `CHECK` constraints (`observations_metric_sum_semantics_check`, `observations_metric_gauge_semantics_check`) and span time ordering (`observations_span_time_order_check`) added in Migration 0030; `observations_dependency_service_name_check` and `observations_metric_unit_check` added in Migration 0032.
  - Authoritative `BEFORE INSERT` `repository_id` derivation trigger from `telemetry_sources` and `BEFORE UPDATE` immutability trigger on `repository_id` and `telemetry_source_id`.
  - `observations_source_observed_at_idx ON (telemetry_source_id, observed_at DESC, id DESC)`
  - `observations_source_metric_observed_at_idx ON (telemetry_source_id, metric_name, observed_at DESC, id DESC)`
  - `observations_node_observed_at_idx ON (node_id, observed_at DESC, id DESC) WHERE node_id IS NOT NULL`
  - `observations_repository_node_idx ON (repository_id, node_id) WHERE node_id IS NOT NULL`
  - `observations_source_trace_span_idx ON (telemetry_source_id, trace_id, span_id) WHERE trace_id IS NOT NULL`
  - `observations_repository_metric_dep_observed_at_idx ON (repository_id, metric_name, observed_at DESC, id DESC) WHERE dependency_service_name IS NOT NULL` (Migration 0032)
- **RLS & Isolation**: `ENABLE ROW LEVEL SECURITY` & `FORCE ROW LEVEL SECURITY` using `fluxora_repository_in_current_tenant(repository_id)`.

### RuntimeEdgeEnrichment (Migration 0031 — Step 69)
`id (UUID PK), repository_id (UUID FK -> repositories ON DELETE CASCADE), analysis_run_id (UUID FK -> analysis_runs ON DELETE CASCADE), source_node_id (UUID), target_node_id (UUID), edge_type (TEXT default 'CALLS'), matched_static_edge_id (nullable UUID), relationship_category ('corroborated' | 'runtime_only'), provenance ('runtime-observed'), statically_verified (BOOLEAN), static_confidence (nullable DOUBLE PRECISION), effective_confidence (DOUBLE PRECISION), runtime_confidence (DOUBLE PRECISION), observation_count (INT), distinct_trace_count (INT), distinct_span_count (INT), error_span_count (INT), telemetry_source_ids (UUID[]), correlation_policy_version (TEXT), first_observed_at (TIMESTAMPTZ), last_observed_at (TIMESTAMPTZ), metadata (JSONB), created_at (TIMESTAMPTZ), updated_at (TIMESTAMPTZ)`
- **Constraints & Indexes**:
  - Composite FKs `(source_node_id, analysis_run_id)` & `(target_node_id, analysis_run_id)` -> `graph_nodes(id, analysis_run_id)`, `(repository_id, source_node_id)` & `(repository_id, target_node_id)` -> `graph_nodes(repository_id, id)`, and `(matched_static_edge_id, analysis_run_id)` -> `graph_edges(id, analysis_run_id)`.
  - Partial unique indexes: `(analysis_run_id, matched_static_edge_id) WHERE matched_static_edge_id IS NOT NULL` and `(analysis_run_id, source_node_id, target_node_id, edge_type) WHERE matched_static_edge_id IS NULL`.
  - No self-edges (`source_node_id <> target_node_id`) and category invariants (`corroborated` requires `statically_verified = true` and non-null `matched_static_edge_id`/`static_confidence`; `runtime_only` requires `statically_verified = false` and nulls).
  - Authoritative `repository_id` derivation trigger on `INSERT` and lineage immutability trigger on `UPDATE`.
- **RLS & Isolation**: `ENABLE ROW LEVEL SECURITY` & `FORCE ROW LEVEL SECURITY` using `fluxora_repository_in_current_tenant(repository_id)`.

## 6.4 Design rationale: typed nodes vs. per-type tables

**Decision:** `Application`, `Service`, `Package`, `Module`, `API`, `Event`, `DatabaseResource` are all rows in one `GraphNode` table, distinguished by `node_type` + `metadata JSONB`, rather than seven separate tables with seven separate FK relationships into `GraphEdge`.

**Why:** Graph traversal (impact analysis, simulation) needs to walk edges *uniformly* regardless of what kind of thing is on either end — "what does this API depend on" and "what does this Service depend on" are the same query shape. Separate tables would mean either seven-way UNION queries on every traversal, or seven separate `source_type`/`target_type` discriminator columns on `GraphEdge` — both worse than one polymorphic node table with an index on `node_type`. The trade-off (losing some type-specific column constraints, relying on `metadata` JSONB) is worth it for traversal simplicity, and JSONB with Postgres's GIN indexing keeps metadata queries fast enough at MVP scale.

## 6.5 Multi-tenancy enforcement

- Every top-level table carries `organization_id`.
- Postgres Row-Level Security policies enforce `organization_id = current_setting('app.current_org_id')` on every table, set per-connection at the start of each request — defense in depth beneath the application-layer authz check in `05-component-responsibilities.md §5.14`.
- Child tables (e.g., `GraphNode`, `Evidence`) inherit tenancy through their parent (`analysis_run_id → snapshot_id → repository_id → organization_id`), enforced via RLS policies that join up the chain, not by duplicating `organization_id` on every table (denormalizing it onto hot-path tables like `GraphNode`/`GraphEdge`/`Evidence` is a reasonable later optimization once query plans show the join cost matters).

---

## 6.6 Planned SaaS Billing Domain (Phase 14 — Conceptual Only, Not Implemented)

> **Status:** `Planned (Not Started)` — Scheduled for **Phase 14 (`BILL-02`, `BILL-04`)** after Global Step 96. No PostgreSQL migrations, tables, or database code are created in this phase.

### Conceptual Entity-Relationship Overview

```mermaid
erDiagram
    Organization ||--o| BillingCustomer : "billed as"
    BillingPlan ||--o{ BillingPrice : "priced by"
    BillingCustomer ||--o{ Subscription : holds
    BillingPrice ||--o{ Subscription : "subscribes to"
    Subscription ||--o{ EntitlementGrant : "grants"
    Subscription ||--o{ PaymentMandate : "authorized via"
    Subscription ||--o{ Invoice : "billed on"
    Invoice ||--o{ PaymentAttempt : "collected by"
    ProviderEvent }o--o| Subscription : "updates"
    ProviderEvent }o--o| PaymentAttempt : "reconciles"
```

### Conceptual Entities & Boundaries

- **`BillingCustomer` (Organization-scoped):**
  - Links one Fluxora `Organization` (`organization_id`, unique per tenant) to provider-specific customer/payer references stored via a provider mapping or reference table rather than coupling `Organization` to a single provider.
  - Stores billing contact metadata only; **never** stores raw card numbers, CVVs, or sensitive payment credentials.
- **`BillingPlan` & `BillingPrice` (Catalog, product-configurable):**
  - Provider-independent catalog defining configurable plan codes, entitlement limits (e.g., repo/AI/telemetry quotas), billing intervals (`monthly`, `annual`), and currency-specific `BillingPrice` entries mapped to external provider plan/price IDs.
  - Supersedes or formalizes `Organization.plan_tier` (`§6.3`) once `BILL-02` is implemented.
- **`Subscription` (Organization-scoped lifecycle):**
  - Tracks `organization_id`, `billing_customer_id`, `billing_price_id`, `provider` (e.g., Razorpay / PayPal / future providers), `external_subscription_id`, `status` (e.g., `incomplete`, `trialing`, `active`, `past_due`, `grace_period`, `canceled`, `expired` — exact state transitions finalized in `BILL-01`/`BILL-02`), `current_period_start`, `current_period_end`, and cancellation metadata.
- **`EntitlementGrant` / Derived Entitlements (Organization-scoped):**
  - Deterministic, server-evaluated capability and quota state derived from the active `Subscription` (and `BILL-01` grace/cancellation/refund rules), consumed by API and worker authorization/quota checks without LLM involvement.
- **`PaymentMandate` (Provider-independent mandate / recurring authorization):**
  - Captures recurring authorization state—specifically required for **UPI AutoPay** mandates (mandate ID, status such as `created`/`authenticated`/`active`/`paused`/`revoked`, max-amount/frequency metadata) as well as recurring provider agreements—distinct from one-time static QR payments.
- **`Invoice` & `PaymentAttempt` (Organization-scoped ledger):**
  - `Invoice` tracks billing periods, line items, currency, amounts, and invoice/receipt status (`draft`, `open`, `paid`, `void`, `uncollectible`, `refunded`).
  - `PaymentAttempt` records individual collection attempts (initial checkout, recurring auto-debit, retry, refund/dispute status), provider transaction references, and failure codes/reasons.
- **`ProviderEvent` (Idempotent webhook & reconciliation inbox):**
  - Stores verified inbound provider webhook events (`provider`, `provider_event_id` unique constraint for idempotency, `event_type`, `occurred_at`, `signature_verified`, `processing_status`, `raw_payload_hash` or sanitized payload, `organization_id` nullable until correlated).
  - Supports duplicate-delivery deduplication, out-of-order event detection, auditability, and replay/reconciliation without mutating financial history silently.

### Tenant Isolation & Data Integrity Invariants

- **Strict RLS:** All tenant-owned billing tables (`BillingCustomer`, `Subscription`, `EntitlementGrant`, `PaymentMandate`, `Invoice`, `PaymentAttempt`) must enforce `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` scoped to `organization_id`, matching `§6.5`.
- **Fluxora-only boundary:** Billing tables belong exclusively to Fluxora's database; no shared billing database or cross-product tables with Nimphy.
- **Auditability:** All subscription, mandate, refund, and manual reconciliation mutations must emit immutable entries to `public.audit_log`.
