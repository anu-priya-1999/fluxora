CREATE TABLE IF NOT EXISTS public.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  actor_user_id uuid NULL REFERENCES public.users(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (char_length(trim(action)) > 0),
  target_type text NOT NULL CHECK (char_length(trim(target_type)) > 0),
  target_id text NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_address text NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_log_org_created_idx
  ON public.audit_log (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS audit_log_org_action_created_idx
  ON public.audit_log (organization_id, action, created_at DESC);

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS audit_log_tenant_select ON public.audit_log;
CREATE POLICY audit_log_tenant_select ON public.audit_log
  FOR SELECT
  USING (organization_id = fluxora_current_org_id());

DROP POLICY IF EXISTS audit_log_tenant_insert ON public.audit_log;
CREATE POLICY audit_log_tenant_insert ON public.audit_log
  FOR INSERT
  WITH CHECK (organization_id = fluxora_current_org_id());

CREATE OR REPLACE FUNCTION public.fluxora_reject_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only; UPDATE and DELETE are forbidden'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS audit_log_append_only ON public.audit_log;
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.audit_log
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.fluxora_reject_audit_log_mutation();

REVOKE ALL ON public.audit_log FROM PUBLIC;

DO $$
DECLARE
  v_missing_roles text[];
BEGIN
  SELECT array_agg(r.role_name ORDER BY r.role_name)
  INTO v_missing_roles
  FROM (VALUES ('fluxora_app'), ('fluxora_worker'), ('fluxora_read_replica')) AS r(role_name)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r.role_name
  );

  IF v_missing_roles IS NOT NULL AND array_length(v_missing_roles, 1) > 0 THEN
    RAISE EXCEPTION
      'Migration 0038_audit_log.sql requires runtime database roles (%) to exist before applying least-privilege grants',
      array_to_string(v_missing_roles, ', ')
      USING ERRCODE = '42704';
  END IF;

  GRANT SELECT, INSERT ON public.audit_log TO fluxora_app;
  REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_log FROM fluxora_app;

  GRANT INSERT ON public.audit_log TO fluxora_worker;
  REVOKE SELECT, UPDATE, DELETE, TRUNCATE ON public.audit_log FROM fluxora_worker;

  REVOKE ALL ON public.audit_log FROM fluxora_read_replica;
END
$$;
