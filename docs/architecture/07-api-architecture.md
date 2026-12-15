# 7. API Architecture

## 7.1 Style decision

**REST for resource CRUD and job orchestration, GraphQL-flavored (or a single flexible `/graph/query` endpoint) for graph reads.** Full GraphQL for everything is tempting but adds real complexity (schema stitching, N+1 mitigation via dataloaders, auth-per-field) that isn't justified for the CRUD parts of this product. The graph itself, though, genuinely benefits from a client-specified query shape since different UI views need very different slices of the same graph.

**Decision:** REST for `/repositories`, `/pull-requests`, `/scenarios`, `/analysis-runs` etc. A dedicated `POST /graph/query` endpoint accepting a small, purpose-built query DSL (not full GraphQL) for graph reads — node-type filters, depth-bounded traversal from a starting node, edge-type filters. WebSocket channel for live job/graph updates.

## 7.2 Core endpoints

### Repository connection & management

```
POST   /api/v1/repositories/connect
GET    /api/v1/repositories
GET    /api/v1/repositories/:id
DELETE /api/v1/repositories/:id
POST   /api/v1/repositories/:id/reindex
```

**Example: `POST /api/v1/repositories/connect`**
```json
// Request
{
  "github_installation_id": "12345678",
  "repo_full_name": "acme-corp/checkout-service",
  "branch": "main"
}

// Response 202 Accepted
{
  "repository_id": "repo_9f2a...",
  "status": "pending",
  "job_id": "job_ingest_88a1...",
  "estimated_seconds": 45
}
```

### Analysis runs

```
GET /api/v1/repositories/:id/analysis-runs
GET /api/v1/analysis-runs/:id
```

**Example: `GET /api/v1/analysis-runs/:id`**
```json
{
  "id": "run_7c3e...",
  "repository_id": "repo_9f2a...",
  "status": "completed",
  "coverage_summary": {
    "files_total": 842,
    "files_parsed": 819,
    "files_skipped": 23,
    "skip_reasons": { "unsupported_syntax": 5, "binary_or_generated": 18 }
  },
  "graph_summary": { "node_count": 3241, "edge_count": 12904 },
  "completed_at": "2026-09-20T14:02:11Z"
}
```

### Graph query

```
POST /api/v1/graph/query
```

**Example**
```json
// Request
{
  "analysis_run_id": "run_7c3e...",
  "start_node_id": "node_paymentprovider",
  "direction": "downstream",
  "max_depth": 3,
  "edge_types": ["CALLS", "EMITS_EVENT", "CONSUMES_EVENT"],
  "min_confidence": 0.6
}

// Response
{
  "nodes": [
    { "id": "node_paymentprovider", "type": "module", "name": "PaymentProvider.ts", "confidence": 1.0 },
    { "id": "node_checkoutservice", "type": "module", "name": "CheckoutService.ts", "confidence": 1.0 },
    { "id": "node_orderpaid", "type": "event", "name": "OrderPaid", "confidence": 0.82 }
  ],
  "edges": [
    { "source": "node_paymentprovider", "target": "node_checkoutservice", "type": "CALLS", "confidence": 1.0, "evidence_id": "ev_1123" },
    { "source": "node_checkoutservice", "target": "node_orderpaid", "type": "EMITS_EVENT", "confidence": 0.82, "evidence_id": "ev_1124" }
  ],
  "truncated": false
}
```

### PR impact analysis

```
POST /api/v1/pull-requests/:id/analyze-impact
GET  /api/v1/impact-analyses/:id
```

**Example: `GET /api/v1/impact-analyses/:id`**
```json
{
  "id": "impact_44a1...",
  "pull_request_id": "pr_7781...",
  "analysis_run_id": "run_7c3e...",
  "direct_impact": [
    { "node_id": "node_paymentservice", "name": "Payment Service", "reason": "file changed", "evidence_id": "ev_1001" }
  ],
  "downstream_impact": [
    { "node_id": "node_checkout", "name": "Checkout", "hop_distance": 1, "confidence": 0.95, "evidence_id": "ev_1123" },
    { "node_id": "node_orders", "name": "Orders", "hop_distance": 2, "confidence": 0.87, "evidence_id": "ev_1130" },
    { "node_id": "node_subscriptions", "name": "Subscriptions", "hop_distance": 3, "confidence": 0.71, "evidence_id": "ev_1145" }
  ],
  "affected_events": [{ "name": "OrderPaid", "evidence_id": "ev_1124" }],
  "workflow_impact_summary": ["Checkout", "Subscription renewal", "Revenue event processing"],
  "truncated": false,
  "ai_analysis_id": "ai_9921..."
}
```

