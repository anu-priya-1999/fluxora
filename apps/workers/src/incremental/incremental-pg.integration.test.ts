import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";

import {
  createOrganization,
  createPool,
  createRepository,
  createRepositorySnapshot,
  getAnalysisRunById,
  getLatestCompletedAnalysisRunForRepository,
  getWorkerPoolDatabaseUrl,
  listEvidenceForAnalysisRun,
  listGraphEdges,
  listGraphNodes,
  loadRootEnvFile,
  updateRepository,
  withTenant,
} from "@fluxora/db";
import { FilesystemObjectStorage } from "@fluxora/infrastructure";

import {
  assertSafeBenchDatabaseUrl,
  prepareBenchDatabase,
} from "../benchmarks/bench-db.ts";
import { runAndPersistIncrementalAnalysis } from "./runner.ts";

loadRootEnvFile();

function resolveBenchPoolUrl(
  poolName: "ingest" | "analysis",
  benchDbName: string,
): string {
  let rawUrl: string;
  try {
    rawUrl = getWorkerPoolDatabaseUrl(poolName);
  } catch (error) {
    throw new Error(
      `Failed to resolve ${poolName} worker-pool database URL for benchmark DB "${benchDbName}": ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const parsed = new URL(rawUrl);
  const originalDbName = decodeURIComponent(
    parsed.pathname.replace(/^\//, ""),
  ).trim();
  parsed.pathname = `/${benchDbName}`;
  const candidate = parsed.toString();

  const { dbName } = assertSafeBenchDatabaseUrl(
    candidate,
    originalDbName.toLowerCase() !== benchDbName.toLowerCase()
      ? rawUrl
      : undefined,
  );
  if (dbName !== benchDbName) {
    throw new Error(
      `Safety violation: resolved ${poolName} benchmark URL targets "${dbName}", expected "${benchDbName}".`,
    );
  }

  return candidate;
}

const hasDbEnv =
  (typeof process.env.FLUXORA_BENCH_DATABASE_URL === "string" &&
    process.env.FLUXORA_BENCH_DATABASE_URL.trim().length > 0) ||
  (typeof process.env.DATABASE_URL === "string" &&
    process.env.DATABASE_URL.trim().length > 0);

const describeIfDb = hasDbEnv ? describe : describe.skip;

describeIfDb("Step 73: Incremental analysis PostgreSQL + RLS integration", () => {
  let appPool: ReturnType<typeof createPool>;
  let ingestPool: ReturnType<typeof createPool>;
  let analysisPool: ReturnType<typeof createPool>;
  let migratorPool: ReturnType<typeof createPool>;
  let storageDir = "";
  let storage: FilesystemObjectStorage;
  let orgAId = "";
  let orgBId = "";
  let repoId = "";
  let snap1Id = "";
  let snap2Id = "";

  const baseFiles = new Map<string, string>([
    [
      "package.json",
      JSON.stringify({ name: "pg-inc-test", dependencies: {} }),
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

  beforeAll(async () => {
    const db = await prepareBenchDatabase();
    appPool = createPool(db.benchUrl);
    ingestPool = createPool(resolveBenchPoolUrl("ingest", db.dbName));
    analysisPool = createPool(resolveBenchPoolUrl("analysis", db.dbName));
    migratorPool = createPool(db.migratorBenchUrl ?? db.benchUrl);

    storageDir = mkdtempSync(path.join(os.tmpdir(), "fluxora-inc-pg-"));
    storage = new FilesystemObjectStorage({ rootDirectory: storageDir });

    const suffix = Date.now().toString(36);
    const orgA = await createOrganization(migratorPool, {
      name: `Inc Test Org A ${suffix}`,
      githubOrgId: Math.floor(Math.random() * 1_000_000) + 10_000,
    });
    const orgB = await createOrganization(migratorPool, {
      name: `Inc Test Org B ${suffix}`,
      githubOrgId: Math.floor(Math.random() * 1_000_000) + 20_000,
    });
    orgAId = orgA.id;
    orgBId = orgB.id;

    const repo = await createRepository(appPool, {
      organizationId: orgAId,
      githubRepoId: String(Math.floor(Math.random() * 1_000_000) + 30_000),
      name: `org-a/inc-repo-${suffix}`,
      defaultBranch: "main",
      connectionStatus: "active",
    });
    repoId = repo.id;

    const snap1 = await createRepositorySnapshot(ingestPool, {
      organizationId: orgAId,
      repositoryId: repoId,
      commitSha: "1".repeat(40),
      ref: "refs/heads/main",
      storageUri: "filesystem://snap1.tar.gz",
      sha256: "1".repeat(64),
      fileCount: baseFiles.size,
      sizeBytes: "512",
    });
    const snap2 = await createRepositorySnapshot(ingestPool, {
      organizationId: orgAId,
      repositoryId: repoId,
      commitSha: "2".repeat(40),
      ref: "refs/heads/main",
      storageUri: "filesystem://snap2.tar.gz",
      sha256: "2".repeat(64),
      fileCount: baseFiles.size,
      sizeBytes: "540",
    });
    snap1Id = snap1.id;
    snap2Id = snap2.id;
  }, 60_000);

  afterAll(async () => {
    if (storage) {
      await storage.close();
    }
    if (storageDir) {
      rmSync(storageDir, { recursive: true, force: true });
    }
    if (appPool) {
      await appPool.end();
    }
    if (ingestPool) {
      await ingestPool.end();
    }
    if (analysisPool) {
      await analysisPool.end();
    }
    if (migratorPool) {
      await migratorPool.end();
    }
  });

  it("persists Run 1 (full) and Run 2 (incremental) without mutating Run 1 and enforces tenant isolation", async () => {
    const run1 = await runAndPersistIncrementalAnalysis({
      pool: analysisPool,
      organizationId: orgAId,
      repositoryId: repoId,
      snapshotId: snap1Id,
      files: baseFiles,
      cacheStorage: storage,
    });

    assert.equal(run1.stats.mode, "full");
    assert.equal(run1.stats.fallbackReason, "no_previous_run");

    const run1Db = await getAnalysisRunById(appPool, orgAId, run1.analysisRunId);
    assert.equal(run1Db?.status, "completed");

    const run1Nodes = await listGraphNodes(appPool, orgAId, run1.analysisRunId);
    const run1Evidence = await listEvidenceForAnalysisRun(
      appPool,
      orgAId,
      run1.analysisRunId,
    );
    assert.equal(run1Nodes.length, run1.graphProjection.nodes.length);
    assert.equal(run1Evidence.length, run1.graphProjection.evidence.length);

    // Run 2: modify src/a.ts -> src/b.ts (direct dependent) reprocessed, src/c.ts reused
    const updatedFiles = new Map(baseFiles);
    updatedFiles.set(
      "src/a.ts",
      `export function alpha(): number { return 42; }\nexport function delta(): number { return 7; }\n`,
    );

    const run2 = await runAndPersistIncrementalAnalysis({
      pool: analysisPool,
      organizationId: orgAId,
      repositoryId: repoId,
      snapshotId: snap2Id,
      files: updatedFiles,
      cacheStorage: storage,
    });

    assert.equal(run2.stats.mode, "incremental");
    assert.equal(run2.stats.fallbackReason, null);
    assert.equal(run2.stats.modifiedFiles, 1);
    assert.equal(run2.stats.dependentFilesReprocessed, 1);
    assert.equal(run2.stats.filesParsed, 2);
    assert.equal(run2.stats.cachedFilesReused, 3);
    assert.notEqual(run2.analysisRunId, run1.analysisRunId);

    // Verify Run 1 remained completely immutable
    const run1NodesAfter = await listGraphNodes(
      appPool,
      orgAId,
      run1.analysisRunId,
    );
    assert.equal(run1NodesAfter.length, run1Nodes.length);

    // Verify Run 2 persisted nodes/edges/evidence match projection
    const run2Nodes = await listGraphNodes(appPool, orgAId, run2.analysisRunId);
    const run2Edges = await listGraphEdges(appPool, orgAId, run2.analysisRunId);
    const run2Evidence = await listEvidenceForAnalysisRun(
      appPool,
      orgAId,
      run2.analysisRunId,
    );
    assert.equal(run2Nodes.length, run2.graphProjection.nodes.length);
    assert.equal(run2Edges.length, run2.graphProjection.edges.length);
    assert.equal(run2Evidence.length, run2.graphProjection.evidence.length);

    // Cross-tenant lookup and mutation are blocked by FORCE RLS
    const crossTenantRun = await getLatestCompletedAnalysisRunForRepository(
      appPool,
      orgBId,
      repoId,
    );
    assert.equal(crossTenantRun, null);

    const crossTenantNodes = await listGraphNodes(
      appPool,
      orgBId,
      run2.analysisRunId,
    );
    assert.deepEqual(crossTenantNodes, []);

    const crossTenantUpdate = await updateRepository(appPool, orgBId, repoId, {
      defaultBranch: "hijacked",
    });
    assert.equal(crossTenantUpdate, null);
  }, 60_000);

  it("enforces least-privilege grants, worker-pool isolation, and internal table restrictions", async () => {
    const privRes = await migratorPool.query<{
      app_repo_insert: boolean;
      app_snap_insert: boolean;
      app_run_insert: boolean;
      app_oauth_select: boolean;
      app_refresh_select: boolean;
      app_broker_select: boolean;
      app_migrations_select: boolean;
      ingest_snap_insert: boolean;
      ingest_run_insert: boolean;
      analysis_run_insert: boolean;
      analysis_snap_insert: boolean;
    }>(`
      SELECT
        has_table_privilege('fluxora_app', 'public.repositories', 'INSERT') AS app_repo_insert,
        has_table_privilege('fluxora_app', 'public.repository_snapshots', 'INSERT') AS app_snap_insert,
        has_table_privilege('fluxora_app', 'public.analysis_runs', 'INSERT') AS app_run_insert,
        has_table_privilege('fluxora_app', 'public.oauth_login_states', 'SELECT') AS app_oauth_select,
        has_table_privilege('fluxora_app', 'public.refresh_sessions', 'SELECT') AS app_refresh_select,
        has_table_privilege('fluxora_app', 'public.broker_task_authorizations', 'SELECT') AS app_broker_select,
        has_table_privilege('fluxora_app', 'public.schema_migrations', 'SELECT') AS app_migrations_select,
        has_table_privilege('fluxora_worker_ingest', 'public.repository_snapshots', 'INSERT') AS ingest_snap_insert,
        has_table_privilege('fluxora_worker_ingest', 'public.analysis_runs', 'INSERT') AS ingest_run_insert,
        has_table_privilege('fluxora_worker_analysis', 'public.analysis_runs', 'INSERT') AS analysis_run_insert,
        has_table_privilege('fluxora_worker_analysis', 'public.repository_snapshots', 'INSERT') AS analysis_snap_insert
    `);

    const privs = privRes.rows[0];
    assert.ok(privs);
    assert.equal(privs.app_repo_insert, true);
    assert.equal(privs.app_snap_insert, false);
    assert.equal(privs.app_run_insert, false);
    assert.equal(privs.app_oauth_select, false);
    assert.equal(privs.app_refresh_select, false);
    assert.equal(privs.app_broker_select, false);
    assert.equal(privs.app_migrations_select, false);
    assert.equal(privs.ingest_snap_insert, true);
    assert.equal(privs.ingest_run_insert, false);
    assert.equal(privs.analysis_run_insert, true);
    assert.equal(privs.analysis_snap_insert, false);

    // Verify runtime connection cannot query internal service tables when running as fluxora_app
    const appUserRes = await appPool.query<{ current_user: string }>(
      "SELECT current_user::text AS current_user",
    );
    if (appUserRes.rows[0]?.current_user === "fluxora_app") {
      for (const internalTable of [
        "oauth_login_states",
        "refresh_sessions",
        "broker_task_authorizations",
        "schema_migrations",
      ]) {
        await assert.rejects(
          () => appPool.query(`SELECT 1 FROM public.${internalTable} LIMIT 1`),
          (err: unknown) =>
            typeof err === "object" &&
            err !== null &&
            "code" in err &&
            err.code === "42501",
        );
      }

      // Verify fluxora_app cannot write worker-owned analysis_runs
      await assert.rejects(
        () =>
          withTenant(appPool, orgAId, (client) =>
            client.query(
              `INSERT INTO public.analysis_runs (snapshot_id, status) VALUES ($1::uuid, 'running')`,
              [snap1Id],
            ),
          ),
        (err: unknown) =>
          typeof err === "object" &&
          err !== null &&
          "code" in err &&
          err.code === "42501",
      );
    }
  });
});
