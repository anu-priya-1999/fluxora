-- Migration: 0033_job_lease_renewal.sql
-- Step 72 (Workstream B): Atomic, ownership-checked job lease renewal function.
--
-- Allows an active worker to renew its lease while processing long-running jobs
-- without resurrecting expired/reclaimed leases or allowing another worker to
-- hijack an active lease.

-- 1. Obtain temporary owner-role authority and schema privileges for function ownership.
GRANT fluxora_queue TO CURRENT_USER;
GRANT CREATE ON SCHEMA public TO fluxora_queue;

-- 2. Create atomic lease-renewal function.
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
BEGIN
  IF p_job_id IS NULL THEN
    RAISE EXCEPTION 'p_job_id must not be null';
  END IF;

  IF p_worker_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_worker_id, E' \t\n\r')) = 0 THEN
    RAISE EXCEPTION 'p_worker_id must be a non-empty, non-whitespace string';
  END IF;

  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 OR p_lease_seconds > 900 THEN
    RAISE EXCEPTION 'p_lease_seconds must be an integer between 1 and 900';
  END IF;

  RETURN QUERY
  UPDATE public.jobs AS j
  SET
    lease_expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds)
  WHERE j.id = p_job_id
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

-- 3. Transfer ownership and configure least-privilege execution grants.
ALTER FUNCTION public.fluxora_renew_job_lease(uuid, text, integer)
  OWNER TO fluxora_queue;

REVOKE ALL
  ON FUNCTION public.fluxora_renew_job_lease(uuid, text, integer)
  FROM PUBLIC;

GRANT EXECUTE
  ON FUNCTION public.fluxora_renew_job_lease(uuid, text, integer)
  TO CURRENT_USER;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_rls_test') THEN
    GRANT EXECUTE ON FUNCTION public.fluxora_renew_job_lease(uuid, text, integer) TO fluxora_rls_test;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
    GRANT EXECUTE ON FUNCTION public.fluxora_renew_job_lease(uuid, text, integer) TO fluxora_worker;
  END IF;
END
$$;

-- 4. Revoke temporary schema privileges and membership immediately.
REVOKE CREATE ON SCHEMA public FROM fluxora_queue;
REVOKE fluxora_queue FROM CURRENT_USER;

-- 5. Verification block: verify function ownership, grants, and non-inheritance.
DO $$
DECLARE
  v_sig text := 'public.fluxora_renew_job_lease(uuid, text, integer)';
  v_owner name;
  v_role_execute boolean;
  v_public_execute boolean;
  v_inheriting_member boolean;
BEGIN
  SELECT r.rolname
  INTO v_owner
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_roles AS r ON r.oid = p.proowner
  WHERE p.oid = v_sig::regprocedure;

  IF v_owner IS DISTINCT FROM 'fluxora_queue' THEN
    RAISE EXCEPTION 'function % owner is %, expected fluxora_queue', v_sig, v_owner;
  END IF;

  SELECT
    COALESCE((
      SELECT bool_or(acl.privilege_type = 'EXECUTE' AND acl.grantee = member_role.oid)
      FROM pg_catalog.pg_proc AS p
      CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) AS acl
      JOIN pg_catalog.pg_roles AS member_role ON member_role.rolname = current_user
      WHERE p.oid = v_sig::regprocedure
    ), false)
  INTO v_role_execute;

  IF NOT v_role_execute THEN
    RAISE EXCEPTION 'migration role % has no EXECUTE grant on function %', current_user, v_sig;
  END IF;

  SELECT
    COALESCE((
      SELECT bool_or(acl.privilege_type = 'EXECUTE' AND acl.grantee = 0)
      FROM pg_catalog.pg_proc AS p
      CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) AS acl
      WHERE p.oid = v_sig::regprocedure
    ), false)
  INTO v_public_execute;

  IF v_public_execute THEN
    RAISE EXCEPTION 'PUBLIC retains EXECUTE on function %', v_sig;
  END IF;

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
