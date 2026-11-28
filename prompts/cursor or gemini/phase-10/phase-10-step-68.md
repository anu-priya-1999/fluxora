# Phase 10 — Global Step 68: OpenTelemetry Ingestion & GraphNode Correlation

## Objective
Implement the OpenTelemetry-compatible OTLP/HTTP JSON ingestion endpoint (`POST /api/v1/telemetry/sources/:id/ingest`) and deterministic `service.name`-to-`GraphNode` correlation layer with `EvidenceWriter` provenance on top of Step 67's `telemetry_sources` and `observations` foundation.

## Scope
- `@fluxora/shared-types`: `telemetry_correlation` evidence subject type, correlation/ingestion DTOs, and batch bounds
- `@fluxora/db`: `EvidenceWriter.createTelemetryCorrelationEvidence`, `telemetry-correlation.ts` (`correlateServiceNameToGraphNodes`, `ingestTelemetryObservations`)
- `@fluxora/api`: `POST /api/v1/telemetry/sources/:id/ingest` OTLP/HTTP JSON validation, auth, and handler
- Unit, DB/RLS integration, and HTTP contract tests
- Canonical architecture docs, ADR-021, and Step 68 learning artifacts

## Non-Goals
- No upgrading static `GraphEdge` confidence or creating runtime-discovered `GraphEdge`s
- No simulation engine rule overrides or frontend dashboards
- No `application/x-protobuf` OTLP transport or LLM-based correlation
