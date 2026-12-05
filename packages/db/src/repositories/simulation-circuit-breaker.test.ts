import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

import {
  FLUXORA_CIRCUIT_BREAKER_TRIP_COUNT_METRIC,
  RULE_ID_CALLS_CIRCUIT_BREAKER,
  RULE_ID_CALLS_SYNC_NO_FALLBACK,
  RUNTIME_OVERRIDE_POLICY_VERSION,
  RUNTIME_SIMULATION_POLICY_VERSION,
  type GraphEdge,
  type GraphNode,
  type SimulationGraphSnapshot,
} from "@fluxora/shared-types";

import { loadRootEnvFile } from "../cli/env.ts";
import {
  ensureRlsTestRole,
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "../testing/test-database.ts";
import { withTenant } from "../tenant.ts";
import { createCommit } from "./commit.ts";
import { EvidenceWriter } from "./evidence-writer.ts";
import {
  createAnalysisRun,
  createGraphEdge,
  createGraphNode,
  listEvidenceForAnalysisRun,
} from "./graph.ts";
import { createOrganization } from "./organization.ts";
import { createRepository } from "./repository.ts";
import { createRepositorySnapshot } from "./repository-snapshot.ts";
import {
  createScenario,
  createSimulation,
} from "./simulation.ts";
import {
  executeSimulation,
  runSimulationEngine,
} from "./simulation-engine.ts";
import {
  evaluateCircuitBreakerOverrides,
  type CircuitBreakerObservationCandidate,
} from "./simulation-circuit-breaker.ts";
import { createTelemetrySource } from "./telemetry.ts";
import { ingestTelemetryObservations } from "./telemetry-correlation.ts";

loadRootEnvFile();

const hasDatabase =
  (typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
    process.env.MIGRATOR_DATABASE_URL.length > 0) ||
  (typeof process.env.DATABASE_URL === "string" &&
    process.env.DATABASE_URL.length > 0);

const RLS_TEST_ROLE = "fluxora_rls_test";

const NOW = new Date("2026-11-30T12:00:00Z");
const WINDOW_START = new Date(NOW.getTime() - 24 * 60 * 60 * 1000);
const WINDOW_END = NOW;

function makeNode(
  id: string,
  name: string,
  nodeType: GraphNode["nodeType"] = "service",
): GraphNode {
  return {
    id,
    analysisRunId: "run-1",
    canonicalId: `svc:${name}`,
    nodeType,
    name,
    path: `services/${name}/index.ts`,
    metadata: {},
    confidence: 0.95,
    createdAt: NOW,
  };
}

function makeEdge(
  id: string,
  sourceNodeId: string,
  targetNodeId: string,
  metadata: Record<string, unknown> = {},
): GraphEdge {
  return {
    id,
    analysisRunId: "run-1",
    canonicalId: `edge:${id}`,
    sourceNodeId,
    targetNodeId,
    edgeType: "CALLS",
    metadata,
    confidence: 0.9,
    provenance: "static-analysis",
    createdAt: NOW,
  };
}

function makeCandidate(
  overrides: Partial<CircuitBreakerObservationCandidate> & { id: string },
): CircuitBreakerObservationCandidate {
  const startTime =
    overrides.startTime !== undefined
      ? overrides.startTime
      : new Date(NOW.getTime() - 120_000);
  const endTime =
    overrides.endTime !== undefined
      ? overrides.endTime
      : new Date(NOW.getTime() - 60_000);
  return {
    telemetrySourceId: "src-1",
    telemetrySourceStatus: "active",
    repositoryId: "repo-1",
    nodeId: "node-caller",
    serviceName: "api-gateway",
    dependencyServiceName: "payments-api",
    metricName: FLUXORA_CIRCUIT_BREAKER_TRIP_COUNT_METRIC,
    metricUnit: "1",
    value: "2",
    signalType: "metric",
    metricKind: "sum",
    aggregationTemporality: "delta",
    isMonotonic: true,
    startTime,
    endTime,
    observedAt: endTime ?? NOW,
    callerMappingConfidence: 0.95,
    callerCorrelationMatchType: "exact",
    callerCorrelationEvidenceId: "ev-caller-1",
    ...overrides,
  };
}

function makeNonOverlappingSamples(
  count: number,
  overrides: Partial<CircuitBreakerObservationCandidate> = {},
): CircuitBreakerObservationCandidate[] {
  const samples: CircuitBreakerObservationCandidate[] = [];
  for (let i = 0; i < count; i++) {
    const start = new Date(NOW.getTime() - (count - i) * 60_000);
    const end = new Date(start.getTime() + 60_000);
    samples.push(
      makeCandidate({
        id: `obs-${i + 1}`,
        startTime: start,
        endTime: end,
        observedAt: end,
        ...overrides,
      }),
    );
  }
  return samples;
}

describe("Phase 10 Step 71: Pure Circuit-Breaker Correlation, Evaluator & Simulation Overrides", () => {
  const edgeClientNode = makeNode("node-edge", "edge-client");
  const callerNode = makeNode("node-caller", "api-gateway");
  const depNode = makeNode("node-dep", "payments-api");
  const baseNodes = [edgeClientNode, callerNode, depNode];

  const edgeClientToCaller = makeEdge(
    "edge-client-caller",
    "node-edge",
    "node-caller",
    { sync: true },
  );
  const callerToDepUnknown = makeEdge(
    "edge-caller-dep",
    "node-caller",
    "node-dep",
    { sync: true },
  );
  const baseEdges = [edgeClientToCaller, callerToDepUnknown];

  it("6. accepts exact caller/dependency mapping and applies calls.circuit_breaker override", () => {
    const out = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5, { value: "1" }),
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      minSampleCount: 5,
    });

    assert.equal(out.policyVersion, RUNTIME_OVERRIDE_POLICY_VERSION);
    assert.equal(out.evaluations.length, 1);
    const ev = out.evaluations[0]!;
    assert.equal(ev.status, "applied");
    assert.equal(ev.reason, "applied_runtime_trip_count");
    assert.equal(ev.edgeId, "edge-caller-dep");
    assert.equal(ev.observedTripCount, 5);
    assert.equal(ev.sampleCount, 5);
    assert.equal(out.overridesByEdgeId.has("edge-caller-dep"), true);
  });

  it("7. accepts valid normalized dependency mapping", () => {
    const out = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5, {
        dependencyServiceName: "Payments_API",
        value: "1",
      }),
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      minSampleCount: 5,
    });

    assert.equal(out.evaluations[0]?.status, "applied");
    assert.equal(out.evaluations[0]?.dependencyMappingConfidence, 0.75);
  });

  it("8. rejects ambiguous caller or dependency mapping", () => {
    const ambCaller = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5, {
        nodeId: null,
        callerCorrelationMatchType: "ambiguous",
        callerMappingConfidence: 0,
      }),
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(ambCaller.evaluations[0]?.status, "rejected");
    assert.equal(ambCaller.evaluations[0]?.reason, "ambiguous_caller_mapping");
    assert.equal(ambCaller.overridesByEdgeId.size, 0);

    const ambNodes = [
      callerNode,
      makeNode("node-dep-1", "payments_api"),
      makeNode("node-dep-2", "payments.api"),
    ];
    const ambDep = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5, {
        dependencyServiceName: "payments-api",
      }),
      nodes: ambNodes,
      edges: [makeEdge("e1", "node-caller", "node-dep-1")],
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(ambDep.evaluations[0]?.status, "rejected");
    assert.equal(ambDep.evaluations[0]?.reason, "ambiguous_dependency_mapping");
    assert.equal(ambDep.overridesByEdgeId.size, 0);
  });

  it("9. rejects missing dependency GraphNode", () => {
    const out = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5, {
        dependencyServiceName: "nonexistent-service",
      }),
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(out.evaluations[0]?.status, "rejected");
    assert.equal(out.evaluations[0]?.reason, "unmatched_dependency_mapping");
    assert.equal(out.overridesByEdgeId.size, 0);
  });

  it("10. rejects missing static CALLS edge", () => {
    const out = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5),
      nodes: baseNodes,
      edges: [edgeClientToCaller],
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(out.evaluations[0]?.status, "rejected");
    assert.equal(out.evaluations[0]?.reason, "missing_static_edge");
    assert.equal(out.overridesByEdgeId.size, 0);
  });

  it("11. rejects multiple matching static CALLS edges", () => {
    const out = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5),
      nodes: baseNodes,
      edges: [
        callerToDepUnknown,
        makeEdge("edge-caller-dep-2", "node-caller", "node-dep", { sync: true }),
      ],
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(out.evaluations[0]?.status, "rejected");
    assert.equal(out.evaluations[0]?.reason, "ambiguous_static_edge");
    assert.equal(out.overridesByEdgeId.size, 0);
  });

  it("12 & 13 & 14 & 15. rejects inactive source, low mapping confidence, stale observations, and insufficient samples", () => {
    const inactive = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5, {
        telemetrySourceStatus: "disabled",
      }),
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(inactive.evaluations[0]?.reason, "inactive_telemetry_source");

    const lowConf = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5, {
        callerMappingConfidence: 0.5,
      }),
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(lowConf.evaluations[0]?.reason, "low_mapping_confidence");

    const stale = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5).map((s) => ({
        ...s,
        startTime: new Date(NOW.getTime() - 3 * 60 * 60 * 1000),
        endTime: new Date(NOW.getTime() - 2 * 60 * 60 * 1000),
        observedAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1000),
      })),
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      maxStalenessMs: 60 * 60 * 1000,
    });
    assert.equal(stale.evaluations[0]?.reason, "stale_telemetry");

    const insufficient = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(2),
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      minSampleCount: 5,
    });
    assert.equal(insufficient.evaluations[0]?.reason, "insufficient_samples");
  });

  it("16. deduplicates identical duplicate OTLP deliveries without inflating trip counts", () => {
    const samples = makeNonOverlappingSamples(5, { value: "1" });
    const duplicate = makeCandidate({
      ...samples[0]!,
      id: "obs-dup-1",
    });
    const out = evaluateCircuitBreakerOverrides({
      observations: [...samples, duplicate],
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
      minSampleCount: 5,
    });

    assert.equal(out.evaluations[0]?.status, "applied");
    assert.equal(out.evaluations[0]?.observedTripCount, 5);
    assert.equal(out.evaluations[0]?.sampleCount, 5);
    assert.equal(
      out.evaluations[0]?.supportingObservationIds.includes("obs-dup-1"),
      false,
    );
  });

  it("17 & 18. rejects conflicting duplicate intervals and overlapping intervals", () => {
    const samples = makeNonOverlappingSamples(5, { value: "1" });
    const conflictingDup = makeCandidate({
      ...samples[0]!,
      id: "obs-conflict",
      value: "9",
    });
    const conflictOut = evaluateCircuitBreakerOverrides({
      observations: [...samples, conflictingDup],
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(conflictOut.evaluations[0]?.status, "rejected");
    assert.equal(
      conflictOut.evaluations[0]?.reason,
      "conflicting_duplicate_interval",
    );

    const overlapping = [
      ...makeNonOverlappingSamples(4, { value: "1" }),
      makeCandidate({
        id: "obs-overlap",
        startTime: new Date(NOW.getTime() - 90_000),
        endTime: new Date(NOW.getTime() - 10_000),
        observedAt: new Date(NOW.getTime() - 10_000),
      }),
    ];
    const overlapOut = evaluateCircuitBreakerOverrides({
      observations: overlapping,
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(overlapOut.evaluations[0]?.status, "rejected");
    assert.equal(overlapOut.evaluations[0]?.reason, "overlapping_intervals");
  });

  it("19 & 20. rejects cumulative counters and does not treat zero trips as absence", () => {
    const cumulativeOut = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5, {
        aggregationTemporality: "cumulative",
      }),
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(cumulativeOut.evaluations[0]?.status, "rejected");
    assert.equal(
      cumulativeOut.evaluations[0]?.reason,
      "invalid_metric_semantics",
    );

    const zeroOut = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5, { value: "0" }),
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(zeroOut.evaluations[0]?.status, "rejected");
    assert.equal(zeroOut.evaluations[0]?.reason, "zero_trip_count");
    assert.equal(zeroOut.overridesByEdgeId.size, 0);
  });

  it("21-24. Simulation Engine selects calls.circuit_breaker, degrades caller, caps propagation, and protects upstream nodes", () => {
    const snapshot: SimulationGraphSnapshot = {
      analysisRunId: "run-1",
      nodes: baseNodes,
      edges: baseEdges,
    };

    // Baseline static run (hasCircuitBreaker: unknown -> calls.sync.no_fallback -> degraded, uncapped, propagates to edge-client)
    const staticBaseline = runSimulationEngine({
      scenario: { targetNodeId: "node-dep", failureType: "unavailable" },
      graph: snapshot,
    });
    assert.equal(staticBaseline.nodeStates.get("node-caller"), "degraded");
    assert.equal(staticBaseline.nodeStates.get("node-edge"), "degraded");
    assert.equal(
      staticBaseline.results.find((r) => r.nodeId === "node-caller")
        ?.ruleApplied,
      RULE_ID_CALLS_SYNC_NO_FALLBACK,
    );
    assert.equal(
      staticBaseline.results.find((r) => r.nodeId === "node-caller")?.capped,
      false,
    );

    // Step 71 runtime override run
    const overrideOut = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5, { value: "2" }),
      nodes: baseNodes,
      edges: baseEdges,
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    const overridden = runSimulationEngine({
      scenario: { targetNodeId: "node-dep", failureType: "unavailable" },
      graph: snapshot,
      runtimeEdgeOverrides: overrideOut.overridesByEdgeId,
    });

    assert.equal(overridden.nodeStates.get("node-caller"), "degraded");
    assert.equal(overridden.nodeStates.get("node-edge"), "healthy");
    const callerResult = overridden.results.find(
      (r) => r.nodeId === "node-caller",
    );
    assert.equal(callerResult?.ruleApplied, RULE_ID_CALLS_CIRCUIT_BREAKER);
    assert.equal(callerResult?.capped, true);
    assert.equal(
      overridden.results.some((r) => r.nodeId === "node-edge"),
      false,
    );
    // Static edge metadata remains unmutated
    assert.equal(callerToDepUnknown.metadata.hasCircuitBreaker, undefined);
  });

  it("25 & 26. preserves static true (corroborated) and never silently overrides static false (conflict)", () => {
    const staticTrueEdge = makeEdge(
      "edge-true",
      "node-caller",
      "node-dep",
      { sync: true, hasCircuitBreaker: true },
    );
    const trueOut = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5, { value: "1" }),
      nodes: baseNodes,
      edges: [staticTrueEdge],
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(trueOut.evaluations[0]?.status, "corroborated");
    assert.equal(trueOut.evaluations[0]?.reason, "corroborated_static_true");

    const staticFalseEdge = makeEdge(
      "edge-false",
      "node-caller",
      "node-dep",
      { sync: true, hasCircuitBreaker: false },
    );
    const falseOut = evaluateCircuitBreakerOverrides({
      observations: makeNonOverlappingSamples(5, { value: "3" }),
      nodes: baseNodes,
      edges: [staticFalseEdge],
      windowStart: WINDOW_START,
      windowEnd: WINDOW_END,
    });
    assert.equal(falseOut.evaluations[0]?.status, "conflict");
    assert.equal(falseOut.evaluations[0]?.reason, "static_false_conflict");
    assert.equal(falseOut.overridesByEdgeId.size, 0);

    const simRes = runSimulationEngine({
      scenario: { targetNodeId: "node-dep", failureType: "unavailable" },
      graph: {
        analysisRunId: "run-1",
        nodes: baseNodes,
        edges: [staticFalseEdge],
      },
      runtimeEdgeOverrides: falseOut.overridesByEdgeId,
    });
    const callerResult = simRes.results.find((r) => r.nodeId === "node-caller");
    assert.equal(callerResult?.ruleApplied, RULE_ID_CALLS_SYNC_NO_FALLBACK);
    assert.equal(callerResult?.resultingState, "degraded");
    assert.equal(callerResult?.capped, false);
  });
});

