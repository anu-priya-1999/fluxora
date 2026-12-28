-- Forward-only migration: add tenant-scoped UPDATE RLS policy on public.events
-- for fluxora_worker_analysis so idempotent INSERT ... ON CONFLICT (organization_id,
-- idempotency_key) DO UPDATE SET id = events.id inside persistGraphBuildTx passes
-- FORCE ROW LEVEL SECURITY without exposing cross-tenant updates or PUBLIC access.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker_analysis') THEN
    GRANT EXECUTE ON FUNCTION public.fluxora_current_org_id() TO fluxora_worker_analysis;
  END IF;
END
$$;

DROP POLICY IF EXISTS events_worker_analysis_update ON public.events;
CREATE POLICY events_worker_analysis_update ON public.events
  FOR UPDATE
  TO fluxora_worker_analysis
  USING (organization_id = public.fluxora_current_org_id())
  WITH CHECK (organization_id = public.fluxora_current_org_id());
