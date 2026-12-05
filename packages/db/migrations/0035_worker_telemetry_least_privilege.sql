-- Migration 0035: Remove unnecessary DELETE access for fluxora_worker on telemetry tables.
--
-- Worker handlers only SELECT, INSERT, and UPDATE public.observations,
-- public.telemetry_sources, and public.runtime_edge_enrichments.
-- Revoking DELETE enforces least-privilege separation while preserving
-- SELECT, INSERT, UPDATE, RLS/FORCE RLS policies, and fluxora_app grants.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
    REVOKE DELETE ON TABLE public.observations FROM fluxora_worker;
    REVOKE DELETE ON TABLE public.telemetry_sources FROM fluxora_worker;
    REVOKE DELETE ON TABLE public.runtime_edge_enrichments FROM fluxora_worker;
  END IF;
END
$$;
