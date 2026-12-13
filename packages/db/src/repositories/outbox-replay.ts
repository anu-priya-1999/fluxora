import { randomUUID } from "node:crypto";

import type { FluxoraEvent, Job, JobStatus } from "@fluxora/shared-types";
import {
  parseRepositoryIndexedPayload,
  REPOSITORY_ANALYZE_JOB_TYPE,
  REPOSITORY_INDEXED_EVENT_TYPE,
  repositoryAnalyzeIdempotencyKey,
} from "@fluxora/shared-types";
import type pg from "pg";

import { assertPrimaryPool } from "../pool.ts";
import { withTenant } from "../tenant.ts";
import { enqueueJobTx } from "./job.ts";

export const DEFAULT_OUTBOX_REPLAY_CONSUMER = "dr_outbox_replay" as const;
export const DEFAULT_OUTBOX_REPLAY_BATCH_LIMIT = 500 as const;
export const MAX_OUTBOX_REPLAY_BATCH_LIMIT = 1000 as const;

/**
 * Explicit allowlist of outbox event types that represent recoverable job work.
 * Events such as `graph.updated`, `analysis.completed`, or `ai.analysis.completed`
 * describe completed state or notifications and must never be blindly re-enqueued.
 */
export const SUPPORTED_OUTBOX_REPLAY_EVENT_TYPES = [
  REPOSITORY_INDEXED_EVENT_TYPE,
] as const;

export type SupportedOutboxReplayEventType =
  (typeof SUPPORTED_OUTBOX_REPLAY_EVENT_TYPES)[number];

export type OutboxReplayOutcome =
  | "enqueued"
  | "already_completed"
  | "already_active"
  | "manual_review_required"
  | "unsupported_event_type"
  | "malformed_payload"
  | "missing_or_cross_tenant_reference";

export interface OutboxReplayRecord {
  readonly id: string;
  readonly organizationId: string;
  readonly eventId: string;
  readonly consumerName: string;
  readonly replayBatchId: string;
  readonly eventType: string;
  readonly eventIdempotencyKey: string;
  readonly outcome: OutboxReplayOutcome;
  readonly targetJobId: string | null;
  readonly targetJobType: string | null;
  readonly targetJobIdempotencyKey: string | null;
  readonly detail: string | null;
  readonly createdAt: Date;
}

export interface ReplayOutboxEventResult {
  readonly record: OutboxReplayRecord;
  readonly deduplicatedByLedger: boolean;
  readonly enqueuedJob: Job | null;
}

export interface ReplayOutboxBatchSummary {
  readonly organizationId: string;
  readonly consumerName: string;
  readonly replayBatchId: string;
  readonly scannedEvents: number;
  /** True when additional unrecorded events remain for this organization and consumerName. */
  readonly hasMore: boolean;
  readonly results: readonly ReplayOutboxEventResult[];
  readonly counts: {
    readonly enqueued: number;
    readonly deduplicatedByLedger: number;
    readonly alreadyCompleted: number;
    readonly alreadyActive: number;
    readonly manualReviewRequired: number;
    readonly unsupportedEventType: number;
    readonly malformedPayload: number;
    readonly missingOrCrossTenantReference: number;
  };
}

interface OutboxReplayRow {
  id: string;
  organization_id: string;
  event_id: string;
  consumer_name: string;
  replay_batch_id: string;
  event_type: string;
  event_idempotency_key: string;
  outcome: OutboxReplayOutcome;
  target_job_id: string | null;
  target_job_type: string | null;
  target_job_idempotency_key: string | null;
  detail: string | null;
  created_at: Date;
}

interface EventRow {
  id: string;
  organization_id: string;
  type: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  schema_version: number;
  occurred_at: Date;
  created_at: Date;
}

const REPLAY_COLUMNS = `
  id,
  organization_id,
  event_id,
  consumer_name,
  replay_batch_id,
  event_type,
  event_idempotency_key,
  outcome,
  target_job_id,
  target_job_type,
  target_job_idempotency_key,
  detail,
  created_at
`;

