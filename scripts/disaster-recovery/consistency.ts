import assert from "node:assert/strict";

import type pg from "pg";
import { withTenant } from "../../packages/db/src/index.ts";
import type { ObjectStorageClient } from "../../packages/infrastructure/src/object-storage/client.ts";
import { snapshotObjectKey } from "../../packages/infrastructure/src/object-storage/paths.ts";
import type { DrFixtureManifest } from "./fixture.ts";
import { verifyRestoredSnapshotObjects } from "./object-storage-dr.ts";

export interface ConsistencyReport {
  readonly schemaMigrationsCount: number;
  readonly tableCounts: {
    readonly organizations: number;
    readonly users: number;
    readonly repositories: number;
    readonly repositorySnapshots: number;
    readonly events: number;
    readonly jobs: number;
    readonly analysisRuns: number;
    readonly outboxReplayRecords: number;
  };
  readonly duplicateJobKeys: number;
  readonly duplicateEventKeys: number;
  readonly invalidRunningLeases: number;
  readonly inconsistentJobTimestamps: number;
  readonly rlsVerifiedRoles: readonly string[];
  readonly verifiedSnapshotObjects: number;
}

export async function verifyPostRestoreConsistency(
  pool: pg.Pool,
  targetStorage: ObjectStorageClient,
  fixture: DrFixtureManifest,
  expectedMinMigrationsCount: number,
): Promise<ConsistencyReport> {
  // 1. Migration history check
  const migRes = await pool.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM schema_migrations`,
  );
  const schemaMigrationsCount = migRes.rows[0]?.cnt ?? 0;
  assert.ok(
    schemaMigrationsCount >= expectedMinMigrationsCount,
    `Expected at least ${expectedMinMigrationsCount} schema_migrations rows, got ${schemaMigrationsCount}`,
  );

  // 2. Table counts & expected baseline IDs
  const countsRes = await pool.query<{
    organizations: number;
    users: number;
    repositories: number;
    repository_snapshots: number;
    events: number;
    jobs: number;
    analysis_runs: number;
    outbox_replay_records: number;
  }>(`
    SELECT
      (SELECT count(*)::int FROM organizations) AS organizations,
      (SELECT count(*)::int FROM users) AS users,
      (SELECT count(*)::int FROM repositories) AS repositories,
      (SELECT count(*)::int FROM repository_snapshots) AS repository_snapshots,
      (SELECT count(*)::int FROM events) AS events,
      (SELECT count(*)::int FROM jobs) AS jobs,
      (SELECT count(*)::int FROM analysis_runs) AS analysis_runs,
      (SELECT count(*)::int FROM outbox_replay_records) AS outbox_replay_records
  `);
  const counts = countsRes.rows[0];
  assert.ok(counts !== undefined, "Failed to query table counts");

  assert.equal(counts.organizations, fixture.expectedBaselineCounts.organizations);
  assert.equal(counts.users, fixture.expectedBaselineCounts.users);
  assert.equal(counts.repositories, fixture.expectedBaselineCounts.repositories);
  assert.equal(
    counts.repository_snapshots,
    fixture.expectedBaselineCounts.repositorySnapshots,
  );
  assert.equal(counts.events, fixture.expectedBaselineCounts.events);
  // After outbox replay of snapA2, jobs increases from 2 to 3
  assert.equal(counts.jobs, fixture.expectedBaselineCounts.jobs + 1);
  // After worker processes recovered snapA2 job, analysis_runs increases from 1 to 2
  assert.equal(counts.analysis_runs, fixture.expectedBaselineCounts.analysisRuns + 1);
  // All 4 events have auditable replay records
  assert.equal(counts.outbox_replay_records, fixture.expectedBaselineCounts.events);

  // 3. No duplicate logical keys
  const dupJobsRes = await pool.query<{ cnt: number }>(`
    SELECT count(*)::int AS cnt
    FROM (
      SELECT organization_id, idempotency_key
      FROM jobs
      GROUP BY organization_id, idempotency_key
      HAVING count(*) > 1
    ) d
  `);
  const duplicateJobKeys = dupJobsRes.rows[0]?.cnt ?? 0;
  assert.equal(duplicateJobKeys, 0, "Duplicate job (organization_id, idempotency_key) found");

  const dupEventsRes = await pool.query<{ cnt: number }>(`
    SELECT count(*)::int AS cnt
    FROM (
      SELECT organization_id, idempotency_key
      FROM events
      GROUP BY organization_id, idempotency_key
      HAVING count(*) > 1
    ) d
  `);
  const duplicateEventKeys = dupEventsRes.rows[0]?.cnt ?? 0;
  assert.equal(duplicateEventKeys, 0, "Duplicate event (organization_id, idempotency_key) found");

  // 4. No invalid running leases or inconsistent job state timestamps
  const invalidLeasesRes = await pool.query<{ cnt: number }>(`
    SELECT count(*)::int AS cnt
    FROM jobs
    WHERE status = 'running'
      AND (lease_expires_at IS NULL OR lease_expires_at <= now())
  `);
  const invalidRunningLeases = invalidLeasesRes.rows[0]?.cnt ?? 0;
  assert.equal(invalidRunningLeases, 0, "Invalid running job lease found after recovery");

  const inconsistentJobsRes = await pool.query<{ cnt: number }>(`
    SELECT count(*)::int AS cnt
    FROM jobs
    WHERE (status = 'completed' AND completed_at IS NULL)
       OR (status IN ('failed', 'dead_letter') AND failed_at IS NULL)
       OR (attempt_count < 0)
  `);
  const inconsistentJobTimestamps = inconsistentJobsRes.rows[0]?.cnt ?? 0;
  assert.equal(inconsistentJobTimestamps, 0, "Inconsistent job status/timestamp metadata found");

  // Verify failed job B1 was NOT reset or overwritten
  const failedJobB1Res = await pool.query<{ status: string; last_error: string | null }>(
    `SELECT status, last_error FROM jobs WHERE id = $1::uuid`,
    [fixture.failedJobB1Id],
  );
  assert.equal(failedJobB1Res.rows[0]?.status, "failed");
  assert.equal(failedJobB1Res.rows[0]?.last_error, "simulated historical failure");

  // 5. Tenant RLS verification under fluxora_app and fluxora_worker
  const rlsVerifiedRoles: string[] = [];
  for (const role of ["fluxora_app", "fluxora_worker"] as const) {
    // Org A context must see 0 Org B rows
    await withTenant(pool, fixture.orgAId, async (client) => {
      await client.query(`SET LOCAL ROLE ${role}`);
      const crossRepos = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM repositories WHERE organization_id = $1::uuid`,
        [fixture.orgBId],
      );
      assert.equal(crossRepos.rows[0]?.cnt, 0, `${role}: Org A saw Org B repositories`);

      const crossSnapshots = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM repository_snapshots WHERE repository_id = $1::uuid`,
        [fixture.repoBId],
      );
      assert.equal(
        crossSnapshots.rows[0]?.cnt,
        0,
        `${role}: Org A saw Org B repository_snapshots`,
      );

      const crossJobs = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM jobs WHERE organization_id = $1::uuid`,
        [fixture.orgBId],
      );
      assert.equal(crossJobs.rows[0]?.cnt, 0, `${role}: Org A saw Org B jobs`);

      const crossEvents = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM events WHERE organization_id = $1::uuid`,
        [fixture.orgBId],
      );
      assert.equal(crossEvents.rows[0]?.cnt, 0, `${role}: Org A saw Org B events`);

      const crossReplay = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM outbox_replay_records WHERE organization_id = $1::uuid`,
        [fixture.orgBId],
      );
      assert.equal(crossReplay.rows[0]?.cnt, 0, `${role}: Org A saw Org B replay records`);
    });

    // Org B context must see 0 Org A rows
    await withTenant(pool, fixture.orgBId, async (client) => {
      await client.query(`SET LOCAL ROLE ${role}`);
      const crossRepos = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM repositories WHERE organization_id = $1::uuid`,
        [fixture.orgAId],
      );
      assert.equal(crossRepos.rows[0]?.cnt, 0, `${role}: Org B saw Org A repositories`);

      const crossSnapshots = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM repository_snapshots WHERE repository_id = $1::uuid`,
        [fixture.repoAId],
      );
      assert.equal(
        crossSnapshots.rows[0]?.cnt,
        0,
        `${role}: Org B saw Org A repository_snapshots`,
      );

      const crossReplay = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM outbox_replay_records WHERE organization_id = $1::uuid`,
        [fixture.orgAId],
      );
      assert.equal(crossReplay.rows[0]?.cnt, 0, `${role}: Org B saw Org A replay records`);
    });

    rlsVerifiedRoles.push(role);
  }

  // 6. Object storage & database snapshot URI/SHA-256 verification
  const dbSnapshotsRes = await pool.query<{
    id: string;
    organization_id: string;
    repository_id: string;
    storage_uri: string;
    sha256: string;
  }>(`
    SELECT
      s.id,
      r.organization_id,
      s.repository_id,
      s.storage_uri,
      s.sha256
    FROM repository_snapshots AS s
    JOIN repositories AS r ON r.id = s.repository_id
    ORDER BY s.created_at ASC, s.id ASC
  `);

  assert.equal(
    dbSnapshotsRes.rows.length,
    fixture.expectedBaselineCounts.repositorySnapshots,
  );

  const expectedObjects = dbSnapshotsRes.rows.map((row) => ({
    snapshotId: row.id,
    storageKey: snapshotObjectKey(
      row.organization_id,
      row.repository_id,
      row.id,
      "snapshot.tar.gz",
    ),
    storageUri: row.storage_uri,
    sha256: row.sha256,
  }));

  await verifyRestoredSnapshotObjects(targetStorage, expectedObjects);

  return {
    schemaMigrationsCount,
    tableCounts: {
      organizations: counts.organizations,
      users: counts.users,
      repositories: counts.repositories,
      repositorySnapshots: counts.repository_snapshots,
      events: counts.events,
      jobs: counts.jobs,
      analysisRuns: counts.analysis_runs,
      outboxReplayRecords: counts.outbox_replay_records,
    },
    duplicateJobKeys,
    duplicateEventKeys,
    invalidRunningLeases,
    inconsistentJobTimestamps,
    rlsVerifiedRoles,
    verifiedSnapshotObjects: expectedObjects.length,
  };
}
