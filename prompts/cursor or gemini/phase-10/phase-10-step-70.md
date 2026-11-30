# Phase 10, Step 70: Runtime Telemetry Evidence Enrichment for Deterministic Simulation

> **Note:** This prompt record is a reconstructed specification aligned with the completed Step 70 implementation, tests, and architecture documentation (`ADR-023`, `docs/DESIGN.md`, and `learning/implementations/phase-10/step-70-runtime-telemetry-simulation.md`), not a verbatim transcript of the original prompt.

## Objective

Connect Step 68's persisted OpenTelemetry `observations` and `telemetry_correlation` evidence to Fluxora's deterministic Simulation Engine (`packages/db/src/repositories/simulation-engine.ts` and `packages/shared-types/src/simulation-rules.ts`) as **opt-in, validated runtime telemetry evidence enrichment** under policy `runtime-simulation-v1`:

1. Evaluate node-level runtime `latency` (`ms`) and `error_rate` (`ratio`) observations through strict eligibility, unit, semantic, freshness, sample-count, active-source, and Step 68 mapping-confidence ($\ge 0.70$) gates inside a bounded, tenant-scoped `withTenant` PostgreSQL transaction.
2. Enrich matched simulation rule decisions with descriptive runtime-observation assumptions (`appendRuntimeTelemetryAssumptions`) while keeping static simulation (`use_runtime_telemetry: false`) as the default and preserving static rule outcomes (`resultingState`, `ruleId`, `affectedNode`, `capped`, `confidence`, and propagation paths).
3. Persist `EvidenceWriter.createSimulationStateEvidence` provenance (`metadata.runtimeTelemetry`) attributed to the dependency node (`edge.targetNodeId`) that informed the causal step, and expose opt-in controls (`use_runtime_telemetry`, `runtime_telemetry`) and response summaries (`runtime_telemetry`) on `POST /api/v1/scenarios/:id/run`.

## Scope & Correction History

- **Original Scope:** Step 70 ("Runtime Telemetry Simulation") aimed to incorporate observed runtime metrics (latency and error rates) into deterministic failure simulation so scenarios reflect real-world service behavior rather than relying solely on static assumptions.
- **Subsequent Correction / Scope Narrowing (`ADR-023`):** Historical latency or error-rate observations do not establish circuit-breaker or fallback behavior, and Step 68 telemetry mapping confidence is not simulation rule confidence. Rather than allowing runtime metrics to silently override static propagation rules, change resulting node states, alter propagation paths, or inflate simulation confidence, Step 70 was scoped to **opt-in runtime telemetry evidence enrichment**:
  - Static rules still govern all simulation propagation decisions and confidence scores.
  - Accepted runtime telemetry appends descriptive assumptions (`elevated` vs. `nominal` p95 latency and error rate) and links supporting observation/correlation evidence IDs.
  - Missing, stale, unit-incompatible, ambiguous, or low-confidence telemetry falls back identically to static-only simulation with explicit `RuntimeMetricRejectionReason` diagnostics.
- **Deferred Future Work (Explicitly Out of Scope for Step 70):** Actual runtime-driven simulation rule overrides (e.g., dynamically adjusting propagation severity or circuit-breaker/fallback assumptions from verified runtime signals) remain future work requiring explicit deterministic signal-to-rule mappings, dedicated tests, and a separate Architecture Decision Record.