function mapOutboxReplayRow(row: OutboxReplayRow): OutboxReplayRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    eventId: row.event_id,
    consumerName: row.consumer_name,
    replayBatchId: row.replay_batch_id,
    eventType: row.event_type,
    eventIdempotencyKey: row.event_idempotency_key,
    outcome: row.outcome,
    targetJobId: row.target_job_id,
    targetJobType: row.target_job_type,
    targetJobIdempotencyKey: row.target_job_idempotency_key,
    detail: row.detail,
    createdAt: row.created_at,
  };
}

function mapEventRow(row: EventRow): FluxoraEvent {
  return {
    id: row.id,
    organizationId: row.organization_id,
    type: row.type,
    idempotencyKey: row.idempotency_key,
    payload: row.payload,
    schemaVersion: row.schema_version,
    occurredAt: row.occurred_at,
    createdAt: row.created_at,
  };
}

export function isSupportedOutboxReplayEventType(
  eventType: string,
): eventType is SupportedOutboxReplayEventType {
  return (SUPPORTED_OUTBOX_REPLAY_EVENT_TYPES as readonly string[]).includes(
    eventType,
  );
}

function validatePositiveBoundedInt(
  value: number,
  name: string,
  max: number,
): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0 || value > max) {
    throw new Error(`${name} must be a positive integer <= ${max}`);
  }
  return value;
}

function validateUuid(value: string, name: string): string {
  const trimmed = value.trim();
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      trimmed,
    )
  ) {
    throw new Error(`${name} must be a valid UUID`);
  }
  return trimmed;
}

function validateReplayOptions(options?: {
  consumerName?: string;
  replayBatchId?: string;
}): { consumerName: string; replayBatchId: string } {
  const consumerName = (
    options?.consumerName ?? DEFAULT_OUTBOX_REPLAY_CONSUMER
  ).trim();
  if (consumerName.length === 0) {
    throw new Error("consumerName must not be empty");
  }

  const replayBatchId = validateUuid(
    options?.replayBatchId ?? randomUUID(),
    "replayBatchId",
  );

  return { consumerName, replayBatchId };
}

async function selectExistingReplayRecordTx(
  client: pg.PoolClient,
  organizationId: string,
  eventId: string,
  consumerName: string,
): Promise<OutboxReplayRecord | null> {
  const existing = await client.query<OutboxReplayRow>(
    `
      SELECT ${REPLAY_COLUMNS}
      FROM outbox_replay_records
      WHERE organization_id = $1::uuid
        AND event_id = $2::uuid
        AND consumer_name = $3
    `,
    [organizationId, eventId, consumerName],
  );

  const row = existing.rows[0];
  return row === undefined ? null : mapOutboxReplayRow(row);
}

async function insertReplayRecordTx(
  client: pg.PoolClient,
  input: {
    organizationId: string;
    eventId: string;
    consumerName: string;
    replayBatchId: string;
    eventType: string;
    eventIdempotencyKey: string;
    outcome: OutboxReplayOutcome;
    targetJobId?: string | null;
    targetJobType?: string | null;
    targetJobIdempotencyKey?: string | null;
    detail?: string | null;
  },
): Promise<{ record: OutboxReplayRecord; inserted: boolean }> {
  const inserted = await client.query<OutboxReplayRow>(
    `
      INSERT INTO outbox_replay_records (
        organization_id,
        event_id,
        consumer_name,
        replay_batch_id,
        event_type,
        event_idempotency_key,
        outcome,
        target_job_id,
        target_job_type,
        target_job_idempotency_key,
        detail
      )
      VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6, $7, $8::uuid, $9, $10, $11)
      ON CONFLICT (organization_id, event_id, consumer_name)
      DO NOTHING
      RETURNING ${REPLAY_COLUMNS}
    `,
    [
      input.organizationId,
      input.eventId,
      input.consumerName,
      input.replayBatchId,
      input.eventType,
      input.eventIdempotencyKey,
      input.outcome,
      input.targetJobId ?? null,
      input.targetJobType ?? null,
      input.targetJobIdempotencyKey ?? null,
      input.detail ?? null,
    ],
  );

  const row = inserted.rows[0];
  if (row !== undefined) {
    return { record: mapOutboxReplayRow(row), inserted: true };
  }

  const existing = await selectExistingReplayRecordTx(
    client,
    input.organizationId,
    input.eventId,
    input.consumerName,
  );
  if (existing === null) {
    throw new Error(
      `Failed to read existing outbox_replay_records row for event ${input.eventId}`,
    );
  }
  return { record: existing, inserted: false };
}

