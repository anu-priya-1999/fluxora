import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  closePool,
  createAnalysisRun,
  createOrganization,
  createPool,
  createRepository,
  createRepositorySnapshot,
  getPool,
  persistGraphBuild,
  withTenant,
} from "@fluxora/db";

import { buildGraphProjection } from "../builder/graph-builder.ts";
import { GOLDEN_FIXTURE_PINNED_SHA, loadGoldenFixtureFileMap } from "../fixtures/golden.ts";
import { runPhase3Pipeline } from "../pipeline/phase3.ts";
import {
  ensureBenchAppRoleGrants,
  prepareBenchDatabase,
  verifyBenchAppRoleProperties,
  type VerifiedBenchDatabase,
} from "./bench-db.ts";
import { loadLocalRepositorySnapshot } from "./loader.ts";
import { DEFAULT_BENCHMARK_BUDGETS } from "./types.ts";

export const DEFAULT_PERSISTENCE_DEADLINE_MS = 600_000;
export const MAX_PERSISTENCE_DEADLINE_MS = 900_000;

export interface PersistenceCliArgs {
  readonly repoPath?: string | undefined;
  readonly name?: string | undefined;
  readonly persistenceTimeoutMs: number;
}

export interface PersistenceWorkload {
  readonly name: string;
  readonly golden: boolean;
  readonly repoPath?: string;
}

export function parsePersistenceArgs(argv: readonly string[]): PersistenceCliArgs {
  let repoPath: string | undefined;
  let name: string | undefined;
  let persistenceTimeoutMs = DEFAULT_PERSISTENCE_DEADLINE_MS;

  for (const arg of argv) {
    if (arg.startsWith("--repo=")) {
      const raw = arg.slice("--repo=".length).trim();
      if (raw.length === 0) {
        throw new Error("--repo must not be empty.");
      }
      repoPath = path.resolve(raw);
    } else if (arg.startsWith("--name=")) {
      const raw = arg.slice("--name=".length).trim();
      if (raw.length === 0) {
        throw new Error("--name must not be empty.");
      }
      name = raw;
    } else if (arg.startsWith("--persistence-timeout-ms=")) {
      const raw = arg.slice("--persistence-timeout-ms=".length).trim();
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1_000 || parsed > MAX_PERSISTENCE_DEADLINE_MS) {
        throw new Error(
          `Invalid --persistence-timeout-ms value "${raw}": must be an integer between 1000 and ${MAX_PERSISTENCE_DEADLINE_MS}.`,
        );
      }
      persistenceTimeoutMs = parsed;
    } else {
      throw new Error(`Unknown argument "${arg}"`);
    }
  }

  return { repoPath, name, persistenceTimeoutMs };
}

export function buildPersistenceWorkloads(
  args: Pick<PersistenceCliArgs, "repoPath" | "name">,
  defaultNestPath: string = path.join(os.tmpdir(), "fluxora-bench", "nest"),
): PersistenceWorkload[] {
  if (args.repoPath !== undefined) {
    if (!existsSync(args.repoPath) || !statSync(args.repoPath).isDirectory()) {
      throw new Error(`Custom repository path does not exist or is not a directory: ${args.repoPath}`);
    }
    const workloadName = args.name ?? path.basename(args.repoPath);
    return [{ name: workloadName, golden: false, repoPath: args.repoPath }];
  }

  const workloads: PersistenceWorkload[] = [
    { name: "golden_shadcn_taxonomy", golden: true },
  ];
  if (existsSync(defaultNestPath)) {
    workloads.push({ name: "real_nestjs_nest", golden: false, repoPath: defaultNestPath });
  }
  return workloads;
}

function roundMs(ms: number): number {
  return Number(ms.toFixed(2));
}

function computeFilesSizeBytes(files: ReadonlyMap<string, string>): number {
  let total = 0;
  for (const content of files.values()) {
    total += Buffer.byteLength(content, "utf8");
  }
  return total;
}

