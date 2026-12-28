import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, it } from "vitest";

import {
  claimNextJob,
  closePool,
  completeJob,
  configurePool,
  createEvent,
  createOrganization,
  createPool,
  createRepository,
  createRepositorySnapshotAndEnqueueAnalysis,
  enqueueJob,
  failJob,
  getAnalysisRunById,
  getGithubInstallationByOrganizationId,
  getLatestCompletedAnalysisRunForRepository,
  getRepositoryById,
  listAnalysisRuns,
  listEvents,
  listEvidenceForAnalysisRun,
  listGraphEdges,
  listGraphNodes,
  loadRootEnvFile,
  retryFailedJob,
  updateRepository,
} from "@fluxora/db";
import {
  FilesystemObjectStorage,
  snapshotObjectKey,
} from "@fluxora/infrastructure";
import {
  GRAPH_UPDATED_EVENT_TYPE,
  REPOSITORY_ANALYZE_JOB_TYPE,
  REPOSITORY_INGEST_JOB_TYPE,
  repositoryAnalyzeIdempotencyKey,
  repositoryIngestIdempotencyKey,
} from "@fluxora/shared-types";

import {
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "@fluxora/db/testing";
import { buildGraphProjection } from "../builder/graph-builder.ts";
import { createDefaultJobHandlers } from "../handlers.ts";
import {
  analysisCacheObjectKey,
  DEFAULT_INCREMENTAL_PARSER_VERSIONS,
} from "../incremental/index.ts";
import { createRepositoryIngestHandler } from "../ingest/handler.ts";
import { DEFAULT_INGEST_LIMITS } from "../ingest/limits.ts";
import { SNAPSHOT_OBJECT_NAME } from "../ingest/persist-snapshot.ts";
import { gzipTar } from "../ingest/tar-fixture.ts";
import { runPhase3Pipeline } from "../pipeline/phase3.ts";
import { JobWorker, type WorkerJobStore } from "../worker.ts";
import { createRepositoryAnalyzeHandler } from "./handler.ts";

loadRootEnvFile();

const rawIngestWorkerUrl = process.env.WORKER_INGEST_DATABASE_URL?.trim();
const rawAnalysisWorkerUrl = process.env.WORKER_ANALYSIS_DATABASE_URL?.trim();
const hasWorkerPoolUrls =
  typeof rawIngestWorkerUrl === "string" &&
  rawIngestWorkerUrl.length > 0 &&
  typeof rawAnalysisWorkerUrl === "string" &&
  rawAnalysisWorkerUrl.length > 0;

const hasDbEnv =
  typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
  process.env.MIGRATOR_DATABASE_URL.trim().length > 0 &&
  typeof process.env.DATABASE_URL === "string" &&
  process.env.DATABASE_URL.trim().length > 0 &&
  hasWorkerPoolUrls;

const describeIfDb = hasDbEnv ? describe : describe.skip;

function buildGitHubTarball(
  repoDirName: string,
  files: ReadonlyMap<string, string>,
): Buffer {
  const entries = Array.from(files.entries()).map(([relativePath, body]) => ({
    name: `${repoDirName}/${relativePath}`,
    body: Buffer.from(body, "utf8"),
  }));
  return gzipTar(entries);
}

describeIfDb("Step 73: Production repository.ingest -> repository.analyze E2E integration", () => {
  let dbSetup: IsolatedTestDatabaseResult;
  let pool: ReturnType<typeof createPool>;
  let migratorPool: ReturnType<typeof createPool>;
  let ingestPool: ReturnType<typeof createPool>;
  let analysisPool: ReturnType<typeof createPool>;
  let storageDir = "";
  let storage: FilesystemObjectStorage;
  let orgAId = "";
  let orgBId = "";
  let repoId = "";
  let githubRepoId = "";

  // Mutable commit -> tarball map served by the simulated GitHub client
  const tarballsBySha = new Map<string, Buffer>();
  const shaByRef = new Map<string, string>();

  const v1Files = new Map<string, string>([
    [
      "package.json",
      JSON.stringify({ name: "e2e-inc-app", dependencies: {} }),
    ],
    [
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: { target: "ES2022", module: "NodeNext" },
      }),
    ],
    [
      "src/a.ts",
      `export function alpha(): number { return 1; }\n`,
    ],
    [
      "src/b.ts",
      `import { alpha } from "./a";\nexport function beta(): number { return alpha() + 1; }\n`,
    ],
    [
      "src/c.ts",
      `export function gamma(): string { return "unchanged"; }\n`,
    ],
  ]);

  function makeWorker(options?: {
    workerId?: string;
    parserVersions?: Readonly<Record<string, string>>;
    storageOverride?: FilesystemObjectStorage;
    allowRetryableFailureOnce?: { fail: boolean };
    onBeforeFinalizeTx?: (context: {
      readonly snapshotId: string;
      readonly analysisRunId?: string;
    }) => Promise<void>;
    onAfterPersistBeforeCommit?: (context: {
      readonly snapshotId: string;
    }) => Promise<void>;
  }): JobWorker {
    const activeStorage = options?.storageOverride ?? storage;
    const storageProxy = options?.allowRetryableFailureOnce
      ? {
          put: activeStorage.put.bind(activeStorage),
          exists: async (key: string) => {
            if (options.allowRetryableFailureOnce!.fail) {
              options.allowRetryableFailureOnce!.fail = false;
              throw new Error("transient storage read failure");
            }
            return activeStorage.exists(key);
          },
          get: activeStorage.get.bind(activeStorage),
          delete: activeStorage.delete.bind(activeStorage),
          close: activeStorage.close.bind(activeStorage),
        }
      : activeStorage;

    const ingestHandler = createRepositoryIngestHandler({
      lookup: {
        getRepositoryById: (orgId, rId) => getRepositoryById(pool, orgId, rId),
        getGithubInstallationId: async (orgId) => {
          const inst = await getGithubInstallationByOrganizationId(pool, orgId);
          return inst?.githubInstallationId ?? "999001";
        },
        updateConnectionStatus: async (orgId, rId, status) => {
          await updateRepository(pool, orgId, rId, { connectionStatus: status });
        },
      },
      github: {
        mintInstallationToken: async () => "ghs_test_token",
        getRepository: async () => ({
          githubRepoId,
          fullName: `org-a/e2e-repo`,
          defaultBranch: "main",
          private: true,
        }),
        resolveCommit: async (_token, _fullName, ref) => ({
          sha: shaByRef.get(ref) ?? "0".repeat(40),
          author: "test",
          message: "test commit",
          committedAt: new Date("2026-01-01T00:00:00.000Z"),
          parentShas: [],
        }),
        downloadTarball: async (_token, _fullName, commitSha) => {
          const buf = tarballsBySha.get(commitSha);
          if (!buf) {
            throw new Error(`Missing test tarball for ${commitSha}`);
          }
          return Readable.from(buf);
        },
      },
      limits: DEFAULT_INGEST_LIMITS,
      storage: activeStorage,
      objectStorageUri: (key) => `filesystem://${key}`,
      snapshots: {
        create: (input) => createRepositorySnapshotAndEnqueueAnalysis(pool, input),
        createAndEnqueueAnalysis: (input) =>
          createRepositorySnapshotAndEnqueueAnalysis(pool, input),
      },
      events: {
        publish: (input) => createEvent(pool, input),
      },
    });

    const analyzeHandler = createRepositoryAnalyzeHandler({
      pool,
      storage: storageProxy,
      limits: DEFAULT_INGEST_LIMITS,
      ...(options?.parserVersions !== undefined
        ? { parserVersions: options.parserVersions }
        : {}),
      ...(options?.onBeforeFinalizeTx !== undefined
        ? { onBeforeFinalizeTx: options.onBeforeFinalizeTx }
        : {}),
      ...(options?.onAfterPersistBeforeCommit !== undefined
        ? { onAfterPersistBeforeCommit: options.onAfterPersistBeforeCommit }
        : {}),
    });

    const createRoleScopedJobStore = (roleName: string): WorkerJobStore => {
      const targetPool =
        roleName === "fluxora_worker_ingest" ? ingestPool : analysisPool;
      const withScopedRole = async <T>(
        fn: (client: Parameters<typeof claimNextJob>[2]) => Promise<T>,
      ): Promise<T> => {
        const client = await targetPool.connect();
        try {
          return await fn(client);
        } finally {
          client.release();
        }
      };

      return {
        claimNextJob: (workerId, leaseSeconds, _clientOrPool, allowedTypes) =>
          withScopedRole((client) =>
            claimNextJob(workerId, leaseSeconds, client, allowedTypes),
          ),
        completeJob: (jobId, workerId) =>
          withScopedRole((client) => completeJob(jobId, workerId, client)),
        failJob: (jobId, workerId, errorMessage) =>
          withScopedRole((client) =>
            failJob(jobId, workerId, errorMessage, client),
          ),
        retryFailedJob: (jobId, workerId, delaySeconds, errorMessage) =>
          withScopedRole((client) =>
            retryFailedJob(jobId, workerId, delaySeconds, errorMessage, client),
          ),
      };
    };

    const workerId = options?.workerId ?? "e2e-worker-1";
    const ingestWorker = new JobWorker({
      workerId,
      workerPool: "ingest",
      jobStore: createRoleScopedJobStore("fluxora_worker_ingest"),
      handlers: createDefaultJobHandlers({
        pool: "ingest",
        ingestHandler,
      }),
      retryDelaySeconds: 0,
      useThreadedLeaseRenewal: false,
    });

    const analysisWorker = new JobWorker({
      workerId,
      workerPool: "analysis",
      jobStore: createRoleScopedJobStore("fluxora_worker_analysis"),
      handlers: createDefaultJobHandlers({
        pool: "analysis",
        analyzeHandler,
      }),
      retryDelaySeconds: 0,
      useThreadedLeaseRenewal: false,
    });

    return {
      runOnce: async () =>
        (await ingestWorker.runOnce()) || (await analysisWorker.runOnce()),
    } as unknown as JobWorker;
  }

  async function ingestAndAnalyzeCommit(
    commitSha: string,
    files: ReadonlyMap<string, string>,
    worker = makeWorker(),
  ): Promise<{
    snapshotId: string;
    analysisRunId: string;
    coverageSummary: Record<string, unknown>;
  }> {
    shaByRef.set("refs/heads/main", commitSha);
    tarballsBySha.set(
      commitSha,
      buildGitHubTarball(`org-a-repo-${commitSha.slice(0, 7)}`, files),
    );

    await enqueueJob(
      {
        organizationId: orgAId,
        type: REPOSITORY_INGEST_JOB_TYPE,
        idempotencyKey: repositoryIngestIdempotencyKey(repoId, commitSha),
        payload: {
          repositoryId: repoId,
          ref: "refs/heads/main",
          commitSha,
        },
      },
      pool,
    );

    // 1. Worker processes repository.ingest -> persists snapshot & enqueues repository.analyze
    const processedIngest = await worker.runOnce();
    assert.equal(processedIngest, true);

    // 2. Worker processes repository.analyze -> runs incremental/full analysis & persists graph
    const processedAnalyze = await worker.runOnce();
    assert.equal(processedAnalyze, true);

    const latestRun = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.ok(latestRun !== null, "expected a completed AnalysisRun");
    return {
      snapshotId: latestRun.snapshotId,
      analysisRunId: latestRun.id,
      coverageSummary: latestRun.coverageSummary,
    };
  }

  beforeAll(async () => {
    dbSetup = await setupIsolatedTestDatabase({
      requiredWorkerPools: ["ingest", "analysis"],
      requireAppUrl: true,
    });
    assert.equal(
      dbSetup.identityVerification.workers.ingest?.sessionUser,
      "fluxora_worker_ingest",
    );
    assert.equal(
      dbSetup.identityVerification.workers.analysis?.sessionUser,
      "fluxora_worker_analysis",
    );
    assert.equal(dbSetup.identityVerification.app?.sessionUser, "fluxora_app");
    assert.equal(
      dbSetup.identityVerification.workers.ingest?.currentDatabase,
      dbSetup.dbName,
    );
    assert.equal(
      dbSetup.identityVerification.workers.analysis?.currentDatabase,
      dbSetup.dbName,
    );

    migratorPool = dbSetup.migratorPool;
    await migratorPool.query(`GRANT USAGE ON SCHEMA public TO fluxora_app`);
    await migratorPool.query(`GRANT SELECT ON TABLE organizations TO fluxora_app`);
    await migratorPool.query(`
      GRANT SELECT, INSERT, UPDATE, DELETE
      ON TABLE repositories, repository_snapshots, commits, analysis_runs, graph_nodes, graph_edges, evidence, events
      TO fluxora_app
    `);
    await migratorPool.query(
      `GRANT SELECT, INSERT, UPDATE ON TABLE public.jobs TO fluxora_app`,
    );
    await migratorPool.query(
      `GRANT SELECT ON TABLE public.github_installations TO fluxora_app`,
    );

    ingestPool = createPool(dbSetup.workerPoolUrls.ingest!);
    dbSetup.trackPool(ingestPool);
    analysisPool = createPool(dbSetup.workerPoolUrls.analysis!);
    dbSetup.trackPool(analysisPool);

    await closePool();
    configurePool(dbSetup.appUrl!);
    pool = createPool(dbSetup.appUrl!);
    dbSetup.trackPool(pool);

    storageDir = mkdtempSync(path.join(os.tmpdir(), "fluxora-e2e-inc-"));
    storage = new FilesystemObjectStorage({ rootDirectory: storageDir });

    const suffix = Date.now().toString(36);
    const orgA = await createOrganization(migratorPool, {
      name: `E2E Org A ${suffix}`,
      githubOrgId: Math.floor(Math.random() * 1_000_000) + 100_000,
    });
    const orgB = await createOrganization(migratorPool, {
      name: `E2E Org B ${suffix}`,
      githubOrgId: Math.floor(Math.random() * 1_000_000) + 200_000,
    });
    orgAId = orgA.id;
    orgBId = orgB.id;

    githubRepoId = String(Math.floor(Math.random() * 1_000_000) + 300_000);
    const repo = await createRepository(pool, {
      organizationId: orgAId,
      githubRepoId,
      name: `org-a/e2e-repo-${suffix}`,
      defaultBranch: "main",
      connectionStatus: "pending",
    });
    repoId = repo.id;
  }, 120_000);

  afterAll(async () => {
    try {
      if (storage) {
        await storage.close();
      }
      if (storageDir) {
        rmSync(storageDir, { recursive: true, force: true });
      }
    } finally {
      if (dbSetup) {
        await dbSetup.teardown();
      }
    }
  });

  it("1-5 & 12: executes full -> unchanged -> modified -> add/delete -> rename through JobWorker with full-analysis semantic parity", async () => {
    // 1. First snapshot -> full analysis
    const sha1 = "1".repeat(40);
    const run1 = await ingestAndAnalyzeCommit(sha1, v1Files);
    const stats1 = run1.coverageSummary["incremental"] as Record<string, unknown>;
    assert.equal(stats1["mode"], "full");
    assert.equal(stats1["fallbackReason"], "no_previous_run");
    assert.equal(stats1["filesParsed"], 5);

    const run1Nodes = await listGraphNodes(pool, orgAId, run1.analysisRunId);
    const run1Edges = await listGraphEdges(pool, orgAId, run1.analysisRunId);
    const run1Evidence = await listEvidenceForAnalysisRun(
      pool,
      orgAId,
      run1.analysisRunId,
    );
    assert.ok(run1Nodes.length > 0);
    assert.ok(run1Edges.length > 0);
    assert.ok(run1Evidence.length > 0);

    const graphEvents1 = await listEvents(pool, orgAId, {
      type: GRAPH_UPDATED_EVENT_TYPE,
    });
    assert.ok(
      graphEvents1.some(
        (ev) => ev.payload["analysisRunId"] === run1.analysisRunId,
      ),
      "expected graph.updated event after run1",
    );

    // 2. Second unchanged snapshot -> incremental reuse (0 files parsed)
    const sha2 = "2".repeat(40);
    const run2 = await ingestAndAnalyzeCommit(sha2, v1Files);
    const stats2 = run2.coverageSummary["incremental"] as Record<string, unknown>;
    assert.equal(stats2["mode"], "incremental");
    assert.equal(stats2["fallbackReason"], null);
    assert.equal(stats2["filesParsed"], 0);
    assert.equal(stats2["cachedFilesReused"], 5);
    assert.notEqual(run2.analysisRunId, run1.analysisRunId);

    // 3. Modified file (src/a.ts) -> src/a.ts + direct dependent src/b.ts reprocessed
    const sha3 = "3".repeat(40);
    const v3Files = new Map(v1Files);
    v3Files.set(
      "src/a.ts",
      `export function alpha(): number { return 42; }\nexport function delta(): number { return 7; }\n`,
    );
    const run3 = await ingestAndAnalyzeCommit(sha3, v3Files);
    const stats3 = run3.coverageSummary["incremental"] as Record<string, unknown>;
    assert.equal(stats3["mode"], "incremental");
    assert.equal(stats3["modifiedFiles"], 1);
    assert.equal(stats3["dependentFilesReused"] ?? stats3["dependentFilesReprocessed"], 1);
    assert.equal(stats3["filesParsed"], 2);
    assert.equal(stats3["cachedFilesReused"], 3);

    // 4 & 12. Added + deleted files -> matches fresh full-analysis baseline
    const sha4 = "4".repeat(40);
    const v4Files = new Map(v3Files);
    v4Files.delete("src/c.ts");
    v4Files.set(
      "src/d.ts",
      `import { beta } from "./b";\nexport function useBeta(): number { return beta() * 2; }\n`,
    );
    const run4 = await ingestAndAnalyzeCommit(sha4, v4Files);
    const stats4 = run4.coverageSummary["incremental"] as Record<string, unknown>;
    assert.equal(stats4["mode"], "incremental");
    assert.equal(stats4["addedFiles"], 1);
    assert.equal(stats4["deletedFiles"], 1);

    // Semantic parity check against fresh runPhase3Pipeline + buildGraphProjection
    const fullPhase3 = await runPhase3Pipeline({
      files: v4Files,
      rootDir: "/repo",
    });
    const fullProjection = buildGraphProjection({
      organizationId: orgAId,
      analysisRunId: run4.analysisRunId,
      normalizedResult: fullPhase3.normalized,
    });
    const run4Nodes = await listGraphNodes(pool, orgAId, run4.analysisRunId);
    const run4Edges = await listGraphEdges(pool, orgAId, run4.analysisRunId);
    const run4Evidence = await listEvidenceForAnalysisRun(
      pool,
      orgAId,
      run4.analysisRunId,
    );
    assert.deepEqual(
      run4Nodes.map((n) => n.canonicalId).sort(),
      fullProjection.nodes.map((n) => n.canonicalId).sort(),
    );
    assert.deepEqual(
      run4Edges.map((e) => e.canonicalId).sort(),
      fullProjection.edges.map((e) => e.canonicalId).sort(),
    );
    assert.equal(run4Evidence.length, fullProjection.evidence.length);
    assert.equal(
      run4Nodes.some((n) => n.path === "src/c.ts"),
      false,
      "deleted file src/c.ts must not remain in graph",
    );

    // 5. Rename (src/d.ts -> src/d-renamed.ts) -> delete + add, no stale src/d.ts
    const sha5 = "5".repeat(40);
    const v5Files = new Map(v4Files);
    const dContent = v5Files.get("src/d.ts")!;
    v5Files.delete("src/d.ts");
    v5Files.set("src/d-renamed.ts", dContent);
    const run5 = await ingestAndAnalyzeCommit(sha5, v5Files);
    const stats5 = run5.coverageSummary["incremental"] as Record<string, unknown>;
    assert.equal(stats5["mode"], "incremental");
    assert.equal(stats5["addedFiles"], 1);
    assert.equal(stats5["deletedFiles"], 1);
    const run5Nodes = await listGraphNodes(pool, orgAId, run5.analysisRunId);
    assert.equal(
      run5Nodes.some((n) => n.path === "src/d.ts"),
      false,
    );
    assert.equal(
      run5Nodes.some((n) => n.path === "src/d-renamed.ts"),
      true,
    );
  }, 60_000);

  it("6 & 7: falls back safely to full analysis on incompatible parser version, missing cache, and corrupt cache", async () => {
    const latestBefore = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.ok(latestBefore !== null);

    // 6. Incompatible parser version
    const sha6 = "6".repeat(40);
    const v6Files = new Map(v1Files);
    const run6 = await ingestAndAnalyzeCommit(
      sha6,
      v6Files,
      makeWorker({
        parserVersions: {
          ...DEFAULT_INCREMENTAL_PARSER_VERSIONS,
          phase3: "9.9.9",
        },
      }),
    );
    const stats6 = run6.coverageSummary["incremental"] as Record<string, unknown>;
    assert.equal(stats6["mode"], "full");
    assert.equal(stats6["fallbackReason"], "cache_incompatible");

    // 7a. Corrupt cache artifact on disk (matching parserVersions so cache is read and rejected as corrupt)
    const corruptKey = analysisCacheObjectKey(
      orgAId,
      repoId,
      run6.snapshotId,
      run6.analysisRunId,
    );
    await storage.put(corruptKey, Buffer.from("{not-valid-json", "utf8"), {
      contentType: "application/json",
    });

    const sha7 = "7".repeat(40);
    const run7 = await ingestAndAnalyzeCommit(
      sha7,
      v1Files,
      makeWorker({
        parserVersions: {
          ...DEFAULT_INCREMENTAL_PARSER_VERSIONS,
          phase3: "9.9.9",
        },
      }),
    );
    const stats7 = run7.coverageSummary["incremental"] as Record<string, unknown>;
    assert.equal(stats7["mode"], "full");
    assert.equal(stats7["fallbackReason"], "cache_corrupt");

    // 7b. Missing cache artifact (matching parserVersions so cache lookup fails with cache_missing)
    const missingKey = analysisCacheObjectKey(
      orgAId,
      repoId,
      run7.snapshotId,
      run7.analysisRunId,
    );
    await storage.delete(missingKey);

    const sha8 = "8".repeat(40);
    const run8 = await ingestAndAnalyzeCommit(
      sha8,
      v1Files,
      makeWorker({
        parserVersions: {
          ...DEFAULT_INCREMENTAL_PARSER_VERSIONS,
          phase3: "9.9.9",
        },
      }),
    );
    const stats8 = run8.coverageSummary["incremental"] as Record<string, unknown>;
    assert.equal(stats8["mode"], "full");
    assert.equal(stats8["fallbackReason"], "cache_missing");
  }, 60_000);

  it("8: duplicate job delivery does not create duplicate effective AnalysisRun or graph", async () => {
    const latest = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.ok(latest !== null);

    const runsBefore = await listAnalysisRuns(pool, orgAId, latest.snapshotId);

    // Re-enqueue with same idempotencyKey -> deduplicated at queue level
    const sameJob = await enqueueJob(
      {
        organizationId: orgAId,
        type: REPOSITORY_ANALYZE_JOB_TYPE,
        idempotencyKey: repositoryAnalyzeIdempotencyKey(
          repoId,
          latest.snapshotId,
        ),
        payload: { repositoryId: repoId, snapshotId: latest.snapshotId },
      },
      pool,
    );
    assert.equal(sameJob.status, "completed");

    // Enqueue with a distinct idempotencyKey to simulate duplicate delivery -> handler skips idempotently
    await enqueueJob(
      {
        organizationId: orgAId,
        type: REPOSITORY_ANALYZE_JOB_TYPE,
        idempotencyKey: `duplicate-delivery:${latest.snapshotId}:${Date.now()}`,
        payload: { repositoryId: repoId, snapshotId: latest.snapshotId },
      },
      pool,
    );

    const worker = makeWorker();
    const processed = await worker.runOnce();
    assert.equal(processed, true);

    const runsAfter = await listAnalysisRuns(pool, orgAId, latest.snapshotId);
    assert.equal(runsAfter.length, runsBefore.length);
  }, 60_000);

  it("9: worker retry after transient failure recovers without corrupting prior successful analysis", async () => {
    const priorLatest = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.ok(priorLatest !== null);

    const sha9 = "9".repeat(40);
    shaByRef.set("refs/heads/main", sha9);
    tarballsBySha.set(
      sha9,
      buildGitHubTarball("org-a-repo-retry", v1Files),
    );

    await enqueueJob(
      {
        organizationId: orgAId,
        type: REPOSITORY_INGEST_JOB_TYPE,
        idempotencyKey: repositoryIngestIdempotencyKey(repoId, sha9),
        payload: { repositoryId: repoId, ref: "refs/heads/main", commitSha: sha9 },
      },
      pool,
    );

    const retryFlag = { fail: true };
    const worker = makeWorker({ allowRetryableFailureOnce: retryFlag });

    // Ingest succeeds
    assert.equal(await worker.runOnce(), true);
    // First analyze attempt fails transiently -> JobWorker schedules retry
    assert.equal(await worker.runOnce(), true);

    // Prior successful AnalysisRun is still the latest completed run and completely untouched
    const latestAfterFailure = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.equal(latestAfterFailure?.id, priorLatest.id);

    // Second analyze attempt succeeds
    assert.equal(await worker.runOnce(), true);

    const latestAfterRetry = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.ok(latestAfterRetry !== null);
    assert.notEqual(latestAfterRetry.id, priorLatest.id);
    const dbRun = await getAnalysisRunById(pool, orgAId, latestAfterRetry.id);
    assert.equal(dbRun?.status, "completed");
  }, 60_000);

  it("10: enforces cross-tenant isolation on repository, snapshot, and cache", async () => {
    const latestA = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.ok(latestA !== null);

    // Org B cannot see Org A's completed runs
    const crossRun = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgBId,
      repoId,
    );
    assert.equal(crossRun, null);

    // Enqueue a repository.analyze job under Org B pointing to Org A's repo & snapshot
    const crossJob = await enqueueJob(
      {
        organizationId: orgBId,
        type: REPOSITORY_ANALYZE_JOB_TYPE,
        idempotencyKey: `cross-tenant:${latestA.snapshotId}:${Date.now()}`,
        payload: {
          repositoryId: repoId,
          snapshotId: latestA.snapshotId,
        },
      },
      pool,
    );

    const worker = makeWorker();
    assert.equal(await worker.runOnce(), true);

    // Job must be permanently failed (dead_letter or failed) with tenant_mismatch, not retried
    const { getJobById } = await import("@fluxora/db");
    const updatedCrossJob = await getJobById(orgBId, crossJob.id, pool);
    assert.ok(
      updatedCrossJob?.status === "failed" ||
        updatedCrossJob?.status === "dead_letter",
    );
    assert.match(updatedCrossJob?.lastError ?? "", /tenant|organization|snapshot/i);

    // Cache key is strictly tenant-prefixed
    const orgACacheKey = analysisCacheObjectKey(
      orgAId,
      repoId,
      latestA.snapshotId,
      latestA.id,
    );
    assert.ok(orgACacheKey.startsWith(`${orgAId}/`));
    const orgASnapKey = snapshotObjectKey(
      orgAId,
      repoId,
      latestA.snapshotId,
      SNAPSHOT_OBJECT_NAME,
    );
    assert.ok(orgASnapKey.startsWith(`${orgAId}/`));
  }, 60_000);

  it("11: out-of-order delayed job for an older snapshot does not overwrite a newer successful snapshot", async () => {
    // Create an older snapshot directly (with an earlier created_at via snapshot order) without running its analysis yet
    const olderSha = "a".repeat(40);
    const newerSha = "b".repeat(40);

    const olderTar = buildGitHubTarball("older", v1Files);
    const olderSnap = await createRepositorySnapshotAndEnqueueAnalysis(pool, {
      organizationId: orgAId,
      repositoryId: repoId,
      commitSha: olderSha,
      ref: "refs/heads/main",
      storageUri: "filesystem://placeholder-older",
      sha256: "a".repeat(64),
      fileCount: v1Files.size,
      sizeBytes: String(olderTar.byteLength),
    });

    // Claim and hold the older job, or simply ingest+analyze newerSha first:
    // Since olderSnap was created before newerSnap, let's ingest+analyze newerSha
    shaByRef.set("refs/heads/main", newerSha);
    tarballsBySha.set(newerSha, buildGitHubTarball("newer", v1Files));
    await enqueueJob(
      {
        organizationId: orgAId,
        type: REPOSITORY_INGEST_JOB_TYPE,
        idempotencyKey: repositoryIngestIdempotencyKey(repoId, newerSha),
        payload: {
          repositoryId: repoId,
          ref: "refs/heads/main",
          commitSha: newerSha,
        },
      },
      pool,
    );

    const worker = makeWorker();
    // Run queue until all pending jobs (older analyze, newer ingest, newer analyze) are processed.
    // To force out-of-order execution (newer completes before older), we test the older snapshot's
    // delayed job by re-running analysis for olderSnap AFTER newerSnap is completed:
    while (await worker.runOnce()) {
      // drain queue
    }

    const latestAfterNewer = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.ok(latestAfterNewer !== null);
    assert.notEqual(latestAfterNewer.snapshotId, olderSnap.id);

    // Now enqueue a delayed repository.analyze job for olderSnap
    const runsForOlderBefore = await listAnalysisRuns(
      pool,
      orgAId,
      olderSnap.id,
    );
    const completedOlderBefore = runsForOlderBefore.filter(
      (r) => r.status === "completed",
    ).length;

    await enqueueJob(
      {
        organizationId: orgAId,
        type: REPOSITORY_ANALYZE_JOB_TYPE,
        idempotencyKey: `delayed-older:${olderSnap.id}:${Date.now()}`,
        payload: {
          repositoryId: repoId,
          snapshotId: olderSnap.id,
        },
      },
      pool,
    );

    assert.equal(await worker.runOnce(), true);

    // Older snapshot's delayed job must NOT create a new completed AnalysisRun or supersede latestAfterNewer
    const runsForOlderAfter = await listAnalysisRuns(
      pool,
      orgAId,
      olderSnap.id,
    );
    const completedOlderAfter = runsForOlderAfter.filter(
      (r) => r.status === "completed",
    ).length;
    assert.equal(completedOlderAfter, completedOlderBefore);

    const latestAfterDelayed = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.equal(latestAfterDelayed?.id, latestAfterNewer.id);
    assert.equal(latestAfterDelayed?.snapshotId, latestAfterNewer.snapshotId);
  }, 60_000);

  it("13: failure during finalization rolls back graph, evidence, AnalysisRun completion, and graph.updated atomically", async () => {
    const priorLatest = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.ok(priorLatest !== null);

    const failSha = "c".repeat(40);
    shaByRef.set("refs/heads/main", failSha);
    tarballsBySha.set(
      failSha,
      buildGitHubTarball("org-a-repo-fail-finalize", v1Files),
    );

    await enqueueJob(
      {
        organizationId: orgAId,
        type: REPOSITORY_INGEST_JOB_TYPE,
        idempotencyKey: repositoryIngestIdempotencyKey(repoId, failSha),
        payload: {
          repositoryId: repoId,
          ref: "refs/heads/main",
          commitSha: failSha,
        },
      },
      pool,
    );

    const worker = makeWorker({
      onAfterPersistBeforeCommit: async () => {
        throw new Error("injected finalization failure before commit");
      },
    });

    // 1. Ingest succeeds and enqueues repository.analyze
    assert.equal(await worker.runOnce(), true);

    // 2. Drain all analyze retry attempts (all fail during finalization inside the DB transaction)
    while (await worker.runOnce()) {
      // drain retries until dead_letter
    }

    // Find the snapshot for failSha
    const { listRepositorySnapshots } = await import("@fluxora/db");
    const snaps = await listRepositorySnapshots(pool, orgAId, repoId);
    const failSnap = snaps.find((s) => s.commitSha === failSha);
    assert.ok(failSnap !== undefined, "expected snapshot for failSha");

    const runs = await listAnalysisRuns(pool, orgAId, failSnap.id);
    assert.ok(runs.length >= 1);
    for (const failedRun of runs) {
      assert.equal(failedRun.status, "failed");

      // Atomicity: zero nodes, zero edges, zero evidence, zero graph.updated events for failedRun
      const nodes = await listGraphNodes(pool, orgAId, failedRun.id);
      const edges = await listGraphEdges(pool, orgAId, failedRun.id);
      const evidence = await listEvidenceForAnalysisRun(pool, orgAId, failedRun.id);
      assert.equal(nodes.length, 0);
      assert.equal(edges.length, 0);
      assert.equal(evidence.length, 0);

      const events = await listEvents(pool, orgAId, {
        type: GRAPH_UPDATED_EVENT_TYPE,
      });
      assert.equal(
        events.some((ev) => ev.payload["analysisRunId"] === failedRun.id),
        false,
        "must not publish graph.updated event when finalization rolls back",
      );
    }

    // Prior completed AnalysisRun remains the effective latest run
    const latestAfterFailure = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.equal(latestAfterFailure?.id, priorLatest.id);
  }, 60_000);

  async function stageSnapshotWithAnalyzeJob(
    commitSha: string,
    files: ReadonlyMap<string, string>,
  ) {
    const { createHash } = await import("node:crypto");
    const tarball = buildGitHubTarball(`org-a-staged-${commitSha.slice(0, 7)}`, files);
    const sha256 = createHash("sha256").update(tarball).digest("hex");
    const snapshotId = (await import("node:crypto")).randomUUID();
    const key = snapshotObjectKey(orgAId, repoId, snapshotId, SNAPSHOT_OBJECT_NAME);
    await storage.put(key, tarball, { contentType: "application/gzip" });

    return createRepositorySnapshotAndEnqueueAnalysis(pool, {
      id: snapshotId,
      organizationId: orgAId,
      repositoryId: repoId,
      commitSha,
      ref: "refs/heads/main",
      storageUri: `filesystem://${key}`,
      sha256,
      fileCount: files.size,
      sizeBytes: String(tarball.byteLength),
    });
  }

  it("14: concurrent out-of-order snapshots (newer finishes while older paused at persistence boundary) prevent stale overwrite and stale graph.updated", async () => {
    const olderSha = "d".repeat(40);
    const newerSha = "e".repeat(40);

    const olderSnap = await stageSnapshotWithAnalyzeJob(olderSha, v1Files);
    const newerSnap = await stageSnapshotWithAnalyzeJob(newerSha, v1Files);

    // Barrier: pause olderSnap right before its finalization transaction
    let signalOlderAtBoundary!: () => void;
    const olderAtBoundary = new Promise<void>((resolve) => {
      signalOlderAtBoundary = resolve;
    });
    let releaseOlder!: () => void;
    const olderGate = new Promise<void>((resolve) => {
      releaseOlder = resolve;
    });

    const olderWorker = makeWorker({
      workerId: "concurrent-worker-older",
      onBeforeFinalizeTx: async ({ snapshotId }) => {
        if (snapshotId === olderSnap.id) {
          signalOlderAtBoundary();
          await olderGate;
        }
      },
    });
    const newerWorker = makeWorker({
      workerId: "concurrent-worker-newer",
    });

    // 1. Start olderSnap analysis (claimed via FOR UPDATE SKIP LOCKED); it pauses at finalization
    const olderPromise = olderWorker.runOnce();
    await olderAtBoundary;

    // 2. Start and complete newerSnap analysis while olderSnap is paused past pre-checks
    const newerProcessed = await newerWorker.runOnce();
    assert.equal(newerProcessed, true);

    const latestAfterNewer = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.equal(latestAfterNewer?.snapshotId, newerSnap.id);

    // 3. Resume olderSnap at the persistence boundary
    releaseOlder();
    assert.equal(await olderPromise, true);

    // 4. Verify olderSnap did NOT complete or publish graph.updated
    const olderRuns = await listAnalysisRuns(pool, orgAId, olderSnap.id);
    assert.equal(
      olderRuns.some((r) => r.status === "completed"),
      false,
      "older snapshot must not have a completed AnalysisRun",
    );

    const events = await listEvents(pool, orgAId, {
      type: GRAPH_UPDATED_EVENT_TYPE,
    });
    const olderRunIds = new Set(olderRuns.map((r) => r.id));
    assert.equal(
      events.some((ev) => olderRunIds.has(String(ev.payload["analysisRunId"]))),
      false,
      "older snapshot must not publish a misleading graph.updated event",
    );

    const latestFinal = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.equal(latestFinal?.id, latestAfterNewer?.id);
    assert.equal(latestFinal?.snapshotId, newerSnap.id);
  }, 60_000);

  it("15: concurrent out-of-order snapshots (reverse completion: older finishes while newer paused, then newer completes as latest)", async () => {
    const olderSha = "f".repeat(40);
    const newerSha = "1a".repeat(20);

    const olderSnap = await stageSnapshotWithAnalyzeJob(olderSha, v1Files);
    const newerSnap = await stageSnapshotWithAnalyzeJob(newerSha, v1Files);

    let signalNewerAtBoundary!: () => void;
    const newerAtBoundary = new Promise<void>((resolve) => {
      signalNewerAtBoundary = resolve;
    });
    let signalOlderDone!: () => void;
    const olderDone = new Promise<void>((resolve) => {
      signalOlderDone = resolve;
    });

    const workerA = makeWorker({
      workerId: "rev-worker-a",
      onBeforeFinalizeTx: async ({ snapshotId }) => {
        if (snapshotId === olderSnap.id) {
          await newerAtBoundary;
        }
      },
    });
    const workerB = makeWorker({
      workerId: "rev-worker-b",
      onBeforeFinalizeTx: async ({ snapshotId }) => {
        if (snapshotId === newerSnap.id) {
          signalNewerAtBoundary();
          await olderDone;
        }
      },
    });

    const olderPromise = workerA.runOnce().then((res) => {
      signalOlderDone();
      return res;
    });
    const newerPromise = workerB.runOnce();

    assert.equal(await olderPromise, true);
    assert.equal(await newerPromise, true);

    const olderRuns = await listAnalysisRuns(pool, orgAId, olderSnap.id);
    const newerRuns = await listAnalysisRuns(pool, orgAId, newerSnap.id);
    const completedOlder = olderRuns.find((r) => r.status === "completed");
    const completedNewer = newerRuns.find((r) => r.status === "completed");
    assert.ok(completedOlder !== undefined, "older snapshot should complete when newer is not yet completed");
    assert.ok(completedNewer !== undefined, "newer snapshot should complete after older");

    const latestFinal = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgAId,
      repoId,
    );
    assert.equal(latestFinal?.id, completedNewer.id);
    assert.equal(latestFinal?.snapshotId, newerSnap.id);

    // Newer run's graph.updated event must reflect the older run as its previousAnalysisRunId
    const events = await listEvents(pool, orgAId, {
      type: GRAPH_UPDATED_EVENT_TYPE,
    });
    const newerEvent = events.find(
      (ev) => ev.payload["analysisRunId"] === completedNewer.id,
    );
    assert.ok(newerEvent !== undefined);
    assert.equal(newerEvent.payload["previousAnalysisRunId"], completedOlder.id);
  }, 60_000);

  it("16: concurrent duplicate delivery for the same snapshot produces exactly one completed AnalysisRun and one graph.updated event", async () => {
    const dupSha = "0".repeat(40);
    const dupSnap = await stageSnapshotWithAnalyzeJob(dupSha, v1Files);

    // Enqueue a second duplicate repository.analyze job with a distinct idempotencyKey
    await enqueueJob(
      {
        organizationId: orgAId,
        type: REPOSITORY_ANALYZE_JOB_TYPE,
        idempotencyKey: `concurrent-dup:${dupSnap.id}:${Date.now()}`,
        payload: { repositoryId: repoId, snapshotId: dupSnap.id },
      },
      pool,
    );

    let signalFirstAtBoundary!: () => void;
    const firstAtBoundary = new Promise<void>((resolve) => {
      signalFirstAtBoundary = resolve;
    });
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const worker1 = makeWorker({
      workerId: "dup-worker-1",
      onBeforeFinalizeTx: async ({ snapshotId }) => {
        if (snapshotId === dupSnap.id) {
          signalFirstAtBoundary();
          await firstGate;
        }
      },
    });
    const worker2 = makeWorker({
      workerId: "dup-worker-2",
    });

    const firstPromise = worker1.runOnce();
    await firstAtBoundary;

    // Second worker completes the same snapshot while first worker is paused past pre-checks
    assert.equal(await worker2.runOnce(), true);

    releaseFirst();
    assert.equal(await firstPromise, true);

    const runs = await listAnalysisRuns(pool, orgAId, dupSnap.id);
    const completedRuns = runs.filter((r) => r.status === "completed");
    assert.equal(completedRuns.length, 1, "must have exactly one completed AnalysisRun");

    const events = await listEvents(pool, orgAId, {
      type: GRAPH_UPDATED_EVENT_TYPE,
    });
    const runIds = new Set(runs.map((r) => r.id));
    const matchingEvents = events.filter((ev) =>
      runIds.has(String(ev.payload["analysisRunId"])),
    );
    assert.equal(matchingEvents.length, 1, "must have exactly one graph.updated event");
    assert.equal(matchingEvents[0]!.payload["analysisRunId"], completedRuns[0]!.id);
  }, 60_000);
});
