-- Global Step 82 (Remediation A): Durable atomic replay prevention and revocation
-- ledger for BrokerAuthProtocol task authorizations.
-- Forward-only migration: creates public.broker_task_authorizations with FORCE RLS
-- and SECURITY DEFINER atomic issue/consume/revoke functions owned by fluxora_queue
-- (when present) or CURRENT_USER.

CREATE TABLE IF NOT EXISTS public.broker_task_authorizations (
  token_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  task_id text NOT NULL,
  workload_type text NOT NULL,
  worker_id text NOT NULL,
  nonce_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NULL,
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT broker_task_authorizations_task_id_nonempty CHECK (pg_catalog.length(pg_catalog.btrim(task_id)) > 0),
  CONSTRAINT broker_task_authorizations_workload_nonempty CHECK (pg_catalog.length(pg_catalog.btrim(workload_type)) > 0),
  CONSTRAINT broker_task_authorizations_worker_nonempty CHECK (pg_catalog.length(pg_catalog.btrim(worker_id)) > 0),
  CONSTRAINT broker_task_authorizations_nonce_hash_hex CHECK (nonce_hash ~ '^[0-9a-f]{64}$')
);

CREATE INDEX IF NOT EXISTS broker_task_authorizations_expires_at_idx
  ON public.broker_task_authorizations (expires_at);

ALTER TABLE public.broker_task_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.broker_task_authorizations FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS broker_task_authorizations_tenant_isolation ON public.broker_task_authorizations;
CREATE POLICY broker_task_authorizations_tenant_isolation
  ON public.broker_task_authorizations
  FOR ALL
  USING (organization_id = public.fluxora_current_org_id())
  WITH CHECK (organization_id = public.fluxora_current_org_id());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_queue') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.broker_task_authorizations TO fluxora_queue;
    DROP POLICY IF EXISTS broker_task_authorizations_queue_all ON public.broker_task_authorizations;
    CREATE POLICY broker_task_authorizations_queue_all
      ON public.broker_task_authorizations
      FOR ALL
      TO fluxora_queue
      USING (true)
      WITH CHECK (true);
  END IF;
END
$$;

-- Issue/register a short-lived task authorization record.
CREATE OR REPLACE FUNCTION public.fluxora_issue_broker_task_auth(
  p_token_id uuid,
  p_organization_id uuid,
  p_task_id text,
  p_workload_type text,
  p_worker_id text,
  p_nonce_hash text,
  p_expires_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF p_token_id IS NULL OR p_organization_id IS NULL THEN
    RAISE EXCEPTION 'token_id and organization_id are required';
  END IF;
  IF p_task_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_task_id)) = 0 THEN
    RAISE EXCEPTION 'task_id must not be empty';
  END IF;
  IF p_workload_type IS NULL OR pg_catalog.length(pg_catalog.btrim(p_workload_type)) = 0 THEN
    RAISE EXCEPTION 'workload_type must not be empty';
  END IF;
  IF p_worker_id IS NULL OR pg_catalog.length(pg_catalog.btrim(p_worker_id)) = 0 THEN
    RAISE EXCEPTION 'worker_id must not be empty';
  END IF;
  IF p_nonce_hash IS NULL OR p_nonce_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'nonce_hash must be a 64-character hex SHA-256 digest';
  END IF;
  IF p_expires_at IS NULL OR p_expires_at <= pg_catalog.now() THEN
    RAISE EXCEPTION 'expires_at must be in the future';
  END IF;

  -- Opportunistic bounded cleanup of expired records.
  DELETE FROM public.broker_task_authorizations
  WHERE token_id IN (
    SELECT b.token_id
    FROM public.broker_task_authorizations AS b
    WHERE b.expires_at <= pg_catalog.now() - interval '5 minutes'
    LIMIT 100
  );

  INSERT INTO public.broker_task_authorizations (
    token_id,
    organization_id,
    task_id,
    workload_type,
    worker_id,
    nonce_hash,
    expires_at
  )
  VALUES (
    p_token_id,
    p_organization_id,
    p_task_id,
    p_workload_type,
    p_worker_id,
    p_nonce_hash,
    p_expires_at
  );
END;
$$;

