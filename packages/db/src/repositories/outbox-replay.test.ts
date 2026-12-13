import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, it } from "vitest";
import type pg from "pg";

import {
  GRAPH_UPDATED_EVENT_TYPE,
  REPOSITORY_ANALYZE_JOB_TYPE,
  REPOSITORY_INDEXED_EVENT_TYPE,
  repositoryAnalyzeIdempotencyKey,
  repositoryIndexedIdempotencyKey,
} from "@fluxora/shared-types";

import { loadRootEnvFile } from "../cli/env.ts";
import { closePool, createReadReplicaPool } from "../pool.ts";
import { withTenant } from "../tenant.ts";
import { setupIsolatedTestDatabase } from "../testing/test-database.ts";
import { createEvent } from "./event.ts";
import { enqueueJob, getJobById } from "./job.ts";
import { createOrganization } from "./organization.ts";
import {
  isSupportedOutboxReplayEventType,
  listOutboxReplayRecords,
  replayOutboxEvent,
  replayOutboxEventsForOrganization,
  SUPPORTED_OUTBOX_REPLAY_EVENT_TYPES,
} from "./outbox-replay.ts";
import { createRepository } from "./repository.ts";
import { createRepositorySnapshot } from "./repository-snapshot.ts";

loadRootEnvFile();

const hasMigratorUrl =
  typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
  process.env.MIGRATOR_DATABASE_URL.trim().length > 0;

describe("outbox replay unit guards", () => {
  it("exposes an explicit recoverable allowlist", () => {
    assert.deepEqual(SUPPORTED_OUTBOX_REPLAY_EVENT_TYPES, [
      REPOSITORY_INDEXED_EVENT_TYPE,
    ]);
    assert.equal(isSupportedOutboxReplayEventType(REPOSITORY_INDEXED_EVENT_TYPE), true);
    assert.equal(isSupportedOutboxReplayEventType(GRAPH_UPDATED_EVENT_TYPE), false);
    assert.equal(isSupportedOutboxReplayEventType("analysis.completed"), false);
    assert.equal(isSupportedOutboxReplayEventType("ai.analysis.completed"), false);
  });

  it("rejects read-replica pools for outbox replay", async () => {
    const replicaPool = createReadReplicaPool(
      "postgresql://postgres:postgres@localhost:5432/fluxora_test_replica",
    );
    try {
      await assert.rejects(
        () =>
          replayOutboxEventsForOrganization(
            replicaPool,
            "11111111-1111-4111-8111-111111111111",
          ),
        /cannot be executed against the read-replica pool/,
      );
    } finally {
      await replicaPool.end();
    }
  });

  it("rejects invalid limit and maxEventsToProcess bounds", async () => {
    const replicaPool = createReadReplicaPool(
      "postgresql://postgres:postgres@localhost:5432/fluxora_test_replica",
    );
    const orgId = "11111111-1111-4111-8111-111111111111";
    // Use a primary pool only for validation checks; createPool is not needed because
    // assertPrimaryPool runs first, so we test via a primary-shaped pool or import createPool.
    await replicaPool.end();

    const { createPool } = await import("../pool.ts");
    const dummyPrimary = createPool(
      "postgresql://postgres:postgres@localhost:5432/fluxora_test_dummy",
    );
    try {
      for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1001]) {
        await assert.rejects(
          () => replayOutboxEventsForOrganization(dummyPrimary, orgId, { limit: bad }),
          /limit must be a positive integer/,
        );
        await assert.rejects(
          () =>
            replayOutboxEventsForOrganization(dummyPrimary, orgId, {
              maxEventsToProcess: bad,
            }),
          /maxEventsToProcess must be a positive integer/,
        );
      }
    } finally {
      await dummyPrimary.end();
    }
  });
});

