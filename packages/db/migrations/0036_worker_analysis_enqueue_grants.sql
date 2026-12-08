-- Migration 0036: Least-privilege tenant-scoped SELECT and INSERT on public.jobs
-- for fluxora_worker so repository.ingest can atomically enqueue repository.analyze
-- inside the same withTenant transaction as repository_snapshots persistence.
-- FORCE ROW LEVEL SECURITY and jobs_tenant_select / jobs_tenant_insert remain enforced.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
    GRANT SELECT, INSERT ON TABLE public.jobs TO fluxora_worker;
  END IF;
END
$$;