/**
 * Replays a single persisted outbox event into the PostgreSQL job queue
 * within a single tenant-scoped transaction, enforcing:
 * - authoritative event lookup from `events` scoped to `organizationId`
 * - explicit event-type allowlist
 * - schema version and payload validation
 * - same-tenant reference verification (never trusting payload organizationId)
 * - job idempotency & terminal/failed state preservation
 * - durable replay ledger deduplication (`outbox_replay_records`)
 */
async function replayPersistedOutboxEventTx(
  client: pg.PoolClient,
  organizationId: string,
  eventId: string,
  options?: {
    consumerName?: string;
    replayBatchId?: string;
  },
): Promise<ReplayOutboxEventResult> {
  const { consumerName, replayBatchId } = validateReplayOptions(options);

  const eventRes = await client.query<EventRow>(
    `
      SELECT
        id,
        organization_id,
        type,
        idempotency_key,
        payload,
        schema_version,
        occurred_at,
        created_at
      FROM events
      WHERE id = $1::uuid
        AND organization_id = $2::uuid
    `,
    [eventId, organizationId],
  );

  const eventRow = eventRes.rows[0];
  if (eventRow === undefined) {
    throw new Error(
      `Persisted event ${eventId} not found in organization ${organizationId}.`,
    );
  }
  const event = mapEventRow(eventRow);
  if (event.organizationId !== organizationId) {
    throw new Error(
      `Persisted event ${eventId} organization mismatch (${event.organizationId} !== ${organizationId}).`,
    );
  }

  const prior = await selectExistingReplayRecordTx(
    client,
    event.organizationId,
    event.id,
    consumerName,
  );
  if (prior !== null) {
    return {
      record: prior,
      deduplicatedByLedger: true,
      enqueuedJob: null,
    };
  }

  if (!isSupportedOutboxReplayEventType(event.type)) {
    const { record, inserted } = await insertReplayRecordTx(client, {
      organizationId: event.organizationId,
      eventId: event.id,
      consumerName,
      replayBatchId,
      eventType: event.type,
      eventIdempotencyKey: event.idempotencyKey,
      outcome: "unsupported_event_type",
      detail: `Event type "${event.type}" is not in the recoverable outbox replay allowlist.`,
    });
    return {
      record,
      deduplicatedByLedger: !inserted,
      enqueuedJob: null,
    };
  }

  // Supported type: repository.indexed -> repository.analyze
  if (event.schemaVersion !== 1) {
    const { record, inserted } = await insertReplayRecordTx(client, {
      organizationId: event.organizationId,
      eventId: event.id,
      consumerName,
      replayBatchId,
      eventType: event.type,
      eventIdempotencyKey: event.idempotencyKey,
      outcome: "malformed_payload",
      detail: `Unsupported schema_version ${event.schemaVersion} for ${event.type}; expected 1.`,
    });
    return {
      record,
      deduplicatedByLedger: !inserted,
      enqueuedJob: null,
    };
  }

  const payload = parseRepositoryIndexedPayload(event.payload);
  if (payload === null) {
    const { record, inserted } = await insertReplayRecordTx(client, {
      organizationId: event.organizationId,
      eventId: event.id,
      consumerName,
      replayBatchId,
      eventType: event.type,
      eventIdempotencyKey: event.idempotencyKey,
      outcome: "malformed_payload",
      detail: `Payload failed validation for ${event.type}.`,
    });
    return {
      record,
      deduplicatedByLedger: !inserted,
      enqueuedJob: null,
    };
  }

  // Verify repository and snapshot belong to event.organizationId (trusted tenant)
  const refCheck = await client.query<{
    repo_org_id: string;
    snapshot_id: string;
    snapshot_commit_sha: string;
  }>(
    `
      SELECT
        r.organization_id AS repo_org_id,
        s.id AS snapshot_id,
        s.commit_sha AS snapshot_commit_sha
      FROM repositories AS r
      JOIN repository_snapshots AS s
        ON s.repository_id = r.id
      WHERE r.id = $1::uuid
        AND r.organization_id = $2::uuid
        AND s.id = $3::uuid
    `,
    [payload.repositoryId, event.organizationId, payload.snapshotId],
  );

  const refRow = refCheck.rows[0];
  if (refRow === undefined || refRow.snapshot_commit_sha !== payload.commitSha) {
    const { record, inserted } = await insertReplayRecordTx(client, {
      organizationId: event.organizationId,
      eventId: event.id,
      consumerName,
      replayBatchId,
      eventType: event.type,
      eventIdempotencyKey: event.idempotencyKey,
      outcome: "missing_or_cross_tenant_reference",
      detail:
        refRow === undefined
          ? "Referenced repository or snapshot does not exist in the event's organization."
          : "Snapshot commit_sha does not match event payload commitSha.",
    });
    return {
      record,
      deduplicatedByLedger: !inserted,
      enqueuedJob: null,
    };
  }

  const targetJobType = REPOSITORY_ANALYZE_JOB_TYPE;
  const targetJobIdempotencyKey = repositoryAnalyzeIdempotencyKey(
    payload.repositoryId,
    payload.snapshotId,
  );

  const existingJob = await client.query<{
    id: string;
    status: JobStatus;
  }>(
    `
      SELECT id, status
      FROM jobs
      WHERE organization_id = $1::uuid
        AND idempotency_key = $2
    `,
    [event.organizationId, targetJobIdempotencyKey],
  );

  const jobRow = existingJob.rows[0];
  if (jobRow !== undefined) {
    let outcome: OutboxReplayOutcome;
    let detail: string;

    if (jobRow.status === "completed") {
      outcome = "already_completed";
      detail = "Corresponding repository.analyze job is already completed; skipping rerun.";
    } else if (jobRow.status === "pending" || jobRow.status === "running") {
      outcome = "already_active";
      detail = `Corresponding repository.analyze job is already ${jobRow.status}; preventing duplicate active work.`;
    } else {
      outcome = "manual_review_required";
      detail = `Corresponding repository.analyze job is in terminal/error state "${jobRow.status}"; refusing to overwrite or reset.`;
    }

    const { record, inserted } = await insertReplayRecordTx(client, {
      organizationId: event.organizationId,
      eventId: event.id,
      consumerName,
      replayBatchId,
      eventType: event.type,
      eventIdempotencyKey: event.idempotencyKey,
      outcome,
      targetJobId: jobRow.id,
      targetJobType,
      targetJobIdempotencyKey,
      detail,
    });
    return {
      record,
      deduplicatedByLedger: !inserted,
      enqueuedJob: null,
    };
  }

  // Also guard against re-analyzing a snapshot that already has a completed AnalysisRun
  const completedRun = await client.query<{ id: string }>(
    `
      SELECT id
      FROM analysis_runs
      WHERE snapshot_id = $1::uuid
        AND status = 'completed'
      LIMIT 1
    `,
    [payload.snapshotId],
  );

  if (completedRun.rows[0] !== undefined) {
    const { record, inserted } = await insertReplayRecordTx(client, {
      organizationId: event.organizationId,
      eventId: event.id,
      consumerName,
      replayBatchId,
      eventType: event.type,
      eventIdempotencyKey: event.idempotencyKey,
      outcome: "already_completed",
      targetJobType,
      targetJobIdempotencyKey,
      detail: `Snapshot ${payload.snapshotId} already has a completed analysis_run (${completedRun.rows[0].id}).`,
    });
    return {
      record,
      deduplicatedByLedger: !inserted,
      enqueuedJob: null,
    };
  }

  const enqueuedJob = await enqueueJobTx(client, {
    organizationId: event.organizationId,
    type: targetJobType,
    idempotencyKey: targetJobIdempotencyKey,
    payload: {
      repositoryId: payload.repositoryId,
      snapshotId: payload.snapshotId,
      commitSha: payload.commitSha,
    },
  });

  const { record, inserted } = await insertReplayRecordTx(client, {
    organizationId: event.organizationId,
    eventId: event.id,
    consumerName,
    replayBatchId,
    eventType: event.type,
    eventIdempotencyKey: event.idempotencyKey,
    outcome: "enqueued",
    targetJobId: enqueuedJob.id,
    targetJobType: enqueuedJob.type,
    targetJobIdempotencyKey: enqueuedJob.idempotencyKey,
    detail: `Enqueued ${targetJobType} job ${enqueuedJob.id} from ${event.type} event ${event.id}.`,
  });

  return {
    record,
    deduplicatedByLedger: !inserted,
    enqueuedJob: inserted ? enqueuedJob : null,
  };
}

