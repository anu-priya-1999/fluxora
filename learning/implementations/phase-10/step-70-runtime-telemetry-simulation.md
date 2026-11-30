# Step 70: Runtime Telemetry Evidence Enrichment for Deterministic Simulation

## Summary
Implemented opt-in, validated runtime telemetry evidence enrichment (`latency` in `ms` and `error_rate` in `ratio`) for the deterministic Simulation Engine under policy `runtime-simulation-v1`, preserving static-only simulation as the default, keeping static rules responsible for all propagation decisions and confidence, and recording full `EvidenceWriter` provenance. Actual runtime-driven rule overrides remain future work requiring explicit deterministic signal-to-rule mappings, tests, and a dedicated decision record.

## Key Architectural Decisions
- **Strict Eligibility & Unit Policy (`packages/db/src/repositories/simulation-telemetry.ts`)**:
  - Requires active `telemetry_sources`, `node_id` mapped to the target repository and `analysis_run_id`, and Step 68 `telemetry_correlation` confidence $\ge 0.70$ (`ambiguous` and `unmatched` rejected). Telemetry mapping confidence is not simulation confidence.
  - Enforces canonical units: `latency` (`ms`, finite $\ge 0$) from `trace.span.duration_ms` (deduplicated by `(trace_id, span_id)`) or `gauge` metrics with explicit `_ms`/`.duration_ms` suffix; `error_rate` (`ratio` in `[0, 1]`) from `gauge` `.error_rate` metrics or deduplicated trace-span error ratios. Rejects `sum` counters and incompatible units (`_s`, `error_count`).
  - Enforces bounded window (default 24h, max 30d), freshness (default 1h `maxStalenessMs`), minimum samples (default 5), and `MAX_SIMULATION_OBSERVATION_ROWS = 25_000` over existing `observations` indexes under PostgreSQL RLS.
- **Deterministic Simulation Integration (`packages/shared-types/src/simulation-rules.ts`, `packages/db/src/repositories/simulation-engine.ts`)**:
  - `appendRuntimeTelemetryAssumptions` appends descriptive runtime-observation assumptions to matched rule decisions only when accepted metrics are present, preserving `resultingState`, `ruleId`, `affectedNode`, `capped`, `confidence`, and propagation paths unchanged from the static baseline; missing or rejected metrics fall back identically to static behavior.
- **Evidence & API Compatibility (`apps/api/src/http/simulation-request.ts`, `simulation-response.ts`, `simulation.ts`)**:
  - `EvidenceWriter.createSimulationStateEvidence` records `metadata.runtimeTelemetry` (`source: "runtime-observed" | "static-assumption"`, `dependencyNodeId`, `nodeEvaluation`, `supportingObservationIds`, `supportingEvidenceIds`) attributed to the dependency node (`edge.targetNodeId`) that informed the causal step, without touching static `graph_edge` evidence.
  - `POST /api/v1/scenarios/:id/run` accepts optional `use_runtime_telemetry` and `runtime_telemetry` configuration, returning `runtime_telemetry` summary on `SimulationResponse` when enabled.
