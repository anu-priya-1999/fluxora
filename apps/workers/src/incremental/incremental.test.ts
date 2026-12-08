import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";
import { FilesystemObjectStorage } from "@fluxora/infrastructure";
import type { AnalysisRun } from "@fluxora/shared-types";

import { buildGraphProjection } from "../builder/graph-builder.ts";
import { loadGoldenFixtureFileMap } from "../fixtures/golden.ts";
import { runPhase3Pipeline } from "../pipeline/phase3.ts";
import {
  analysisCacheObjectKey,
  DEFAULT_INCREMENTAL_PARSER_VERSIONS,
  runIncrementalPhase3Analysis,
} from "./index.ts";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const REPO_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SNAP_1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SNAP_2 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SNAP_3 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const RUN_1 = "10000000-0000-4000-8000-000000000001";
const RUN_2 = "10000000-0000-4000-8000-000000000002";
const RUN_3 = "10000000-0000-4000-8000-000000000003";

function createCompletedRun(
  id: string,
  snapshotId: string,
  status: AnalysisRun["status"] = "completed",
  parserVersions: Record<string, string> = {
    ...DEFAULT_INCREMENTAL_PARSER_VERSIONS,
  },
): AnalysisRun {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    id,
    snapshotId,
    status,
    parserVersions,
    startedAt: now,
    completedAt: status === "completed" ? now : null,
    coverageSummary: {},
    createdAt: now,
  };
}

function createSyntheticRepo(): Map<string, string> {
  return new Map<string, string>([
    [
      "package.json",
      JSON.stringify({
        name: "synthetic-app",
        dependencies: { express: "^4.18.0" },
      }),
    ],
    [
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          baseUrl: ".",
          paths: { "@/*": ["src/*"] },
        },
      }),
    ],
    [
      "src/core.ts",
      `export function formatUser(name: string): string {
  return name.trim().toLowerCase();
}
`,
    ],
    [
      "src/service.ts",
      `import { formatUser } from "./core";
export function getGreeting(name: string): string {
  return "Hello " + formatUser(name);
}
`,
    ],
    [
      "src/routes.ts",
      `import express from "express";
import { getGreeting } from "@/service";

const router = express.Router();
router.get("/hello", (_req, res) => {
  res.json({ msg: getGreeting("world") });
});
export { router };
`,
    ],
    [
      "src/isolated.ts",
      `export const ISOLATED_VERSION = 1;
export function add(a: number, b: number): number {
  return a + b;
}
`,
    ],
  ]);
}

