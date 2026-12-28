-- Global Step 82 Final Database Identity & Legacy Role Hardening:
-- 1. Enable direct LOGIN authentication (with NOINHERIT and least-privilege attributes)
--    for all five worker-pool roles without embedding passwords or credentials.
-- 2. Validate zero cross-pool, fluxora_queue, or legacy fluxora_worker memberships.
-- 3. Retire the legacy shared fluxora_worker runtime identity (NOLOGIN, NOINHERIT,
--    and revoke EXECUTE on job-claim and broker-auth functions) without dropping
--    historical table grants or terminating existing sessions.
-- 4. Make public.fluxora_claim_next_job_for_types(text, integer, text[]) fail closed
--    for unrecognized caller identities (SQLSTATE 42501), removing the generic
--    ELSE p_allowed_types fallback.
--
-- Forward-only migration: never mutates migrations 0040, 0041, or 0042 retroactively.
-- Never embeds passwords or credentials.

-- ============================================================================
-- 1. Enable LOGIN and verify least-privilege attributes & zero cross-pool memberships
-- ============================================================================
DO $$
DECLARE
  v_pool_roles text[] := ARRAY[
    'fluxora_worker_ingest',
    'fluxora_worker_analysis',
    'fluxora_worker_impact',
    'fluxora_worker_simulation',
    'fluxora_worker_ai'
  ];
  v_role text;
  v_other_role text;
  v_can_login boolean;
  v_inherit boolean;
  v_is_superuser boolean;
  v_can_create_db boolean;
  v_can_create_role boolean;
  v_bypasses_rls boolean;
  v_replication boolean;
BEGIN
  FOREACH v_role IN ARRAY v_pool_roles LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role) THEN
      RAISE EXCEPTION
        'Expected worker pool role "%" does not exist; migration 0042 must be applied first',
        v_role;
    END IF;

    EXECUTE pg_catalog.format(
      'ALTER ROLE %I LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
      v_role
    );

    SELECT
      r.rolcanlogin,
      r.rolinherit,
      r.rolsuper,
      r.rolcreatedb,
      r.rolcreaterole,
      r.rolbypassrls,
      r.rolreplication
    INTO
      v_can_login,
      v_inherit,
      v_is_superuser,
      v_can_create_db,
      v_can_create_role,
      v_bypasses_rls,
      v_replication
    FROM pg_catalog.pg_roles AS r
    WHERE r.rolname = v_role;

    IF NOT v_can_login
       OR v_inherit
       OR v_is_superuser
       OR v_can_create_db
       OR v_can_create_role
       OR v_bypasses_rls
       OR v_replication THEN
      RAISE EXCEPTION
        'Worker pool role "%" failed attribute verification; expected LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
        v_role;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_queue') THEN
      IF pg_catalog.pg_has_role(v_role, 'fluxora_queue', 'MEMBER') THEN
        RAISE EXCEPTION 'Worker pool role "%" must not be a member of fluxora_queue', v_role;
      END IF;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
      IF pg_catalog.pg_has_role(v_role, 'fluxora_worker', 'MEMBER') THEN
        RAISE EXCEPTION 'Worker pool role "%" must not be a member of legacy fluxora_worker', v_role;
      END IF;
    END IF;

    FOREACH v_other_role IN ARRAY v_pool_roles LOOP
      IF v_other_role <> v_role THEN
        IF pg_catalog.pg_has_role(v_role, v_other_role, 'MEMBER') THEN
          RAISE EXCEPTION
            'Cross-pool membership detected: worker pool role "%" must not be a member of "%"',
            v_role,
            v_other_role;
        END IF;
      END IF;
    END LOOP;
  END LOOP;
END
$$;

-- ============================================================================
-- 2. Retire legacy shared fluxora_worker runtime role
-- ============================================================================
DO $$
DECLARE
  v_pool_roles text[] := ARRAY[
    'fluxora_worker_ingest',
    'fluxora_worker_analysis',
    'fluxora_worker_impact',
    'fluxora_worker_simulation',
    'fluxora_worker_ai'
  ];
  v_pool_role text;
  v_can_login boolean;
  v_inherit boolean;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
    ALTER ROLE fluxora_worker NOLOGIN NOINHERIT;

    SELECT r.rolcanlogin, r.rolinherit
    INTO v_can_login, v_inherit
    FROM pg_catalog.pg_roles AS r
    WHERE r.rolname = 'fluxora_worker';

    IF v_can_login OR v_inherit THEN
      RAISE EXCEPTION 'Legacy role "fluxora_worker" must be NOLOGIN and NOINHERIT after retirement';
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_queue') THEN
      IF pg_catalog.pg_has_role('fluxora_worker', 'fluxora_queue', 'MEMBER') THEN
        RAISE EXCEPTION 'Legacy role "fluxora_worker" must not be a member of fluxora_queue';
      END IF;
    END IF;

    FOREACH v_pool_role IN ARRAY v_pool_roles LOOP
      IF pg_catalog.pg_has_role('fluxora_worker', v_pool_role, 'MEMBER') THEN
        RAISE EXCEPTION
          'Legacy role "fluxora_worker" must not be a member of worker pool role "%"',
          v_pool_role;
      END IF;
    END LOOP;

    IF to_regprocedure('public.fluxora_claim_next_job(text, integer)') IS NOT NULL THEN
      REVOKE EXECUTE ON FUNCTION public.fluxora_claim_next_job(text, integer) FROM fluxora_worker;
    END IF;

    IF to_regprocedure('public.fluxora_claim_next_job_for_types(text, integer, text[])') IS NOT NULL THEN
      REVOKE EXECUTE ON FUNCTION public.fluxora_claim_next_job_for_types(text, integer, text[]) FROM fluxora_worker;
    END IF;

    IF to_regprocedure('public.fluxora_issue_broker_task_auth(uuid, uuid, text, text, text, text, timestamptz)') IS NOT NULL THEN
      REVOKE EXECUTE ON FUNCTION public.fluxora_issue_broker_task_auth(uuid, uuid, text, text, text, text, timestamptz) FROM fluxora_worker;
    END IF;

    IF to_regprocedure('public.fluxora_consume_broker_task_auth(uuid, uuid, text, text, text, text)') IS NOT NULL THEN
      REVOKE EXECUTE ON FUNCTION public.fluxora_consume_broker_task_auth(uuid, uuid, text, text, text, text) FROM fluxora_worker;
    END IF;

    IF to_regprocedure('public.fluxora_revoke_broker_task_auth(uuid, uuid, text, text, text)') IS NOT NULL THEN
      REVOKE EXECUTE ON FUNCTION public.fluxora_revoke_broker_task_auth(uuid, uuid, text, text, text) FROM fluxora_worker;
    END IF;
  END IF;