function computeSnapshotSha256(
  commitSha: string,
  files: ReadonlyMap<string, string>,
): string {
  const hash = createHash("sha256");
  hash.update(commitSha);
  const paths = Array.from(files.keys()).sort();
  for (const filePath of paths) {
    hash.update("\0");
    hash.update(filePath);
    hash.update("\0");
    hash.update(files.get(filePath) ?? "");
  }
  return hash.digest("hex");
}

function resolveProvenanceSha(
  repoPath: string,
  workloadName: string,
  files: ReadonlyMap<string, string>,
): { commitSha: string; provenanceSource: "git_head" | "content_sha1" } {
  if (existsSync(path.join(repoPath, ".git"))) {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoPath,
      encoding: "utf8",
    }).trim();
    if (!/^[0-9a-f]{40}$/i.test(sha)) {
      throw new Error(`Invalid git HEAD SHA "${sha}" in ${repoPath}`);
    }
    return { commitSha: sha, provenanceSource: "git_head" };
  }

  const hash = createHash("sha1");
  hash.update(workloadName);
  const paths = Array.from(files.keys()).sort();
  for (const filePath of paths) {
    hash.update("\0");
    hash.update(filePath);
    hash.update("\0");
    hash.update(files.get(filePath) ?? "");
  }
  return { commitSha: hash.digest("hex"), provenanceSource: "content_sha1" };
}

class PersistenceDeadlineExceededError extends Error {
  constructor(timeoutMs: number) {
    super(`persistGraphBuild exceeded bounded persistence deadline (${timeoutMs} ms)`);
    this.name = "PersistenceDeadlineExceededError";
  }
}

