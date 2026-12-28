-- Forward-only migration: least-privilege table grants for fluxora_app.
-- Preserves FORCE ROW LEVEL SECURITY, existing tenant policies, worker-pool
-- isolation, and internal service table restrictions (oauth_login_states,
-- refresh_sessions, broker_task_authorizations, schema_migrations).

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_app') THEN
    GRANT USAGE ON SCHEMA public TO fluxora_app;

    -- Revoke any legacy/excess table privileges on read-only, API-managed,
    -- queue, and internal tables so pre-existing databases converge to least privilege
    -- without disturbing grants on telemetry/audit/outbox tables from 0029-0039.
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE
      public.organizations,
      public.users,
      public.repository_snapshots,
      public.commits,
      public.analysis_runs,
      public.graph_nodes,
      public.graph_edges,
      public.evidence,
      public.pull_requests,
      public.pull_request_files,
      public.impact_analyses,
      public.events
    FROM fluxora_app;

    REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE
      public.github_installations,
      public.repositories,
      public.scenarios,
      public.simulations,
      public.simulation_results,
      public.ai_analyses
    FROM fluxora_app;

    REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE
      public.jobs
    FROM fluxora_app;

    REVOKE ALL PRIVILEGES ON TABLE
      public.oauth_login_states,
      public.refresh_sessions,
      public.broker_task_authorizations,
      public.schema_migrations
    FROM fluxora_app;

    -- Read-only application visibility into tenant-scoped core and worker-owned tables
    GRANT SELECT ON TABLE
      public.organizations,
      public.users,
      public.repository_snapshots,
      public.commits,
      public.analysis_runs,
      public.graph_nodes,
      public.graph_edges,
      public.evidence,
      public.pull_requests,
      public.pull_request_files,
      public.impact_analyses,
      public.events
    TO fluxora_app;

    -- API-managed tenant-scoped entities
    -- simulation_results requires UPDATE for executeSimulation's ON CONFLICT DO UPDATE upsert
    -- called from POST /api/v1/scenarios/:id/run.
    GRANT SELECT, INSERT, UPDATE ON TABLE
      public.github_installations,
      public.repositories,
      public.scenarios,
      public.simulations,
      public.simulation_results,
      public.ai_analyses
    TO fluxora_app;

    -- Queue-managed inserts from API (worker-only lifecycle transitions stay restricted)
    GRANT SELECT, INSERT ON TABLE
      public.jobs
    TO fluxora_app;
  END IF;
END
$$;
