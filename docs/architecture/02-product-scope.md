# 2. Product Scope

## In scope — MVP (Phases 0–9, see roadmap)

- GitHub OAuth connection to a single repository at a time (multi-repo per org allowed, but no cross-org federation yet)
- TypeScript/JavaScript/React/Next.js/Node.js static analysis
- Deterministic dependency graph: repo → application → package → module → symbol → API/event/DB → consumer
- Evidence layer: every edge traceable to file/symbol/line/commit
- Architecture Explorer UI (graph visualization, node inspection)
- PR-based change-impact analysis ("blast radius")
- A small, deterministic, rule-based simulation engine (infra failure + latency degradation scenarios only)
- AI reasoning layer for explanation/narration/Q&A, fed structured evidence, with schema-validated structured outputs
- Multi-tenant auth, encrypted credential storage, audit logging
- Core observability (structured logs, metrics, traces, job monitoring)

## Explicitly out of scope for MVP (future phases)

- Runtime telemetry ingestion (APM/OpenTelemetry consumption) — Phase 10
- Historical architecture time-travel (reconstructing graphs from past commits) — Phase 9+/future
- Non-TS/JS languages (Python, Java, Go, Rust) — future, architecture must not block it
- Large-scale capacity/traffic simulation (2x/10x traffic modeling with queueing theory) — future
- Cross-repository / cross-organization graph federation
- On-prem/self-hosted GitHub Enterprise (assume github.com first)
- Real-time collaborative editing of the graph/UI
- SOC 2 / compliance certification (design for it, don't certify in MVP)

## Non-goals (permanently out of scope, by design)

- Fluxora does not replace an APM (Datadog, New Relic) — it optionally *consumes* their data later
- Fluxora does not auto-fix code or auto-merge PRs
- Fluxora does not claim 100% completeness of analysis — every output carries confidence and evidence, and gaps are surfaced, not hidden
- The LLM is never the source of truth for graph structure, even in later phases

## MVP success criteria (product-level)

1. A user connects a real, moderately complex Next.js/TypeScript repo (not a toy example) in under 5 minutes.
2. Fluxora produces a dependency graph that a senior engineer looking at the actual repo agrees is "basically right" for at least 90% of first-order (direct import/call) relationships.
3. Given a real PR, Fluxora's blast-radius output matches what an experienced maintainer of that repo would say, for direct and one-hop-downstream impact.
4. Every claim in the impact report can be clicked through to the exact file/line evidence that produced it.
5. A rule-based scenario ("what if the payments API is unavailable") produces a propagation chain that is internally consistent with the graph, not hallucinated.

## Explicit scope boundary statement

> Fluxora's MVP promise is: **correct first- and second-order static analysis of a single TypeScript/JavaScript repository, with fully-evidenced blast-radius output and AI narration.** It does not promise runtime accuracy, multi-language support, or large-scale simulation in v1 — and says so in the product itself rather than silently under-delivering.

---

## Future Commercialization — SaaS Billing & Monetization (Phase 14, Post-Step-96)

Fluxora is intended to become a monetized multi-tenant SaaS product in **Phase 14 (`BILL-01` – `BILL-06`)**, scheduled **after** completion of Global Step 96 (`17-implementation-roadmap.md`).

### Paying Customers & Subscription Model
- **Target paying customers:** Software engineering organizations and teams subscribing to Fluxora's hosted SaaS platform (tenant-scoped via `Organization`).
- **Subscription model:** Recurring monthly and annual organization subscriptions with configurable plans, prices, and feature/usage entitlements (replacing or formalizing the placeholder `plan_tier` attribute on `Organization`).
- **Regional payment direction (investigation-stage):**
  - **Indian customers:** UPI AutoPay for recurring subscriptions, with **Razorpay** as the initial provider candidate for investigation (static UPI QR payments are not equivalent to UPI AutoPay).
  - **International customers:** **PayPal** recurring subscriptions as the initial provider candidate, subject to a mandatory pre-implementation merchant and API eligibility gate for an Indian merchant account.

### Explicit Billing Boundaries (Non-Goals)
- **Fluxora SaaS subscriptions only:** Billing exists solely to charge organizations subscribing to Fluxora itself.
- **Not a payment processor for customers:** Fluxora does **not** process payments on behalf of its customers, nor does it provide marketplace payments, escrow, split settlements, or payouts.
- **Fluxora-only isolation:** Billing is scoped strictly to Fluxora; do not introduce Nimphy billing or any shared billing database/service between Fluxora and Nimphy.
- **No raw payment instrument storage:** Fluxora never stores raw card details or sensitive payment credentials; payment collection is delegated to external payment providers with server-side webhook/API verification.

### Confirmed Product Requirements vs. Unresolved Commercial Decisions

| Category | Status | Details |
|---|---|---|
| Tenant-scoped ownership | **Confirmed** | Subscriptions, entitlements, invoices, and payment records belong to an `Organization` under PostgreSQL `FORCE ROW LEVEL SECURITY` and `ADMIN_ROLES` (`owner`/`admin`) authorization. |
| Server-verified access grants | **Confirmed** | Browser redirects or client-side success messages never grant paid access; entitlements transition only on authenticated, signature-verified provider events or server-side verification. |
| Provider-independent billing domain | **Confirmed** | Core subscription and entitlement logic is decoupled from Razorpay, PayPal, or any single provider; pricing, plan IDs, and currencies are configurable. |
| Auditability & observability | **Confirmed** | All billing mutations write to `audit_log` and emit low-cardinality OpenTelemetry signals. |
| Subscription tiers & entitlement quotas | **Unresolved (`BILL-01`)** | Exact tier names, included repositories/seats/AI/simulation quotas, and plan differentiation require owner decision. |
| Pricing & currency matrix | **Unresolved (`BILL-01`)** | Actual INR/international prices, annual discounts, and currency-specific pricing are not yet defined (do not invent prices). |
| Trial / free-tier policy | **Unresolved (`BILL-01`)** | Whether Fluxora offers a free tier, time-limited trial, or card/mandate-upfront trial requires owner decision. |
| Renewal failure, grace, cancellation & refund rules | **Unresolved (`BILL-01`)** | Grace-period duration, retry/dunning cadence, immediate vs. end-of-period cancellation, proration, and refund/dispute entitlement revocation rules require owner decision. |
| PayPal Indian merchant & tax/regulatory eligibility | **Unresolved (`BILL-03` gate)** | PayPal recurring API availability for Indian merchants, supported currencies, settlement timelines, and GST/cross-border invoicing requirements require provider/legal/accounting confirmation. |
