# Fluxora — Phase 10, Global Step 71: Runtime Circuit Breaker Signal Correlation & Deterministic Simulation Overrides

## Objective
Allow validated, per-dependency runtime circuit-breaker observations (`fluxora.circuit_breaker.trip_count`) to inform the deterministic Simulation Engine's existing `calls.circuit_breaker` rule via an opt-in, in-memory rule-input overlay without mutating static graph truth or using LLM inference.

## Key Requirements
1. **Canonical Runtime Signal Contract**: `fluxora.circuit_breaker.trip_count` (`signalType: metric`, `metricKind: sum`, `aggregationTemporality: delta`, `isMonotonic: true`, `unit: "1"`, finite non-negative integer value, resource `service.name`, data-point `fluxora.dependency.service`, valid `startTimeUnixNano` and `timeUnixNano`).
2. **OTLP Ingestion & Migration 0032**: Forward-only Migration 0032 adding `dependency_service_name` and `metric_unit` to `public.observations` with `CHECK` constraints and partial index; reject malformed or duplicate conflicting `fluxora.dependency.service` attributes while preserving Step 68/70 compatibility.
3. **Deterministic Correlation & Evaluator**: Correlate caller (`service.name` via Step 68 `telemetry_correlation` >= 0.70) and dependency (`fluxora.dependency.service` via `correlateServiceNameToGraphNodes` >= 0.70) to a unique static synchronous `CALLS` `GraphEdge`; reject ambiguous/missing mappings, multiple static edges, non-synchronous edges, cumulative counters, conflicting duplicate intervals, and overlapping intervals; deduplicate identical OTLP deliveries; do not treat zero trips as proof of absence.
4. **Simulation Engine & Opt-In API**: Require `runtime_telemetry.enable_rule_overrides: true` (valid only when runtime telemetry is enabled) to derive `hasCircuitBreaker: true` in-memory when static metadata is `"unknown"` and observed trip count > 0; preserve static `true` (corroborated) and never override explicit static `false` (reported as `static_false_conflict`).
5. **Evidence Provenance & Documentation**: Record full override metadata in `EvidenceWriter.createSimulationStateEvidence` and document `ADR-024`.