function assertGraphSemanticParity(
  incremental: Awaited<ReturnType<typeof runIncrementalPhase3Analysis>>,
  freshPhase3: Awaited<ReturnType<typeof runPhase3Pipeline>>,
  organizationId: string,
  analysisRunId: string,
) {
  const freshGraph = buildGraphProjection({
    organizationId,
    analysisRunId,
    normalizedResult: freshPhase3.normalized,
  });

  assert.deepEqual(
    incremental.phase3.summary,
    freshPhase3.summary,
    "Phase 3 summary must match fresh full analysis",
  );
  assert.deepEqual(
    incremental.phase3.normalized,
    freshPhase3.normalized,
    "Normalized result must match fresh full analysis",
  );
  assert.deepEqual(
    incremental.graphProjection.statistics,
    freshGraph.statistics,
    "Graph projection statistics must match fresh full analysis",
  );
  assert.equal(
    incremental.graphProjection.nodes.length,
    freshGraph.nodes.length,
    "Node count must match",
  );
  assert.equal(
    incremental.graphProjection.edges.length,
    freshGraph.edges.length,
    "Edge count must match",
  );
  assert.equal(
    incremental.graphProjection.evidence.length,
    freshGraph.evidence.length,
    "Evidence count must match",
  );

  const incNodeCanonicalIds = incremental.graphProjection.nodes
    .map((n) => `${n.nodeType}:${n.canonicalId}:${n.name}:${n.path ?? ""}`)
    .sort();
  const freshNodeCanonicalIds = freshGraph.nodes
    .map((n) => `${n.nodeType}:${n.canonicalId}:${n.name}:${n.path ?? ""}`)
    .sort();
  assert.deepEqual(incNodeCanonicalIds, freshNodeCanonicalIds);

  const incEdgeKeys = incremental.graphProjection.edges
    .map((e) => `${e.edgeType}:${e.canonicalId ?? ""}`)
    .sort();
  const freshEdgeKeys = freshGraph.edges
    .map((e) => `${e.edgeType}:${e.canonicalId ?? ""}`)
    .sort();
  assert.deepEqual(incEdgeKeys, freshEdgeKeys);

  const incEvidenceKeys = incremental.graphProjection.evidence
    .map(
      (ev) =>
        `${ev.subjectType}:${ev.filePath}:${ev.lineStart ?? ""}:${ev.lineEnd ?? ""}:${ev.relationshipDescription}`,
    )
    .sort();
  const freshEvidenceKeys = freshGraph.evidence
    .map(
      (ev) =>
        `${ev.subjectType}:${ev.filePath}:${ev.lineStart ?? ""}:${ev.lineEnd ?? ""}:${ev.relationshipDescription}`,
    )
    .sort();
  assert.deepEqual(incEvidenceKeys, freshEvidenceKeys);
}

function withTempStorage<T>(
  fn: (storage: FilesystemObjectStorage) => Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fluxora-inc-test-"));
  const storage = new FilesystemObjectStorage({ rootDirectory: dir });
  return fn(storage).finally(async () => {
    await storage.close();
    rmSync(dir, { recursive: true, force: true });
  });
}

test("1. first analysis has no previous baseline and performs full analysis", async () => {
  await withTempStorage(async (storage) => {
    const files = createSyntheticRepo();
    const res = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_1,
      analysisRunId: RUN_1,
      files,
      previousAnalysisRun: null,
      cacheStorage: storage,
    });

    assert.equal(res.stats.mode, "full");
    assert.equal(res.stats.fallbackReason, "no_previous_run");
    assert.equal(res.stats.filesParsed, files.size);
    assert.equal(res.stats.cachedFilesReused, 0);

    const fresh = await runPhase3Pipeline({ files });
    assertGraphSemanticParity(res, fresh, ORG_A, RUN_1);
  });
});

test("2. identical snapshot reuses all unaffected results without parsing", async () => {
  await withTempStorage(async (storage) => {
    const files = createSyntheticRepo();
    await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_1,
      analysisRunId: RUN_1,
      files,
      previousAnalysisRun: null,
      cacheStorage: storage,
    });

    const res2 = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_2,
      analysisRunId: RUN_2,
      files,
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1),
      cacheStorage: storage,
    });

    assert.equal(res2.stats.mode, "incremental");
    assert.equal(res2.stats.fallbackReason, null);
    assert.equal(res2.stats.filesParsed, 0);
    assert.equal(res2.stats.cachedFilesReused, files.size);
    assert.equal(res2.stats.addedFiles, 0);
    assert.equal(res2.stats.modifiedFiles, 0);
    assert.equal(res2.stats.deletedFiles, 0);
    assert.equal(res2.stats.dependentFilesReprocessed, 0);

    // Verify new run IDs are distinct from old run IDs
    for (const node of res2.graphProjection.nodes) {
      assert.equal(node.analysisRunId, RUN_2);
    }

    const fresh = await runPhase3Pipeline({ files });
    assertGraphSemanticParity(res2, fresh, ORG_A, RUN_2);
  });
});

