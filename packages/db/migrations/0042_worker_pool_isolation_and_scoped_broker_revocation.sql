-- Global Step 82 Security Hardening:
-- 1. Scoped broker task-authorization revocation (P1).
-- 2. Database-level worker pool separation with five least-privilege identities (P1):
--    - fluxora_worker_ingest
--    - fluxora_worker_analysis
--    - fluxora_worker_impact
--    - fluxora_worker_simulation
--    - fluxora_worker_ai
-- 3. Database-enforced pool-to-job-type authorization in fluxora_claim_next_job_for_types (P1).
-- 4. Restrict broker auth functions exclusively to fluxora_worker_analysis (P1).
--
-- Forward-only migration: never mutates migration 0041 retroactively.
-- Never embeds passwords or credentials.

-- ============================================================================
-- 1. Provision / validate least-privilege worker pool roles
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
  v_exists boolean;
  v_is_superuser boolean;
  v_can_create_db boolean;
  v_can_create_role boolean;
  v_bypasses_rls boolean;
  v_replication boolean;
BEGIN
  FOREACH v_role IN ARRAY v_pool_roles LOOP
    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = v_role
    ) INTO v_exists;

    IF NOT v_exists THEN
      EXECUTE pg_catalog.format(
        'CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
        v_role
      );
    ELSE
      SELECT
        r.rolsuper,
        r.rolcreatedb,
        r.rolcreaterole,
        r.rolbypassrls,
        r.rolreplication
      INTO
        v_is_superuser,
        v_can_create_db,
        v_can_create_role,
        v_bypasses_rls,
        v_replication
      FROM pg_catalog.pg_roles AS r
      WHERE r.rolname = v_role;

      IF v_is_superuser
         OR v_can_create_db
         OR v_can_create_role
         OR v_bypasses_rls
         OR v_replication THEN
        RAISE EXCEPTION
          'Existing worker pool role "%" has unsafe attributes; expected NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS, NOREPLICATION',
          v_role;
      END IF;
    END IF;

    -- Ensure runtime pool roles never inherit fluxora_queue or legacy fluxora_worker.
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
  END LOOP;
END
$$;

-- ============================================================================
-- 2. Scoped Broker Revocation (replaces 1-arg unscoped revocation)
-- ============================================================================
DROP FUNCTION IF EXISTS public.fluxora_revoke_broker_task_auth(uuid);

-- Atomically revoke an unconsumed task authorization scoped to exact tenant,
-- task, workload, and worker identity.
-- Returns: 'revoked' | 'not_found' | 'scope_mismatch' | 'already_consumed' | 'already_revoked'
CREATE OR REPLACE FUNCTION public.fluxora_revoke_broker_task_auth(
  p_token_id uuid,
  p_organization_id uuid,
  p_task_id text,
  p_workload_type text,
  p_worker_id text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row public.broker_task_authorizations%ROWTYPE;
BEGIN
  IF p_token_id IS NULL THEN
    RETURN 'not_found';
  END IF;

  IF p_organization_id IS NULL
     OR p_task_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_task_id)) = 0
     OR p_workload_type IS NULL OR pg_catalog.length(pg_catalog.btrim(p_workload_type)) = 0
     OR p_worker_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_worker_id)) = 0 THEN
    RETURN 'scope_mismatch';
  END IF;

  -- Lock row so concurrent consume/revoke calls serialize deterministically.
  SELECT *
  INTO v_row
  FROM public.broker_task_authorizations AS b
  WHERE b.token_id = p_token_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  -- Check scope before state so cross-tenant callers cannot probe token state.
  IF v_row.organization_id IS DISTINCT FROM p_organization_id
     OR v_row.task_id IS DISTINCT FROM p_task_id
     OR v_row.workload_type IS DISTINCT FROM p_workload_type
     OR v_row.worker_id IS DISTINCT FROM p_worker_id THEN
    RETURN 'scope_mismatch';
  END IF;

  IF v_row.consumed_at IS NOT NULL THEN
    RETURN 'already_consumed';
  END IF;

  IF v_row.revoked_at IS NOT NULL THEN
    RETURN 'already_revoked';
  END IF;

  UPDATE public.broker_task_authorizations
  SET revoked_at = pg_catalog.now()
  WHERE token_id = p_token_id
    AND organization_id = p_organization_id
    AND task_id = p_task_id
    AND workload_type = p_workload_type
    AND worker_id = p_worker_id
    AND consumed_at IS NULL
    AND revoked_at IS NULL;

  IF NOT FOUND THEN
    RETURN 'already_consumed';
  END IF;

  RETURN 'revoked';
