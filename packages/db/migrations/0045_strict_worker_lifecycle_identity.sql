-- Global Step 82 Security Remediation (Migration 0045 — Strict Worker Lifecycle Identity):
-- Remediates security audit findings on migration 0044:
--   1. Removes the unrestricted fluxora_rls_test lifecycle authorization bypass.
--   2. Removes the general active-role fallback so production lifecycle
--      authorization derives caller identity exclusively from authenticated session_user.
--   3. Revokes EXECUTE on all lifecycle functions and the caller resolver from
--      fluxora_rls_test, legacy fluxora_worker, and PUBLIC.
--   4. Strengthens migration verification to audit role attributes and memberships
--      for all five worker-pool LOGIN identities as well as test/legacy/PUBLIC grants.
--
-- Forward-only migration: never mutates migrations 0001-0044 retroactively.

-- ============================================================================
-- 1. Obtain temporary owner-role authority and schema privileges
-- ============================================================================
GRANT fluxora_queue TO CURRENT_USER;
GRANT CREATE ON SCHEMA public TO fluxora_queue;

-- ============================================================================
-- 2. Replace caller-identity & pool-allowlist resolver (session_user only)
-- ============================================================================
DROP FUNCTION IF EXISTS public.fluxora_resolve_lifecycle_caller_authorization();

CREATE OR REPLACE FUNCTION public.fluxora_resolve_lifecycle_caller_authorization(
  OUT caller_role text,
  OUT allowed_types text[]
)
RETURNS record
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- Derive caller identity exclusively from authenticated PostgreSQL session_user.
  -- Never fall back to SET ROLE active role, current_user, custom GUCs, or
  -- test-role exceptions.
  caller_role := session_user::text;

  CASE caller_role
    WHEN 'fluxora_worker_ingest' THEN
      allowed_types := ARRAY['repository.ingest', 'pull_request.webhook', 'telemetry.enrich']::text[];
    WHEN 'fluxora_worker_analysis' THEN
      allowed_types := ARRAY['repository.analyze']::text[];
    WHEN 'fluxora_worker_impact' THEN
      allowed_types := ARRAY['pull_request.impact_analysis']::text[];
    WHEN 'fluxora_worker_simulation' THEN
      allowed_types := ARRAY[]::text[];
    WHEN 'fluxora_worker_ai' THEN
      allowed_types := ARRAY['simulation.narration', 'chat.query']::text[];
    ELSE
      RAISE EXCEPTION
        'Caller role "%" is not authorized to invoke job lifecycle functions',
        caller_role
        USING ERRCODE = '42501';
  END CASE;
END;
$$;