describe.skipIf(!hasMigratorUrl)("outbox replay PostgreSQL integration", () => {
  let pool: pg.Pool;
  let teardownDb: () => Promise<void>;

  beforeAll(async () => {
    const dbSetup = await setupIsolatedTestDatabase({
      dbName: "fluxora_test_outbox_replay",
    });
    pool = dbSetup.pool;
    teardownDb = dbSetup.teardown;
  });

  afterAll(async () => {
    if (teardownDb) {
      await teardownDb();
    }
    await closePool();
  });

  it("replays supported events idempotently, rejects malformed/cross-tenant/unsupported events, preserves completed/failed jobs, and enforces RLS", async () => {
    const orgA = await createOrganization(pool, {
      name: "Replay Org A",
      planTier: "pro",
    });
    const orgB = await createOrganization(pool, {
      name: "Replay Org B",
      planTier: "pro",
    });

    const repoA = await createRepository(pool, {
      organizationId: orgA.id,
      githubRepoId: "880001",
      name: "org-a/app",
      defaultBranch: "main",
      connectionStatus: "active",
    });
    const repoB = await createRepository(pool, {
      organizationId: orgB.id,
      githubRepoId: "880002",
      name: "org-b/app",
      defaultBranch: "main",
      connectionStatus: "active",
    });

    const sha1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const sha2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const sha3 = "cccccccccccccccccccccccccccccccccccccccc";
    const sha4 = "dddddddddddddddddddddddddddddddddddddddd";

    const snapRecoverable = await createRepositorySnapshot(pool, {
      organizationId: orgA.id,
      repositoryId: repoA.id,
      commitSha: sha1,
      ref: "refs/heads/main",
      storageUri: `fs://${orgA.id}/${repoA.id}/s1/snapshot.tar.gz`,
      sha256: "1".repeat(64),
      fileCount: 1,
      sizeBytes: "100",
    });

    const snapCompleted = await createRepositorySnapshot(pool, {
      organizationId: orgA.id,
      repositoryId: repoA.id,
      commitSha: sha2,
      ref: "refs/heads/main",
      storageUri: `fs://${orgA.id}/${repoA.id}/s2/snapshot.tar.gz`,
      sha256: "2".repeat(64),
      fileCount: 1,
      sizeBytes: "100",
    });

    const snapActive = await createRepositorySnapshot(pool, {
      organizationId: orgA.id,
      repositoryId: repoA.id,
      commitSha: sha3,
      ref: "refs/heads/main",
      storageUri: `fs://${orgA.id}/${repoA.id}/s3/snapshot.tar.gz`,
      sha256: "3".repeat(64),
      fileCount: 1,
      sizeBytes: "100",
    });

    const snapFailed = await createRepositorySnapshot(pool, {
      organizationId: orgB.id,
      repositoryId: repoB.id,
      commitSha: sha4,
      ref: "refs/heads/main",
      storageUri: `fs://${orgB.id}/${repoB.id}/s4/snapshot.tar.gz`,
      sha256: "4".repeat(64),
      fileCount: 1,
      sizeBytes: "100",
    });

    // Pre-existing completed job
    const completedJob = await enqueueJob(
      {
        organizationId: orgA.id,
        type: REPOSITORY_ANALYZE_JOB_TYPE,
        idempotencyKey: repositoryAnalyzeIdempotencyKey(repoA.id, snapCompleted.id),
        payload: { repositoryId: repoA.id, snapshotId: snapCompleted.id, commitSha: sha2 },
      },
      pool,
    );
    await pool.query(
      `UPDATE jobs SET status = 'completed', completed_at = now() WHERE id = $1::uuid`,
      [completedJob.id],
    );

    // Pre-existing active pending job
    await enqueueJob(
      {
        organizationId: orgA.id,
        type: REPOSITORY_ANALYZE_JOB_TYPE,
        idempotencyKey: repositoryAnalyzeIdempotencyKey(repoA.id, snapActive.id),
        payload: { repositoryId: repoA.id, snapshotId: snapActive.id, commitSha: sha3 },
      },
      pool,
    );

    // Pre-existing failed job in Org B
    const failedJob = await enqueueJob(
      {
        organizationId: orgB.id,
        type: REPOSITORY_ANALYZE_JOB_TYPE,
        idempotencyKey: repositoryAnalyzeIdempotencyKey(repoB.id, snapFailed.id),
        payload: { repositoryId: repoB.id, snapshotId: snapFailed.id, commitSha: sha4 },
      },
      pool,
    );
    await pool.query(
      `UPDATE jobs SET status = 'failed', failed_at = now(), last_error = 'boom' WHERE id = $1::uuid`,
      [failedJob.id],
    );

    // Events in Org A
    await createEvent(pool, {
      organizationId: orgA.id,
      type: REPOSITORY_INDEXED_EVENT_TYPE,
      idempotencyKey: repositoryIndexedIdempotencyKey(repoA.id, sha1),
      payload: {
        repositoryId: repoA.id,
        snapshotId: snapRecoverable.id,
        commitSha: sha1,
      },
    });
    await createEvent(pool, {
      organizationId: orgA.id,
      type: REPOSITORY_INDEXED_EVENT_TYPE,
      idempotencyKey: repositoryIndexedIdempotencyKey(repoA.id, sha2),
      payload: {
        repositoryId: repoA.id,
        snapshotId: snapCompleted.id,
        commitSha: sha2,
      },
    });
    await createEvent(pool, {
      organizationId: orgA.id,
      type: REPOSITORY_INDEXED_EVENT_TYPE,
      idempotencyKey: repositoryIndexedIdempotencyKey(repoA.id, sha3),
      payload: {
        repositoryId: repoA.id,
        snapshotId: snapActive.id,
        commitSha: sha3,
      },
    });
    await createEvent(pool, {
      organizationId: orgA.id,
      type: GRAPH_UPDATED_EVENT_TYPE,
      idempotencyKey: `graph.updated:${randomUUID()}`,
      payload: { analysisRunId: randomUUID() },
    });
    await createEvent(pool, {
      organizationId: orgA.id,
      type: REPOSITORY_INDEXED_EVENT_TYPE,
      idempotencyKey: `${REPOSITORY_INDEXED_EVENT_TYPE}:malformed:1`,
      payload: { repositoryId: "not-a-uuid" },
    });
    // Cross-tenant reference inside Org A event pointing to Org B's repo/snapshot
    await createEvent(pool, {
      organizationId: orgA.id,
      type: REPOSITORY_INDEXED_EVENT_TYPE,
      idempotencyKey: `${REPOSITORY_INDEXED_EVENT_TYPE}:cross-tenant:1`,
      payload: {
        organizationId: orgB.id,
        repositoryId: repoB.id,
        snapshotId: snapFailed.id,
        commitSha: sha4,
      },
    });

    // Event in Org B
    await createEvent(pool, {
      organizationId: orgB.id,
      type: REPOSITORY_INDEXED_EVENT_TYPE,
      idempotencyKey: repositoryIndexedIdempotencyKey(repoB.id, sha4),
      payload: {
        repositoryId: repoB.id,
        snapshotId: snapFailed.id,
        commitSha: sha4,
      },
    });

    // Simulate interrupted replay batch (only process first 2 events of Org A)
    const partialBatch = await replayOutboxEventsForOrganization(pool, orgA.id, {
      maxEventsToProcess: 2,
    });
    assert.equal(partialBatch.scannedEvents, 2);
    assert.equal(partialBatch.hasMore, true);
    assert.equal(partialBatch.counts.enqueued, 1);
    assert.equal(partialBatch.counts.alreadyCompleted, 1);

    // Resume batch after interruption: already-recorded 2 events are skipped by pagination; remaining 4 processed
    const resumedBatch = await replayOutboxEventsForOrganization(pool, orgA.id);
    assert.equal(resumedBatch.scannedEvents, 4);
    assert.equal(resumedBatch.hasMore, false);
    assert.equal(resumedBatch.counts.deduplicatedByLedger, 0);
    assert.equal(resumedBatch.counts.enqueued, 0);
    assert.equal(resumedBatch.counts.alreadyActive, 1);
    assert.equal(resumedBatch.counts.unsupportedEventType, 1);
    assert.equal(resumedBatch.counts.malformedPayload, 1);
    assert.equal(resumedBatch.counts.missingOrCrossTenantReference, 1);

    // Third pass finds 0 unrecorded events remaining
    const thirdBatch = await replayOutboxEventsForOrganization(pool, orgA.id);
    assert.equal(thirdBatch.scannedEvents, 0);
    assert.equal(thirdBatch.hasMore, false);
    assert.equal(thirdBatch.counts.enqueued, 0);

    // Org B failed job must not be overwritten or reset
    const orgBBatch = await replayOutboxEventsForOrganization(pool, orgB.id);
    assert.equal(orgBBatch.counts.manualReviewRequired, 1);
    assert.equal(orgBBatch.counts.enqueued, 0);
    const persistedFailed = await getJobById(orgB.id, failedJob.id, pool);
    assert.equal(persistedFailed?.status, "failed");
    assert.equal(persistedFailed?.lastError, "boom");

    // Verify schema_version != 1 is rejected using persisted event lookup
    const v2Event = await createEvent(pool, {
      organizationId: orgB.id,
      type: REPOSITORY_INDEXED_EVENT_TYPE,
      idempotencyKey: `${REPOSITORY_INDEXED_EVENT_TYPE}:v2:1`,
      schemaVersion: 2,
      payload: {
        repositoryId: repoB.id,
        snapshotId: snapFailed.id,
        commitSha: sha4,
      },
    });
    const v2Result = await replayOutboxEvent(pool, orgB.id, v2Event.id);
    assert.equal(v2Result.record.outcome, "malformed_payload");

    // Verify forged / non-existent event ID is rejected
    await assert.rejects(
      () => replayOutboxEvent(pool, orgA.id, randomUUID()),
      /Persisted event .* not found in organization/,
    );

    // Verify event ID belonging to another tenant is rejected
    await assert.rejects(
      () => replayOutboxEvent(pool, orgA.id, v2Event.id),
      /Persisted event .* not found in organization/,
    );

    // Verify schema-level trigger rejects mismatched (organization_id, event_id) in outbox_replay_records
    await assert.rejects(
      () =>
        pool.query(
          `
            INSERT INTO outbox_replay_records (
              organization_id,
              event_id,
              consumer_name,
              replay_batch_id,
              event_type,
              event_idempotency_key,
              outcome
            )
            VALUES ($1::uuid, $2::uuid, 'forged_consumer', $3::uuid, $4, 'forged:key', 'enqueued')
          `,
          [orgA.id, v2Event.id, randomUUID(), REPOSITORY_INDEXED_EVENT_TYPE],
        ),
      /cross-tenant or missing event reference/,
    );

    // Verify valid persisted single-event replay and idempotent repeat
    const snapSingle = await createRepositorySnapshot(pool, {
      organizationId: orgA.id,
      repositoryId: repoA.id,
      commitSha: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      ref: "refs/heads/main",
      storageUri: `fs://${orgA.id}/${repoA.id}/s-single/snapshot.tar.gz`,
      sha256: "5".repeat(64),
      fileCount: 1,
      sizeBytes: "100",
    });
    const validSingleEvent = await createEvent(pool, {
      organizationId: orgA.id,
      type: REPOSITORY_INDEXED_EVENT_TYPE,
      idempotencyKey: repositoryIndexedIdempotencyKey(
        repoA.id,
        "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      ),
      payload: {
        repositoryId: repoA.id,
        snapshotId: snapSingle.id,
        commitSha: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      },
    });
    const singlePass1 = await replayOutboxEvent(pool, orgA.id, validSingleEvent.id);
    assert.equal(singlePass1.deduplicatedByLedger, false);
    assert.equal(singlePass1.record.outcome, "enqueued");
    assert.ok(singlePass1.enqueuedJob !== null);

    const singlePass2 = await replayOutboxEvent(pool, orgA.id, validSingleEvent.id);
    assert.equal(singlePass2.deduplicatedByLedger, true);
    assert.equal(singlePass2.enqueuedJob, null);

    // Verify RLS isolation on outbox_replay_records under fluxora_app and fluxora_worker
    const orgARecords = await listOutboxReplayRecords(pool, orgA.id);
    assert.equal(orgARecords.length, 7);

    for (const role of ["fluxora_app", "fluxora_worker"] as const) {
      await withTenant(pool, orgA.id, async (client) => {
        await client.query(`SET LOCAL ROLE ${role}`);
        const cross = await client.query<{ cnt: number }>(
          `SELECT count(*)::int AS cnt FROM outbox_replay_records WHERE organization_id = $1::uuid`,
          [orgB.id],
        );
        assert.equal(cross.rows[0]?.cnt, 0);
      });
    }
  });

  it("paginates reliably beyond 500 events without duplicating jobs", async () => {
    const orgPag = await createOrganization(pool, {
      name: "Pagination Org",
      planTier: "pro",
    });
    const repoPag = await createRepository(pool, {
      organizationId: orgPag.id,
      githubRepoId: "880999",
      name: "org-pag/app",
      defaultBranch: "main",
      connectionStatus: "active",
    });

    const totalEvents = 505;
    await withTenant(pool, orgPag.id, async (client) => {
      for (let i = 0; i < totalEvents; i += 1) {
        const commitSha = i.toString(16).padStart(40, "0");
        const snapRes = await client.query<{ id: string }>(
          `
            INSERT INTO repository_snapshots (
              repository_id, commit_sha, ref, storage_uri, sha256, file_count, size_bytes
            )
            VALUES ($1::uuid, $2, 'refs/heads/main', $3, $4, 1, 100)
            RETURNING id
          `,
          [
            repoPag.id,
            commitSha,
            `fs://${orgPag.id}/${repoPag.id}/${i}/snapshot.tar.gz`,
            "a".repeat(64),
          ],
        );
        const snapshotId = snapRes.rows[0]!.id;
        await client.query(
          `
            INSERT INTO events (organization_id, type, idempotency_key, payload, schema_version)
            VALUES ($1::uuid, $2, $3, $4::jsonb, 1)
          `,
          [
            orgPag.id,
            REPOSITORY_INDEXED_EVENT_TYPE,
            repositoryIndexedIdempotencyKey(repoPag.id, commitSha),
            JSON.stringify({
              repositoryId: repoPag.id,
              snapshotId,
              commitSha,
            }),
          ],
        );
      }
    });

    const batch1 = await replayOutboxEventsForOrganization(pool, orgPag.id);
    assert.equal(batch1.scannedEvents, 500);
    assert.equal(batch1.hasMore, true);
    assert.equal(batch1.counts.enqueued, 500);

    const batch2 = await replayOutboxEventsForOrganization(pool, orgPag.id);
    assert.equal(batch2.scannedEvents, 5);
    assert.equal(batch2.hasMore, false);
    assert.equal(batch2.counts.enqueued, 5);

    const batch3 = await replayOutboxEventsForOrganization(pool, orgPag.id);
    assert.equal(batch3.scannedEvents, 0);
    assert.equal(batch3.hasMore, false);
    assert.equal(batch3.counts.enqueued, 0);

    const jobCountRes = await pool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM jobs WHERE organization_id = $1::uuid`,
      [orgPag.id],
    );
    assert.equal(jobCountRes.rows[0]?.cnt, totalEvents);

    const recordCountRes = await pool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM outbox_replay_records WHERE organization_id = $1::uuid`,
      [orgPag.id],
    );
    assert.equal(recordCountRes.rows[0]?.cnt, totalEvents);
  });
});
