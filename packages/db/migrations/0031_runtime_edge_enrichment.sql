-- Phase 10 Step 69: Runtime Graph Confidence Enrichment.
-- Adds public.runtime_edge_enrichments to store runtime corroboration of static
-- graph edges and runtime-only discovered service-to-service relationships without
-- mutating immutable static analysis_runs or graph_edges.
-- Forward-only; does not modify migrations 0014, 0029, or 0030.

CREATE TABLE IF NOT EXISTS public.runtime_edge_enrichments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  repository_id uuid NOT NULL
    REFERENCES public.repositories (id)
    ON DELETE CASCADE,

  analysis_run_id uuid NOT NULL
    REFERENCES public.analysis_runs (id)
    ON DELETE CASCADE,

  source_node_id uuid NOT NULL,
  target_node_id uuid NOT NULL,
  edge_type text NOT NULL DEFAULT 'CALLS',

  matched_static_edge_id uuid,
  relationship_category text NOT NULL,
  provenance text NOT NULL DEFAULT 'runtime-observed',
  statically_verified boolean NOT NULL,

  static_confidence double precision,
  effective_confidence double precision NOT NULL,
  runtime_confidence double precision NOT NULL,

  observation_count integer NOT NULL DEFAULT 0,
  distinct_trace_count integer NOT NULL DEFAULT 0,
  distinct_span_count integer NOT NULL DEFAULT 0,
  error_span_count integer NOT NULL DEFAULT 0,

  telemetry_source_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  correlation_policy_version text NOT NULL,

  first_observed_at timestamptz NOT NULL,
  last_observed_at timestamptz NOT NULL,

  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT runtime_edge_enrichments_source_node_run_fk
    FOREIGN KEY (source_node_id, analysis_run_id)
    REFERENCES public.graph_nodes (id, analysis_run_id)
    ON DELETE CASCADE,

  CONSTRAINT runtime_edge_enrichments_target_node_run_fk
    FOREIGN KEY (target_node_id, analysis_run_id)
    REFERENCES public.graph_nodes (id, analysis_run_id)
    ON DELETE CASCADE,

  CONSTRAINT runtime_edge_enrichments_source_node_repo_fk
    FOREIGN KEY (repository_id, source_node_id)
    REFERENCES public.graph_nodes (repository_id, id)
    ON DELETE CASCADE,

  CONSTRAINT runtime_edge_enrichments_target_node_repo_fk
    FOREIGN KEY (repository_id, target_node_id)
    REFERENCES public.graph_nodes (repository_id, id)
    ON DELETE CASCADE,

  CONSTRAINT runtime_edge_enrichments_static_edge_run_fk
    FOREIGN KEY (matched_static_edge_id, analysis_run_id)
    REFERENCES public.graph_edges (id, analysis_run_id)
    ON DELETE CASCADE,

  CONSTRAINT runtime_edge_enrichments_no_self_edge
    CHECK (source_node_id <> target_node_id),

  CONSTRAINT runtime_edge_enrichments_edge_type_not_empty
    CHECK (length(trim(edge_type)) > 0),

  CONSTRAINT runtime_edge_enrichments_category_check
    CHECK (relationship_category IN ('corroborated', 'runtime_only')),

  CONSTRAINT runtime_edge_enrichments_provenance_check
    CHECK (provenance = 'runtime-observed'),

  CONSTRAINT runtime_edge_enrichments_category_invariants_check
    CHECK (
      (
        relationship_category = 'corroborated'
        AND statically_verified = true
        AND matched_static_edge_id IS NOT NULL
        AND static_confidence IS NOT NULL
      )
      OR
      (
        relationship_category = 'runtime_only'
        AND statically_verified = false
        AND matched_static_edge_id IS NULL
        AND static_confidence IS NULL
      )
    ),

  CONSTRAINT runtime_edge_enrichments_static_confidence_range
    CHECK (static_confidence IS NULL OR (static_confidence >= 0.0 AND static_confidence <= 1.0)),

  CONSTRAINT runtime_edge_enrichments_effective_confidence_range
    CHECK (effective_confidence >= 0.0 AND effective_confidence <= 1.0),

  CONSTRAINT runtime_edge_enrichments_runtime_confidence_range
    CHECK (runtime_confidence >= 0.0 AND runtime_confidence <= 1.0),

  CONSTRAINT runtime_edge_enrichments_counts_non_negative
    CHECK (
      observation_count >= 0
      AND distinct_trace_count >= 0
      AND distinct_span_count >= 0
      AND error_span_count >= 0
    ),

  CONSTRAINT runtime_edge_enrichments_policy_version_not_empty
    CHECK (length(trim(correlation_policy_version)) > 0),

  CONSTRAINT runtime_edge_enrichments_time_order_check
    CHECK (last_observed_at >= first_observed_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS runtime_edge_enrichments_corroborated_uidx
  ON public.runtime_edge_enrichments (analysis_run_id, matched_static_edge_id)
  WHERE matched_static_edge_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS runtime_edge_enrichments_runtime_only_uidx
  ON public.runtime_edge_enrichments (analysis_run_id, source_node_id, target_node_id, edge_type)
  WHERE matched_static_edge_id IS NULL;

CREATE INDEX IF NOT EXISTS runtime_edge_enrichments_analysis_run_idx
  ON public.runtime_edge_enrichments (analysis_run_id);

CREATE INDEX IF NOT EXISTS runtime_edge_enrichments_source_idx
  ON public.runtime_edge_enrichments (analysis_run_id, source_node_id, edge_type);

CREATE INDEX IF NOT EXISTS runtime_edge_enrichments_target_idx
  ON public.runtime_edge_enrichments (analysis_run_id, target_node_id, edge_type);

CREATE INDEX IF NOT EXISTS runtime_edge_enrichments_repository_idx
  ON public.runtime_edge_enrichments (repository_id, analysis_run_id);

-- Partial index for deterministic keyset pagination of trace observations per repository
CREATE INDEX IF NOT EXISTS observations_repository_trace_lookup_idx
  ON public.observations (repository_id, trace_id, observed_at ASC, id ASC)
  WHERE signal_type = 'trace' AND trace_id IS NOT NULL AND span_id IS NOT NULL;

-- Authoritative repository_id derivation on INSERT and immutability on UPDATE
CREATE OR REPLACE FUNCTION public.fluxora_set_runtime_edge_enrichment_repository_id()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_derived_repo_id uuid;
BEGIN
  SELECT rs.repository_id INTO v_derived_repo_id
  FROM public.analysis_runs AS ar
  JOIN public.repository_snapshots AS rs ON rs.id = ar.snapshot_id
  WHERE ar.id = NEW.analysis_run_id;

  IF v_derived_repo_id IS NULL THEN
    RAISE EXCEPTION 'Cannot resolve repository_id for runtime_edge_enrichment with analysis_run_id %',
      NEW.analysis_run_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF NEW.repository_id IS NOT NULL AND NEW.repository_id IS DISTINCT FROM v_derived_repo_id THEN
    RAISE EXCEPTION 'Explicit repository_id % does not match analysis_run repository_id %',
      NEW.repository_id, v_derived_repo_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  NEW.repository_id := v_derived_repo_id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_runtime_edge_enrichments_set_repository_id ON public.runtime_edge_enrichments;
CREATE TRIGGER trg_runtime_edge_enrichments_set_repository_id
  BEFORE INSERT ON public.runtime_edge_enrichments
  FOR EACH ROW
  EXECUTE FUNCTION public.fluxora_set_runtime_edge_enrichment_repository_id();

CREATE OR REPLACE FUNCTION public.fluxora_prevent_runtime_edge_enrichment_lineage_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.repository_id IS DISTINCT FROM OLD.repository_id THEN
    RAISE EXCEPTION 'runtime_edge_enrichments.repository_id is immutable and cannot be updated'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.analysis_run_id IS DISTINCT FROM OLD.analysis_run_id THEN
    RAISE EXCEPTION 'runtime_edge_enrichments.analysis_run_id is immutable and cannot be updated'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.source_node_id IS DISTINCT FROM OLD.source_node_id THEN
    RAISE EXCEPTION 'runtime_edge_enrichments.source_node_id is immutable and cannot be updated'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.target_node_id IS DISTINCT FROM OLD.target_node_id THEN
    RAISE EXCEPTION 'runtime_edge_enrichments.target_node_id is immutable and cannot be updated'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.edge_type IS DISTINCT FROM OLD.edge_type THEN
    RAISE EXCEPTION 'runtime_edge_enrichments.edge_type is immutable and cannot be updated'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.matched_static_edge_id IS DISTINCT FROM OLD.matched_static_edge_id THEN
    RAISE EXCEPTION 'runtime_edge_enrichments.matched_static_edge_id is immutable and cannot be updated'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.relationship_category IS DISTINCT FROM OLD.relationship_category THEN
    RAISE EXCEPTION 'runtime_edge_enrichments.relationship_category is immutable and cannot be updated'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.statically_verified IS DISTINCT FROM OLD.statically_verified THEN
    RAISE EXCEPTION 'runtime_edge_enrichments.statically_verified is immutable and cannot be updated'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_runtime_edge_enrichments_prevent_lineage_mutation ON public.runtime_edge_enrichments;
CREATE TRIGGER trg_runtime_edge_enrichments_prevent_lineage_mutation
  BEFORE UPDATE ON public.runtime_edge_enrichments
  FOR EACH ROW
  EXECUTE FUNCTION public.fluxora_prevent_runtime_edge_enrichment_lineage_mutation();

-- Row-Level Security
ALTER TABLE public.runtime_edge_enrichments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.runtime_edge_enrichments FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS runtime_edge_enrichments_tenant_select ON public.runtime_edge_enrichments;
CREATE POLICY runtime_edge_enrichments_tenant_select ON public.runtime_edge_enrichments
  FOR SELECT
  USING (public.fluxora_repository_in_current_tenant(repository_id));

DROP POLICY IF EXISTS runtime_edge_enrichments_tenant_insert ON public.runtime_edge_enrichments;
CREATE POLICY runtime_edge_enrichments_tenant_insert ON public.runtime_edge_enrichments
  FOR INSERT
  WITH CHECK (public.fluxora_repository_in_current_tenant(repository_id));

DROP POLICY IF EXISTS runtime_edge_enrichments_tenant_update ON public.runtime_edge_enrichments;
CREATE POLICY runtime_edge_enrichments_tenant_update ON public.runtime_edge_enrichments
  FOR UPDATE
  USING (public.fluxora_repository_in_current_tenant(repository_id))
  WITH CHECK (public.fluxora_repository_in_current_tenant(repository_id));

DROP POLICY IF EXISTS runtime_edge_enrichments_tenant_delete ON public.runtime_edge_enrichments;
CREATE POLICY runtime_edge_enrichments_tenant_delete ON public.runtime_edge_enrichments
  FOR DELETE
  USING (public.fluxora_repository_in_current_tenant(repository_id));

-- Least-privilege runtime service role grants (if provisioned)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.runtime_edge_enrichments TO fluxora_app;
    GRANT EXECUTE ON FUNCTION public.fluxora_set_runtime_edge_enrichment_repository_id() TO fluxora_app;
    GRANT EXECUTE ON FUNCTION public.fluxora_prevent_runtime_edge_enrichment_lineage_mutation() TO fluxora_app;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.runtime_edge_enrichments TO fluxora_worker;
    GRANT EXECUTE ON FUNCTION public.fluxora_set_runtime_edge_enrichment_repository_id() TO fluxora_worker;
    GRANT EXECUTE ON FUNCTION public.fluxora_prevent_runtime_edge_enrichment_lineage_mutation() TO fluxora_worker;
  END IF;
END
$$;