async function withPersistenceDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new PersistenceDeadlineExceededError(timeoutMs));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function runPersistenceWorkload(
  workload: PersistenceWorkload,
  organizationId: string,
  runTag: string,
  verifiedDb: VerifiedBenchDatabase,
  persistenceTimeoutMs: number,
): Promise<{ result: Record<string, unknown>; passed: boolean }> {
  const pool = getPool();

  // Stage 1: Repository snapshot loading & provenance measurement
  const loadStart = performance.now();
  let files: ReadonlyMap<string, string>;
  let commitSha: string;
  let provenanceSource: "golden_fixture" | "git_head" | "content_sha1";
  if (workload.golden) {
    files = loadGoldenFixtureFileMap();
    commitSha = GOLDEN_FIXTURE_PINNED_SHA;
    provenanceSource = "golden_fixture";
  } else {
    if (!workload.repoPath) {
      throw new Error(`Missing repoPath for non-golden workload "${workload.name}"`);
    }
    const loaded = loadLocalRepositorySnapshot(
      workload.repoPath,
      DEFAULT_BENCHMARK_BUDGETS,
      performance.now(),
    );
    if (loaded.status !== "completed") {
      return {
        passed: false,
        result: {
          workload: workload.name,
          status: "aborted_loading",
          abortReason: loaded.abortReason,
        },
      };
    }
    files = loaded.files;
    const shaInfo = resolveProvenanceSha(workload.repoPath, workload.name, files);
    commitSha = shaInfo.commitSha;
    provenanceSource = shaInfo.provenanceSource;
  }
  const actualFileCount = files.size;
  const actualSizeBytes = computeFilesSizeBytes(files);
  const snapshotSha256 = computeSnapshotSha256(commitSha, files);
  const snapshotLoadDurationMs = roundMs(performance.now() - loadStart);

  // Create distinct repository and snapshot records for this specific workload
  const repo = await createRepository(pool, {
    organizationId,
    githubRepoId: String(Math.floor(Math.random() * 1_000_000_000) + 1000),
    name: `bench/${workload.name}-${runTag}`,
    defaultBranch: "main",
  });

  const snapshot = await createRepositorySnapshot(pool, {
    organizationId,
    repositoryId: repo.id,
    commitSha,
    ref: "refs/heads/main",
    fileCount: actualFileCount,
    sizeBytes: String(actualSizeBytes),
    storageUri: `s3://bench/${workload.name}/${runTag}/snapshot.tar.gz`,
    sha256: snapshotSha256,
  });

  // Stage 2: Phase 3 analysis
  const phase3Start = performance.now();
  const phase3 = await runPhase3Pipeline({ files });
  const phase3DurationMs = roundMs(performance.now() - phase3Start);

  // Stage 3: AnalysisRun creation
  const runCreateStart = performance.now();
  const analysisRun = await createAnalysisRun(pool, {
    organizationId,
    snapshotId: snapshot.id,
    status: "running",
    parserVersions: { typescript: "5.9.2", bench: "step72" },
  });
  const analysisRunCreateDurationMs = roundMs(performance.now() - runCreateStart);

  // Stage 4: Graph projection
  const projStart = performance.now();
  const projection = buildGraphProjection({
    organizationId,
    analysisRunId: analysisRun.id,
    normalizedResult: phase3.normalized,
  });
  const graphProjectionDurationMs = roundMs(performance.now() - projStart);

  let failures = 0;
  let rollbacks = 0;
  let integrityViolations = 0;
  let persistedNodes = 0;
  let persistedEdges = 0;
  let persistedEvidence = 0;

  // Stage 5: persistGraphBuild elapsed time (bounded by persistence deadline)
  const persistStart = performance.now();
  try {
    const persisted = await withPersistenceDeadline(
      persistGraphBuild(pool, {
        organizationId,
        analysisRunId: analysisRun.id,
        nodes: projection.nodes,
        edges: projection.edges,
        evidence: projection.evidence,
        emitEvent: true,
      }),
      persistenceTimeoutMs,
    );
    persistedNodes = persisted.nodes.length;
    persistedEdges = persisted.edges.length;
    persistedEvidence = persisted.evidence.length;
  } catch (error) {
    failures += 1;
    rollbacks += 1;
    const msg = error instanceof Error ? error.message : String(error);
    if (
      msg.includes("violates") ||
      msg.includes("constraint") ||
      msg.includes("ValidationError")
    ) {
      integrityViolations += 1;
    }
    return {
      passed: false,
      result: {
        workload: workload.name,
        status: "failed",
        error: msg,
        failures,
        rollbacks,
        integrityViolations,
      },
    };
  }
  const persistGraphBuildDurationMs = roundMs(performance.now() - persistStart);

  // Verify persisted counts and RLS enforcement inside tenant transaction
  const verifiedCounts = await withTenant(pool, organizationId, async (client) => {
    const roleCheck = await client.query<{
      current_db: string;
      current_user: string;
      org_setting: string | null;
      app_rolsuper: boolean | null;
      app_rolbypassrls: boolean | null;
    }>(
      `SELECT
         current_database() AS current_db,
         current_user,
         current_setting('app.current_org_id', true) AS org_setting,
         (SELECT rolsuper FROM pg_roles WHERE rolname = 'fluxora_app') AS app_rolsuper,
         (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'fluxora_app') AS app_rolbypassrls`,
    );

    const nodesRes = await client.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM graph_nodes WHERE analysis_run_id = $1::uuid`,
      [analysisRun.id],
    );
    const edgesRes = await client.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM graph_edges WHERE analysis_run_id = $1::uuid`,
      [analysisRun.id],
    );
    const evidenceRes = await client.query<{ c: string }>(
      `SELECT count(*)::text AS c FROM evidence WHERE analysis_run_id = $1::uuid`,
      [analysisRun.id],
    );
    const sizesRes = await client.query<{
      nodes_bytes: string;
      edges_bytes: string;
      evidence_bytes: string;
      events_bytes: string;
    }>(
      `SELECT
         pg_total_relation_size('graph_nodes')::text AS nodes_bytes,
         pg_total_relation_size('graph_edges')::text AS edges_bytes,
         pg_total_relation_size('evidence')::text AS evidence_bytes,
         pg_total_relation_size('events')::text AS events_bytes`,
    );

    return {
      currentDb: roleCheck.rows[0]?.current_db ?? "unknown",
      effectiveRole: roleCheck.rows[0]?.current_user ?? "unknown",
      rlsOrgId: roleCheck.rows[0]?.org_setting ?? null,
      appRoleSuper: roleCheck.rows[0]?.app_rolsuper ?? null,
      appRoleBypassRls: roleCheck.rows[0]?.app_rolbypassrls ?? null,
      dbNodes: Number(nodesRes.rows[0]?.c ?? 0),
      dbEdges: Number(edgesRes.rows[0]?.c ?? 0),
      dbEvidence: Number(evidenceRes.rows[0]?.c ?? 0),
      relationSizesBytes: sizesRes.rows[0] ?? null,
    };
  });

  // Strict PostgreSQL, RLS, and count-parity assertions
  const assertionFailures: string[] = [];
  try {
    assert.equal(
      verifiedCounts.currentDb,
      verifiedDb.dbName,
      `Expected database "${verifiedDb.dbName}", got "${verifiedCounts.currentDb}"`,
    );
    assert.equal(
      verifiedCounts.effectiveRole,
      "fluxora_app",
      `Expected effective role "fluxora_app", got "${verifiedCounts.effectiveRole}"`,
    );
    assert.equal(
      verifiedCounts.appRoleSuper,
      false,
      `Expected fluxora_app rolsuper = false, got ${String(verifiedCounts.appRoleSuper)}`,
    );
    assert.equal(
      verifiedCounts.appRoleBypassRls,
      false,
      `Expected fluxora_app rolbypassrls = false, got ${String(verifiedCounts.appRoleBypassRls)}`,
    );
    assert.equal(
      verifiedCounts.rlsOrgId,
      organizationId,
      `Expected app.current_org_id = "${organizationId}", got "${String(verifiedCounts.rlsOrgId)}"`,
    );
    assert.equal(
      persistedNodes,
      projection.nodes.length,
      `Persisted nodes (${persistedNodes}) !== projected nodes (${projection.nodes.length})`,
    );
    assert.equal(
      verifiedCounts.dbNodes,
      projection.nodes.length,
      `DB-verified nodes (${verifiedCounts.dbNodes}) !== projected nodes (${projection.nodes.length})`,
    );
    assert.equal(
      persistedEdges,
      projection.edges.length,
      `Persisted edges (${persistedEdges}) !== projected edges (${projection.edges.length})`,
    );
    assert.equal(
      verifiedCounts.dbEdges,
      projection.edges.length,
      `DB-verified edges (${verifiedCounts.dbEdges}) !== projected edges (${projection.edges.length})`,
    );
    assert.equal(
      persistedEvidence,
      projection.evidence.length,
      `Persisted evidence (${persistedEvidence}) !== projected evidence (${projection.evidence.length})`,
    );
    assert.equal(
      verifiedCounts.dbEvidence,
      projection.evidence.length,
      `DB-verified evidence (${verifiedCounts.dbEvidence}) !== projected evidence (${projection.evidence.length})`,
    );
  } catch (err) {
    assertionFailures.push(err instanceof Error ? err.message : String(err));
  }

  const totalRecords = persistedNodes + persistedEdges + persistedEvidence;
  const persistSeconds = persistGraphBuildDurationMs / 1000;
  const countsMatchProjection =
    persistedNodes === projection.nodes.length &&
    verifiedCounts.dbNodes === projection.nodes.length &&
    persistedEdges === projection.edges.length &&
    verifiedCounts.dbEdges === projection.edges.length &&
    persistedEvidence === projection.evidence.length &&
    verifiedCounts.dbEvidence === projection.evidence.length;

  const passed = assertionFailures.length === 0;

  return {
    passed,
    result: {
      workload: workload.name,
      status: passed ? "completed" : "failed",
      provenance: {
        organizationId,
        repositoryId: repo.id,
        snapshotId: snapshot.id,
        analysisRunId: analysisRun.id,
        commitSha,
        provenanceSource,
        fileCount: actualFileCount,
        sizeBytes: actualSizeBytes,
      },
      timingsMs: {
        snapshotLoadDurationMs,
        phase3DurationMs,
        analysisRunCreateDurationMs,
        graphProjectionDurationMs,
        persistGraphBuildDurationMs,
      },
      counts: {
        projectedNodes: projection.nodes.length,
        projectedEdges: projection.edges.length,
        projectedEvidence: projection.evidence.length,
        persistedNodes,
        persistedEdges,
        persistedEvidence,
        dbVerifiedNodes: verifiedCounts.dbNodes,
        dbVerifiedEdges: verifiedCounts.dbEdges,
        dbVerifiedEvidence: verifiedCounts.dbEvidence,
        totalRecordsWritten: totalRecords,
        countsMatchProjection,
      },
      recordsPerSecond:
        persistSeconds > 0 ? Number((totalRecords / persistSeconds).toFixed(1)) : 0,
      failures: failures + (passed ? 0 : 1),
      rollbacks,
      integrityViolations,
      rlsVerification: {
        currentDatabase: verifiedCounts.currentDb,
        effectiveRole: verifiedCounts.effectiveRole,
        rolsuper: verifiedCounts.appRoleSuper,
        rolbypassrls: verifiedCounts.appRoleBypassRls,
        rlsOrgId: verifiedCounts.rlsOrgId,
        rlsOrgMatches: verifiedCounts.rlsOrgId === organizationId,
        assertionFailures,
      },
      dbObservations: {
        relationSizesBytes: verifiedCounts.relationSizesBytes,
        poolTotalCount: pool.totalCount,
        poolIdleCount: pool.idleCount,
        poolWaitingCount: pool.waitingCount,
      },
    },
  };
}