END;
$$;

-- ============================================================================
-- 3. Database-enforced pool-to-job-type authorization in job claiming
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

  -- Determine the authenticated caller identity (supports direct pool login
  -- via session_user as well as explicit SET ROLE in isolated test suites).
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
      v_db_allowed_types := NULL;
  END CASE;

  IF v_db_allowed_types IS NOT NULL THEN
    -- Pool-specific identity: reject any attempt to request unauthorized job types.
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
  ELSE
    v_effective_types := p_allowed_types;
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

-- ============================================================================
-- 4. Ownership, EXECUTE revocation, and least-privilege pool grants
-- ============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_queue') THEN
    GRANT fluxora_queue TO CURRENT_USER;
    GRANT CREATE ON SCHEMA public TO fluxora_queue;
    ALTER FUNCTION public.fluxora_revoke_broker_task_auth(uuid, uuid, text, text, text)
      OWNER TO fluxora_queue;
    ALTER FUNCTION public.fluxora_claim_next_job_for_types(text, integer, text[])
      OWNER TO fluxora_queue;
  END IF;
END
$$;

REVOKE ALL ON FUNCTION public.fluxora_revoke_broker_task_auth(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fluxora_revoke_broker_task_auth(uuid, uuid, text, text, text) TO CURRENT_USER;

REVOKE ALL ON FUNCTION public.fluxora_claim_next_job_for_types(text, integer, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fluxora_claim_next_job_for_types(text, integer, text[]) TO CURRENT_USER;

-- Revoke broker auth execution from legacy shared fluxora_worker role.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
    REVOKE EXECUTE ON FUNCTION public.fluxora_issue_broker_task_auth(uuid, uuid, text, text, text, text, timestamptz) FROM fluxora_worker;
    REVOKE EXECUTE ON FUNCTION public.fluxora_consume_broker_task_auth(uuid, uuid, text, text, text, text) FROM fluxora_worker;
  END IF;
END
$$;

-- Grant schema usage and queue lifecycle functions to all 5 pool identities.
-- Legacy fluxora_claim_next_job(text, integer) is intentionally NOT granted.
GRANT USAGE ON SCHEMA public TO
  fluxora_worker_ingest,
  fluxora_worker_analysis,
  fluxora_worker_impact,
  fluxora_worker_simulation,
  fluxora_worker_ai;

GRANT EXECUTE ON FUNCTION
  public.fluxora_claim_next_job_for_types(text, integer, text[]),
  public.fluxora_complete_job(uuid, text),
  public.fluxora_fail_job(uuid, text, text),
  public.fluxora_retry_failed_job(uuid, text, integer, text),
  public.fluxora_renew_job_lease(uuid, text, integer),
  public.fluxora_jobs_retry_limits_guard()
TO
  fluxora_worker_ingest,
  fluxora_worker_analysis,
  fluxora_worker_impact,
  fluxora_worker_simulation,
  fluxora_worker_ai;

-- Broker auth functions: exclusively fluxora_worker_analysis (+ fluxora_rls_test).
GRANT EXECUTE ON FUNCTION
  public.fluxora_issue_broker_task_auth(uuid, uuid, text, text, text, text, timestamptz),
  public.fluxora_consume_broker_task_auth(uuid, uuid, text, text, text, text),
  public.fluxora_revoke_broker_task_auth(uuid, uuid, text, text, text)
TO fluxora_worker_analysis;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_rls_test') THEN
    GRANT EXECUTE ON FUNCTION
      public.fluxora_issue_broker_task_auth(uuid, uuid, text, text, text, text, timestamptz),
      public.fluxora_consume_broker_task_auth(uuid, uuid, text, text, text, text),
      public.fluxora_revoke_broker_task_auth(uuid, uuid, text, text, text)
    TO fluxora_rls_test;
  END IF;
END
$$;

-- Tenant RLS helper functions scoped to active pools (simulation needs none).
GRANT EXECUTE ON FUNCTION
  public.fluxora_current_org_id(),
  public.fluxora_repository_in_current_tenant(uuid),
  public.fluxora_snapshot_in_current_tenant(uuid),
  public.fluxora_analysis_run_in_current_tenant(uuid)
TO
  fluxora_worker_ingest,
  fluxora_worker_analysis,
  fluxora_worker_impact,
  fluxora_worker_ai;

GRANT EXECUTE ON FUNCTION
  public.fluxora_pull_request_in_current_tenant(uuid)
TO
  fluxora_worker_ingest,
  fluxora_worker_impact;

GRANT EXECUTE ON FUNCTION
  public.fluxora_impact_analysis_in_current_tenant(uuid)
TO
  fluxora_worker_impact,
  fluxora_worker_ai;

GRANT EXECUTE ON FUNCTION
  public.fluxora_scenario_in_current_tenant(uuid),
  public.fluxora_simulation_in_current_tenant(uuid)
TO fluxora_worker_ai;

-- Pool 1: fluxora_worker_ingest
GRANT SELECT, UPDATE ON TABLE public.repositories TO fluxora_worker_ingest;
GRANT SELECT ON TABLE public.github_installations TO fluxora_worker_ingest;
GRANT SELECT, INSERT ON TABLE public.repository_snapshots TO fluxora_worker_ingest;
GRANT SELECT, INSERT ON TABLE public.commits TO fluxora_worker_ingest;
GRANT SELECT, INSERT ON TABLE public.jobs TO fluxora_worker_ingest;
GRANT SELECT, INSERT ON TABLE public.events TO fluxora_worker_ingest;
GRANT SELECT, INSERT, UPDATE ON TABLE public.pull_requests TO fluxora_worker_ingest;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pull_request_files TO fluxora_worker_ingest;
GRANT SELECT, INSERT, UPDATE ON TABLE public.telemetry_sources TO fluxora_worker_ingest;
GRANT SELECT, INSERT, UPDATE ON TABLE public.observations TO fluxora_worker_ingest;
GRANT SELECT, INSERT, UPDATE ON TABLE public.runtime_edge_enrichments TO fluxora_worker_ingest;
GRANT SELECT ON TABLE public.graph_nodes, public.graph_edges, public.analysis_runs TO fluxora_worker_ingest;
GRANT EXECUTE ON FUNCTION
  public.fluxora_notify_event(),
  public.fluxora_set_observation_repository_id(),
  public.fluxora_prevent_observation_lineage_mutation(),
  public.fluxora_prevent_telemetry_source_repository_mutation(),
  public.fluxora_set_runtime_edge_enrichment_repository_id(),
  public.fluxora_prevent_runtime_edge_enrichment_lineage_mutation()
TO fluxora_worker_ingest;

-- Pool 2: fluxora_worker_analysis
GRANT SELECT, UPDATE ON TABLE public.repositories TO fluxora_worker_analysis;
GRANT SELECT ON TABLE public.repository_snapshots, public.commits TO fluxora_worker_analysis;
GRANT SELECT, INSERT, UPDATE ON TABLE public.analysis_runs TO fluxora_worker_analysis;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.graph_nodes,
  public.graph_edges,
  public.evidence
TO fluxora_worker_analysis;
GRANT EXECUTE ON FUNCTION
  public.fluxora_set_graph_node_repository_id(),
  public.fluxora_prevent_graph_node_repository_mutation()
TO fluxora_worker_analysis;

DO $$
BEGIN
  IF to_regclass('public.audit_log') IS NOT NULL THEN
    GRANT INSERT ON TABLE public.audit_log TO fluxora_worker_analysis;
  END IF;
END
$$;

-- Pool 3: fluxora_worker_impact
GRANT SELECT ON TABLE
  public.repositories,
  public.repository_snapshots,
  public.analysis_runs,
  public.graph_nodes,
  public.graph_edges,
  public.evidence,
  public.pull_requests,
  public.pull_request_files
TO fluxora_worker_impact;
GRANT SELECT, INSERT, UPDATE ON TABLE
  public.impact_analyses,
  public.ai_analyses
TO fluxora_worker_impact;

-- Pool 4: fluxora_worker_simulation (zero table grants; empty async claim set)

-- Pool 5: fluxora_worker_ai
GRANT SELECT ON TABLE
  public.repositories,
  public.repository_snapshots,
  public.analysis_runs,
  public.graph_nodes,
  public.graph_edges,
  public.evidence,
  public.impact_analyses
TO fluxora_worker_ai;
GRANT SELECT, INSERT ON TABLE
  public.scenarios,
  public.simulations,
  public.simulation_results
TO fluxora_worker_ai;
GRANT SELECT, INSERT, UPDATE ON TABLE public.ai_analyses TO fluxora_worker_ai;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_queue') THEN
    REVOKE CREATE ON SCHEMA public FROM fluxora_queue;
    REVOKE fluxora_queue FROM CURRENT_USER;
  END IF;
END
$$;
