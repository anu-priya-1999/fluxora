import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

import { loadRootEnvFile } from "../cli/env.ts";
import {
  ensureRlsTestRole,
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "../testing/test-database.ts";
import { createCommit } from "./commit.ts";
import { inspectSourceContent, verifyGraphWritePaths } from "./evidence-lint.ts";
import { EvidenceIntegrityError, EvidenceWriter } from "./evidence-writer.ts";
import {
  createAnalysisRun,
  createGraphEdge,
  createGraphNode,
  listEvidenceForAnalysisRun,
  traverseGraph,
} from "./graph.ts";
import { getGraphStateForAnalysisRunTx } from "./graph-diff.ts";
import { analyzePullRequestImpact } from "./impact-analysis-engine.ts";
import { createOrganization } from "./organization.ts";
import { savePullRequestWithFiles } from "./pull-request.ts";
import { createRepository } from "./repository.ts";
import { createRepositorySnapshot } from "./repository-snapshot.ts";
import {
  computeCorroboratedEffectiveConfidence,
  computeRuntimeConfidence,
  CORROBORATED_CONFIDENCE_CAP,
  enrichRuntimeGraph,
  isAcceptedCrossServiceSpanPair,
  listRuntimeEdgeEnrichments,
  reconstructServiceCallsFromSpans,
  reconstructSpansFromObservations,
  RUNTIME_ONLY_CONFIDENCE_CAP,
  type TraceObservationRow,
} from "./runtime-enrichment.ts";
import { runSimulationEngine } from "./simulation-engine.ts";
import { withTenant } from "../tenant.ts";
import { createTelemetrySource } from "./telemetry.ts";
import {
  EXACT_MATCH_CONFIDENCE,
  ingestTelemetryObservations,
  NORMALIZED_MATCH_CONFIDENCE,
} from "./telemetry-correlation.ts";

loadRootEnvFile();

const hasDatabase =
  (typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
    process.env.MIGRATOR_DATABASE_URL.length > 0) ||
  (typeof process.env.DATABASE_URL === "string" &&
    process.env.DATABASE_URL.length > 0);

const RLS_TEST_ROLE = "fluxora_rls_test";

function makeObs(
  overrides: Partial<TraceObservationRow> & {
    id: string;
    traceId: string | null;
    spanId: string | null;
  },
): TraceObservationRow {
  const now = new Date("2026-11-29T10:00:00Z");
  return {
    telemetrySourceId: "11111111-1111-4111-8111-111111111111",
    repositoryId: "22222222-2222-4222-8222-222222222222",
    nodeId: "33333333-3333-4333-8333-333333333333",
    serviceName: "api-gateway",
    parentSpanId: null,
    spanKind: "server",
    spanStatusCode: "ok",
    startTime: now,
    endTime: new Date("2026-11-29T10:00:00.050Z"),
    observedAt: now,
    mappingConfidence: 0.95,
    ...overrides,
  };
}

describe("Phase 10 Step 69: Pure Span Reconstruction & Confidence Policy", () => {
  it("collapses multiple observation rows per span and duplicate deliveries into 1 logical span", () => {
    const rows: TraceObservationRow[] = [
      makeObs({ id: "o1", traceId: "t1", spanId: "s1", spanKind: "client" }),
      makeObs({ id: "o2", traceId: "t1", spanId: "s1", spanKind: "client" }),
      makeObs({
        id: "o3",
        traceId: "t1",
        spanId: "s1",
        spanKind: "client",
        spanStatusCode: "error",
      }),
    ];

    const out = reconstructSpansFromObservations(rows);
    assert.equal(out.rejectedSpanCount, 0);
    assert.equal(out.spans.length, 1);
    assert.equal(out.spans[0]!.observationCount, 3);
    assert.equal(out.spans[0]!.spanStatusCode, "error");
  });

  it("rejects observations missing traceId or spanId and conflicting span identities", () => {
    const rows: TraceObservationRow[] = [
      makeObs({ id: "o1", traceId: null, spanId: "s1" }),
      makeObs({ id: "o2", traceId: "t1", spanId: null }),
      makeObs({
        id: "o3",
        traceId: "t2",
        spanId: "s2",
        serviceName: "svc-a",
      }),
      makeObs({
        id: "o4",
        traceId: "t2",
        spanId: "s2",
        serviceName: "svc-b",
      }),
    ];

    const out = reconstructSpansFromObservations(rows);
    assert.equal(out.spans.length, 0);
    assert.equal(out.rejectedSpanCount, 3);
  });

  it("reconstructs cross-service calls without double-counting paired client/server spans or creating self-edges", () => {
    const nodeA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const nodeB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    const spans = reconstructSpansFromObservations([
      // Service A root server span
      makeObs({
        id: "1",
        traceId: "t1",
        spanId: "s1",
        parentSpanId: null,
        nodeId: nodeA,
        serviceName: "svc-a",
        spanKind: "server",
      }),
      // Service A client span (same service -> must not create self-edge)
      makeObs({
        id: "2",
        traceId: "t1",
        spanId: "s2",
        parentSpanId: "s1",
        nodeId: nodeA,
        serviceName: "svc-a",
        spanKind: "client",
      }),
      // Service B server span (cross-service from s2 -> 1 call A -> B)
      makeObs({
        id: "3",
        traceId: "t1",
        spanId: "s3",
        parentSpanId: "s2",
        nodeId: nodeB,
        serviceName: "svc-b",
        spanKind: "server",
      }),
      // Service B internal child span (same service -> must not double count)
      makeObs({
        id: "4",
        traceId: "t1",
        spanId: "s4",
        parentSpanId: "s3",
        nodeId: nodeB,
        serviceName: "svc-b",
        spanKind: "internal",
      }),
    ]).spans;

    const calls = reconstructServiceCallsFromSpans(spans);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.sourceNodeId, nodeA);
    assert.equal(calls[0]!.targetNodeId, nodeB);
    assert.deepEqual(calls[0]!.distinctTraceIds, ["t1"]);
    assert.deepEqual(calls[0]!.distinctSpanIds, ["t1:s3"]);
  });

  it("ignores missing parent spans, uncorrelated nodes, low-confidence mappings, and invalid spanKind pairs", () => {
    const nodeA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const nodeB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    assert.equal(isAcceptedCrossServiceSpanPair("client", "server"), true);
    assert.equal(isAcceptedCrossServiceSpanPair("producer", "consumer"), false);
    assert.equal(isAcceptedCrossServiceSpanPair("server", "server"), true);
    assert.equal(isAcceptedCrossServiceSpanPair("client", "internal"), false);
    assert.equal(isAcceptedCrossServiceSpanPair("server", "client"), false);
    assert.equal(isAcceptedCrossServiceSpanPair("internal", "server"), false);
    assert.equal(isAcceptedCrossServiceSpanPair("consumer", "server"), false);
    assert.equal(isAcceptedCrossServiceSpanPair("unspecified", "server"), false);
    assert.equal(isAcceptedCrossServiceSpanPair("producer", "unspecified"), false);

    const spans = reconstructSpansFromObservations([
      // Missing parent span
      makeObs({
        id: "1",
        traceId: "t1",
        spanId: "s2",
        parentSpanId: "missing-parent",
        nodeId: nodeB,
        serviceName: "svc-b",
        spanKind: "server",
      }),
      // Valid parent, but invalid cross-service spanKind (server -> internal)
      makeObs({
        id: "2",
        traceId: "t2",
        spanId: "p1",
        parentSpanId: null,
        nodeId: nodeA,
        serviceName: "svc-a",
        spanKind: "server",
      }),
      makeObs({
        id: "3",
        traceId: "t2",
        spanId: "c1",
        parentSpanId: "p1",
        nodeId: nodeB,
        serviceName: "svc-b",
        spanKind: "internal",
      }),
      // Low mapping confidence (< 0.70)
      makeObs({
        id: "4",
        traceId: "t3",
        spanId: "p2",
        parentSpanId: null,
        nodeId: nodeA,
        serviceName: "svc-a",
        spanKind: "client",
        mappingConfidence: 0.5,
      }),
      makeObs({
        id: "5",
        traceId: "t3",
        spanId: "c2",
        parentSpanId: "p2",
        nodeId: nodeB,
        serviceName: "svc-b",
        spanKind: "server",
        mappingConfidence: 0.95,
      }),
    ]).spans;

    const calls = reconstructServiceCallsFromSpans(spans);
    assert.equal(calls.length, 0);
  });

  it("enforces CALLS semantics: accepts client->server and cross-service server->server, defers producer->consumer", () => {
    const nodeA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const nodeB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const nodeC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    const spans = reconstructSpansFromObservations([
      // 1. client -> server (A -> B) => CALLS
      makeObs({
        id: "1",
        traceId: "t-sync",
        spanId: "s1",
        parentSpanId: null,
        nodeId: nodeA,
        serviceName: "svc-a",
        spanKind: "client",
      }),
      makeObs({
        id: "2",
        traceId: "t-sync",
        spanId: "s2",
        parentSpanId: "s1",
        nodeId: nodeB,
        serviceName: "svc-b",
        spanKind: "server",
      }),
      // 2. cross-service server -> server (B -> C) => CALLS
      makeObs({
        id: "3",
        traceId: "t-sync",
        spanId: "s3",
        parentSpanId: "s2",
        nodeId: nodeC,
        serviceName: "svc-c",
        spanKind: "server",
      }),
      // 3. same-service server -> server (C -> C) => must not create self-edge
      makeObs({
        id: "4",
        traceId: "t-sync",
        spanId: "s4",
        parentSpanId: "s3",
        nodeId: nodeC,
        serviceName: "svc-c",
        spanKind: "server",
      }),
      // 4. producer -> consumer (A -> C) => deferred (must NOT be stored as CALLS)
      makeObs({
        id: "5",
        traceId: "t-async",
        spanId: "p1",
        parentSpanId: null,
        nodeId: nodeA,
        serviceName: "svc-a",
        spanKind: "producer",
      }),
      makeObs({
        id: "6",
        traceId: "t-async",
        spanId: "c1",
        parentSpanId: "p1",
        nodeId: nodeC,
        serviceName: "svc-c",
        spanKind: "consumer",
      }),
    ]).spans;

    const calls = reconstructServiceCallsFromSpans(spans);
    assert.equal(calls.length, 2);
    assert.deepEqual(
      calls.map((c) => `${c.sourceNodeId}->${c.targetNodeId}:${c.edgeType}`),
      [`${nodeA}->${nodeB}:CALLS`, `${nodeB}->${nodeC}:CALLS`],
    );
  });

  it("computes bounded deterministic confidence without inflating from single observations", () => {
    const c1 = computeRuntimeConfidence(1, EXACT_MATCH_CONFIDENCE);
    const c5 = computeRuntimeConfidence(5, EXACT_MATCH_CONFIDENCE);
    const c1000 = computeRuntimeConfidence(1000, EXACT_MATCH_CONFIDENCE);

    assert.ok(c1 > 0 && c1 < 0.5, `Expected modest confidence for 1 trace, got ${c1}`);
    assert.ok(c5 > c1);
    assert.equal(c1000, RUNTIME_ONLY_CONFIDENCE_CAP);
    assert.equal(computeRuntimeConfidence(5, 0.5), 0);

    const normC1 = computeRuntimeConfidence(1, NORMALIZED_MATCH_CONFIDENCE);
    assert.ok(normC1 < c1);

    const eff = computeCorroboratedEffectiveConfidence(0.6, c5);
    assert.ok(eff > 0.6 && eff <= CORROBORATED_CONFIDENCE_CAP);
    assert.equal(computeCorroboratedEffectiveConfidence(1.0, c5), 1.0);
  });

  it("passes static Evidence Lint on runtime-enrichment.ts", () => {
    const result = verifyGraphWritePaths(["packages/db/src/repositories/runtime-enrichment.ts"]);
    assert.equal(result.success, true);
    assert.equal(result.violations.length, 0);

    const bad = inspectSourceContent(
      "fake.ts",
      `function bad(client: any) { return client.query("INSERT INTO runtime_edge_enrichments VALUES (1)"); }`,
    );
    assert.equal(bad.length, 1);
  });

  it("handles duplicate server instrumentation without inflating trace count and reconstructs multi-service fan-out", () => {
    const nodeA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const nodeB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const nodeC = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    const spans = reconstructSpansFromObservations([
      makeObs({ id: "1", traceId: "t1", spanId: "a-cli-b", parentSpanId: null, nodeId: nodeA, serviceName: "svc-a", spanKind: "client" }),
      // Duplicate server instrumentation for B in the same trace
      makeObs({ id: "2", traceId: "t1", spanId: "b-srv-1", parentSpanId: "a-cli-b", nodeId: nodeB, serviceName: "svc-b", spanKind: "server" }),
      makeObs({ id: "3", traceId: "t1", spanId: "b-srv-2", parentSpanId: "a-cli-b", nodeId: nodeB, serviceName: "svc-b", spanKind: "server" }),
      // B -> C via producer/consumer messaging
      makeObs({ id: "4", traceId: "t1", spanId: "b-prod-c", parentSpanId: "b-srv-1", nodeId: nodeB, serviceName: "svc-b", spanKind: "producer" }),
      makeObs({ id: "5", traceId: "t1", spanId: "c-cons", parentSpanId: "b-prod-c", nodeId: nodeC, serviceName: "svc-c", spanKind: "consumer" }),
      // A -> C fan-out
      makeObs({ id: "6", traceId: "t1", spanId: "a-cli-c", parentSpanId: null, nodeId: nodeA, serviceName: "svc-a", spanKind: "client" }),
      makeObs({ id: "7", traceId: "t1", spanId: "c-srv", parentSpanId: "a-cli-c", nodeId: nodeC, serviceName: "svc-c", spanKind: "server" }),
    ]).spans;

    const calls = reconstructServiceCallsFromSpans(spans);
    // A -> B (client -> server) and A -> C (client -> server) are reconstructed;
    // B -> C (producer -> consumer) is explicitly deferred rather than stored as CALLS.
    assert.equal(calls.length, 2);
    assert.equal(
      calls.some((c) => c.sourceNodeId === nodeB && c.targetNodeId === nodeC),
      false,
    );
    const callAB = calls.find((c) => c.sourceNodeId === nodeA && c.targetNodeId === nodeB)!;
    assert.deepEqual(callAB.distinctTraceIds, ["t1"]);
    assert.equal(callAB.distinctSpanIds.length, 2);
    assert.equal(
      computeRuntimeConfidence(callAB.distinctTraceIds.length, callAB.minMappingConfidence),
      computeRuntimeConfidence(1, 0.95),
    );
  });
});