test("3. modified file and its direct dependents are reprocessed while unaffected files are reused", async () => {
  await withTempStorage(async (storage) => {
    const files1 = createSyntheticRepo();
    await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_1,
      analysisRunId: RUN_1,
      files: files1,
      previousAnalysisRun: null,
      cacheStorage: storage,
    });

    const files2 = new Map(files1);
    // Modify src/core.ts -> direct dependent is src/service.ts; src/routes.ts and src/isolated.ts are NOT direct dependents of core.ts
    files2.set(
      "src/core.ts",
      `export function formatUser(name: string): string {
  return name.trim().toUpperCase();
}
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
`,
    );

    const res2 = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_2,
      analysisRunId: RUN_2,
      files: files2,
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1),
      cacheStorage: storage,
    });

    assert.equal(res2.stats.mode, "incremental");
    assert.equal(res2.stats.fallbackReason, null);
    assert.equal(res2.stats.modifiedFiles, 1);
    assert.equal(res2.stats.dependentFilesReprocessed, 1); // src/service.ts
    assert.equal(res2.stats.filesParsed, 2); // src/core.ts + src/service.ts
    assert.equal(res2.stats.cachedFilesReused, files2.size - 2);

    const fresh = await runPhase3Pipeline({ files: files2 });
    assertGraphSemanticParity(res2, fresh, ORG_A, RUN_2);
  });
});

test("4. added and deleted files correctly update the final graph", async () => {
  await withTempStorage(async (storage) => {
    const files1 = createSyntheticRepo();
    await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_1,
      analysisRunId: RUN_1,
      files: files1,
      previousAnalysisRun: null,
      cacheStorage: storage,
    });

    const files2 = new Map(files1);
    files2.delete("src/isolated.ts");
    files2.set(
      "src/metrics.ts",
      `export function recordMetric(name: string): void {
  void name;
}
`,
    );

    const res2 = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_2,
      analysisRunId: RUN_2,
      files: files2,
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1),
      cacheStorage: storage,
    });

    assert.equal(res2.stats.mode, "incremental");
    assert.equal(res2.stats.addedFiles, 1);
    assert.equal(res2.stats.deletedFiles, 1);
    assert.equal(res2.stats.filesParsed, 1);

    // Ensure deleted file's symbols/nodes/evidence are completely absent
    assert.equal(
      res2.graphProjection.nodes.some((n) => n.path === "src/isolated.ts"),
      false,
    );
    assert.equal(
      res2.graphProjection.evidence.some(
        (e) => e.filePath === "src/isolated.ts",
      ),
      false,
    );
    // Ensure added file is present
    assert.equal(
      res2.graphProjection.nodes.some((n) => n.path === "src/metrics.ts"),
      true,
    );

    const fresh = await runPhase3Pipeline({ files: files2 });
    assertGraphSemanticParity(res2, fresh, ORG_A, RUN_2);
  });
});

test("5. renames are treated as delete + add and leave no obsolete symbols, nodes, edges, or evidence", async () => {
  await withTempStorage(async (storage) => {
    const files1 = createSyntheticRepo();
    await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_1,
      analysisRunId: RUN_1,
      files: files1,
      previousAnalysisRun: null,
      cacheStorage: storage,
    });

    const files2 = new Map(files1);
    const oldContent = files2.get("src/core.ts")!;
    files2.delete("src/core.ts");
    files2.set("src/core-v2.ts", oldContent);

    const res2 = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_2,
      analysisRunId: RUN_2,
      files: files2,
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1),
      cacheStorage: storage,
    });

    assert.equal(res2.stats.mode, "incremental");
    assert.equal(res2.stats.addedFiles, 1);
    assert.equal(res2.stats.deletedFiles, 1);
    assert.equal(res2.stats.dependentFilesReprocessed, 1); // src/service.ts imported ./core
    assert.equal(
      res2.graphProjection.nodes.some((n) => n.path === "src/core.ts"),
      false,
    );
    assert.equal(
      res2.graphProjection.evidence.some((e) => e.filePath === "src/core.ts"),
      false,
    );
    assert.equal(
      res2.graphProjection.nodes.some((n) => n.path === "src/core-v2.ts"),
      true,
    );

    const fresh = await runPhase3Pipeline({ files: files2 });
    assertGraphSemanticParity(res2, fresh, ORG_A, RUN_2);
  });
});

