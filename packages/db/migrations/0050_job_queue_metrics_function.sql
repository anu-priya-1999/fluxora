-- Global Step 86: Least-privilege job queue aggregate metrics function.
-- Provides bounded queue depth and oldest pending-job age grouped by
-- job type and status without exposing tenant identifiers or payloads.
-- Forward-only migration: preserves FORCE ROW LEVEL SECURITY on public.jobs.

CREATE OR REPLACE FUNCTION public.fluxora_get_job_queue_metrics()
RETURNS TABLE (
  job_type text,
  status text,
  job_count bigint,
  oldest_pending_age_seconds double precision
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT
    j.type::text AS job_type,
    j.status::text AS status,
    COUNT(*)::bigint AS job_count,
    COALESCE(
      EXTRACT(EPOCH FROM (now() - MIN(j.created_at) FILTER (WHERE j.status = 'pending'))),
      0
    )::double precision AS oldest_pending_age_seconds
  FROM public.jobs AS j
  GROUP BY j.type, j.status
$$;

ALTER FUNCTION public.fluxora_get_job_queue_metrics()
  OWNER TO fluxora_queue;

REVOKE ALL ON FUNCTION public.fluxora_get_job_queue_metrics() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_app') THEN
    GRANT EXECUTE ON FUNCTION public.fluxora_get_job_queue_metrics()
      TO fluxora_app;
  END IF;
END
$$;