describe.skipIf(!hasDatabase)(
  "Phase 10 Step 69: PostgreSQL Runtime Enrichment, Evidence & RLS Integration",
  () => {
    let dbSetup: IsolatedTestDatabaseResult;
    let pool: IsolatedTestDatabaseResult["pool"];
    let originalRoleEnv: string | undefined;

    beforeAll(async () => {
      originalRoleEnv = process.env.FLUXORA_DATABASE_ROLE;
      dbSetup = await setupIsolatedTestDatabase({
        dbName: "fluxora_test_runtime_enrichment",
      });
      pool = dbSetup.pool;
      await ensureRlsTestRole(dbSetup.migratorPool, {
        types: ["public.repository_connection_status"],
        functions: [
          "public.fluxora_repository_in_current_tenant(uuid)",
          "public.fluxora_snapshot_in_current_tenant(uuid)",
          "public.fluxora_analysis_run_in_current_tenant(uuid)",
          "public.fluxora_pull_request_in_current_tenant(uuid)",
        ],
        tables: [
          "public.repositories",
          "public.repository_snapshots",
          "public.commits",
          "public.analysis_runs",
          "public.graph_nodes",
          "public.graph_edges",
          "public.evidence",
          "public.telemetry_sources",
          "public.observations",
          "public.runtime_edge_enrichments",
          "public.jobs",
          "public.pull_requests",
          "public.pull_request_files",
          "public.impact_analyses",
        ],
      });
      process.env.FLUXORA_DATABASE_ROLE = RLS_TEST_ROLE;
    });

    afterAll(async () => {
      if (originalRoleEnv === undefined) {
        delete process.env.FLUXORA_DATABASE_ROLE;
      } else {
        process.env.FLUXORA_DATABASE_ROLE = originalRoleEnv;
      }
      if (dbSetup) {
        await dbSetup.teardown();
      }
    });

    async function setupRepoGraph(orgName: string, repoName: string) {
      const org = await createOrganization(dbSetup.migratorPool, {
        name: orgName,
        planTier: "pro",
      });
      const repo = await createRepository(pool, {
        organizationId: org.id,
        githubRepoId: String(Math.floor(Math.random() * 1_000_000_000) + 10_000),
        name: repoName,
        defaultBranch: "main",
        connectionStatus: "active",
      });
      const sha = `${Date.now().toString(16).padStart(40, "0")}`;
      const commit = await createCommit(pool, {
        organizationId: org.id,
        repositoryId: repo.id,
        sha,
        author: "step69-test",
        message: "test commit",
        committedAt: new Date(),
        parentShas: [],
      });
      const snapshot = await createRepositorySnapshot(pool, {
        organizationId: org.id,
        repositoryId: repo.id,
        commitSha: commit.sha,
        ref: "refs/heads/main",
        storageUri: `s3://fluxora-test/${repo.id}/${commit.sha}`,
        sha256: "a".repeat(64),
        fileCount: 3,
        sizeBytes: "1024",
      });
      const run = await createAnalysisRun(pool, {
        organizationId: org.id,
        snapshotId: snapshot.id,
        status: "completed",
        completedAt: new Date(),
      });

      const nodeGateway = await createGraphNode(pool, {
        organizationId: org.id,
        analysisRunId: run.id,
        canonicalId: "svc:api-gateway",
        nodeType: "service",
        name: "api-gateway",
        path: "services/api-gateway",
        confidence: 1.0,
      });
      const nodePayments = await createGraphNode(pool, {
        organizationId: org.id,
        analysisRunId: run.id,
        canonicalId: "svc:payments-service",
        nodeType: "service",
        name: "payments-service",
        path: "services/payments",
        confidence: 1.0,
      });
      const nodeBilling = await createGraphNode(pool, {
        organizationId: org.id,
        analysisRunId: run.id,
        canonicalId: "svc:billing-service",
        nodeType: "service",
        name: "billing-service",
        path: "services/billing",
        confidence: 1.0,
      });

      const staticCallsEv = EvidenceWriter.createEdgeEvidence(
        org.id,
        run.id,
        {
          id: EvidenceWriter.generateDeterministicUuid(`edge:${run.id}:gw->pay`),
          organizationId: org.id,
          analysisRunId: run.id,
          sourceNodeId: nodeGateway.id,
          targetNodeId: nodePayments.id,
          edgeType: "CALLS",
          confidence: 0.65,
        },
        "services/api-gateway/client.ts",
        "Static HTTP client call to payments-service",
      )!;

      const staticCallsEdge = await createGraphEdge(pool, {
        id: staticCallsEv.subjectId,
        organizationId: org.id,
        analysisRunId: run.id,
        sourceNodeId: nodeGateway.id,
        targetNodeId: nodePayments.id,
        edgeType: "CALLS",
        confidence: 0.65,
        provenance: "static-analysis",
        evidence: staticCallsEv,
      });

      const staticImportsEdge = await createGraphEdge(pool, {
        organizationId: org.id,
        analysisRunId: run.id,
        sourceNodeId: nodePayments.id,
        targetNodeId: nodeBilling.id,
        edgeType: "IMPORTS",
        confidence: 0.9,
        provenance: "static-analysis",
      });

      const source1 = await createTelemetrySource(pool, {
        organizationId: org.id,
        repositoryId: repo.id,
        provider: "otel",
        connectionConfig: "enc:v1:opaque-test-token-1",
        status: "active",
      });

      const source2 = await createTelemetrySource(pool, {
        organizationId: org.id,
        repositoryId: repo.id,
        provider: "otel",
        connectionConfig: "enc:v1:opaque-test-token-2",
        status: "active",
      });

      return {
        org,
        repo,
        run,
        nodeGateway,
        nodePayments,
        nodeBilling,
        staticCallsEdge,
        staticImportsEdge,
        source1,
        source2,
      };
    }

    it("corroborates static CALLS edge, discovers runtime-only CALLS edge without matching IMPORTS, and preserves static graph", async () => {
      const ctx = await setupRepoGraph("Step69 Org A", "acme/step69-a");
      const t0 = new Date("2026-11-29T11:00:00Z");
      const t1 = new Date("2026-11-29T11:00:00.040Z");

      // Ingest trace 1 from source1: api-gateway -> payments-service (corroborates static CALLS)
      // AND payments-service -> billing-service (static edge is IMPORTS, so CALLS must be runtime_only!)
      await ingestTelemetryObservations(pool, {
        organizationId: ctx.org.id,
        telemetrySourceId: ctx.source1.id,
        observations: [
          {
            serviceName: "api-gateway",
            metricName: "trace.span.duration_ms",
            value: "40",
            observedAt: t1,
            signalType: "trace",
            traceId: "trace-001",
            spanId: "span-gw",
            spanKind: "client",
            spanStatusCode: "ok",
            startTime: t0,
            endTime: t1,
          },
          {
            serviceName: "api-gateway",
            metricName: "trace.span.error",
            value: "0",
            observedAt: t1,
            signalType: "trace",
            traceId: "trace-001",
            spanId: "span-gw",
            spanKind: "client",
            spanStatusCode: "ok",
            startTime: t0,
            endTime: t1,
          },
          {
            serviceName: "payments-service",
            metricName: "trace.span.duration_ms",
            value: "30",
            observedAt: t1,
            signalType: "trace",
            traceId: "trace-001",
            spanId: "span-pay",
            parentSpanId: "span-gw",
            spanKind: "server",
            spanStatusCode: "ok",
            startTime: t0,
            endTime: t1,
          },
        ],
      });

      // Multi-source trace: billing-service server span from source2 with parent span-pay from source1
      await ingestTelemetryObservations(pool, {
        organizationId: ctx.org.id,
        telemetrySourceId: ctx.source2.id,
        observations: [
          {
            serviceName: "billing-service",
            metricName: "trace.span.duration_ms",
            value: "12",
            observedAt: t1,
            signalType: "trace",
            traceId: "trace-001",
            spanId: "span-bill",
            parentSpanId: "span-pay",
            spanKind: "server",
            spanStatusCode: "ok",
            startTime: t0,
            endTime: t1,
          },
        ],
      });

      const res1 = await enrichRuntimeGraph(pool, {
        organizationId: ctx.org.id,
        repositoryId: ctx.repo.id,
        analysisRunId: ctx.run.id,
      });

      assert.equal(res1.corroboratedCount, 1);
      assert.equal(res1.runtimeOnlyCount, 1);
      assert.equal(res1.evidenceCount, 2);

      const corroborated = res1.enrichments.find(
        (e) => e.relationshipCategory === "corroborated",
      )!;
      assert.equal(corroborated.matchedStaticEdgeId, ctx.staticCallsEdge.id);
      assert.equal(corroborated.staticallyVerified, true);
      assert.equal(corroborated.staticConfidence, 0.65);
      assert.ok(corroborated.effectiveConfidence > 0.65);
      assert.equal(corroborated.distinctTraceCount, 1);
      assert.equal(corroborated.distinctSpanCount, 1);
      assert.equal(corroborated.observationCount, 1);

      const runtimeOnly = res1.enrichments.find(
        (e) => e.relationshipCategory === "runtime_only",
      )!;
      assert.equal(runtimeOnly.matchedStaticEdgeId, null);
      assert.equal(runtimeOnly.staticallyVerified, false);
      assert.equal(runtimeOnly.staticConfidence, null);
      assert.equal(runtimeOnly.sourceNodeId, ctx.nodePayments.id);
      assert.equal(runtimeOnly.targetNodeId, ctx.nodeBilling.id);
      assert.equal(runtimeOnly.provenance, "runtime-observed");

      // Idempotent re-run on identical traces produces identical enrichments and no new rows
      const res2 = await enrichRuntimeGraph(pool, {
        organizationId: ctx.org.id,
        repositoryId: ctx.repo.id,
        analysisRunId: ctx.run.id,
      });
      assert.equal(res2.enrichments[0]!.effectiveConfidence, res1.enrichments[0]!.effectiveConfidence);

      // Traversal with enrichment enabled vs disabled
      const enrichedGraph = await traverseGraph(pool, {
        organizationId: ctx.org.id,
        analysisRunId: ctx.run.id,
        startNodeId: ctx.nodeGateway.id,
        maxDepth: 3,
        includeRuntimeEnrichment: true,
      });

      const gwPayEdge = enrichedGraph.edges.find(
        (e) =>
          e.sourceNodeId === ctx.nodeGateway.id &&
          e.targetNodeId === ctx.nodePayments.id &&
          e.edgeType === "CALLS",
      )!;
      assert.equal(gwPayEdge.provenance, "runtime-observed");
      assert.equal(gwPayEdge.staticallyVerified, true);
      assert.equal(gwPayEdge.runtimeCorroborated, true);
      assert.equal(gwPayEdge.staticConfidence, 0.65);
      assert.ok((gwPayEdge.evidenceIds?.length ?? 0) >= 2);

      const payBillRuntimeEdge = enrichedGraph.edges.find(
        (e) =>
          e.sourceNodeId === ctx.nodePayments.id &&
          e.targetNodeId === ctx.nodeBilling.id &&
          e.edgeType === "CALLS",
      )!;
      assert.equal(payBillRuntimeEdge.provenance, "runtime-observed");
      assert.equal(payBillRuntimeEdge.staticallyVerified, false);
      assert.equal(payBillRuntimeEdge.staticConfidence, null);

      const staticOnlyGraph = await traverseGraph(pool, {
        organizationId: ctx.org.id,
        analysisRunId: ctx.run.id,
        startNodeId: ctx.nodeGateway.id,
        maxDepth: 3,
        includeRuntimeEnrichment: false,
      });
      const staticGwPay = staticOnlyGraph.edges.find(
        (e) => e.id === ctx.staticCallsEdge.id,
      )!;
      assert.equal(staticGwPay.confidence, 0.65);
      assert.equal(staticGwPay.provenance, "static-analysis");
      assert.equal(
        staticOnlyGraph.edges.some(
          (e) =>
            e.sourceNodeId === ctx.nodePayments.id &&
            e.targetNodeId === ctx.nodeBilling.id &&
            e.edgeType === "CALLS",
        ),
        false,
      );
    });

    it("enforces tenant RLS isolation, immutable evidence conflict detection, and concurrent idempotency", async () => {
      const ctxA = await setupRepoGraph("Step69 RLS Org A", "acme/rls-a");
      const ctxB = await setupRepoGraph("Step69 RLS Org B", "acme/rls-b");
      const t0 = new Date("2026-11-29T12:00:00Z");
      const t1 = new Date("2026-11-29T12:00:00.020Z");

      await ingestTelemetryObservations(pool, {
        organizationId: ctxA.org.id,
        telemetrySourceId: ctxA.source1.id,
        observations: [
          {
            serviceName: "api-gateway",
            metricName: "trace.span.duration_ms",
            value: "20",
            observedAt: t1,
            signalType: "trace",
            traceId: "trace-rls-1",
            spanId: "s-gw",
            spanKind: "client",
            spanStatusCode: "ok",
            startTime: t0,
            endTime: t1,
          },
          {
            serviceName: "payments-service",
            metricName: "trace.span.duration_ms",
            value: "15",
            observedAt: t1,
            signalType: "trace",
            traceId: "trace-rls-1",
            spanId: "s-pay",
            parentSpanId: "s-gw",
            spanKind: "server",
            spanStatusCode: "ok",
            startTime: t0,
            endTime: t1,
          },
        ],
      });

      // Concurrent enrichment runs
      const [c1, c2] = await Promise.all([
        enrichRuntimeGraph(pool, {
          organizationId: ctxA.org.id,
          repositoryId: ctxA.repo.id,
          analysisRunId: ctxA.run.id,
        }),
        enrichRuntimeGraph(pool, {
          organizationId: ctxA.org.id,
          repositoryId: ctxA.repo.id,
          analysisRunId: ctxA.run.id,
        }),
      ]);
      assert.equal(c1.corroboratedCount, 1);
      assert.equal(c2.corroboratedCount, 1);

      // Cross-tenant read returns empty under RLS
      const orgBRead = await listRuntimeEdgeEnrichments(pool, ctxB.org.id, ctxA.run.id);
      assert.equal(orgBRead.length, 0);

      // Evidence immutability: conflicting write under same deterministic ID throws EvidenceIntegrityError
      const existingEv = (
        await listEvidenceForAnalysisRun(pool, ctxA.org.id, ctxA.run.id)
      ).find((e) => e.subjectType === "runtime_edge_enrichment")!;
      assert.ok(existingEv);

      await assert.rejects(
        () =>
          EvidenceWriter.writeEvidence(pool, {
            id: existingEv.id,
            organizationId: ctxA.org.id,
            analysisRunId: ctxA.run.id,
            subjectType: existingEv.subjectType,
            subjectId: existingEv.subjectId,
            filePath: existingEv.filePath,
            symbolId: existingEv.symbolId ?? null,
            relationshipDescription: "Tampered enrichment description",
            confidence: 0.99,
            metadata: existingEv.metadata,
          }),
        EvidenceIntegrityError,
      );
    });

    it("isolates static impact analysis and simulation from runtime-only edges and atomically enqueues telemetry.enrich", async () => {
      const ctx = await setupRepoGraph("Step69 Isolation Org", "acme/isolation-repo");
      const t0 = new Date("2026-11-29T13:00:00Z");
      const t1 = new Date("2026-11-29T13:00:00.050Z");

      const ingestRes = await ingestTelemetryObservations(pool, {
        organizationId: ctx.org.id,
        telemetrySourceId: ctx.source1.id,
        observations: [
          {
            serviceName: "api-gateway",
            metricName: "trace.span.duration_ms",
            value: "50",
            observedAt: t1,
            signalType: "trace",
            traceId: "trace-iso-1",
            spanId: "s-gw",
            spanKind: "client",
            spanStatusCode: "ok",
            startTime: t0,
            endTime: t1,
          },
          {
            serviceName: "payments-service",
            metricName: "trace.span.duration_ms",
            value: "30",
            observedAt: t1,
            signalType: "trace",
            traceId: "trace-iso-1",
            spanId: "s-pay",
            parentSpanId: "s-gw",
            spanKind: "client",
            spanStatusCode: "ok",
            startTime: t0,
            endTime: t1,
          },
        ],
      });

      // Atomic telemetry.enrich job created in same transaction
      assert.ok(ingestRes.enrichmentJob);
      assert.equal(ingestRes.enrichmentJob!.type, "telemetry.enrich");

      // Add runtime-only edge payments-service -> billing-service
      await ingestTelemetryObservations(pool, {
        organizationId: ctx.org.id,
        telemetrySourceId: ctx.source2.id,
        observations: [
          {
            serviceName: "payments-service",
            metricName: "trace.span.duration_ms",
            value: "25",
            observedAt: t1,
            signalType: "trace",
            traceId: "trace-iso-2",
            spanId: "s-pay-2",
            spanKind: "client",
            spanStatusCode: "ok",
            startTime: t0,
            endTime: t1,
          },
          {
            serviceName: "billing-service",
            metricName: "trace.span.duration_ms",
            value: "15",
            observedAt: t1,
            signalType: "trace",
            traceId: "trace-iso-2",
            spanId: "s-bill-2",
            parentSpanId: "s-pay-2",
            spanKind: "server",
            spanStatusCode: "ok",
            startTime: t0,
            endTime: t1,
          },
        ],
      });

      const enriched = await enrichRuntimeGraph(pool, {
        organizationId: ctx.org.id,
        repositoryId: ctx.repo.id,
        analysisRunId: ctx.run.id,
      });
      assert.equal(enriched.runtimeOnlyCount, 1);

      // 1. Static impact analysis must NOT traverse runtime-only edge payments -> billing
      const { pullRequest: pr } = await savePullRequestWithFiles(pool, {
        pr: {
          organizationId: ctx.org.id,
          repositoryId: ctx.repo.id,
          githubPrId: "9001",
          number: 901,
          title: "Test static isolation",
          url: "https://github.com/acme/isolation-repo/pull/901",
          baseRef: "main",
          headRef: "feat/isolation",
          headSha: "1111111111111111111111111111111111111111",
          baseSha: "0000000000000000000000000000000000000000",
          status: "open",
        },
        files: [
          {
            path: "services/api-gateway/index.ts",
            status: "modified",
          },
        ],
      });

      const impact = await analyzePullRequestImpact(pool, {
        organizationId: ctx.org.id,
        pullRequestId: pr.id,
        analysisRunId: ctx.run.id,
        maxDepth: 5,
      });
      const allImpactFindings = [
        ...impact.directImpacts,
        ...impact.downstreamImpacts,
        ...impact.affectedServices,
      ];
      assert.equal(
        allImpactFindings.some((f) => f.node.id === ctx.nodeBilling.id),
        false,
        "Impact analysis must exclude runtime-only edges",
      );

      // 2. Simulation graph state must NOT include runtime-only edges
      const simGraph = await withTenant(pool, ctx.org.id, (client) =>
        getGraphStateForAnalysisRunTx(client, ctx.org.id, ctx.run.id),
      );
      const simOut = runSimulationEngine({
        scenario: {
          id: "99999999-9999-4999-8999-999999999999",
          targetNodeId: ctx.nodePayments.id,
          failureType: "unavailable",
        },
        graph: {
          analysisRunId: ctx.run.id,
          nodes: simGraph.nodes.map((n) => ({
            id: n.id!,
            canonicalId: n.canonicalId,
            nodeType: n.nodeType,
            name: n.name,
            confidence: n.confidence,
          })),
          edges: simGraph.edges.map((e) => ({
            id: e.id!,
            sourceNodeId: e.sourceNodeId!,
            targetNodeId: e.targetNodeId!,
            edgeType: e.edgeType,
            confidence: e.confidence ?? 1.0,
          })),
        },
      });
      assert.equal(
        simOut.results.some((r) => r.nodeId === ctx.nodeBilling.id),
        false,
        "Simulation must not propagate across runtime-only edges",
      );

      // 3. Directional runtime_only traversal: incoming from payments-service must NOT include outgoing payments -> billing
      const incomingFromPay = await traverseGraph(pool, {
        organizationId: ctx.org.id,
        analysisRunId: ctx.run.id,
        startNodeId: ctx.nodePayments.id,
        maxDepth: 2,
        direction: "incoming",
        includeRuntimeEnrichment: true,
      });
      assert.equal(
        incomingFromPay.edges.some(
          (e) =>
            e.sourceNodeId === ctx.nodePayments.id &&
            e.targetNodeId === ctx.nodeBilling.id,
        ),
        false,
      );
    });

    it("enforces hard per-trace and per-batch observation bounds without truncating traces", async () => {
      const ctx = await setupRepoGraph("Step69 Bounds Org", "acme/step69-bounds");

      // Trace 1 & Trace 2: valid 2-observation traces (payments -> billing)
      // Trace 3: oversized 4-observation trace (api-gateway -> billing) when limit is 2
      await ingestTelemetryObservations(pool, {
        organizationId: ctx.org.id,
        telemetrySourceId: ctx.source1.id,
        enqueueEnrichment: false,
        observations: [
          {
            serviceName: "payments-service",
            metricName: "trace.span.duration_ms",
            value: "10",
            observedAt: new Date("2026-11-29T12:00:00Z"),
            signalType: "trace",
            traceId: "trace-bound-ok-1",
            spanId: "s1",
            spanKind: "client",
            spanStatusCode: "ok",
          },
          {
            serviceName: "billing-service",
            metricName: "trace.span.duration_ms",
            value: "8",
            observedAt: new Date("2026-11-29T12:00:00.010Z"),
            signalType: "trace",
            traceId: "trace-bound-ok-1",
            spanId: "s2",
            parentSpanId: "s1",
            spanKind: "server",
            spanStatusCode: "ok",
          },
          {
            serviceName: "payments-service",
            metricName: "trace.span.duration_ms",
            value: "11",
            observedAt: new Date("2026-11-29T12:01:00Z"),
            signalType: "trace",
            traceId: "trace-bound-ok-2",
            spanId: "s1",
            spanKind: "client",
            spanStatusCode: "ok",
          },
          {
            serviceName: "billing-service",
            metricName: "trace.span.duration_ms",
            value: "9",
            observedAt: new Date("2026-11-29T12:01:00.010Z"),
            signalType: "trace",
            traceId: "trace-bound-ok-2",
            spanId: "s2",
            parentSpanId: "s1",
            spanKind: "server",
            spanStatusCode: "ok",
          },
          // Oversized trace (4 observations > maxObservationsPerTrace=2)
          {
            serviceName: "api-gateway",
            metricName: "trace.span.duration_ms",
            value: "20",
            observedAt: new Date("2026-11-29T12:02:00Z"),
            signalType: "trace",
            traceId: "trace-bound-oversized",
            spanId: "s1",
            spanKind: "client",
            spanStatusCode: "ok",
          },
          {
            serviceName: "billing-service",
            metricName: "trace.span.duration_ms",
            value: "15",
            observedAt: new Date("2026-11-29T12:02:00.010Z"),
            signalType: "trace",
            traceId: "trace-bound-oversized",
            spanId: "s2",
            parentSpanId: "s1",
            spanKind: "server",
            spanStatusCode: "ok",
          },
          {
            serviceName: "billing-service",
            metricName: "trace.span.duration_ms",
            value: "5",
            observedAt: new Date("2026-11-29T12:02:00.020Z"),
            signalType: "trace",
            traceId: "trace-bound-oversized",
            spanId: "s3",
            parentSpanId: "s2",
            spanKind: "internal",
            spanStatusCode: "ok",
          },
          {
            serviceName: "billing-service",
            metricName: "trace.span.duration_ms",
            value: "1",
            observedAt: new Date("2026-11-29T12:02:00.030Z"),
            signalType: "trace",
            traceId: "trace-bound-oversized",
            spanId: "s4",
            parentSpanId: "s3",
            spanKind: "internal",
            spanStatusCode: "ok",
          },
        ],
      });

      const res1 = await enrichRuntimeGraph(pool, {
        organizationId: ctx.org.id,
        repositoryId: ctx.repo.id,
        analysisRunId: ctx.run.id,
        maxObservationsPerTrace: 2,
        maxObservationsPerBatch: 2,
      });

      assert.equal(res1.oversizedTraceCount, 1);
      assert.equal(res1.reconstructedSpanCount, 4);
      assert.equal(res1.reconstructedCallCount, 1);
      assert.equal(res1.enrichments.length, 1);
      assert.equal(res1.enrichments[0]!.sourceNodeId, ctx.nodePayments.id);
      assert.equal(res1.enrichments[0]!.targetNodeId, ctx.nodeBilling.id);
      assert.equal(res1.enrichments[0]!.distinctTraceCount, 2);

      // Idempotent retry produces identical counts and zero claims for oversized trace
      const res2 = await enrichRuntimeGraph(pool, {
        organizationId: ctx.org.id,
        repositoryId: ctx.repo.id,
        analysisRunId: ctx.run.id,
        maxObservationsPerTrace: 2,
        maxObservationsPerBatch: 2,
      });
      assert.equal(res2.oversizedTraceCount, 1);
      assert.equal(res2.reconstructedCallCount, 1);
      assert.equal(res2.evidenceCount, 1);
    });
  },
);