test("6. global configuration and parser version changes trigger full analysis fallback", async () => {
  await withTempStorage(async (storage) => {
    const files1 = createSyntheticRepo();
    await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_1,
      analysisRunId: RUN_1,
      files: files1,
      previousAnalysisRun: null,
      cacheStorage: storage,
    });

    // 6a. tsconfig.json change -> global_config_changed
    const filesTsconfig = new Map(files1);
    filesTsconfig.set(
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          baseUrl: ".",
          paths: { "@/*": ["src/*"], "@lib/*": ["src/*"] },
        },
      }),
    );

    const resTsconfig = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_2,
      analysisRunId: RUN_2,
      files: filesTsconfig,
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1),
      cacheStorage: storage,
    });
    assert.equal(resTsconfig.stats.mode, "full");
    assert.equal(resTsconfig.stats.fallbackReason, "global_config_changed");
    assert.equal(resTsconfig.stats.filesParsed, filesTsconfig.size);

    // 6b. parserVersions change -> cache_incompatible
    const resVersion = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_3,
      analysisRunId: RUN_3,
      files: files1,
      parserVersions: {
        ...DEFAULT_INCREMENTAL_PARSER_VERSIONS,
        phase3: "2.0.0",
      },
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1),
      cacheStorage: storage,
    });
    assert.equal(resVersion.stats.mode, "full");
    assert.equal(resVersion.stats.fallbackReason, "cache_incompatible");
  });
});

test("7. missing, incomplete, or corrupt cached data safely falls back to full analysis", async () => {
  await withTempStorage(async (storage) => {
    const files = createSyntheticRepo();
    await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_1,
      analysisRunId: RUN_1,
      files,
      previousAnalysisRun: null,
      cacheStorage: storage,
    });

    // 7a. Previous run incomplete
    const resIncomplete = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_2,
      analysisRunId: RUN_2,
      files,
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1, "failed"),
      cacheStorage: storage,
    });
    assert.equal(resIncomplete.stats.mode, "full");
    assert.equal(
      resIncomplete.stats.fallbackReason,
      "previous_run_incomplete",
    );

    // 7b. Corrupt cache artifact
    const key = analysisCacheObjectKey(ORG_A, REPO_1, SNAP_1, RUN_1);
    await storage.put(key, Buffer.from("{not-valid-json", "utf8"));
    const resCorrupt = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_2,
      analysisRunId: RUN_2,
      files,
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1),
      cacheStorage: storage,
    });
    assert.equal(resCorrupt.stats.mode, "full");
    assert.equal(resCorrupt.stats.fallbackReason, "cache_corrupt");

    // 7c. Missing cache artifact
    await storage.delete(key);
    const resMissing = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_2,
      analysisRunId: RUN_2,
      files,
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1),
      cacheStorage: storage,
    });
    assert.equal(resMissing.stats.mode, "full");
    assert.equal(resMissing.stats.fallbackReason, "cache_missing");
  });
});