export async function replayOutboxEvent(
  pool: pg.Pool,
  organizationId: string,
  eventId: string,
  options?: {
    consumerName?: string;
    replayBatchId?: string;
  },
): Promise<ReplayOutboxEventResult> {
  assertPrimaryPool(pool, "replayOutboxEvent");
  const validatedOrgId = validateUuid(organizationId, "organizationId");
  const validatedEventId = validateUuid(eventId, "eventId");

  return withTenant(pool, validatedOrgId, async (client) =>
    replayPersistedOutboxEventTx(client, validatedOrgId, validatedEventId, options),
  );
}

/**
 * Scans unrecorded persisted events for a single organization in chronological order
 * (`created_at ASC, id ASC`), excluding events already recorded in `outbox_replay_records`
 * for `(organizationId, consumerName)`, and runs controlled, idempotent outbox replay
 * into `jobs` + `outbox_replay_records`.
 *
 * `limit` (default 500, max 1000) bounds the batch size fetched per invocation.
 * `maxEventsToProcess` (optional, max 1000) caps the number of events processed in
 * this invocation (effective batch size = `min(limit, maxEventsToProcess)`), which is
 * useful for simulating interrupted batches while preserving resumable pagination.
 */
export async function replayOutboxEventsForOrganization(
  pool: pg.Pool,
  organizationId: string,
  options?: {
    consumerName?: string;
    replayBatchId?: string;
    limit?: number;
    maxEventsToProcess?: number;
  },
): Promise<ReplayOutboxBatchSummary> {
  assertPrimaryPool(pool, "replayOutboxEventsForOrganization");
  const validatedOrgId = validateUuid(organizationId, "organizationId");
  const { consumerName, replayBatchId } = validateReplayOptions(options);
  const limit = validatePositiveBoundedInt(
    options?.limit ?? DEFAULT_OUTBOX_REPLAY_BATCH_LIMIT,
    "limit",
    MAX_OUTBOX_REPLAY_BATCH_LIMIT,
  );
  const maxEventsToProcess =
    options?.maxEventsToProcess !== undefined
      ? validatePositiveBoundedInt(
          options.maxEventsToProcess,
          "maxEventsToProcess",
          MAX_OUTBOX_REPLAY_BATCH_LIMIT,
        )
      : undefined;

  const effectiveLimit =
    maxEventsToProcess !== undefined ? Math.min(limit, maxEventsToProcess) : limit;
  const fetchLimit = effectiveLimit + 1;

  const { events, hasMore } = await withTenant(pool, validatedOrgId, async (client) => {
    const result = await client.query<EventRow>(
      `
        SELECT
          e.id,
          e.organization_id,
          e.type,
          e.idempotency_key,
          e.payload,
          e.schema_version,
          e.occurred_at,
          e.created_at
        FROM events AS e
        WHERE e.organization_id = $1::uuid
          AND NOT EXISTS (
            SELECT 1
            FROM outbox_replay_records AS r
            WHERE r.organization_id = e.organization_id
              AND r.event_id = e.id
              AND r.consumer_name = $2
          )
        ORDER BY e.created_at ASC, e.id ASC
        LIMIT $3
      `,
      [validatedOrgId, consumerName, fetchLimit],
    );
    const hasMoreRows = result.rows.length > effectiveLimit;
    const sliced = result.rows.slice(0, effectiveLimit).map(mapEventRow);
    return { events: sliced, hasMore: hasMoreRows };
  });

  const results: ReplayOutboxEventResult[] = [];
  const counts = {
    enqueued: 0,
    deduplicatedByLedger: 0,
    alreadyCompleted: 0,
    alreadyActive: 0,
    manualReviewRequired: 0,
    unsupportedEventType: 0,
    malformedPayload: 0,
    missingOrCrossTenantReference: 0,
  };

  for (const event of events) {
    const result = await replayOutboxEvent(pool, validatedOrgId, event.id, {
      consumerName,
      replayBatchId,
    });
    results.push(result);

    if (result.deduplicatedByLedger) {
      counts.deduplicatedByLedger += 1;
      continue;
    }

    switch (result.record.outcome) {
      case "enqueued":
        counts.enqueued += 1;
        break;
      case "already_completed":
        counts.alreadyCompleted += 1;
        break;
      case "already_active":
        counts.alreadyActive += 1;
        break;
      case "manual_review_required":
        counts.manualReviewRequired += 1;
        break;
      case "unsupported_event_type":
        counts.unsupportedEventType += 1;
        break;
      case "malformed_payload":
        counts.malformedPayload += 1;
        break;
      case "missing_or_cross_tenant_reference":
        counts.missingOrCrossTenantReference += 1;
        break;
    }
  }

  return {
    organizationId: validatedOrgId,
    consumerName,
    replayBatchId,
    scannedEvents: events.length,
    hasMore,
    results,
    counts,
  };
}

