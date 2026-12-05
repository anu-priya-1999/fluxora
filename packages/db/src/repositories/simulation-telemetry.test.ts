import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

import {
  DEFAULT_SIMULATION_RULE_TABLE,
  type SimulationGraphSnapshot,
} from "@fluxora/shared-types";

import { loadRootEnvFile } from "../cli/env.ts";
import {
  ensureRlsTestRole,
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "../testing/test-database.ts";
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
import { executeSimulation, runSimulationEngine } from "./simulation-engine.ts";
import {
  classifyObservationMetric,
  evaluateSimulationTelemetry,
  type SimulationObservationCandidate,
} from "./simulation-telemetry.ts";
import { createScenario, createSimulation } from "./simulation.ts";
import { createTelemetrySource } from "./telemetry.ts";
import { ingestTelemetryObservations } from "./telemetry-correlation.ts";

loadRootEnvFile();

const hasDatabase =
  (typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
    process.env.MIGRATOR_DATABASE_URL.length > 0) ||
  (typeof process.env.DATABASE_URL === "string" &&
    process.env.DATABASE_URL.length > 0);

const RLS_TEST_ROLE = "fluxora_rls_test";

const NODE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NODE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RUN_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SRC_ID = "11111111-1111-4111-8111-111111111111";
const REPO_ID = "22222222-2222-4222-8222-222222222222";
const EV_CORR = "33333333-3333-4333-8333-333333333333";

function makeCandidate(
  overrides: Partial<SimulationObservationCandidate> & { id: string },
): SimulationObservationCandidate {
  return {
    telemetrySourceId: SRC_ID,
    telemetrySourceStatus: "active",
    repositoryId: REPO_ID,
    nodeId: NODE_B,
    serviceName: "payments-service",
    metricName: "http.server.duration_ms",
    value: "750",
    signalType: "metric",
    metricKind: "gauge",
    traceId: null,
    spanId: null,
    spanStatusCode: null,
    observedAt: new Date("2026-11-30T11:50:00Z"),
    mappingConfidence: 0.95,
    correlationMatchType: "exact",
    correlationEvidenceId: EV_CORR,
    ...overrides,
  };
}

function makeSnapshot(): SimulationGraphSnapshot {
  return {
    analysisRunId: RUN_ID,
    nodes: [
      { id: NODE_A, name: "api-gateway", nodeType: "service", analysisRunId: RUN_ID },
      { id: NODE_B, name: "payments-service", nodeType: "service", analysisRunId: RUN_ID },
    ],
    edges: [
      {
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        sourceNodeId: NODE_A,
        targetNodeId: NODE_B,
        edgeType: "CALLS",
        metadata: {},
        confidence: 1.0,
        provenance: "static-analysis",
        analysisRunId: RUN_ID,
      },
    ],
  };
}

describe("Phase 10 Step 70: Pure Runtime Telemetry Eligibility & Simulation Integration", () => {
  const windowStart = new Date("2026-11-29T12:00:00Z");
  const windowEnd = new Date("2026-11-30T12:00:00Z");

  it("1. simulation without runtime telemetry behaves identically to static baseline", () => {
    const graph = makeSnapshot();
    const baseline = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "unavailable" },
      graph,
      ruleTable: DEFAULT_SIMULATION_RULE_TABLE,
    });
    const withEmptyTelemetry = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "unavailable" },
      graph,
      ruleTable: DEFAULT_SIMULATION_RULE_TABLE,
      runtimeTelemetry: new Map(),
    });

    assert.deepEqual(withEmptyTelemetry.results, baseline.results);
    assert.equal(withEmptyTelemetry.results[0]!.confidence, 0.9);
  });

  it("2. valid elevated latency observations enrich assumptions without changing simulation confidence or propagation", () => {
    const candidates = Array.from({ length: 5 }, (_, i) =>
      makeCandidate({
        id: `obs-lat-${i}`,
        metricName: "http.server.duration_ms",
        value: String(600 + i * 50),
        observedAt: new Date(`2026-11-30T11:5${i}:00Z`),
      }),
    );

    const evaluated = evaluateSimulationTelemetry({
      nodeIds: [NODE_B],
      observations: candidates,
      windowStart,
      windowEnd,
    });

    assert.equal(evaluated.summary.used_runtime_telemetry, true);
    const lat = evaluated.byNodeId.get(NODE_B)!.latency!;
    assert.equal(lat.status, "accepted");
    assert.equal(lat.unit, "ms");
    assert.equal(lat.value, 800);
    assert.equal(lat.sampleCount, 5);

    const graph = makeSnapshot();
    const baseline = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "latency" },
      graph,
    });
    const sim = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "latency" },
      graph,
      runtimeTelemetry: evaluated.byNodeId,
    });

    assert.deepEqual(sim.nodeStates, baseline.nodeStates);
    assert.equal(sim.results.length, baseline.results.length);
    const baselineGw = baseline.results.find((r) => r.nodeId === NODE_A)!;
    const gatewayResult = sim.results.find((r) => r.nodeId === NODE_A)!;
    assert.equal(gatewayResult.resultingState, baselineGw.resultingState);
    assert.equal(gatewayResult.ruleApplied, baselineGw.ruleApplied);
    assert.equal(gatewayResult.capped, baselineGw.capped);
    assert.equal(gatewayResult.confidence, baselineGw.confidence);
    assert.equal(gatewayResult.confidence, 0.9);
    assert.equal(gatewayResult.propagationPath.length, baselineGw.propagationPath.length);
    assert.equal(
      gatewayResult.propagationPath[1]!.confidence,
      baselineGw.propagationPath[1]!.confidence,
    );
    assert.ok(
      gatewayResult.assumptions.some((a) =>
        a.includes("observed elevated p95 latency (800 ms across 5 samples)"),
      ),
    );
  });

  it("3. valid elevated error-rate observations enrich assumptions without changing simulation confidence or propagation", () => {
    const candidates = Array.from({ length: 5 }, (_, i) =>
      makeCandidate({
        id: `obs-err-${i}`,
        metricName: "http.server.error_rate",
        value: "0.12",
        observedAt: new Date(`2026-11-30T11:5${i}:00Z`),
      }),
    );

    const evaluated = evaluateSimulationTelemetry({
      nodeIds: [NODE_B],
      observations: candidates,
      windowStart,
      windowEnd,
    });

    const err = evaluated.byNodeId.get(NODE_B)!.errorRate!;
    assert.equal(err.status, "accepted");
    assert.equal(err.unit, "ratio");
    assert.equal(err.value, 0.12);

    const graph = makeSnapshot();
    const baseline = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "unavailable" },
      graph,
    });
    const sim = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "unavailable" },
      graph,
      runtimeTelemetry: evaluated.byNodeId,
    });

    assert.deepEqual(sim.nodeStates, baseline.nodeStates);
    const baselineGw = baseline.results.find((r) => r.nodeId === NODE_A)!;
    const gatewayResult = sim.results.find((r) => r.nodeId === NODE_A)!;
    assert.equal(gatewayResult.resultingState, baselineGw.resultingState);
    assert.equal(gatewayResult.ruleApplied, baselineGw.ruleApplied);
    assert.equal(gatewayResult.capped, baselineGw.capped);
    assert.equal(gatewayResult.confidence, baselineGw.confidence);
    assert.equal(gatewayResult.confidence, 0.9);
    assert.ok(
      gatewayResult.assumptions.some((a) =>
        a.includes("observed elevated error rate (12.00% across 5 samples)"),
      ),
    );
  });

  it("3b. nominal accepted latency and error-rate observations preserve static rule outcome and confidence", () => {
    const candidates = [
      ...Array.from({ length: 5 }, (_, i) =>
        makeCandidate({
          id: `obs-nom-lat-${i}`,
          metricName: "http.server.duration_ms",
          value: String(80 + i * 10),
          observedAt: new Date(`2026-11-30T11:5${i}:00Z`),
        }),
      ),
      ...Array.from({ length: 5 }, (_, i) =>
        makeCandidate({
          id: `obs-nom-err-${i}`,
          metricName: "http.server.error_rate",
          value: "0.005",
          observedAt: new Date(`2026-11-30T11:5${i}:00Z`),
        }),
      ),
    ];

    const evaluated = evaluateSimulationTelemetry({
      nodeIds: [NODE_B],
      observations: candidates,
      windowStart,
      windowEnd,
    });
    assert.equal(evaluated.summary.used_runtime_telemetry, true);

    const graph = makeSnapshot();
    const baseline = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "unavailable" },
      graph,
    });
    const sim = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "unavailable" },
      graph,
      runtimeTelemetry: evaluated.byNodeId,
    });

    assert.deepEqual(sim.nodeStates, baseline.nodeStates);
    const baselineGw = baseline.results.find((r) => r.nodeId === NODE_A)!;
    const gatewayResult = sim.results.find((r) => r.nodeId === NODE_A)!;
    assert.equal(gatewayResult.resultingState, baselineGw.resultingState);
    assert.equal(gatewayResult.ruleApplied, baselineGw.ruleApplied);
    assert.equal(gatewayResult.capped, baselineGw.capped);
    assert.equal(gatewayResult.confidence, baselineGw.confidence);
    assert.ok(
      gatewayResult.assumptions.some((a) =>
        a.includes("observed nominal p95 latency (120 ms across 5 samples)"),
      ),
    );
    assert.ok(
      gatewayResult.assumptions.some((a) =>
        a.includes("observed nominal error rate (0.50% across 5 samples)"),
      ),
    );
  });

  it("4. rejects stale telemetry and falls back to static behavior", () => {
    const candidates = Array.from({ length: 5 }, (_, i) =>
      makeCandidate({
        id: `obs-stale-${i}`,
        observedAt: new Date(`2026-11-30T09:0${i}:00Z`), // > 1h older than windowEnd (12:00)
      }),
    );

    const evaluated = evaluateSimulationTelemetry({
      nodeIds: [NODE_B],
      observations: candidates,
      windowStart,
      windowEnd,
      maxStalenessMs: 60 * 60 * 1000,
    });

    assert.equal(evaluated.byNodeId.get(NODE_B)!.latency!.status, "rejected");
    assert.equal(evaluated.byNodeId.get(NODE_B)!.latency!.rejectionReason, "stale_telemetry");
    assert.equal(evaluated.summary.used_runtime_telemetry, false);

    const baseline = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "unavailable" },
      graph: makeSnapshot(),
    });
    const fallback = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "unavailable" },
      graph: makeSnapshot(),
      runtimeTelemetry: evaluated.byNodeId,
    });
    assert.deepEqual(fallback.results, baseline.results);
  });

  it("5. rejects insufficient samples", () => {
    const candidates = [
      makeCandidate({ id: "obs-1" }),
      makeCandidate({ id: "obs-2" }),
    ];

    const evaluated = evaluateSimulationTelemetry({
      nodeIds: [NODE_B],
      observations: candidates,
      windowStart,
      windowEnd,
      minSampleCount: 5,
    });

    assert.equal(evaluated.byNodeId.get(NODE_B)!.latency!.status, "rejected");
    assert.equal(
      evaluated.byNodeId.get(NODE_B)!.latency!.rejectionReason,
      "insufficient_samples",
    );
  });

  it("6. rejects invalid metric semantics and incompatible units", () => {
    assert.deepEqual(
      classifyObservationMetric("http.server.duration_ms", "metric", "sum"),
      { kind: "latency", eligible: false, reason: "invalid_metric_semantics" },
    );
    assert.deepEqual(
      classifyObservationMetric("http.server.duration_s", "metric", "gauge"),
      { kind: "latency", eligible: false, reason: "incompatible_unit" },
    );
    assert.deepEqual(
      classifyObservationMetric("error_count", "metric", "gauge"),
      { kind: "error_rate", eligible: false, reason: "incompatible_unit" },
    );
    assert.deepEqual(
      classifyObservationMetric("http.server.error_rate", "metric", "sum"),
      { kind: "error_rate", eligible: false, reason: "invalid_metric_semantics" },
    );
  });

  it("7. rejects low-confidence, ambiguous, and inactive-source mappings", () => {
    const lowConf = Array.from({ length: 5 }, (_, i) =>
      makeCandidate({ id: `lc-${i}`, mappingConfidence: 0.5 }),
    );
    const ambiguous = Array.from({ length: 5 }, (_, i) =>
      makeCandidate({
        id: `amb-${i}`,
        mappingConfidence: 0,
        correlationMatchType: "ambiguous",
      }),
    );
    const inactive = Array.from({ length: 5 }, (_, i) =>
      makeCandidate({ id: `in-${i}`, telemetrySourceStatus: "disabled" }),
    );

    const lowEval = evaluateSimulationTelemetry({
      nodeIds: [NODE_B],
      observations: lowConf,
      windowStart,
      windowEnd,
    });
    const ambEval = evaluateSimulationTelemetry({
      nodeIds: [NODE_B],
      observations: ambiguous,
      windowStart,
      windowEnd,
    });
    const inEval = evaluateSimulationTelemetry({
      nodeIds: [NODE_B],
      observations: inactive,
      windowStart,
      windowEnd,
    });

    assert.equal(lowEval.byNodeId.get(NODE_B)!.latency!.rejectionReason, "low_mapping_confidence");
    assert.equal(ambEval.byNodeId.get(NODE_B)!.latency!.rejectionReason, "ambiguous_mapping");
    assert.equal(inEval.byNodeId.get(NODE_B)!.latency!.rejectionReason, "inactive_telemetry_source");

    const baseline = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "unavailable" },
      graph: makeSnapshot(),
    });
    for (const evaluated of [lowEval, ambEval, inEval]) {
      const sim = runSimulationEngine({
        scenario: { targetNodeId: NODE_B, failureType: "unavailable" },
        graph: makeSnapshot(),
        runtimeTelemetry: evaluated.byNodeId,
      });
      assert.deepEqual(sim.results, baseline.results);
      assert.deepEqual(sim.nodeStates, baseline.nodeStates);
    }
  });

  it("8 & 10. missing metrics fall back to static, and identical inputs produce deterministic outputs", () => {
    const candidates = Array.from({ length: 5 }, (_, i) =>
      makeCandidate({ id: `det-${i}`, value: String(600 + i * 25) }),
    );
    const eval1 = evaluateSimulationTelemetry({
      nodeIds: [NODE_A, NODE_B],
      observations: candidates,
      windowStart,
      windowEnd,
    });
    const eval2 = evaluateSimulationTelemetry({
      nodeIds: [NODE_A, NODE_B],
      observations: [...candidates].reverse(),
      windowStart,
      windowEnd,
    });

    assert.equal(eval1.byNodeId.get(NODE_A)!.latency!.rejectionReason, "missing_metrics");
    assert.deepEqual(eval1.summary, eval2.summary);

    const sim1 = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "unavailable" },
      graph: makeSnapshot(),
      runtimeTelemetry: eval1.byNodeId,
    });
    const sim2 = runSimulationEngine({
      scenario: { targetNodeId: NODE_B, failureType: "unavailable" },
      graph: makeSnapshot(),
      runtimeTelemetry: eval2.byNodeId,
    });
    assert.deepEqual(sim1.results, sim2.results);
  });
});

