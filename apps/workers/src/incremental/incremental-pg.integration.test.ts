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
  listEvidenceForAnalysisRun,
  listGraphEdges,
  listGraphNodes,
  loadRootEnvFile,
} from "@fluxora/db";
import { FilesystemObjectStorage } from "@fluxora/infrastructure";

import { prepareBenchDatabase } from "../benchmarks/bench-db.ts";
import { runAndPersistIncrementalAnalysis } from "./runner.ts";

loadRootEnvFile();

const hasDbEnv =
  (typeof process.env.FLUXORA_BENCH_DATABASE_URL === "string" &&
    process.env.FLUXORA_BENCH_DATABASE_URL.trim().length > 0) ||
  (typeof process.env.DATABASE_URL === "string" &&
    process.env.DATABASE_URL.trim().length > 0);

const describeIfDb = hasDbEnv ? describe : describe.skip;

describeIfDb("Step 73: Incremental analysis PostgreSQL + RLS integration", () => {
  let pool: ReturnType<typeof createPool>;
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
    pool = createPool(db.benchUrl);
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

    const repo = await createRepository(pool, {
      organizationId: orgAId,
      githubRepoId: String(Math.floor(Math.random() * 1_000_000) + 30_000),
      name: `org-a/inc-repo-${suffix}`,
      defaultBranch: "main",
      connectionStatus: "active",
    });
    repoId = repo.id;

    const snap1 = await createRepositorySnapshot(pool, {
      organizationId: orgAId,
      repositoryId: repoId,
      commitSha: "1".repeat(40),
      ref: "refs/heads/main",
      storageUri: "filesystem://snap1.tar.gz",
      sha256: "1".repeat(64),
      fileCount: baseFiles.size,
      sizeBytes: "512",
    });
    const snap2 = await createRepositorySnapshot(pool, {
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
    if (pool) {
      await pool.end();
    }
    if (migratorPool) {
      await migratorPool.end();
    }
  });

  it("persists Run 1 (full) and Run 2 (incremental) without mutating Run 1 and enforces tenant isolation", async () => {
    const run1 = await runAndPersistIncrementalAnalysis({
      pool,
      organizationId: orgAId,
      repositoryId: repoId,
      snapshotId: snap1Id,
      files: baseFiles,
      cacheStorage: storage,
    });

    assert.equal(run1.stats.mode, "full");
    assert.equal(run1.stats.fallbackReason, "no_previous_run");

    const run1Db = await getAnalysisRunById(pool, orgAId, run1.analysisRunId);
    assert.equal(run1Db?.status, "completed");

    const run1Nodes = await listGraphNodes(pool, orgAId, run1.analysisRunId);
    const run1Evidence = await listEvidenceForAnalysisRun(
      pool,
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
      pool,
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
      pool,
      orgAId,
      run1.analysisRunId,
    );
    assert.equal(run1NodesAfter.length, run1Nodes.length);

    // Verify Run 2 persisted nodes/edges/evidence match projection
    const run2Nodes = await listGraphNodes(pool, orgAId, run2.analysisRunId);
    const run2Edges = await listGraphEdges(pool, orgAId, run2.analysisRunId);
    const run2Evidence = await listEvidenceForAnalysisRun(
      pool,
      orgAId,
      run2.analysisRunId,
    );
    assert.equal(run2Nodes.length, run2.graphProjection.nodes.length);
    assert.equal(run2Edges.length, run2.graphProjection.edges.length);
    assert.equal(run2Evidence.length, run2.graphProjection.evidence.length);

    // Cross-tenant lookup returns null
    const crossTenantRun = await getLatestCompletedAnalysisRunForRepository(
      pool,
      orgBId,
      repoId,
    );
    assert.equal(crossTenantRun, null);
  }, 60_000);
});
