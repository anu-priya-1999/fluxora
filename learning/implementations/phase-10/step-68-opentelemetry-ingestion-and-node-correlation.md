# Step 68: OpenTelemetry Ingestion and GraphNode Correlation

## Summary
Implemented `POST /api/v1/telemetry/sources/:id/ingest` for signal-specific OTLP/HTTP JSON (`ExportTraceServiceRequest` and `ExportMetricsServiceRequest`) and deterministic `service.name`-to-`GraphNode` correlation in `@fluxora/db` and `@fluxora/api`.

## Key Architectural Decisions
- **OTLP/HTTP Compliance**: Accepts signal-specific `resourceSpans` or `resourceMetrics` (never combined), returning `ExportTraceServiceResponse` (`partialSuccess.rejectedSpans`), `ExportMetricsServiceResponse` (`partialSuccess.rejectedDataPoints`), and `google.rpc.Status` error payloads. Standard OTel exporters target this route via `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` / `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` with `Authorization: Bearer <token>`.
- **Gzip & Bomb Protection**: Supports `Content-Encoding: gzip` and `identity` (rejecting others with `415`), enforcing the `1 MiB` body limit both on the compressed stream and after decompression via streaming `createGunzip`.
- **Metric Semantics**: Supports `gauge` and `sum` (`DELTA`/`CUMULATIVE` `aggregationTemporality` and `isMonotonic`); explicitly rejects `histogram`, `exponentialHistogram`, and `summary` without silently treating histogram `sum` as a complete histogram. Migration `0030_telemetry_semantic_and_trace_preservation.sql` persists `service_name`, `signal_type`, `metric_kind`, `aggregation_temporality`, and `is_monotonic` on `public.observations`.
- **Trace Topology Preservation**: Span ingestion extracts and persists `trace_id`, `span_id`, `parent_span_id`, `service_name`, `span_kind`, `span_status_code`, `span_status_message`, `start_time`, and `end_time` on `public.observations` (Migration `0030`) so trace call relationships survive for Step 69 runtime graph enrichment.
- **At-Least-Once Observations & Immutable Evidence**: `observations` are appended with at-least-once semantics (avoiding unsafe deduplication of repeated measurements), while `telemetry_correlation` `Evidence` rows are written with append-only, immutable duplicate handling (`ON CONFLICT (id) DO NOTHING` + exact immutable content verification, raising `EvidenceIntegrityError` on conflicting content under the same deterministic ID, and omitting mutable per-batch `observationCount` from `metadata`).
- **Confidence Tiers**:
  - `Exact` (`0.95`): Case-sensitive trimmed `service.name` match to a single node (`< 1.0` because name equality does not prove environment/deployment identity).
  - `Normalized` (`0.75`): Case-insensitive separator-normalized match (`_`, `.`, `/`, whitespace -> `-`) to a single node (lower due to potential normalization collisions).
  - `Ambiguous` (`0`): Multiple candidates match; `node_id` remains `NULL` to preserve deterministic graph truth.
  - `Unmatched` / `no_graph_snapshot` (`0`): No matching node or no completed/partial `AnalysisRun`; `node_id` remains `NULL`.

## Verification
- `packages/db/src/repositories/telemetry-correlation.test.ts`
- `apps/api/src/http/telemetry-ingest.test.ts`
- `pnpm --filter @fluxora/db test`, `pnpm --filter @fluxora/api test`, `pnpm lint`, `pnpm lint:evidence`, `pnpm typecheck`
