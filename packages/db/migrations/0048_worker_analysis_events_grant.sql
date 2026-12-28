-- Forward-only migration: allow fluxora_worker_analysis to emit outbox events
-- (e.g. graph.updated via INSERT ... ON CONFLICT DO UPDATE) inside persistGraphBuildTx
-- under FORCE ROW LEVEL SECURITY.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker_analysis') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE public.events TO fluxora_worker_analysis;
    GRANT EXECUTE ON FUNCTION public.fluxora_notify_event() TO fluxora_worker_analysis;
  END IF;
END
$$;