-- Atomically consume a task authorization once. Returns status string:
-- 'consumed' | 'not_found' | 'scope_mismatch' | 'revoked' | 'expired' | 'replayed'
CREATE OR REPLACE FUNCTION public.fluxora_consume_broker_task_auth(
  p_token_id uuid,
  p_organization_id uuid,
  p_task_id text,
  p_workload_type text,
  p_worker_id text,
  p_nonce_hash text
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

  -- Lock the row so concurrent attempts serialize atomically.
  SELECT *
  INTO v_row
  FROM public.broker_task_authorizations AS b
  WHERE b.token_id = p_token_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF v_row.organization_id IS DISTINCT FROM p_organization_id
     OR v_row.task_id IS DISTINCT FROM p_task_id
     OR v_row.workload_type IS DISTINCT FROM p_workload_type
     OR v_row.worker_id IS DISTINCT FROM p_worker_id
     OR v_row.nonce_hash IS DISTINCT FROM p_nonce_hash THEN
    RETURN 'scope_mismatch';
  END IF;

  IF v_row.revoked_at IS NOT NULL THEN
    RETURN 'revoked';
  END IF;

  IF v_row.consumed_at IS NOT NULL THEN
    RETURN 'replayed';
  END IF;

  IF v_row.expires_at <= pg_catalog.now() THEN
    RETURN 'expired';
  END IF;

  UPDATE public.broker_task_authorizations
  SET consumed_at = pg_catalog.now()
  WHERE token_id = p_token_id
    AND consumed_at IS NULL
    AND revoked_at IS NULL;

  IF NOT FOUND THEN
    RETURN 'replayed';
  END IF;

  RETURN 'consumed';
END;
$$;

-- Explicitly revoke a task authorization before it is consumed.
CREATE OR REPLACE FUNCTION public.fluxora_revoke_broker_task_auth(
  p_token_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_updated uuid;
BEGIN
  IF p_token_id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.broker_task_authorizations
  SET revoked_at = COALESCE(revoked_at, pg_catalog.now())
  WHERE token_id = p_token_id
  RETURNING token_id INTO v_updated;

  RETURN v_updated IS NOT NULL;
END;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_queue') THEN
    GRANT fluxora_queue TO CURRENT_USER;
    GRANT CREATE ON SCHEMA public TO fluxora_queue;
    ALTER FUNCTION public.fluxora_issue_broker_task_auth(uuid, uuid, text, text, text, text, timestamptz)
      OWNER TO fluxora_queue;
    ALTER FUNCTION public.fluxora_consume_broker_task_auth(uuid, uuid, text, text, text, text)
      OWNER TO fluxora_queue;
    ALTER FUNCTION public.fluxora_revoke_broker_task_auth(uuid)
      OWNER TO fluxora_queue;
  END IF;
END
$$;

REVOKE ALL ON FUNCTION public.fluxora_issue_broker_task_auth(uuid, uuid, text, text, text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fluxora_consume_broker_task_auth(uuid, uuid, text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fluxora_revoke_broker_task_auth(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.fluxora_issue_broker_task_auth(uuid, uuid, text, text, text, text, timestamptz) TO CURRENT_USER;
GRANT EXECUTE ON FUNCTION public.fluxora_consume_broker_task_auth(uuid, uuid, text, text, text, text) TO CURRENT_USER;
GRANT EXECUTE ON FUNCTION public.fluxora_revoke_broker_task_auth(uuid) TO CURRENT_USER;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
    GRANT EXECUTE ON FUNCTION public.fluxora_issue_broker_task_auth(uuid, uuid, text, text, text, text, timestamptz) TO fluxora_worker;
    GRANT EXECUTE ON FUNCTION public.fluxora_consume_broker_task_auth(uuid, uuid, text, text, text, text) TO fluxora_worker;
    GRANT EXECUTE ON FUNCTION public.fluxora_revoke_broker_task_auth(uuid) TO fluxora_worker;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_rls_test') THEN
    GRANT EXECUTE ON FUNCTION public.fluxora_issue_broker_task_auth(uuid, uuid, text, text, text, text, timestamptz) TO fluxora_rls_test;
    GRANT EXECUTE ON FUNCTION public.fluxora_consume_broker_task_auth(uuid, uuid, text, text, text, text) TO fluxora_rls_test;
    GRANT EXECUTE ON FUNCTION public.fluxora_revoke_broker_task_auth(uuid) TO fluxora_rls_test;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_queue') THEN
    REVOKE CREATE ON SCHEMA public FROM fluxora_queue;
    REVOKE fluxora_queue FROM CURRENT_USER;
  END IF;
END
$$;