async function main(): Promise<void> {
  const args = parsePersistenceArgs(process.argv.slice(2));
  const workloads = buildPersistenceWorkloads(args);

  const verified = await prepareBenchDatabase();
  await ensureBenchAppRoleGrants(verified);
  const appRoleProps = await verifyBenchAppRoleProperties();
  const pool = getPool();

  const runTag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  // Create organization as provisioning/migrator user if configured, then enforce non-superuser app role
  let org: Awaited<ReturnType<typeof createOrganization>>;
  if (verified.migratorBenchUrl !== null) {
    const adminPool = createPool(verified.migratorBenchUrl);
    try {
      org = await createOrganization(adminPool, {
        name: `bench-persist-${runTag}`,
      });
    } finally {
      await adminPool.end();
    }
  } else {
    org = await createOrganization(pool, {
      name: `bench-persist-${runTag}`,
    });
  }

  process.env.FLUXORA_DATABASE_ROLE = "fluxora_app";

  const results: Array<Record<string, unknown>> = [];
  let allPassed = true;
  for (const w of workloads) {
    const { result, passed } = await runPersistenceWorkload(
      w,
      org.id,
      runTag,
      verified,
      args.persistenceTimeoutMs,
    );
    results.push(result);
    if (!passed) {
      allPassed = false;
    }
  }

  console.log(
    JSON.stringify(
      {
        benchmark: "postgres_graph_persistence",
        status: allPassed ? "completed" : "failed",
        database: {
          dbName: verified.currentDatabase,
          connectionUser: verified.currentUser,
          appRoleEnforced: process.env.FLUXORA_DATABASE_ROLE,
          appRoleSuper: appRoleProps.rolsuper,
          appRoleBypassRls: appRoleProps.rolbypassrls,
          migrationsApplied: verified.migrationsApplied,
        },
        retainedData: {
          note: "Benchmark records are retained in the disposable benchmark database under a run-scoped organizationId for post-run inspection; no pre-existing records are deleted.",
          organizationId: org.id,
        },
        workloads: results,
      },
      null,
      2,
    ),
  );

  await closePool();

  if (!allPassed) {
    process.exitCode = 1;
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  void main().catch(async (error: unknown) => {
    console.error("[pg-persistence] fatal:", error);
    await closePool().catch(() => {});
    process.exitCode = 1;
  });
}
