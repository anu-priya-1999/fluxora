-- Phase 10 Step 68 (Final Data Integrity Review):
-- Preserves OTLP metric semantics (signal_type, metric_kind, aggregation_temporality, is_monotonic)
-- and trace topology/provenance (service_name, trace_id, span_id, parent_span_id, span_kind,
-- span_status_code, span_status_message, start_time, end_time) on public.observations.
-- Forward-only; does not modify migration 0029.

ALTER TABLE public.observations
  ADD COLUMN IF NOT EXISTS service_name text,
  ADD COLUMN IF NOT EXISTS signal_type text,
  ADD COLUMN IF NOT EXISTS metric_kind text,
  ADD COLUMN IF NOT EXISTS aggregation_temporality text,
  ADD COLUMN IF NOT EXISTS is_monotonic boolean,
  ADD COLUMN IF NOT EXISTS trace_id text,
  ADD COLUMN IF NOT EXISTS span_id text,
  ADD COLUMN IF NOT EXISTS parent_span_id text,
  ADD COLUMN IF NOT EXISTS span_kind text,
  ADD COLUMN IF NOT EXISTS span_status_code text,
  ADD COLUMN IF NOT EXISTS span_status_message text,
  ADD COLUMN IF NOT EXISTS start_time timestamptz,
  ADD COLUMN IF NOT EXISTS end_time timestamptz;

ALTER TABLE public.observations
  DROP CONSTRAINT IF EXISTS observations_signal_type_check,
  ADD CONSTRAINT observations_signal_type_check
    CHECK (signal_type IS NULL OR signal_type IN ('metric', 'trace'));

ALTER TABLE public.observations
  DROP CONSTRAINT IF EXISTS observations_metric_kind_check,
  ADD CONSTRAINT observations_metric_kind_check
    CHECK (metric_kind IS NULL OR metric_kind IN ('gauge', 'sum'));

ALTER TABLE public.observations
  DROP CONSTRAINT IF EXISTS observations_aggregation_temporality_check,
  ADD CONSTRAINT observations_aggregation_temporality_check
    CHECK (aggregation_temporality IS NULL OR aggregation_temporality IN ('delta', 'cumulative'));

ALTER TABLE public.observations
  DROP CONSTRAINT IF EXISTS observations_metric_sum_semantics_check,
  ADD CONSTRAINT observations_metric_sum_semantics_check
    CHECK (
      metric_kind IS DISTINCT FROM 'sum'
      OR (aggregation_temporality IS NOT NULL AND is_monotonic IS NOT NULL)
    );

ALTER TABLE public.observations
  DROP CONSTRAINT IF EXISTS observations_metric_gauge_semantics_check,
  ADD CONSTRAINT observations_metric_gauge_semantics_check
    CHECK (
      metric_kind IS DISTINCT FROM 'gauge'
      OR (aggregation_temporality IS NULL AND is_monotonic IS NULL)
    );

ALTER TABLE public.observations
  DROP CONSTRAINT IF EXISTS observations_span_kind_check,
  ADD CONSTRAINT observations_span_kind_check
    CHECK (
      span_kind IS NULL
      OR span_kind IN ('unspecified', 'internal', 'server', 'client', 'producer', 'consumer')
    );

ALTER TABLE public.observations
  DROP CONSTRAINT IF EXISTS observations_span_status_code_check,
  ADD CONSTRAINT observations_span_status_code_check
    CHECK (
      span_status_code IS NULL
      OR span_status_code IN ('unset', 'ok', 'error')
    );

ALTER TABLE public.observations
  DROP CONSTRAINT IF EXISTS observations_span_time_order_check,
  ADD CONSTRAINT observations_span_time_order_check
    CHECK (start_time IS NULL OR end_time IS NULL OR end_time >= start_time);

CREATE INDEX IF NOT EXISTS observations_source_trace_span_idx
  ON public.observations (telemetry_source_id, trace_id, span_id)
  WHERE trace_id IS NOT NULL;