### AI explanation

```
GET  /api/v1/ai-analyses/:id
POST /api/v1/ai-analyses/:id/regenerate (future)
POST /api/v1/chat/query   // free-form architecture Q&A, scoped to a repo + analysis run
```

**Example: `GET /api/v1/ai-analyses/:id`**
```json
// Response 200 OK (Completed)
{
  "id": "11111111-1111-4111-8111-111111111111",
  "subject_type": "impact_analysis",
  "subject_id": "22222222-2222-4222-8222-222222222222",
  "status": "completed",
  "model_used": "claude-sonnet-5-5",
  "prompt_version": "impact-explain-v1",
  "input_evidence_ids": ["ev-1001", "ev-1002"],
  "output_text": "PaymentService modifications affect downstream checkout and billing queues.",
  "output_structured": {
    "summary": "PaymentService modifications affect downstream checkout and billing queues.",
    "claims": [
      {
        "text": "PaymentService directly modified handler logic.",
        "evidence_ids": ["ev-1001"]
      },
      {
        "text": "CheckoutService imports modified payment client.",
        "evidence_ids": ["ev-1002"]
      }
    ],
    "confidence": "high",
    "caveats": ["Analysis bounded to 3-hop traversal depth."]
  },
  "validation_status": "passed",
  "token_count": 280,
  "cost_usd": 0.002450,
  "latency_ms": 750,
  "schema_version": "impact-explanation-output-v1",
  "created_at": "2026-11-22T20:00:00.000Z",
  "updated_at": "2026-11-22T20:00:01.000Z"
}

// Response 200 OK (Validation Rejected - Raw invalid model output withheld)
{
  "id": "11111111-1111-4111-8111-111111111111",
  "subject_type": "impact_analysis",
  "subject_id": "22222222-2222-4222-8222-222222222222",
  "status": "rejected",
  "model_used": "claude-sonnet-5-5",
  "prompt_version": "impact-explain-v1",
  "input_evidence_ids": ["ev-1001"],
  "output_text": null,
  "output_structured": null,
  "validation_status": "rejected",
  "token_count": 250,
  "cost_usd": 0.002100,
  "latency_ms": 600,
  "schema_version": "impact-explanation-output-v1",
  "created_at": "2026-11-22T20:00:00.000Z",
  "updated_at": "2026-11-22T20:00:01.000Z"
}
```

**Example: `POST /api/v1/chat/query`**
```json
// Request
{
  "repository_id": "repo_9f2a...",
  "analysis_run_id": "run_7c3e...",
  "question": "What would break if the Redis cache went down?"
}

// Response (202 Accepted — Async chat.query job enqueued, poll GET /api/v1/ai-analyses/:id)
{
  "chat_query_id": "55555555-5555-4555-8555-555555555555",
  "ai_analysis_id": "44444444-4444-4444-8444-444444444444",
  "status": "pending",
  "job_id": "job_chat_9955..."
}
```

### Simulation

```
POST /api/v1/scenarios
POST /api/v1/scenarios/:id/run
GET  /api/v1/simulations/:id
```

**Example: `POST /api/v1/scenarios`**
```json
{
  "repository_id": "repo_9f2a...",
  "name": "Payment provider unavailable",
  "target_node_id": "node_paymentprovider",
  "failure_type": "unavailable"
}
```

**Example: `GET /api/v1/simulations/:id`**
```json
{
  "id": "sim_3312...",
  "scenario_id": "scn_881...",
  "results": [
    { "node_id": "node_paymentprovider", "state": "failed", "rule_applied": "target_failure" },
    { "node_id": "node_checkout", "state": "degraded", "rule_applied": "CALLS+sync+no_fallback", "evidence_id": "ev_3001" },
    { "node_id": "node_orders", "state": "degraded", "rule_applied": "propagate_degraded", "evidence_id": "ev_3002" },
    { "node_id": "node_subscriptions", "state": "at_risk", "rule_applied": "propagate_at_risk", "evidence_id": "ev_3003" }
  ],
  "assumptions": ["No circuit breaker detected on CheckoutService->PaymentProvider call"],
  "ai_analysis_id": "ai_9977...",
  "ai_analysis_status": "completed"
}
```