END
$$;

-- ============================================================================
-- 3. Make fluxora_claim_next_job_for_types fail closed for unrecognized callers
-- ============================================================================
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
DECLARE
  v_caller_role text;
  v_db_allowed_types text[];
  v_effective_types text[];
  v_requested_type text;
BEGIN
  IF p_worker_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_worker_id, E' \t\n\r')) = 0 THEN
    RAISE EXCEPTION 'p_worker_id must be a non-empty, non-whitespace string';
  END IF;

  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 THEN
    RAISE EXCEPTION 'p_lease_seconds must be a positive integer';
  END IF;

  -- Resolve the caller identity from the active SET ROLE (if any, e.g. in isolated
  -- test sessions) or the authenticated PostgreSQL session_user.
  v_caller_role := COALESCE(
    NULLIF(pg_catalog.current_setting('role', true), 'none'),
    session_user::text
  );

  CASE v_caller_role
    WHEN 'fluxora_worker_ingest' THEN
      v_db_allowed_types := ARRAY['repository.ingest', 'pull_request.webhook', 'telemetry.enrich']::text[];
    WHEN 'fluxora_worker_analysis' THEN
      v_db_allowed_types := ARRAY['repository.analyze']::text[];
    WHEN 'fluxora_worker_impact' THEN
      v_db_allowed_types := ARRAY['pull_request.impact_analysis']::text[];
    WHEN 'fluxora_worker_simulation' THEN
      v_db_allowed_types := ARRAY[]::text[];
    WHEN 'fluxora_worker_ai' THEN
      v_db_allowed_types := ARRAY['simulation.narration', 'chat.query']::text[];
    ELSE
      RAISE EXCEPTION
        'Caller role "%" is not authorized to invoke fluxora_claim_next_job_for_types',
        v_caller_role
        USING ERRCODE = '42501';
  END CASE;

  -- Enforce pool-specific allowlist: reject any requested type outside v_db_allowed_types.
  IF p_allowed_types IS NOT NULL THEN
    FOREACH v_requested_type IN ARRAY p_allowed_types LOOP
      IF NOT (v_requested_type = ANY(v_db_allowed_types)) THEN
        RAISE EXCEPTION
          'Worker role "%" is not authorized to claim job type "%"',
          v_caller_role,
          v_requested_type
          USING ERRCODE = '42501';
      END IF;
    END LOOP;
    v_effective_types := p_allowed_types;
  ELSE
    v_effective_types := v_db_allowed_types;
  END IF;

  -- Fail closed when effective allowed types are missing or empty (e.g. simulation pool).
  IF v_effective_types IS NULL OR pg_catalog.cardinality(v_effective_types) = 0 THEN
    RETURN;
  END IF;

  -- Dead-letter cleanup for exhausted expired running jobs and exhausted pending jobs
  -- scoped to the pool's effective allowed job types.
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
      e.type = ANY(v_effective_types)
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

  -- Atomic claim candidate filtered strictly by v_effective_types.
  RETURN QUERY
  WITH candidate AS (
    SELECT j.id
    FROM public.jobs AS j
    WHERE
      j.type = ANY(v_effective_types)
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
    REVOKE CREATE ON SCHEMA public FROM fluxora_queue;
    REVOKE fluxora_queue FROM CURRENT_USER;
  END IF;
END
$$;

REVOKE ALL ON FUNCTION public.fluxora_claim_next_job_for_types(text, integer, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fluxora_claim_next_job_for_types(text, integer, text[]) TO
  fluxora_worker_ingest,
  fluxora_worker_analysis,
  fluxora_worker_impact,
  fluxora_worker_simulation,
  fluxora_worker_ai;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
    REVOKE EXECUTE ON FUNCTION public.fluxora_claim_next_job_for_types(text, integer, text[]) FROM fluxora_worker;
  END IF;
END
$$;
