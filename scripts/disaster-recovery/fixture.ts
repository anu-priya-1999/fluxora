import { randomUUID } from "node:crypto";
import { gzipSync } from "node:zlib";

import type pg from "pg";
import {
  createAnalysisRun,
  createEvent,
  createOrganization,
  createRepository,
  createRepositorySnapshot,
  createUser,
  enqueueJob,
  persistGraphBuild,
  updateAnalysisRunStatus,
} from "../../packages/db/src/index.ts";
import type { ObjectStorageClient } from "../../packages/infrastructure/src/object-storage/client.ts";
import { snapshotObjectKey } from "../../packages/infrastructure/src/object-storage/paths.ts";
import {
  REPOSITORY_ANALYZE_JOB_TYPE,
  repositoryAnalyzeIdempotencyKey,
} from "../../packages/shared-types/src/jobs.ts";
import {
  REPOSITORY_INDEXED_EVENT_TYPE,
  repositoryIndexedIdempotencyKey,
} from "../../packages/shared-types/src/events.ts";
import {
  sha256Hex,
  type SnapshotObjectBackupEntry,
} from "./object-storage-dr.ts";

export interface DrFixtureManifest {
  readonly orgAId: string;
  readonly orgBId: string;
  readonly userAId: string;
  readonly userBId: string;
  readonly repoAId: string;
  readonly repoBId: string;
  readonly snapA1Id: string;
  readonly snapA2Id: string;
  readonly snapB1Id: string;
  readonly completedJobA1Id: string;
  readonly failedJobB1Id: string;
  readonly indexedEventA1Id: string;
  readonly indexedEventA2Id: string;
  readonly indexedEventB1Id: string;
  readonly graphUpdatedEventA1Id: string;
  readonly analysisRunA1Id: string;
  readonly replayableJobA2IdempotencyKey: string;
  readonly snapshotObjects: readonly SnapshotObjectBackupEntry[];
  readonly expectedBaselineCounts: {
    readonly organizations: number;
    readonly users: number;
    readonly repositories: number;
    readonly repositorySnapshots: number;
    readonly events: number;
    readonly jobs: number;
    readonly analysisRuns: number;
  };
}

function buildDeterministicTarGz(files: Record<string, string>): Uint8Array {
  const blocks: Buffer[] = [];

  for (const [filePath, content] of Object.entries(files).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const data = Buffer.from(content, "utf8");
    const header = Buffer.alloc(512, 0);

    header.write(filePath, 0, Math.min(filePath.length, 100), "utf8");
    header.write("0000644\0", 100, 8, "ascii");
    header.write("0000000\0", 108, 8, "ascii");
    header.write("0000000\0", 116, 8, "ascii");
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii");
    header.fill(0x20, 148, 156);
    header.write("0", 156, 1, "ascii");
    header.write("ustar", 257, 5, "ascii");
    header.write("00", 263, 2, "ascii");

    let checksum = 0;
    for (let i = 0; i < 512; i += 1) {
      checksum += header[i] ?? 0;
    }
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");

    blocks.push(header);
    if (data.length > 0) {
      blocks.push(data);
      const remainder = data.length % 512;
      if (remainder !== 0) {
        blocks.push(Buffer.alloc(512 - remainder, 0));
      }
    }
  }

  blocks.push(Buffer.alloc(1024, 0));
  return new Uint8Array(gzipSync(Buffer.concat(blocks)));
}