*Note on AI Simulation Narration (Global Step 63):* `ai_analysis_id` and `ai_analysis_status` (`pending` | `completed` | `rejected` | `failed`) are populated if an AI narration task is associated with this simulation run. Deterministic simulation execution results remain fully valid and accessible even if `ai_analysis_id` is null or `ai_analysis_status` is failed or rejected.

### Jobs (polling fallback to WS)

```
GET /api/v1/jobs/:id
```

### Runtime telemetry ingestion (Step 68)

```
POST /api/v1/telemetry/sources/:id/ingest
```

Signal-specific OTLP/HTTP JSON endpoint (`Content-Type: application/json`, optional `Content-Encoding: gzip`) accepting either `ExportTraceServiceRequest` (`resourceSpans`) or `ExportMetricsServiceRequest` (`resourceMetrics`, never both in a single request), bounded to `1 MiB` (enforced before and after decompression), `50` resource groups, and `500` observations per batch. Extracts `service.name`, preserves span topology (`traceId`, `spanId`, `parentSpanId`, `spanKind`, `spanStatusCode`, `spanStatusMessage`, `startTime`, `endTime`) alongside duration/error observations and supported scalar metrics (`gauge` and `sum` with `DELTA`/`CUMULATIVE` temporality and `isMonotonic`, explicitly rejecting `histogram`/`exponentialHistogram`/`summary`), deterministically correlates against eligible `service`/`application` `GraphNode`s in the repository's latest completed/partial `AnalysisRun`, writes immutable `telemetry_correlation` evidence via `EvidenceWriter` (append-only `ON CONFLICT (id) DO NOTHING` with content verification), and persists `Observation` rows (including metric semantics and trace topology via Migration `0030`) with at-least-once delivery semantics. Returns `200 OK` with `ExportTraceServiceResponse` (`partialSuccess.rejectedSpans` on partial failure) or `ExportMetricsServiceResponse` (`partialSuccess.rejectedDataPoints` on partial failure), and OTLP `google.rpc.Status` (`{ code, message, details? }`) on error.

Standard OpenTelemetry exporters can target this non-default route directly by setting `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` / `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` (or the exporter `url` option) to `https://<api-host>/api/v1/telemetry/sources/<id>/ingest` with `Authorization: Bearer <token>`.

### Runtime graph enrichment in `POST /api/v1/graph/query` (Step 69)

`POST /api/v1/graph/query` includes runtime edge enrichment by default (opt-out via `"include_runtime_enrichment": false`). Each returned edge exposes `static_confidence`, `effective_confidence`, `statically_verified`, `runtime_corroborated`, `runtime_evidence_count`, `last_observed_at`, and `evidence_ids`, clearly distinguishing static-only, runtime-corroborated static, and runtime-only (`statically_verified: false`, `static_confidence: null`) relationships. Trace ingestion atomically enqueues `telemetry.enrich` worker jobs via `enqueueJobTx` inside the telemetry persistence transaction (so enqueue failure rolls back the ingestion transaction, and committed trace ingestions are guaranteed a durable enrichment job when a completed/partial `AnalysisRun` exists).

### Opt-in runtime telemetry evidence enrichment & circuit-breaker overrides for simulations (Steps 70–71)

`POST /api/v1/scenarios/:id/run` defaults to static-only simulation (`use_runtime_telemetry: false`) and accepts optional `use_runtime_telemetry` (`boolean`) and `runtime_telemetry` (`{ enabled, enable_rule_overrides, window_ms, max_staleness_ms, min_sample_count, latency_threshold_ms, error_rate_threshold }`) options. Step 70 (`enable_rule_overrides` omitted or `false`) performs validated runtime telemetry evidence enrichment only (`runtime-simulation-v1`), keeping static rules responsible for all propagation outcomes and simulation confidence. Step 71 adds opt-in `runtime_telemetry.enable_rule_overrides: true` (valid only when runtime telemetry is enabled), evaluating `fluxora.circuit_breaker.trip_count` monotonic `delta` `sum` (`unit: "1"`) signals per `(service.name, fluxora.dependency.service)` pair against unique static synchronous `CALLS` edges (`runtime-circuit-breaker-override-v1`) and reporting `rule_overrides_enabled`, `override_policy_version`, and `circuit_breaker_overrides` on `SimulationResponse.runtime_telemetry`.