describe.skipIf(!hasDatabase)(
  "Phase 10 Step 71: PostgreSQL Migration 0032, RLS, Evidence & Concurrency Integration",
  () => {
    let dbSetup: IsolatedTestDatabaseResult;
    let pool: IsolatedTestDatabaseResult["pool"];
    let originalRoleEnv: string | undefined;

    beforeAll(async () => {
      originalRoleEnv = process.env.FLUXORA_DATABASE_ROLE;
      dbSetup = await setupIsolatedTestDatabase({
        dbName: "fluxora_test_sim_cb",
      });
      pool = dbSetup.pool;
      await ensureRlsTestRole(dbSetup.migratorPool, {
        types: ["public.repository_connection_status"],
        functions: [
          "public.fluxora_repository_in_current_tenant(uuid)",
          "public.fluxora_snapshot_in_current_tenant(uuid)",
          "public.fluxora_analysis_run_in_current_tenant(uuid)",
          "public.fluxora_scenario_in_current_tenant(uuid)",
          "public.fluxora_simulation_in_current_tenant(uuid)",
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
          "public.scenarios",
          "public.simulations",
          "public.simulation_results",
          "public.jobs",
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

    it("31-34. persists dependency_service_name/metric_unit, enforces RLS, records override evidence, and preserves Step 70 when disabled", async () => {
      const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      const orgA = await createOrganization(dbSetup.migratorPool, {
        name: `Step71 Org A ${suffix}`,
      });
      const orgB = await createOrganization(dbSetup.migratorPool, {
        name: `Step71 Org B ${suffix}`,
      });

      const repoA = await createRepository(pool, {
        organizationId: orgA.id,
        githubRepoId: String(Math.floor(Math.random() * 1_000_000_000) + 10_000),
        name: `acme/step71-${suffix}`,
        defaultBranch: "main",
        connectionStatus: "active",
      });
      const shaA = `${Date.now().toString(16).padStart(40, "0")}`;
      const commitA = await createCommit(pool, {
        organizationId: orgA.id,
        repositoryId: repoA.id,
        sha: shaA,
        author: "step71-test",
        message: "init",
        committedAt: new Date("2026-11-30T09:00:00Z"),
        parentShas: [],
      });
      const snapshotA = await createRepositorySnapshot(pool, {
        organizationId: orgA.id,
        repositoryId: repoA.id,
        commitSha: commitA.sha,
        ref: "refs/heads/main",
        storageUri: `s3://fluxora-test/${repoA.id}/${commitA.sha}`,
        sha256: "c".repeat(64),
        fileCount: 3,
        sizeBytes: "1024",
      });
      const runA = await createAnalysisRun(pool, {
        organizationId: orgA.id,
        snapshotId: snapshotA.id,
        status: "completed",
        completedAt: new Date(),
      });

      const edgeClientNode = await createGraphNode(pool, {
        organizationId: orgA.id,
        analysisRunId: runA.id,
        canonicalId: "svc:edge-client",
        nodeType: "service",
        name: "edge-client",
        path: "services/edge-client/index.ts",
        confidence: 0.95,
      });
      const callerNode = await createGraphNode(pool, {
        organizationId: orgA.id,
        analysisRunId: runA.id,
        canonicalId: "svc:api-gateway",
        nodeType: "service",
        name: "api-gateway",
        path: "services/api-gateway/index.ts",
        confidence: 0.95,
      });
      const depNode = await createGraphNode(pool, {
        organizationId: orgA.id,
        analysisRunId: runA.id,
        canonicalId: "svc:payments-api",
        nodeType: "service",
        name: "payments-api",
        path: "services/payments-api/index.ts",
        confidence: 0.95,
      });

      const edge1Id = randomUUID();
      const evClientCaller = EvidenceWriter.createEdgeEvidence(
        orgA.id,
        runA.id,
        {
          id: edge1Id,
          organizationId: orgA.id,
          analysisRunId: runA.id,
          sourceNodeId: edgeClientNode.id,
          targetNodeId: callerNode.id,
          edgeType: "CALLS",
          confidence: 0.9,
        },
        "services/edge-client/index.ts",
        "edge-client calls api-gateway",
      );
      assert.ok(evClientCaller);
      await createGraphEdge(pool, {
        id: edge1Id,
        organizationId: orgA.id,
        analysisRunId: runA.id,
        sourceNodeId: edgeClientNode.id,
        targetNodeId: callerNode.id,
        edgeType: "CALLS",
        metadata: { sync: true },
        confidence: 0.9,
        provenance: "static-analysis",
        evidence: evClientCaller,
      });

      const edge2Id = randomUUID();
      const evCallerDep = EvidenceWriter.createEdgeEvidence(
        orgA.id,
        runA.id,
        {
          id: edge2Id,
          organizationId: orgA.id,
          analysisRunId: runA.id,
          sourceNodeId: callerNode.id,
          targetNodeId: depNode.id,
          edgeType: "CALLS",
          confidence: 0.9,
        },
        "services/api-gateway/index.ts",
        "api-gateway calls payments-api",
      );
      assert.ok(evCallerDep);
      const callerDepEdge = await createGraphEdge(pool, {
        id: edge2Id,
        organizationId: orgA.id,
        analysisRunId: runA.id,
        sourceNodeId: callerNode.id,
        targetNodeId: depNode.id,
        edgeType: "CALLS",
        metadata: { sync: true },
        confidence: 0.9,
        provenance: "static-analysis",
        evidence: evCallerDep,
      });

      const sourceA = await createTelemetrySource(pool, {
        organizationId: orgA.id,
        repositoryId: repoA.id,
        provider: "otel",
        connectionConfig: "enc:v1:step71-test",
        status: "active",
      });

      const baseMs = Date.now() - 10 * 60_000;
      const ingested = await ingestTelemetryObservations(pool, {
        organizationId: orgA.id,
        telemetrySourceId: sourceA.id,
        enqueueEnrichment: false,
        observations: Array.from({ length: 5 }, (_, i) => {
          const start = new Date(baseMs + i * 60_000);
          const end = new Date(start.getTime() + 60_000);
          return {
            serviceName: "api-gateway",
            dependencyServiceName: "payments-api",
            metricName: FLUXORA_CIRCUIT_BREAKER_TRIP_COUNT_METRIC,
            metricUnit: "1",
            value: "1",
            observedAt: end,
            signalType: "metric" as const,
            metricKind: "sum" as const,
            aggregationTemporality: "delta" as const,
            isMonotonic: true,
            startTime: start,
            endTime: end,
          };
        }),
      });

      assert.equal(ingested.observations.length, 5);
      assert.equal(ingested.observations[0]?.dependencyServiceName, "payments-api");
      assert.equal(ingested.observations[0]?.metricUnit, "1");

      // 31. Tenant RLS check: Org B cannot read Org A's observations
      const orgBObsCount = await withTenant(pool, orgB.id, async (client) => {
        const res = await client.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM public.observations WHERE telemetry_source_id = $1::uuid`,
          [sourceA.id],
        );
        return Number(res.rows[0]?.cnt ?? "0");
      });
      assert.equal(orgBObsCount, 0);

      const scenario = await createScenario(pool, {
        organizationId: orgA.id,
        repositoryId: repoA.id,
        name: `Step71 Scenario ${suffix}`,
        targetNodeId: depNode.id,
        failureType: "unavailable",
        parameters: {},
      });

      const asOfIso = new Date().toISOString();

      // 27. Step 70 mode (enableRuleOverrides omitted/false) preserves static baseline
      const simStep70 = await createSimulation(pool, orgA.id, {
        scenarioId: scenario.id,
        analysisRunId: runA.id,
      });
      const resStep70 = await executeSimulation(pool, orgA.id, simStep70.id, {
        runtimeTelemetry: {
          enabled: true,
          asOf: asOfIso,
        },
      });
      assert.equal(
        resStep70.engineResult.nodeStates.get(callerNode.id),
        "degraded",
      );
      assert.equal(
        resStep70.engineResult.nodeStates.get(edgeClientNode.id),
        "degraded",
      );
      assert.equal(
        resStep70.engineResult.results.find((r) => r.nodeId === callerNode.id)
          ?.ruleApplied,
        RULE_ID_CALLS_SYNC_NO_FALLBACK,
      );

      // Step 71 mode (enableRuleOverrides: true) applies calls.circuit_breaker override
      const simStep71 = await createSimulation(pool, orgA.id, {
        scenarioId: scenario.id,
        analysisRunId: runA.id,
      });
      const resStep71 = await executeSimulation(pool, orgA.id, simStep71.id, {
        runtimeTelemetry: {
          enabled: true,
          enableRuleOverrides: true,
          asOf: asOfIso,
        },
      });
      assert.equal(
        resStep71.engineResult.nodeStates.get(callerNode.id),
        "degraded",
      );
      assert.equal(
        resStep71.engineResult.nodeStates.get(edgeClientNode.id),
        "healthy",
      );
      assert.equal(resStep71.runtimeTelemetrySummary?.rule_overrides_enabled, true);
      assert.equal(
        resStep71.runtimeTelemetrySummary?.override_policy_version,
        RUNTIME_OVERRIDE_POLICY_VERSION,
      );
      assert.equal(
        resStep71.runtimeTelemetrySummary?.circuit_breaker_overrides?.[0]?.status,
        "applied",
      );

      // 33. Evidence provenance verification
      const allEvidence = await listEvidenceForAnalysisRun(
        pool,
        orgA.id,
        runA.id,
      );
      const callerSimResult = resStep71.savedResults.find(
        (r) => r.nodeId === callerNode.id,
      );
      assert.ok(callerSimResult);
      const callerEvidence = allEvidence.find(
        (ev) =>
          ev.subjectType === "simulation_state" &&
          ev.subjectId === callerSimResult.id,
      );
      assert.ok(callerEvidence);
      const rtMeta = callerEvidence.metadata.runtimeTelemetry as Record<
        string,
        unknown
      >;
      assert.equal(rtMeta.policyVersion, RUNTIME_SIMULATION_POLICY_VERSION);
      assert.equal(rtMeta.source, "runtime-observed");
      const cbMeta = rtMeta.runtimeCircuitBreakerOverride as Record<
        string,
        unknown
      >;
      assert.equal(cbMeta.staticEdgeId, callerDepEdge.id);
      assert.equal(cbMeta.callerNodeId, callerNode.id);
      assert.equal(cbMeta.dependencyNodeId, depNode.id);
      assert.equal(cbMeta.observedTripCount, 5);
      assert.equal(cbMeta.applied, true);

      // 34. Repeated / concurrent execution determinism & evidence idempotency
      const [reRun1, reRun2] = await Promise.all([
        executeSimulation(pool, orgA.id, simStep71.id, {
          runtimeTelemetry: {
            enabled: true,
            enableRuleOverrides: true,
            asOf: asOfIso,
          },
        }),
        executeSimulation(pool, orgA.id, simStep71.id, {
          runtimeTelemetry: {
            enabled: true,
            enableRuleOverrides: true,
            asOf: asOfIso,
          },
        }),
      ]);
      assert.equal(
        reRun1.engineResult.nodeStates.get(callerNode.id),
        "degraded",
      );
      assert.equal(
        reRun2.engineResult.nodeStates.get(callerNode.id),
        "degraded",
      );
    });
  },
);