-- ============================================================================
-- 3. Replace fluxora_complete_job without test-role bypass
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fluxora_complete_job(
  p_job_id uuid,
  p_worker_id text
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
  v_allowed_types text[];
  v_job_type text;
BEGIN
  SELECT auth.caller_role, auth.allowed_types
  INTO v_caller_role, v_allowed_types
  FROM public.fluxora_resolve_lifecycle_caller_authorization() AS auth;

  SELECT j.type
  INTO v_job_type
  FROM public.jobs AS j
  WHERE j.id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF NOT (v_job_type = ANY(v_allowed_types)) THEN
    RAISE EXCEPTION
      'Worker role "%" is not authorized to complete job "%" of type "%"',
      v_caller_role,
      p_job_id,
      v_job_type
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  UPDATE public.jobs AS j
  SET
    status = 'completed',
    completed_at = pg_catalog.now(),
    locked_at = NULL,
    locked_by = NULL,
    lease_expires_at = NULL
  WHERE j.id = p_job_id
    AND j.type = ANY(v_allowed_types)
    AND j.locked_by = p_worker_id
    AND j.lease_expires_at > pg_catalog.now()
    AND j.status = 'running'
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

-- ============================================================================
-- 4. Replace fluxora_fail_job without test-role bypass
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fluxora_fail_job(
  p_job_id uuid,
  p_worker_id text,
  p_error text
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
  v_allowed_types text[];
  v_job_type text;
BEGIN
  SELECT auth.caller_role, auth.allowed_types
  INTO v_caller_role, v_allowed_types
  FROM public.fluxora_resolve_lifecycle_caller_authorization() AS auth;

  SELECT j.type
  INTO v_job_type
  FROM public.jobs AS j
  WHERE j.id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF NOT (v_job_type = ANY(v_allowed_types)) THEN
    RAISE EXCEPTION
      'Worker role "%" is not authorized to fail job "%" of type "%"',
      v_caller_role,
      p_job_id,
      v_job_type
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  UPDATE public.jobs AS j
  SET
    status = CASE
      WHEN j.attempt_count >= j.max_attempts THEN 'dead_letter'
      ELSE 'failed'
    END,
    failed_at = pg_catalog.now(),
    last_error = p_error,
    locked_at = NULL,
    locked_by = NULL,
    lease_expires_at = NULL
  WHERE j.id = p_job_id
    AND j.type = ANY(v_allowed_types)
    AND j.locked_by = p_worker_id
    AND j.lease_expires_at > pg_catalog.now()
    AND j.status = 'running'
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

-- ============================================================================
-- 5. Replace fluxora_retry_failed_job without test-role bypass
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fluxora_retry_failed_job(
  p_job_id uuid,
  p_worker_id text,
  p_retry_delay_seconds integer DEFAULT 0,
  p_error text DEFAULT NULL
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
  v_allowed_types text[];
  v_job_type text;
BEGIN
  SELECT auth.caller_role, auth.allowed_types
  INTO v_caller_role, v_allowed_types
  FROM public.fluxora_resolve_lifecycle_caller_authorization() AS auth;

  SELECT j.type
  INTO v_job_type
  FROM public.jobs AS j
  WHERE j.id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF NOT (v_job_type = ANY(v_allowed_types)) THEN
    RAISE EXCEPTION
      'Worker role "%" is not authorized to retry job "%" of type "%"',
      v_caller_role,
      p_job_id,
      v_job_type
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  UPDATE public.jobs AS j
  SET
    status = CASE
      WHEN j.attempt_count >= j.max_attempts THEN 'dead_letter'
      ELSE 'pending'
    END,
    available_at = CASE
      WHEN j.attempt_count >= j.max_attempts THEN j.available_at
      ELSE pg_catalog.now() + pg_catalog.make_interval(secs => GREATEST(0, COALESCE(p_retry_delay_seconds, 0)))
    END,
    failed_at = CASE
      WHEN j.attempt_count >= j.max_attempts THEN pg_catalog.now()
      ELSE j.failed_at
    END,
    last_error = COALESCE(p_error, j.last_error),
    locked_at = NULL,
    locked_by = NULL,
    lease_expires_at = NULL
  WHERE j.id = p_job_id
    AND j.type = ANY(v_allowed_types)
    AND j.locked_by = p_worker_id
    AND j.lease_expires_at > pg_catalog.now()
    AND j.status = 'running'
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

-- ============================================================================
-- 6. Replace fluxora_renew_job_lease without test-role bypass
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fluxora_renew_job_lease(
  p_job_id uuid,
  p_worker_id text,
  p_lease_seconds integer DEFAULT 60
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
  v_allowed_types text[];
  v_job_type text;
BEGIN
  SELECT auth.caller_role, auth.allowed_types
  INTO v_caller_role, v_allowed_types
  FROM public.fluxora_resolve_lifecycle_caller_authorization() AS auth;

  IF p_job_id IS NULL THEN
    RAISE EXCEPTION 'p_job_id must not be null';
  END IF;

  IF p_worker_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_worker_id, E' \t\n\r')) = 0 THEN
    RAISE EXCEPTION 'p_worker_id must be a non-empty, non-whitespace string';
  END IF;

  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 OR p_lease_seconds > 900 THEN
    RAISE EXCEPTION 'p_lease_seconds must be an integer between 1 and 900';
  END IF;

  SELECT j.type
  INTO v_job_type
  FROM public.jobs AS j
  WHERE j.id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF NOT (v_job_type = ANY(v_allowed_types)) THEN
    RAISE EXCEPTION
      'Worker role "%" is not authorized to renew lease for job "%" of type "%"',
      v_caller_role,
      p_job_id,
      v_job_type
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  UPDATE public.jobs AS j
  SET
    lease_expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds)
  WHERE j.id = p_job_id
    AND j.type = ANY(v_allowed_types)
    AND j.locked_by = p_worker_id
    AND j.status = 'running'
    AND j.lease_expires_at IS NOT NULL
    AND j.lease_expires_at > pg_catalog.now()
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

-- ============================================================================
-- 7. Ownership, PUBLIC/legacy/test revocation, and pool-only EXECUTE grants
-- ============================================================================
ALTER FUNCTION public.fluxora_resolve_lifecycle_caller_authorization()
  OWNER TO fluxora_queue;
ALTER FUNCTION public.fluxora_complete_job(uuid, text)
  OWNER TO fluxora_queue;
ALTER FUNCTION public.fluxora_fail_job(uuid, text, text)
  OWNER TO fluxora_queue;
ALTER FUNCTION public.fluxora_retry_failed_job(uuid, text, integer, text)
  OWNER TO fluxora_queue;
ALTER FUNCTION public.fluxora_renew_job_lease(uuid, text, integer)
  OWNER TO fluxora_queue;

REVOKE CREATE ON SCHEMA public FROM fluxora_queue;
REVOKE fluxora_queue FROM CURRENT_USER;

REVOKE ALL ON FUNCTION public.fluxora_resolve_lifecycle_caller_authorization() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fluxora_complete_job(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fluxora_fail_job(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fluxora_retry_failed_job(uuid, text, integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fluxora_renew_job_lease(uuid, text, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  public.fluxora_resolve_lifecycle_caller_authorization(),
  public.fluxora_complete_job(uuid, text),
  public.fluxora_fail_job(uuid, text, text),
  public.fluxora_retry_failed_job(uuid, text, integer, text),
  public.fluxora_renew_job_lease(uuid, text, integer)
TO
  fluxora_worker_ingest,
  fluxora_worker_analysis,
  fluxora_worker_impact,
  fluxora_worker_simulation,
  fluxora_worker_ai;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_rls_test') THEN
    REVOKE EXECUTE ON FUNCTION
      public.fluxora_resolve_lifecycle_caller_authorization(),
      public.fluxora_complete_job(uuid, text),
      public.fluxora_fail_job(uuid, text, text),
      public.fluxora_retry_failed_job(uuid, text, integer, text),
      public.fluxora_renew_job_lease(uuid, text, integer)
    FROM fluxora_rls_test;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
    REVOKE EXECUTE ON FUNCTION
      public.fluxora_resolve_lifecycle_caller_authorization(),
      public.fluxora_complete_job(uuid, text),
      public.fluxora_fail_job(uuid, text, text),
      public.fluxora_retry_failed_job(uuid, text, integer, text),
      public.fluxora_renew_job_lease(uuid, text, integer)
    FROM fluxora_worker;
  END IF;
END
$$;

-- ============================================================================
-- 8. Verification block: ownership, search_path, grants, and full role audit
-- ============================================================================
DO $$
DECLARE
  v_signatures text[] := ARRAY[
    'public.fluxora_resolve_lifecycle_caller_authorization()',
    'public.fluxora_complete_job(uuid, text)',
    'public.fluxora_fail_job(uuid, text, text)',
    'public.fluxora_retry_failed_job(uuid, text, integer, text)',
    'public.fluxora_renew_job_lease(uuid, text, integer)'
  ];
  v_pool_roles text[] := ARRAY[
    'fluxora_worker_ingest',
    'fluxora_worker_analysis',
    'fluxora_worker_impact',
    'fluxora_worker_simulation',
    'fluxora_worker_ai'
  ];
  v_sig text;
  v_role text;
  v_other_role text;
  v_owner name;
  v_secdef boolean;
  v_proconfig text[];
  v_public_execute boolean;
  v_legacy_execute boolean;
  v_rls_test_execute boolean;
  v_pool_execute boolean;
  v_can_login boolean;
  v_inherit boolean;
  v_is_superuser boolean;
  v_can_create_db boolean;
  v_can_create_role boolean;
  v_replication boolean;
  v_bypasses_rls boolean;
  v_inheriting_member boolean;
BEGIN
  FOREACH v_sig IN ARRAY v_signatures LOOP
    SELECT r.rolname, p.prosecdef, p.proconfig
    INTO v_owner, v_secdef, v_proconfig
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_roles AS r ON r.oid = p.proowner
    WHERE p.oid = v_sig::regprocedure;

    IF v_owner IS DISTINCT FROM 'fluxora_queue' THEN
      RAISE EXCEPTION 'function % owner is %, expected fluxora_queue', v_sig, v_owner;
    END IF;

    IF NOT v_secdef THEN
      RAISE EXCEPTION 'function % must be SECURITY DEFINER', v_sig;
    END IF;

    IF v_proconfig IS NULL OR NOT ('search_path=pg_catalog, public, pg_temp' = ANY(v_proconfig)) THEN
      RAISE EXCEPTION 'function % must pin search_path=pg_catalog, public, pg_temp', v_sig;
    END IF;

    SELECT COALESCE((
      SELECT bool_or(acl.privilege_type = 'EXECUTE' AND acl.grantee = 0)
      FROM pg_catalog.pg_proc AS p
      CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) AS acl
      WHERE p.oid = v_sig::regprocedure
    ), false)
    INTO v_public_execute;

    IF v_public_execute THEN
      RAISE EXCEPTION 'PUBLIC retains EXECUTE on %', v_sig;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
      SELECT pg_catalog.has_function_privilege('fluxora_worker', v_sig, 'EXECUTE')
      INTO v_legacy_execute;

      IF v_legacy_execute THEN
        RAISE EXCEPTION 'legacy role fluxora_worker retains EXECUTE on %', v_sig;
      END IF;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_rls_test') THEN
      SELECT pg_catalog.has_function_privilege('fluxora_rls_test', v_sig, 'EXECUTE')
      INTO v_rls_test_execute;

      IF v_rls_test_execute THEN
        RAISE EXCEPTION 'test role fluxora_rls_test retains EXECUTE on %', v_sig;
      END IF;
    END IF;

    FOREACH v_role IN ARRAY v_pool_roles LOOP
      SELECT pg_catalog.has_function_privilege(v_role, v_sig, 'EXECUTE')
      INTO v_pool_execute;

      IF NOT v_pool_execute THEN
        RAISE EXCEPTION 'worker pool role % lacks EXECUTE on %', v_role, v_sig;
      END IF;
    END LOOP;
  END LOOP;

  -- Audit every worker-pool LOGIN identity's attributes and memberships
  FOREACH v_role IN ARRAY v_pool_roles LOOP
    SELECT
      r.rolcanlogin,
      r.rolinherit,
      r.rolsuper,
      r.rolcreatedb,
      r.rolcreaterole,
      r.rolreplication,
      r.rolbypassrls
    INTO
      v_can_login,
      v_inherit,
      v_is_superuser,
      v_can_create_db,
      v_can_create_role,
      v_replication,
      v_bypasses_rls
    FROM pg_catalog.pg_roles AS r
    WHERE r.rolname = v_role;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'worker pool role % does not exist', v_role;
    END IF;

    IF NOT v_can_login
       OR v_inherit
       OR v_is_superuser
       OR v_can_create_db
       OR v_can_create_role
       OR v_replication
       OR v_bypasses_rls THEN
      RAISE EXCEPTION
        'worker pool role % failed attribute verification (expected LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS)',
        v_role;
    END IF;

    IF pg_catalog.pg_has_role(v_role, 'fluxora_queue', 'MEMBER') THEN
      RAISE EXCEPTION 'worker pool role % must not be a member of fluxora_queue', v_role;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
      IF pg_catalog.pg_has_role(v_role, 'fluxora_worker', 'MEMBER') THEN
        RAISE EXCEPTION 'worker pool role % must not be a member of fluxora_worker', v_role;
      END IF;
    END IF;

    FOREACH v_other_role IN ARRAY v_pool_roles LOOP
      IF v_other_role <> v_role THEN
        IF pg_catalog.pg_has_role(v_role, v_other_role, 'MEMBER') THEN
          RAISE EXCEPTION 'cross-pool membership detected: % is a member of %', v_role, v_other_role;
        END IF;
      END IF;
    END LOOP;
  END LOOP;

  IF pg_catalog.current_setting('server_version_num')::int >= 160000 THEN
    EXECUTE $membership$
      SELECT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_auth_members AS m
        JOIN pg_catalog.pg_roles AS member_role ON member_role.oid = m.member
        JOIN pg_catalog.pg_roles AS granted_role ON granted_role.oid = m.roleid
        WHERE member_role.rolname = current_user
          AND granted_role.rolname = 'fluxora_queue'
          AND (m.inherit_option OR m.set_option)
      )
    $membership$
    INTO v_inheriting_member;
  ELSE
    EXECUTE $membership$
      SELECT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_auth_members AS m
        JOIN pg_catalog.pg_roles AS member_role ON member_role.oid = m.member
        JOIN pg_catalog.pg_roles AS granted_role ON granted_role.oid = m.roleid
        WHERE member_role.rolname = current_user
          AND granted_role.rolname = 'fluxora_queue'
      )
    $membership$
    INTO v_inheriting_member;
  END IF;

  IF v_inheriting_member THEN
    RAISE EXCEPTION 'migration role % must not inherit fluxora_queue', current_user;
  END IF;
END
$$;
