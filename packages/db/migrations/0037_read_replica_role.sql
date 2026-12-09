-- Migration 0037: Least-privilege read-only grants for fluxora_read_replica.
--
-- Supports Global Step 74 (PostgreSQL Read-Replica Routing):
-- - Require the pre-provisioned runtime role `fluxora_read_replica` to exist
--   and fail explicitly if it has not been provisioned.
-- - Verify `fluxora_read_replica` has no elevated attributes (NOSUPERUSER,
--   NOCREATEDB, NOCREATEROLE, NOBYPASSRLS, NOREPLICATION).
-- - Verify the migration executor has authority to grant EXECUTE on the
--   SECURITY DEFINER tenant-guard helpers (`fluxora_snapshot_in_current_tenant`
--   and `fluxora_analysis_run_in_current_tenant`) and fail explicitly if not.
-- - Grant USAGE on schema public and SELECT-only access on tenant-scoped graph
--   and lineage tables read by eligible replica queries.
-- - Grant EXECUTE only on the SECURITY DEFINER tenant-guard helpers required by
--   FORCE ROW LEVEL SECURITY policies on those tables.
-- - Never grant INSERT, UPDATE, DELETE, TRUNCATE, or auth/queue mutation helpers.
-- - Verify post-grant privileges so the migration cannot partially succeed.

DO $$
DECLARE
  v_is_superuser boolean;
  v_can_create_db boolean;
  v_can_create_role boolean;
  v_bypasses_rls boolean;
  v_replication boolean;
  v_guard_sigs text[] := ARRAY[
    'public.fluxora_snapshot_in_current_tenant(uuid)',
    'public.fluxora_analysis_run_in_current_tenant(uuid)'
  ];
  v_sig text;
  v_func_oid oid;
  v_func_owner name;
  v_can_grant_direct boolean;
  v_can_set_owner boolean;
  v_original_user name := current_user;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_read_replica') THEN
    RAISE EXCEPTION
      'Required role "fluxora_read_replica" does not exist. Pre-provision "fluxora_read_replica" with NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS, NOREPLICATION before running migration 0037.';
  END IF;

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
  WHERE r.rolname = 'fluxora_read_replica';

  IF v_is_superuser OR v_can_create_db OR v_can_create_role OR v_bypasses_rls OR v_replication THEN
    RAISE EXCEPTION 'Existing fluxora_read_replica role has unsafe attributes; expected NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS, NOREPLICATION';
  END IF;

  FOREACH v_sig IN ARRAY v_guard_sigs LOOP
    v_func_oid := to_regprocedure(v_sig);
    IF v_func_oid IS NULL THEN
      RAISE EXCEPTION 'Required tenant guard function % does not exist.', v_sig;
    END IF;

    SELECT r.rolname
    INTO v_func_owner
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_roles AS r ON r.oid = p.proowner
    WHERE p.oid = v_func_oid;

    SELECT
      (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user)
      OR pg_catalog.pg_has_role(current_user, v_func_owner, 'USAGE')
      OR pg_catalog.has_function_privilege(current_user, v_func_oid, 'EXECUTE WITH GRANT OPTION'),
      pg_catalog.pg_has_role(current_user, v_func_owner, 'SET')
    INTO v_can_grant_direct, v_can_set_owner;

    IF NOT COALESCE(v_can_grant_direct, false) AND NOT COALESCE(v_can_set_owner, false) THEN
      RAISE EXCEPTION
        'Migration user "%" lacks authority to grant EXECUTE on % (owned by "%"). Run migration 0037 as a superuser, as a role with membership (USAGE or SET) in "%", or with EXECUTE ... WITH GRANT OPTION.',
        current_user, v_sig, v_func_owner, v_func_owner;
    END IF;
  END LOOP;

  GRANT USAGE ON SCHEMA public TO fluxora_read_replica;

  GRANT SELECT ON TABLE
    public.organizations,
    public.repositories,
    public.repository_snapshots,
    public.commits,
    public.analysis_runs,
    public.graph_nodes,
    public.graph_edges,
    public.evidence,
    public.runtime_edge_enrichments
  TO fluxora_read_replica;

  REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE
    public.organizations,
    public.repositories,
    public.repository_snapshots,
    public.commits,
    public.analysis_runs,
    public.graph_nodes,
    public.graph_edges,
    public.evidence,
    public.runtime_edge_enrichments
  FROM fluxora_read_replica;

  FOREACH v_sig IN ARRAY v_guard_sigs LOOP
    v_func_oid := to_regprocedure(v_sig);
    SELECT r.rolname
    INTO v_func_owner
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_roles AS r ON r.oid = p.proowner
    WHERE p.oid = v_func_oid;

    SELECT
      (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user)
      OR pg_catalog.pg_has_role(current_user, v_func_owner, 'USAGE')
      OR pg_catalog.has_function_privilege(current_user, v_func_oid, 'EXECUTE WITH GRANT OPTION')
    INTO v_can_grant_direct;

    IF COALESCE(v_can_grant_direct, false) THEN
      EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO fluxora_read_replica', v_sig);
    ELSE
      EXECUTE pg_catalog.format('SET LOCAL ROLE %I', v_func_owner);
      EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO fluxora_read_replica', v_sig);
      IF v_original_user = session_user THEN
        RESET ROLE;
      ELSE
        EXECUTE pg_catalog.format('SET LOCAL ROLE %I', v_original_user);
      END IF;
    END IF;
  END LOOP;

  IF NOT pg_catalog.has_schema_privilege('fluxora_read_replica', 'public', 'USAGE') THEN
    RAISE EXCEPTION 'Post-migration check failed: fluxora_read_replica lacks USAGE on schema public.';
  END IF;

  FOREACH v_sig IN ARRAY v_guard_sigs LOOP
    IF NOT pg_catalog.has_function_privilege('fluxora_read_replica', v_sig::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'Post-migration check failed: fluxora_read_replica lacks EXECUTE on %.', v_sig;
    END IF;
  END LOOP;
END
$$;