export async function createDrFixture(
  pool: pg.Pool,
  storage: ObjectStorageClient,
): Promise<DrFixtureManifest> {
  const orgA = await createOrganization(pool, {
    name: "DR Drill Org Alpha",
    planTier: "pro",
    githubOrgId: 910001,
  });
  const orgB = await createOrganization(pool, {
    name: "DR Drill Org Beta",
    planTier: "enterprise",
    githubOrgId: 910002,
  });

  const userA = await createUser(pool, {
    organizationId: orgA.id,
    email: "dr-alpha@example.test",
    role: "owner",
    githubUserId: 920001,
  });
  const userB = await createUser(pool, {
    organizationId: orgB.id,
    email: "dr-beta@example.test",
    role: "owner",
    githubUserId: 920002,
  });

  const repoA = await createRepository(pool, {
    organizationId: orgA.id,
    githubRepoId: 930001,
    name: "alpha/service",
    defaultBranch: "main",
    connectionStatus: "active",
  });
  const repoB = await createRepository(pool, {
    organizationId: orgB.id,
    githubRepoId: 930002,
    name: "beta/gateway",
    defaultBranch: "main",
    connectionStatus: "active",
  });

  const commitA1 = "1111111111111111111111111111111111111111";
  const commitA2 = "2222222222222222222222222222222222222222";
  const commitB1 = "3333333333333333333333333333333333333333";

  const snapA1Id = "10000000-0000-4000-8000-000000000001";
  const snapA2Id = "10000000-0000-4000-8000-000000000002";
  const snapB1Id = "10000000-0000-4000-8000-000000000003";

  const archiveA1 = buildDeterministicTarGz({
    "src/index.ts": "export function alphaV1(): string { return 'v1'; }\n",
  });
  const archiveA2 = buildDeterministicTarGz({
    "src/index.ts": "export function alphaV2(): string { return 'v2'; }\n",
  });
  const archiveB1 = buildDeterministicTarGz({
    "src/gateway.ts": "export function betaGateway(): boolean { return true; }\n",
  });

  const keyA1 = snapshotObjectKey(orgA.id, repoA.id, snapA1Id, "snapshot.tar.gz");
  const keyA2 = snapshotObjectKey(orgA.id, repoA.id, snapA2Id, "snapshot.tar.gz");
  const keyB1 = snapshotObjectKey(orgB.id, repoB.id, snapB1Id, "snapshot.tar.gz");

  await storage.put(keyA1, archiveA1, { contentType: "application/gzip" });
  await storage.put(keyA2, archiveA2, { contentType: "application/gzip" });
  await storage.put(keyB1, archiveB1, { contentType: "application/gzip" });

  const shaA1 = sha256Hex(archiveA1);
  const shaA2 = sha256Hex(archiveA2);
  const shaB1 = sha256Hex(archiveB1);

  const uriA1 = `fs://${keyA1}`;
  const uriA2 = `fs://${keyA2}`;
  const uriB1 = `fs://${keyB1}`;

  await createRepositorySnapshot(pool, {
    id: snapA1Id,
    organizationId: orgA.id,
    repositoryId: repoA.id,
    commitSha: commitA1,
    ref: "refs/heads/main",
    storageUri: uriA1,
    sha256: shaA1,
    fileCount: 1,
    sizeBytes: String(archiveA1.byteLength),
  });

  await createRepositorySnapshot(pool, {
    id: snapA2Id,
    organizationId: orgA.id,
    repositoryId: repoA.id,
    commitSha: commitA2,
    ref: "refs/heads/main",
    storageUri: uriA2,
    sha256: shaA2,
    fileCount: 1,
    sizeBytes: String(archiveA2.byteLength),
  });

  await createRepositorySnapshot(pool, {
    id: snapB1Id,
    organizationId: orgB.id,
    repositoryId: repoB.id,
    commitSha: commitB1,
    ref: "refs/heads/main",
    storageUri: uriB1,
    sha256: shaB1,
    fileCount: 1,
    sizeBytes: String(archiveB1.byteLength),
  });

  // 1. Completed snapshot A1: completed job + completed AnalysisRun + graph + graph.updated event
  const completedJobA1 = await enqueueJob(
    {
      organizationId: orgA.id,
      type: REPOSITORY_ANALYZE_JOB_TYPE,
      idempotencyKey: repositoryAnalyzeIdempotencyKey(repoA.id, snapA1Id),
      payload: {
        repositoryId: repoA.id,
        snapshotId: snapA1Id,
        commitSha: commitA1,
      },
    },
    pool,
  );
  await pool.query(
    `UPDATE jobs
     SET status = 'completed',
         attempt_count = 1,
         started_at = now() - interval '2 minutes',
         completed_at = now() - interval '1 minute'
     WHERE id = $1::uuid`,
    [completedJobA1.id],
  );

  const runA1 = await createAnalysisRun(pool, {
    organizationId: orgA.id,
    snapshotId: snapA1Id,
    status: "running",
    parserVersions: { drFixture: "1.0.0" },
  });

  const nodeA1Id = randomUUID();
  const graphA1 = await persistGraphBuild(pool, {
    organizationId: orgA.id,
    analysisRunId: runA1.id,
    nodes: [
      {
        id: nodeA1Id,
        organizationId: orgA.id,
        analysisRunId: runA1.id,
        canonicalId: "module:src/index.ts",
        nodeType: "module",
        name: "src/index.ts",
        path: "src/index.ts",
        confidence: 1,
      },
    ],
    edges: [],
    evidence: [
      {
        organizationId: orgA.id,
        analysisRunId: runA1.id,
        subjectType: "graph_node",
        subjectId: nodeA1Id,
        filePath: "src/index.ts",
        lineStart: 1,
        lineEnd: 1,
        relationshipDescription: "Module entry point in DR fixture",
        confidence: 1,
      },
    ],
    emitEvent: true,
  });

  await updateAnalysisRunStatus(pool, {
    organizationId: orgA.id,
    analysisRunId: runA1.id,
    status: "completed",
    completedAt: new Date(),
  });

  const indexedEventA1 = await createEvent(pool, {
    organizationId: orgA.id,
    type: REPOSITORY_INDEXED_EVENT_TYPE,
    idempotencyKey: repositoryIndexedIdempotencyKey(repoA.id, commitA1),
    payload: {
      repositoryId: repoA.id,
      repository_id: repoA.id,
      snapshotId: snapA1Id,
      snapshot_id: snapA1Id,
      commitSha: commitA1,
      commit_sha: commitA1,
      ref: "refs/heads/main",
    },
  });

  // 2. Recoverable snapshot A2: repository.indexed event exists, NO repository.analyze job yet
  const indexedEventA2 = await createEvent(pool, {
    organizationId: orgA.id,
    type: REPOSITORY_INDEXED_EVENT_TYPE,
    idempotencyKey: repositoryIndexedIdempotencyKey(repoA.id, commitA2),
    payload: {
      repositoryId: repoA.id,
      repository_id: repoA.id,
      snapshotId: snapA2Id,
      snapshot_id: snapA2Id,
      commitSha: commitA2,
      commit_sha: commitA2,
      ref: "refs/heads/main",
    },
  });

  // 3. Failed snapshot B1: failed job + repository.indexed event (must NOT be reset/overwritten)
  const failedJobB1 = await enqueueJob(
    {
      organizationId: orgB.id,
      type: REPOSITORY_ANALYZE_JOB_TYPE,
      idempotencyKey: repositoryAnalyzeIdempotencyKey(repoB.id, snapB1Id),
      payload: {
        repositoryId: repoB.id,
        snapshotId: snapB1Id,
        commitSha: commitB1,
      },
    },
    pool,
  );
  await pool.query(
    `UPDATE jobs
     SET status = 'failed',
         attempt_count = 1,
         last_error = 'simulated historical failure',
         started_at = now() - interval '2 minutes',
         failed_at = now() - interval '1 minute'
     WHERE id = $1::uuid`,
    [failedJobB1.id],
  );

  const indexedEventB1 = await createEvent(pool, {
    organizationId: orgB.id,
    type: REPOSITORY_INDEXED_EVENT_TYPE,
    idempotencyKey: repositoryIndexedIdempotencyKey(repoB.id, commitB1),
    payload: {
      repositoryId: repoB.id,
      repository_id: repoB.id,
      snapshotId: snapB1Id,
      snapshot_id: snapB1Id,
      commitSha: commitB1,
      commit_sha: commitB1,
      ref: "refs/heads/main",
    },
  });

  const graphUpdatedEventA1Id = graphA1.event?.id;
  if (graphUpdatedEventA1Id === undefined) {
    throw new Error("Expected graph.updated event to be created for fixture runA1");
  }

  return {
    orgAId: orgA.id,
    orgBId: orgB.id,
    userAId: userA.id,
    userBId: userB.id,
    repoAId: repoA.id,
    repoBId: repoB.id,
    snapA1Id,
    snapA2Id,
    snapB1Id,
    completedJobA1Id: completedJobA1.id,
    failedJobB1Id: failedJobB1.id,
    indexedEventA1Id: indexedEventA1.id,
    indexedEventA2Id: indexedEventA2.id,
    indexedEventB1Id: indexedEventB1.id,
    graphUpdatedEventA1Id,
    analysisRunA1Id: runA1.id,
    replayableJobA2IdempotencyKey: repositoryAnalyzeIdempotencyKey(
      repoA.id,
      snapA2Id,
    ),
    snapshotObjects: [
      {
        organizationId: orgA.id,
        repositoryId: repoA.id,
        snapshotId: snapA1Id,
        storageKey: keyA1,
        storageUri: uriA1,
        sha256: shaA1,
        sizeBytes: archiveA1.byteLength,
      },
      {
        organizationId: orgA.id,
        repositoryId: repoA.id,
        snapshotId: snapA2Id,
        storageKey: keyA2,
        storageUri: uriA2,
        sha256: shaA2,
        sizeBytes: archiveA2.byteLength,
      },
      {
        organizationId: orgB.id,
        repositoryId: repoB.id,
        snapshotId: snapB1Id,
        storageKey: keyB1,
        storageUri: uriB1,
        sha256: shaB1,
        sizeBytes: archiveB1.byteLength,
      },
    ],
    expectedBaselineCounts: {
      organizations: 2,
      users: 2,
      repositories: 2,
      repositorySnapshots: 3,
      events: 4,
      jobs: 2,
      analysisRuns: 1,
    },
  };
}