describe.skipIf(!hasDatabase)(
  "Phase 10 Step 70: PostgreSQL Simulation Telemetry, Evidence & RLS Integration",
  () => {
    let dbSetup: IsolatedTestDatabaseResult;
    let pool: IsolatedTestDatabaseResult["pool"];
    let originalRoleEnv: string | undefined;

    beforeAll(async () => {
      originalRoleEnv = process.env.FLUXORA_DATABASE_ROLE;
      dbSetup = await setupIsolatedTestDatabase({
        dbName: "fluxora_test_sim_telemetry",
      });
      pool = dbSetup.pool;
      await ensureRlsTestRole(dbSetup.migratorPool, {
        types: ["public.repository_connection_status"],
        functions: [
          "public.fluxora_repository_in_current_tenant(uuid)",
          "public.fluxora_snapshot_in_current_tenant(uuid)",
          "public.fluxora_analysis_run_in_current_tenant(uuid)",
          "public.fluxora_pull_request_in_current_tenant(uuid)",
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
          "public.runtime_edge_enrichments",
          "public.jobs",
          "public.pull_requests",
          "public.pull_request_files",
          "public.impact_analyses",
          "public.scenarios",
          "public.simulations",
          "public.simulation_results",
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

    async function setupSimulationFixture(suffix: string) {
      const org = await createOrganization(dbSetup.migratorPool, {
        name: `Step70 Org ${suffix}`,
        planTier: "pro",
      });
      const repo = await createRepository(pool, {
        organizationId: org.id,
        githubRepoId: String(Math.floor(Math.random() * 1_000_000_000) + 10_000),
        name: `acme/step70-${suffix}`,
        defaultBranch: "main",
        connectionStatus: "active",
      });
      const sha = `${Date.now().toString(16).padStart(40, "0")}`;
      const commit = await createCommit(pool, {
        organizationId: org.id,
        repositoryId: repo.id,
        sha,
        author: "step70-test",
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
        sha256: "b".repeat(64),
        fileCount: 2,
        sizeBytes: "512",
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

      const staticEdgeEv = EvidenceWriter.createEdgeEvidence(
        org.id,
        run.id,
        {
          id: EvidenceWriter.generateDeterministicUuid(`edge:${run.id}:gw->pay`),
          organizationId: org.id,
          analysisRunId: run.id,
          sourceNodeId: nodeGateway.id,
          targetNodeId: nodePayments.id,
          edgeType: "CALLS",
          confidence: 1.0,
        },
        "services/api-gateway/client.ts",
        "api-gateway calls payments-service",
      );
      await createGraphEdge(pool, {
        organizationId: org.id,
        analysisRunId: run.id,
        sourceNodeId: nodeGateway.id,
        targetNodeId: nodePayments.id,
        edgeType: "CALLS",
        confidence: 1.0,
        provenance: "static-analysis",
        evidence: staticEdgeEv!,
      });

      const source = await createTelemetrySource(pool, {
        organizationId: org.id,
        repositoryId: repo.id,
        provider: "otel",
        connectionConfig: "enc:v1:step70-token",
        status: "active",
      });

      const scenario = await createScenario(pool, {
        organizationId: org.id,
        repositoryId: repo.id,
        name: `Payments Outage ${suffix}`,
        targetNodeId: nodePayments.id,
        failureType: "unavailable",
        parameters: {},
      });

      return { org, repo, run, nodeGateway, nodePayments, source, scenario };
    }

    it("9 & 11 & 12. executes runtime-informed simulation with distinguishable evidence, RLS isolation, and concurrent idempotency", async () => {
      const ctxA = await setupSimulationFixture("a");
      const ctxB = await setupSimulationFixture("b");

      const asOf = new Date("2026-11-30T12:00:00Z");

      // Ingest elevated latency + error_rate into Org A
      await ingestTelemetryObservations(pool, {
        organizationId: ctxA.org.id,
        telemetrySourceId: ctxA.source.id,
        enqueueEnrichment: false,
        observations: Array.from({ length: 5 }, (_, i) => ({
          serviceName: "payments-service",
          metricName: "http.server.duration_ms",
          value: String(700 + i * 25),
          observedAt: new Date(`2026-11-30T11:5${i}:00Z`),
          signalType: "metric" as const,
          metricKind: "gauge" as const,
        })),
      });

      // Ingest different telemetry into Org B (must never leak into Org A)
      await ingestTelemetryObservations(pool, {
        organizationId: ctxB.org.id,
        telemetrySourceId: ctxB.source.id,
        enqueueEnrichment: false,
        observations: Array.from({ length: 5 }, (_, i) => ({
          serviceName: "payments-service",
          metricName: "http.server.error_rate",
          value: "0.99",
          observedAt: new Date(`2026-11-30T11:5${i}:00Z`),
          signalType: "metric" as const,
          metricKind: "gauge" as const,
        })),
      });

      const simA1 = await createSimulation(pool, ctxA.org.id, {
        scenarioId: ctxA.scenario.id,
        analysisRunId: ctxA.run.id,
      });

      // Run concurrently twice on simA1 to verify idempotency
      const [res1, res2] = await Promise.all([
        executeSimulation(pool, ctxA.org.id, simA1.id, {
          runtimeTelemetry: {
            enabled: true,
            asOf: asOf.toISOString(),
          },
        }),
        executeSimulation(pool, ctxA.org.id, simA1.id, {
          runtimeTelemetry: {
            enabled: true,
            asOf: asOf.toISOString(),
          },
        }),
      ]);

      assert.equal(res1.runtimeTelemetrySummary?.used_runtime_telemetry, true);
      assert.equal(res2.runtimeTelemetrySummary?.used_runtime_telemetry, true);

      const gw1 = res1.savedResults.find((r) => r.nodeId === ctxA.nodeGateway.id)!;
      const pay1 = res1.savedResults.find((r) => r.nodeId === ctxA.nodePayments.id)!;
      assert.equal(gw1.confidence, 0.9);
      assert.ok(
        gw1.assumptions.some((a) =>
          a.includes("Runtime telemetry for payments-service observed elevated p95 latency (800 ms across 5 samples)"),
        ),
      );
      // Org B's 99% error rate must NOT appear in Org A's simulation
      assert.equal(
        gw1.assumptions.some((a) => a.includes("99.00%")),
        false,
      );

      // Verify evidence provenance attributes telemetry to the dependency node (payments-service)
      // that informed the causal decision, not the affected node (api-gateway), and distinguishes
      // runtime-observed simulation_state vs static graph_edge.
      const allEvidence = await listEvidenceForAnalysisRun(
        pool,
        ctxA.org.id,
        ctxA.run.id,
      );
      const simEv = allEvidence.find(
        (e) =>
          e.subjectType === "simulation_state" &&
          e.subjectId === gw1.id,
      );
      assert.ok(simEv);
      const rtMeta = simEv.metadata.runtimeTelemetry as Record<string, unknown>;
      assert.equal(rtMeta.source, "runtime-observed");
      assert.equal(rtMeta.usedRuntimeTelemetry, true);
      assert.equal(rtMeta.policyVersion, "runtime-simulation-v1");
      assert.equal(rtMeta.dependencyNodeId, ctxA.nodePayments.id);
      const nodeEval = rtMeta.nodeEvaluation as {
        nodeId: string;
        latency?: {
          supportingObservationIds: string[];
          supportingEvidenceIds: string[];
        };
      };
      assert.equal(nodeEval.nodeId, ctxA.nodePayments.id);
      assert.equal(nodeEval.latency?.supportingObservationIds.length, 5);
      assert.deepEqual(
        rtMeta.supportingObservationIds,
        nodeEval.latency?.supportingObservationIds,
      );
      assert.deepEqual(
        rtMeta.supportingEvidenceIds,
        nodeEval.latency?.supportingEvidenceIds,
      );

      // Seeded target node itself was not propagated via an edge, so its evidence remains static-assumption
      const targetEv = allEvidence.find(
        (e) =>
          e.subjectType === "simulation_state" &&
          e.subjectId === pay1.id,
      );
      assert.ok(targetEv);
      const targetRtMeta = targetEv.metadata.runtimeTelemetry as Record<string, unknown>;
      assert.equal(targetRtMeta.source, "static-assumption");
      assert.equal(targetRtMeta.usedRuntimeTelemetry, false);
      assert.equal(targetRtMeta.dependencyNodeId, undefined);
      assert.equal(targetRtMeta.nodeEvaluation, undefined);

      const staticEdgeEv = allEvidence.find((e) => e.subjectType === "graph_edge");
      assert.ok(staticEdgeEv);
      assert.equal(staticEdgeEv.metadata.runtimeTelemetry, undefined);
    });
  },
);
