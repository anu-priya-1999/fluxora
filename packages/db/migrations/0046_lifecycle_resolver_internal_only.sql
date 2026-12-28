-- Global Step 82 Final Security Hardening (Migration 0046 — Internal-Only Lifecycle Resolver):
-- Remediates least-privilege audit finding on migration 0045:
--   * public.fluxora_resolve_lifecycle_caller_authorization() is an internal helper
--     invoked exclusively by the four SECURITY DEFINER lifecycle functions
--     (fluxora_complete_job, fluxora_fail_job, fluxora_retry_failed_job,
--     fluxora_renew_job_lease), all owned by fluxora_queue.
--   * Because the four lifecycle functions execute with SECURITY DEFINER as fluxora_queue
--     (owner of both the lifecycle functions and the resolver), worker pool LOGIN roles
--     do not require direct EXECUTE on the internal resolver.
--   * Inside the resolver, session_user still reflects the authenticated worker-pool
--     LOGIN identity across nested SECURITY DEFINER calls.
--
-- Forward-only migration: never mutates migrations 0001-0045 retroactively.

-- ============================================================================
-- 1. Revoke direct EXECUTE on internal resolver from all five worker pool roles
-- ============================================================================
REVOKE EXECUTE ON FUNCTION public.fluxora_resolve_lifecycle_caller_authorization()
FROM
  fluxora_worker_ingest,
  fluxora_worker_analysis,
  fluxora_worker_impact,
  fluxora_worker_simulation,
  fluxora_worker_ai;

-- Preserve PUBLIC, legacy fluxora_worker, and test fluxora_rls_test revocations
REVOKE ALL ON FUNCTION public.fluxora_resolve_lifecycle_caller_authorization() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
    REVOKE EXECUTE ON FUNCTION public.fluxora_resolve_lifecycle_caller_authorization()
    FROM fluxora_worker;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_rls_test') THEN
    REVOKE EXECUTE ON FUNCTION public.fluxora_resolve_lifecycle_caller_authorization()
    FROM fluxora_rls_test;
  END IF;
END
$$;

-- ============================================================================
-- 2. Verification block: ownership, SECURITY DEFINER, search_path, and least-privilege grants
-- ============================================================================
DO $$
DECLARE
  v_resolver_sig text := 'public.fluxora_resolve_lifecycle_caller_authorization()';
  v_lifecycle_sigs text[] := ARRAY[
    'public.fluxora_complete_job(uuid, text)',
    'public.fluxora_fail_job(uuid, text, text)',
    'public.fluxora_retry_failed_job(uuid, text, integer, text)',
    'public.fluxora_renew_job_lease(uuid, text, integer)'
  ];
  v_all_sigs text[] := ARRAY[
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
  v_owner name;
  v_secdef boolean;
  v_proconfig text[];
  v_public_execute boolean;
  v_pool_execute boolean;
BEGIN
  -- Verify ownership, SECURITY DEFINER, search_path, and PUBLIC/legacy/test revocations on all 5 functions
  FOREACH v_sig IN ARRAY v_all_sigs LOOP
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
      IF pg_catalog.has_function_privilege('fluxora_worker', v_sig, 'EXECUTE') THEN
        RAISE EXCEPTION 'legacy role fluxora_worker retains EXECUTE on %', v_sig;
      END IF;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_rls_test') THEN
      IF pg_catalog.has_function_privilege('fluxora_rls_test', v_sig, 'EXECUTE') THEN
        RAISE EXCEPTION 'test role fluxora_rls_test retains EXECUTE on %', v_sig;
      END IF;
    END IF;
  END LOOP;

  -- Verify fluxora_queue retains EXECUTE on the internal resolver for nested SECURITY DEFINER calls
  IF NOT pg_catalog.has_function_privilege('fluxora_queue', v_resolver_sig, 'EXECUTE') THEN
    RAISE EXCEPTION 'owner role fluxora_queue lacks EXECUTE on %', v_resolver_sig;
  END IF;

  -- Verify NO worker pool role retains direct EXECUTE on the internal resolver
  FOREACH v_role IN ARRAY v_pool_roles LOOP
    SELECT pg_catalog.has_function_privilege(v_role, v_resolver_sig, 'EXECUTE')
    INTO v_pool_execute;

    IF v_pool_execute THEN
      RAISE EXCEPTION 'worker pool role % must not have direct EXECUTE on internal resolver %', v_role, v_resolver_sig;
    END IF;
  END LOOP;

  -- Verify all 5 worker pool roles retain EXECUTE on the 4 public lifecycle functions
  FOREACH v_sig IN ARRAY v_lifecycle_sigs LOOP
    FOREACH v_role IN ARRAY v_pool_roles LOOP
      SELECT pg_catalog.has_function_privilege(v_role, v_sig, 'EXECUTE')
      INTO v_pool_execute;

      IF NOT v_pool_execute THEN
        RAISE EXCEPTION 'worker pool role % lacks EXECUTE on %', v_role, v_sig;
      END IF;
    END LOOP;
  END LOOP;
END
$$;