test("8. tenant isolation prevents cross-tenant cache or artifact reuse", async () => {
  await withTempStorage(async (storage) => {
    const files = createSyntheticRepo();
    await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_1,
      analysisRunId: RUN_1,
      files,
      previousAnalysisRun: null,
      cacheStorage: storage,
    });

    // Org B attempts to run with Org A's run reference -> key is scoped to ORG_B, so missing
    const resCrossTenant = await runIncrementalPhase3Analysis({
      organizationId: ORG_B,
      repositoryId: REPO_1,
      snapshotId: SNAP_2,
      analysisRunId: RUN_2,
      files,
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1),
      cacheStorage: storage,
    });
    assert.equal(resCrossTenant.stats.mode, "full");
    assert.equal(resCrossTenant.stats.fallbackReason, "cache_missing");

    // Even if Org A's raw artifact bytes were copied into Org B's key path, embedded org check rejects it
    const orgAKey = analysisCacheObjectKey(ORG_A, REPO_1, SNAP_1, RUN_1);
    const orgBKey = analysisCacheObjectKey(ORG_B, REPO_1, SNAP_1, RUN_1);
    const orgABytes = await storage.get(orgAKey);
    await storage.put(orgBKey, orgABytes);

    const resTampered = await runIncrementalPhase3Analysis({
      organizationId: ORG_B,
      repositoryId: REPO_1,
      snapshotId: SNAP_2,
      analysisRunId: RUN_2,
      files,
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1),
      cacheStorage: storage,
    });
    assert.equal(resTampered.stats.mode, "full");
    assert.equal(resTampered.stats.fallbackReason, "cache_incompatible");
  });
});

test("9 & 10. golden fixture (shadcn-ui/taxonomy) incremental run matches fresh full analysis and reduces files parsed", async () => {
  await withTempStorage(async (storage) => {
    const goldenFiles = loadGoldenFixtureFileMap();

    const baseline = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_1,
      analysisRunId: RUN_1,
      files: goldenFiles,
      previousAnalysisRun: null,
      cacheStorage: storage,
    });
    assert.equal(baseline.stats.mode, "full");

    // Modify 1 leaf/shared config file in taxonomy: config/site.ts
    const modifiedFiles = new Map(goldenFiles);
    const originalSiteConfig = modifiedFiles.get("config/site.ts")!;
    modifiedFiles.set(
      "config/site.ts",
      `${originalSiteConfig}\nexport const FLUXORA_INCREMENTAL_MARKER = "v2";\n`,
    );

    const incRun = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_2,
      analysisRunId: RUN_2,
      files: modifiedFiles,
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1),
      cacheStorage: storage,
    });

    // Repeated incremental execution is deterministic and idempotent
    const incRunRepeat = await runIncrementalPhase3Analysis({
      organizationId: ORG_A,
      repositoryId: REPO_1,
      snapshotId: SNAP_3,
      analysisRunId: RUN_3,
      files: modifiedFiles,
      previousAnalysisRun: createCompletedRun(RUN_1, SNAP_1),
      cacheStorage: storage,
    });

    assert.equal(incRun.stats.mode, "incremental");
    assert.equal(incRun.stats.fallbackReason, null);
    assert.equal(incRun.stats.modifiedFiles, 1);
    assert.ok(
      incRun.stats.filesParsed < baseline.stats.filesParsed,
      `Expected incremental filesParsed (${incRun.stats.filesParsed}) < full (${baseline.stats.filesParsed})`,
    );
    assert.ok(
      incRun.stats.cachedFilesReused > 100,
      `Expected >100 cached files reused, got ${incRun.stats.cachedFilesReused}`,
    );

    assert.deepEqual(incRun.phase3.normalized, incRunRepeat.phase3.normalized);
    assert.equal(incRun.stats.filesParsed, incRunRepeat.stats.filesParsed);
    assert.equal(
      incRun.stats.cachedFilesReused,
      incRunRepeat.stats.cachedFilesReused,
    );

    const fresh = await runPhase3Pipeline({ files: modifiedFiles });
    assertGraphSemanticParity(incRun, fresh, ORG_A, RUN_2);

    console.info(
      `[golden-incremental] full_files=${baseline.stats.filesParsed} full_ms=${baseline.stats.durationMs} | inc_parsed=${incRun.stats.filesParsed} (modified=${incRun.stats.modifiedFiles}, dependents=${incRun.stats.dependentFilesReprocessed}) inc_reused=${incRun.stats.cachedFilesReused} inc_ms=${incRun.stats.durationMs}`,
    );
  });
});
