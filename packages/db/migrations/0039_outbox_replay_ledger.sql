-- Phase 11 Step 78: Durable tenant-scoped outbox replay ledger.
-- Supports controlled, idempotent, auditable replay of recoverable outbox events
-- without mutating historical events or bypassing tenant RLS.
-- Forward-only; applied by packages/db migrate runner.

CREATE TABLE IF NOT EXISTS public.outbox_replay_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  organization_id uuid NOT NULL
    REFERENCES public.organizations (id)
    ON DELETE CASCADE,

  event_id uuid NOT NULL
    REFERENCES public.events (id)
    ON DELETE CASCADE,

  consumer_name text NOT NULL
    CHECK (length(trim(consumer_name)) > 0),

  replay_batch_id uuid NOT NULL,

  event_type text NOT NULL
    CHECK (length(trim(event_type)) > 0),

  event_idempotency_key text NOT NULL
    CHECK (length(trim(event_idempotency_key)) > 0),

  outcome text NOT NULL
    CHECK (
      outcome IN (
        'enqueued',
        'already_completed',
        'already_active',
        'manual_review_required',
        'unsupported_event_type',
        'malformed_payload',
        'missing_or_cross_tenant_reference'
      )
    ),

  target_job_id uuid NULL
    REFERENCES public.jobs (id)
    ON DELETE SET NULL,

  target_job_type text NULL,
  target_job_idempotency_key text NULL,
  detail text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT outbox_replay_records_org_event_consumer_unique
    UNIQUE (organization_id, event_id, consumer_name)
);

CREATE INDEX IF NOT EXISTS outbox_replay_records_org_created_idx
  ON public.outbox_replay_records (organization_id, created_at DESC);

CREATE INDEX IF NOT EXISTS outbox_replay_records_batch_idx
  ON public.outbox_replay_records (replay_batch_id);

ALTER TABLE public.outbox_replay_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outbox_replay_records FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS outbox_replay_records_tenant_select ON public.outbox_replay_records;
CREATE POLICY outbox_replay_records_tenant_select
  ON public.outbox_replay_records
  FOR SELECT
  USING (organization_id = fluxora_current_org_id());

DROP POLICY IF EXISTS outbox_replay_records_tenant_insert ON public.outbox_replay_records;
CREATE POLICY outbox_replay_records_tenant_insert
  ON public.outbox_replay_records
  FOR INSERT
  WITH CHECK (organization_id = fluxora_current_org_id());

CREATE OR REPLACE FUNCTION public.fluxora_verify_outbox_replay_event_tenant()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.events AS e
    WHERE e.id = NEW.event_id
      AND e.organization_id = NEW.organization_id
  ) THEN
    RAISE EXCEPTION 'outbox_replay_records cross-tenant or missing event reference: event_id=% organization_id=%',
      NEW.event_id,
      NEW.organization_id
      USING ERRCODE = '23503';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS outbox_replay_records_verify_event_tenant ON public.outbox_replay_records;
CREATE TRIGGER outbox_replay_records_verify_event_tenant
  BEFORE INSERT OR UPDATE OF organization_id, event_id
  ON public.outbox_replay_records
  FOR EACH ROW
  EXECUTE FUNCTION public.fluxora_verify_outbox_replay_event_tenant();

REVOKE ALL ON public.outbox_replay_records FROM PUBLIC;

DO $$
BEGIN
  -- fluxora_app only reads replay records for operational visibility;
  -- outbox replay writes are performed by worker/admin recovery roles.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_app') THEN
    REVOKE INSERT, UPDATE, DELETE ON TABLE public.outbox_replay_records FROM fluxora_app;
    GRANT SELECT ON TABLE public.outbox_replay_records TO fluxora_app;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
    GRANT SELECT, INSERT ON TABLE public.outbox_replay_records TO fluxora_worker;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_read_replica') THEN
    REVOKE ALL ON TABLE public.outbox_replay_records FROM fluxora_read_replica;
  END IF;
END
$$;