## 7.3 Cross-cutting API conventions

- **Auth:** Bearer JWT (session token from auth provider) on every request; `organization_id` derived from token, never trusted from client payload.
- **Long-running work:** Always `202 Accepted` + `job_id`, never a synchronous blocking call for anything touching ingestion/analysis/AI.
- **Pagination:** Cursor-based (`?cursor=...&limit=...`) on all list endpoints.
- **Idempotency:** Client-supplied `Idempotency-Key` header honored on all POST endpoints that trigger jobs.
- **Versioning:** URL-prefixed (`/api/v1/...`); breaking changes get a new prefix, not header-based versioning, for simplicity and debuggability.
- **Error shape:** consistent `{ "error": { "code": "...", "message": "...", "details": {...} } }` across all endpoints.
- **Rate limiting:** per-organization, enforced via Redis token bucket, surfaced via `429` + `Retry-After`.

---

## 7.4 Planned SaaS Billing API Boundaries (Phase 14 — Conceptual Only, Not Implemented)

> **Status:** `Planned (Not Started)` — Scheduled for **Phase 14 (`BILL-03`, `BILL-04`, `BILL-05`)** after Global Step 96. No billing endpoints are implemented yet.

### Planned Endpoint Surface

#### Customer & Organization Billing (`/api/v1/billing/*`, JWT + `ADMIN_ROLES`)
All customer-facing billing endpoints derive `organization_id` exclusively from the authenticated session token (never from request body/query) and enforce `ADMIN_ROLES` (`owner`/`admin`) for mutations (`member`/`viewer` rejected with `403`):

```
GET  /api/v1/billing/plans                    // Public or authenticated configurable plan/price catalog
GET  /api/v1/billing/subscription             // Current org subscription, mandate status, and active entitlements
POST /api/v1/billing/checkout                 // Initiate server-side checkout / UPI AutoPay mandate or PayPal subscription (Idempotency-Key required)
POST /api/v1/billing/subscription/change-plan // Upgrade/downgrade plan per BILL-01 policy (Idempotency-Key required)
POST /api/v1/billing/subscription/cancel      // Cancel subscription / revoke recurring mandate (Idempotency-Key required)
GET  /api/v1/billing/invoices                 // Cursor-paginated org invoices / receipts
GET  /api/v1/billing/payments                 // Cursor-paginated org payment attempts / history
```

#### Provider Webhook Ingestion (`/api/v1/billing/webhooks/:provider`)
```
POST /api/v1/billing/webhooks/:provider       // Signed inbound provider webhook (e.g., razorpay, paypal)
```

- **Authentication & Signature Verification:** Webhook routes do not use user Bearer JWTs; instead, they must verify the provider's cryptographic signature header against the exact raw request body bytes using secrets loaded via `SecretsClient` (`11-security-architecture.md §11.3`). Requests with missing or invalid signatures fail closed (`401`/`400`) before any state change.
- **Idempotency, Ordering & Replay:** Events are deduplicated on `(provider, provider_event_id)` in `ProviderEvent`. Duplicate deliveries return `200 OK` as safe no-ops. Out-of-order events are reconciled against authoritative server/provider state rather than blindly overwriting newer transitions.
- **Async Processing & Reconciliation:** Heavy side effects (invoice generation, entitlement sync, notification) may be enqueued on Fluxora's existing transactional outbox/job queue, backed by a scheduled reconciliation worker to recover from missed or delayed webhooks.

### Billing API Invariants

1. **No Client-Trusted Access Grants:** A browser redirect, query parameter, or frontend checkout-success callback **never** activates a subscription or grants paid entitlements. Only verified provider webhooks or server-side provider API verification may transition subscription state.
2. **Provider Abstraction Boundary:** API request/response contracts expose Fluxora's provider-independent domain types (`Subscription`, `Invoice`, `PaymentAttempt`, `Entitlement`), isolating Razorpay, PayPal, or future provider adapters behind `BILL-03`.
3. **No Raw Payment Credentials:** Fluxora's API never accepts, logs, or stores raw card numbers, CVVs, or bank credentials.
4. **Standard Conventions Apply:** All endpoints follow `§7.3` error shapes, cursor pagination, `Idempotency-Key` enforcement on mutating POSTs, Redis per-org rate limiting, and `audit_log` recording.
