-- Global Step 82 (Remediation A): Atomic worker-pool job claiming.
-- Forward-only migration: adds fluxora_claim_next_job_for_types(text, integer, text[])
-- so each worker pool (ingest, analysis, impact, simulation, ai) atomically claims
-- only its permitted job types inside PostgreSQL without touching unauthorized jobs.
--
-- Preserves the existing 2-argument fluxora_claim_next_job(text, integer) signature
-- for backwards compatibility with existing callers and tests.

CREATE OR REPLACE FUNCTION public.fluxora_claim_next_job_for_types(
  p_worker_id text,
  p_lease_seconds integer,
  p_allowed_types text[]
)
RETURNS TABLE (
  id uuid,
  organization_id uuid,
  type text,
  payload jsonb,
  status text,
  idempotency_key text,
  attempt_count integer,
  max_attempts integer,
  configured_max_attempts integer,
  available_at timestamptz,
  locked_at timestamptz,
  locked_by text,
  lease_expires_at timestamptz,
  last_error text,
  created_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  failed_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF p_worker_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_worker_id, E' \t\n\r')) = 0 THEN
    RAISE EXCEPTION 'p_worker_id must be a non-empty, non-whitespace string';
  END IF;

  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 THEN
    RAISE EXCEPTION 'p_lease_seconds must be a positive integer';
  END IF;

  -- Fail closed when allowed types are missing or empty (e.g. simulation pool with no async jobs).
  IF p_allowed_types IS NULL OR pg_catalog.cardinality(p_allowed_types) = 0 THEN
    RETURN;
  END IF;

  -- Dead-letter cleanup for exhausted expired running jobs and exhausted pending jobs
  -- scoped to the pool's allowed job types.
  UPDATE public.jobs AS j
  SET
    status = 'dead_letter',
    failed_at = pg_catalog.now(),
    locked_at = NULL,
    locked_by = NULL,
    lease_expires_at = NULL,
    last_error = CASE
      WHEN j.status = 'running'
        THEN 'Job lease expired after retry limit reached'
      ELSE COALESCE(j.last_error, 'Job exceeded retry limit while pending')
    END
  WHERE j.id IN (
    SELECT e.id
    FROM public.jobs AS e
    WHERE
      e.type = ANY(p_allowed_types)
      AND (
        (
          e.status = 'running'
          AND e.lease_expires_at IS NOT NULL
          AND e.lease_expires_at <= pg_catalog.now()
          AND e.attempt_count >= e.max_attempts
        )
        OR (
          e.status = 'pending'
          AND e.attempt_count >= e.max_attempts
        )
      )
    ORDER BY e.available_at ASC, e.id ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 25
  );

  -- Atomic claim candidate filtered strictly by p_allowed_types
  RETURN QUERY
  WITH candidate AS (
    SELECT j.id
    FROM public.jobs AS j
    WHERE
      j.type = ANY(p_allowed_types)
      AND (
        (
          j.status = 'pending'
          AND j.attempt_count < j.max_attempts
        )
        OR (
          j.status = 'running'
          AND j.lease_expires_at IS NOT NULL
          AND j.lease_expires_at <= pg_catalog.now()
          AND j.attempt_count < j.max_attempts
        )
      )
      AND j.available_at <= pg_catalog.now()
    ORDER BY j.available_at ASC, j.id ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 1
  )
  UPDATE public.jobs AS j
  SET
    status = 'running',
    attempt_count = j.attempt_count + 1,
    locked_at = pg_catalog.now(),
    locked_by = p_worker_id,
    lease_expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
    started_at = COALESCE(j.started_at, pg_catalog.now()),
    last_error = NULL
  FROM candidate
  WHERE j.id = candidate.id
  RETURNING
    j.id,
    j.organization_id,
    j.type,
    j.payload,
    j.status,
    j.idempotency_key,
    j.attempt_count,
    j.max_attempts,
    j.configured_max_attempts,
    j.available_at,
    j.locked_at,
    j.locked_by,
    j.lease_expires_at,
    j.last_error,
    j.created_at,
    j.started_at,
    j.completed_at,
    j.failed_at;
END;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_queue') THEN
    GRANT fluxora_queue TO CURRENT_USER;
    GRANT CREATE ON SCHEMA public TO fluxora_queue;
    ALTER FUNCTION public.fluxora_claim_next_job_for_types(text, integer, text[])
      OWNER TO fluxora_queue;
  END IF;
END
$$;

REVOKE ALL
  ON FUNCTION public.fluxora_claim_next_job_for_types(text, integer, text[])
  FROM PUBLIC;

GRANT EXECUTE
  ON FUNCTION public.fluxora_claim_next_job_for_types(text, integer, text[])
  TO CURRENT_USER;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
    GRANT EXECUTE ON FUNCTION public.fluxora_claim_next_job_for_types(text, integer, text[]) TO fluxora_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_rls_test') THEN
    GRANT EXECUTE ON FUNCTION public.fluxora_claim_next_job_for_types(text, integer, text[]) TO fluxora_rls_test;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_queue') THEN
    REVOKE CREATE ON SCHEMA public FROM fluxora_queue;
    REVOKE fluxora_queue FROM CURRENT_USER;
  END IF;
END
$$;