export async function listOutboxReplayRecords(
  pool: pg.Pool,
  organizationId: string,
  options?: {
    consumerName?: string;
    replayBatchId?: string;
    limit?: number;
  },
): Promise<OutboxReplayRecord[]> {
  const validatedOrgId = validateUuid(organizationId, "organizationId");
  const limit = validatePositiveBoundedInt(
    options?.limit ?? 100,
    "limit",
    MAX_OUTBOX_REPLAY_BATCH_LIMIT,
  );

  return withTenant(pool, validatedOrgId, async (client) => {
    const params: unknown[] = [validatedOrgId];
    let sql = `
      SELECT ${REPLAY_COLUMNS}
      FROM outbox_replay_records
      WHERE organization_id = $1::uuid
    `;

    if (options?.consumerName !== undefined) {
      params.push(options.consumerName.trim());
      sql += ` AND consumer_name = $${params.length}`;
    }

    if (options?.replayBatchId !== undefined) {
      params.push(validateUuid(options.replayBatchId, "replayBatchId"));
      sql += ` AND replay_batch_id = $${params.length}::uuid`;
    }

    params.push(limit);
    sql += ` ORDER BY created_at ASC, id ASC LIMIT $${params.length}`;

    const result = await client.query<OutboxReplayRow>(sql, params);
    return result.rows.map(mapOutboxReplayRow);
  });
}
