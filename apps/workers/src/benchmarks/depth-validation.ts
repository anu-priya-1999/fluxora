import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import {
  closePool,
  computeImpactAnalysis,
  createAnalysisRun,
  createOrganization,
  createRepository,
  createRepositorySnapshot,
  getPool,
  persistGraphBuild,
  traverseGraph,
} from "@fluxora/db";
import {
  HARD_MAX_IMPACT_DEPTH,
  HARD_MAX_TRAVERSAL_DEPTH,
  type PullRequestFile,
} from "@fluxora/shared-types";

import { GOLDEN_FIXTURE_PINNED_SHA } from "../fixtures/golden.ts";
import { ensureBenchAppRoleGrants, prepareBenchDatabase } from "./bench-db.ts";

function makePrFile(pullRequestId: string, filePath: string): PullRequestFile {
  return {
    id: randomUUID(),
    pullRequestId,
    path: filePath,
    previousPath: null,
    status: "modified",
    additions: 1,
    deletions: 0,
    changes: 1,
    patch: null,
    patchTruncated: false,
    baseSha: null,
    headSha: null,
    createdAt: new Date(),
  };
}

async function main(): Promise<void> {
  const verified = await prepareBenchDatabase();
  await ensureBenchAppRoleGrants();
  const pool = getPool();

  const orgA = await createOrganization(pool, {
    name: `bench-depth-orgA-${Date.now()}`,
  });
  const orgB = await createOrganization(pool, {
    name: `bench-depth-orgB-${Date.now()}`,
  });

  process.env.FLUXORA_DATABASE_ROLE = "fluxora_app";

  const repo = await createRepository(pool, {
    organizationId: orgA.id,
    githubRepoId: String(Math.floor(Math.random() * 1_000_000_000) + 1000),
    name: `bench/depth-${Date.now()}`,
    defaultBranch: "main",
  });

  const snapshot = await createRepositorySnapshot(pool, {
    organizationId: orgA.id,
    repositoryId: repo.id,
    commitSha: GOLDEN_FIXTURE_PINNED_SHA,
    ref: "refs/heads/main",
    fileCount: 25,
    sizeBytes: "2500",
    storageUri: "s3://bench/depth.tar.gz",
    sha256: "b".repeat(64),
  });

  const run = await createAnalysisRun(pool, {
    organizationId: orgA.id,
    snapshotId: snapshot.id,
    status: "completed",
  });

  // 1. Build a 25-node linear chain (depth 0..24) + a 3-node cycle (c0 -> c1 -> c2 -> c0)
  const chainIds = Array.from({ length: 25 }, () => randomUUID());
  const cycleIds = Array.from({ length: 3 }, () => randomUUID());

  const nodes = [
    ...chainIds.map((id, i) => ({
      id,
      organizationId: orgA.id,
      analysisRunId: run.id,
      canonicalId: `chain-${i}`,
      nodeType: "symbol" as const,
      name: `chain_${i}`,
      path: `src/chain_${i}.ts`,
    })),
    ...cycleIds.map((id, i) => ({
      id,
      organizationId: orgA.id,
      analysisRunId: run.id,
      canonicalId: `cycle-${i}`,
      nodeType: "symbol" as const,
      name: `cycle_${i}`,
      path: `src/cycle_${i}.ts`,
    })),
  ];

  const edges = [
    ...chainIds.slice(0, -1).map((sourceNodeId, i) => ({
      id: randomUUID(),
      organizationId: orgA.id,
      analysisRunId: run.id,
      sourceNodeId,
      targetNodeId: chainIds[i + 1]!,
      edgeType: "calls" as const,
      canonicalId: `chain-edge-${i}`,
    })),
    ...cycleIds.map((sourceNodeId, i) => ({
      id: randomUUID(),
      organizationId: orgA.id,
      analysisRunId: run.id,
      sourceNodeId,
      targetNodeId: cycleIds[(i + 1) % cycleIds.length]!,
      edgeType: "calls" as const,
      canonicalId: `cycle-edge-${i}`,
    })),
  ];

  const evidence = nodes.map((n) => ({
    organizationId: orgA.id,
    analysisRunId: run.id,
    subjectType: "graph_node" as const,
    subjectId: n.id,
    filePath: n.path,
    lineStart: 1,
    lineEnd: 1,
    relationshipDescription: `Defines ${n.name}`,
    snippet: `export const ${n.name} = 1;`,
  }));

  const persisted = await persistGraphBuild(pool, {
    organizationId: orgA.id,
    analysisRunId: run.id,
    nodes,
    edges,
    evidence,
    emitEvent: false,
  });

  // 2. Test traverseGraph at HARD_MAX_TRAVERSAL_DEPTH (20) on 25-node chain
  const maxDepthRes = await traverseGraph(pool, {
    organizationId: orgA.id,
    analysisRunId: run.id,
    startNodeId: chainIds[0]!,
    maxDepth: HARD_MAX_TRAVERSAL_DEPTH,
  });
  assert.equal(maxDepthRes.maxDepthReached, 20);
  assert.equal(maxDepthRes.nodes.length, 21); // depth 0..20

  // 3. Test traverseGraph 1 unit above HARD_MAX_TRAVERSAL_DEPTH (21)
  let rejectedTraversal = false;
  try {
    await traverseGraph(pool, {
      organizationId: orgA.id,
      analysisRunId: run.id,
      startNodeId: chainIds[0]!,
      maxDepth: HARD_MAX_TRAVERSAL_DEPTH + 1,
    });
  } catch (err) {
    rejectedTraversal = err instanceof Error && err.name === "GraphTraversalValidationError";
  }
  assert.equal(rejectedTraversal, true);

  // 4. Test traverseGraph on cycle (A -> B -> C -> A) with maxDepth = 20
  const cycleRes = await traverseGraph(pool, {
    organizationId: orgA.id,
    analysisRunId: run.id,
    startNodeId: cycleIds[0]!,
    maxDepth: HARD_MAX_TRAVERSAL_DEPTH,
  });
  assert.equal(cycleRes.nodes.length, 3);
  assert.equal(cycleRes.maxDepthReached, 2);

  // 5. Test tenant isolation (orgB cannot see orgA's graph under fluxora_app RLS)
  const crossTenantRes = await traverseGraph(pool, {
    organizationId: orgB.id,
    analysisRunId: run.id,
    startNodeId: chainIds[0]!,
    maxDepth: 5,
  });
  assert.equal(crossTenantRes.startNode, null);
  assert.equal(crossTenantRes.nodes.length, 0);

  // 6. Test computeImpactAnalysis default depth (5) truncation on 25-node chain, max (20), and +1 (21) rejection
  const prId = randomUUID();
  const chainPrFile = makePrFile(prId, "src/chain_0.ts");
  const cyclePrFile = makePrFile(prId, "src/cycle_0.ts");

  const impactDepth5 = computeImpactAnalysis({
    pullRequestId: prId,
    analysisRunId: run.id,
    repositoryId: repo.id,
    organizationId: orgA.id,
    changedFiles: [chainPrFile],
    graphNodes: persisted.nodes,
    graphEdges: persisted.edges,
    evidence: persisted.evidence,
    maxDepth: 5,
  });
  assert.equal(impactDepth5.maxDepthReached, 5);
  assert.equal(impactDepth5.truncated, true);

  const impactMax = computeImpactAnalysis({
    pullRequestId: prId,
    analysisRunId: run.id,
    repositoryId: repo.id,
    organizationId: orgA.id,
    changedFiles: [chainPrFile],
    graphNodes: persisted.nodes,
    graphEdges: persisted.edges,
    evidence: persisted.evidence,
    maxDepth: HARD_MAX_IMPACT_DEPTH,
  });
  assert.equal(impactMax.maxDepthReached, 20);
  assert.equal(impactMax.truncated, true);

  let rejectedImpact = false;
  try {
    computeImpactAnalysis({
      pullRequestId: prId,
      analysisRunId: run.id,
      repositoryId: repo.id,
      organizationId: orgA.id,
      changedFiles: [chainPrFile],
      graphNodes: persisted.nodes,
      graphEdges: persisted.edges,
      evidence: persisted.evidence,
      maxDepth: HARD_MAX_IMPACT_DEPTH + 1,
    });
  } catch (err) {
    rejectedImpact = err instanceof Error && err.name === "ImpactAnalysisValidationError";
  }
  assert.equal(rejectedImpact, true);

  const impactCycle = computeImpactAnalysis({
    pullRequestId: prId,
    analysisRunId: run.id,
    repositoryId: repo.id,
    organizationId: orgA.id,
    changedFiles: [cyclePrFile],
    graphNodes: persisted.nodes,
    graphEdges: persisted.edges,
    evidence: persisted.evidence,
    maxDepth: HARD_MAX_IMPACT_DEPTH,
  });
  assert.equal(impactCycle.maxDepthReached, 2);
  assert.equal(impactCycle.truncated, false);

  console.log(
    JSON.stringify(
      {
        benchmark: "depth_limit_validation",
        dbName: verified.currentDatabase,
        appRoleEnforced: process.env.FLUXORA_DATABASE_ROLE,
        hardMaxTraversalDepth: HARD_MAX_TRAVERSAL_DEPTH,
        hardMaxImpactDepth: HARD_MAX_IMPACT_DEPTH,
        chainLength: 25,
        traverseAt20: {
          nodesReturned: maxDepthRes.nodes.length,
          maxDepthReached: maxDepthRes.maxDepthReached,
        },
        traverseAt21Rejected: rejectedTraversal,
        traverseCycleAt20: {
          nodesReturned: cycleRes.nodes.length,
          maxDepthReached: cycleRes.maxDepthReached,
        },
        crossTenantBlocked: crossTenantRes.startNode === null,
        impactAt5: {
          maxDepthReached: impactDepth5.maxDepthReached,
          truncated: impactDepth5.truncated,
        },
        impactAt20: {
          maxDepthReached: impactMax.maxDepthReached,
          truncated: impactMax.truncated,
        },
        impactAt21Rejected: rejectedImpact,
        impactCycleAt20: {
          maxDepthReached: impactCycle.maxDepthReached,
          truncated: impactCycle.truncated,
        },
      },
      null,
      2,
    ),
  );

  await closePool();
}

void main().catch(async (error: unknown) => {
  console.error("[depth-validation] fatal:", error);
  await closePool().catch(() => {});
  process.exitCode = 1;
});
