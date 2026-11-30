-- Phase 10 Step 71: Runtime Circuit Breaker Signal Correlation & Deterministic Simulation Overrides.
-- Preserves explicit per-dependency relationship identity (`dependency_service_name`)
-- and canonical OTLP metric unit (`metric_unit`) on `public.observations`.
-- Forward-only; does not modify migrations 0029, 0030, or 0031.

ALTER TABLE public.observations
  ADD COLUMN IF NOT EXISTS dependency_service_name text,
  ADD COLUMN IF NOT EXISTS metric_unit text;

ALTER TABLE public.observations
  DROP CONSTRAINT IF EXISTS observations_dependency_service_name_check,
  ADD CONSTRAINT observations_dependency_service_name_check
    CHECK (
      dependency_service_name IS NULL
      OR (
        length(trim(dependency_service_name)) > 0
        AND char_length(dependency_service_name) <= 255
        AND dependency_service_name = trim(dependency_service_name)
      )
    );

ALTER TABLE public.observations
  DROP CONSTRAINT IF EXISTS observations_metric_unit_check,
  ADD CONSTRAINT observations_metric_unit_check
    CHECK (
      metric_unit IS NULL
      OR (
        length(trim(metric_unit)) > 0
        AND char_length(metric_unit) <= 64
        AND metric_unit = trim(metric_unit)
      )
    );

CREATE INDEX IF NOT EXISTS observations_repository_metric_dep_observed_at_idx
  ON public.observations (repository_id, metric_name, observed_at DESC, id DESC)
  WHERE dependency_service_name IS NOT NULL;
