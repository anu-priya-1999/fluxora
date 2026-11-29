import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";
import type pg from "pg";
import type { GraphNode } from "@fluxora/shared-types";

import { loadRootEnvFile } from "../cli/env.ts";
import { DATABASE_ROLE_ENV, withTenant } from "../tenant.ts";
import { setupIsolatedTestDatabase } from "../testing/test-database.ts";
import { createOrganization } from "./organization.ts";
import { createRepository } from "./repository.ts";
import { createRepositorySnapshot } from "./repository-snapshot.ts";
import { EvidenceIntegrityError, EvidenceWriter, createAnalysisRun, createGraphNode } from "./graph.ts";
import {
  TelemetrySourceNotFoundError,
  createTelemetrySource,
  queryObservations,
  updateTelemetrySource,
} from "./telemetry.ts";
import {
  EXACT_MATCH_CONFIDENCE,
  NORMALIZED_MATCH_CONFIDENCE,
  TelemetrySourceInactiveError,
  correlateServiceNameToGraphNodes,
  ingestTelemetryObservations,
  normalizeServiceName,
} from "./telemetry-correlation.ts";

loadRootEnvFile();

const RLS_TEST_ROLE = "fluxora_rls_test";

const hasDatabase =
  (typeof process.env.FLUXORA_SCENARIO_TEST_DATABASE_URL === "string" &&
    process.env.FLUXORA_SCENARIO_TEST_DATABASE_URL.length > 0) ||
  (typeof process.env.FLUXORA_CLUSTER_LOCK_DATABASE_URL === "string" &&
    process.env.FLUXORA_CLUSTER_LOCK_DATABASE_URL.length > 0) ||
  (typeof process.env.DATABASE_URL === "string" && process.env.DATABASE_URL.length > 0);

function makeNode(overrides: Partial<GraphNode> & { id: string; name: string }): GraphNode {
  return {
    analysisRunId: "11111111-1111-4111-8111-111111111111",
    canonicalId: `svc:${overrides.name}`,
    nodeType: "service",
    path: `services/${overrides.name}`,
    metadata: {},
    confidence: 1.0,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("Step 68: Deterministic Service-Name Correlation (Unit)", () => {
  it("normalizes separators and casing deterministically", () => {
    assert.equal(normalizeServiceName("  Checkout_Service "), "checkout-service");
    assert.equal(normalizeServiceName("payments.api/v1"), "payments-api-v1");
    assert.equal(normalizeServiceName("billing--worker"), "billing-worker");
  });

  it("returns exact match with 0.95 confidence", () => {
    const nodes = [
      makeNode({ id: "00000000-0000-4000-8000-000000000001", name: "checkout-service" }),
      makeNode({ id: "00000000-0000-4000-8000-000000000002", name: "payment-service" }),
    ];
    const result = correlateServiceNameToGraphNodes("checkout-service", nodes);
    assert.equal(result.matchType, "exact");
    assert.equal(result.nodeId, "00000000-0000-4000-8000-000000000001");
    assert.equal(result.confidence, EXACT_MATCH_CONFIDENCE);
    assert.deepEqual(result.candidateNodeIds, ["00000000-0000-4000-8000-000000000001"]);
  });

  it("returns normalized match with 0.75 confidence when exact match is absent", () => {
    const nodes = [
      makeNode({ id: "00000000-0000-4000-8000-000000000001", name: "checkout-service" }),
    ];
    const result = correlateServiceNameToGraphNodes("Checkout_Service", nodes);
    assert.equal(result.matchType, "normalized");
    assert.equal(result.nodeId, "00000000-0000-4000-8000-000000000001");
    assert.equal(result.confidence, NORMALIZED_MATCH_CONFIDENCE);
  });

  it("returns ambiguous with null nodeId and 0 confidence when multiple nodes match", () => {
    const nodes = [
      makeNode({ id: "00000000-0000-4000-8000-000000000001", name: "auth-service" }),
      makeNode({ id: "00000000-0000-4000-8000-000000000002", name: "Auth_Service" }),
    ];
    const result = correlateServiceNameToGraphNodes("auth.service", nodes);
    assert.equal(result.matchType, "ambiguous");
    assert.equal(result.nodeId, null);
    assert.equal(result.confidence, 0);
    assert.deepEqual(result.candidateNodeIds, [
      "00000000-0000-4000-8000-000000000001",
      "00000000-0000-4000-8000-000000000002",
    ]);
  });

  it("returns unmatched when no eligible service node matches", () => {
    const nodes = [
      makeNode({ id: "00000000-0000-4000-8000-000000000001", name: "billing-service" }),
    ];
    const result = correlateServiceNameToGraphNodes("inventory-service", nodes);
    assert.equal(result.matchType, "unmatched");
    assert.equal(result.nodeId, null);
    assert.equal(result.confidence, 0);
    assert.deepEqual(result.candidateNodeIds, []);
  });
});

async function ensureRlsTestRoleForCorrelation(pool: pg.Pool): Promise<void> {
  await pool.query(`
    DO $$
    BEGIN
      CREATE ROLE fluxora_rls_test
        NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOLOGIN NOBYPASSRLS;
    EXCEPTION
      WHEN duplicate_object THEN NULL;
    END
    $$;
  `);

  await pool.query(`GRANT fluxora_rls_test TO CURRENT_USER`);
  await pool.query(`GRANT USAGE ON SCHEMA public TO fluxora_rls_test`);
  await pool.query(`GRANT EXECUTE ON FUNCTION public.fluxora_current_org_id() TO fluxora_rls_test`);
  await pool.query(`GRANT EXECUTE ON FUNCTION public.fluxora_repository_in_current_tenant(uuid) TO fluxora_rls_test`);
  await pool.query(`GRANT EXECUTE ON FUNCTION public.fluxora_snapshot_in_current_tenant(uuid) TO fluxora_rls_test`);
  await pool.query(`GRANT EXECUTE ON FUNCTION public.fluxora_analysis_run_in_current_tenant(uuid) TO fluxora_rls_test`);
  await pool.query(`GRANT EXECUTE ON FUNCTION public.fluxora_set_observation_repository_id() TO fluxora_rls_test`);
  await pool.query(`GRANT EXECUTE ON FUNCTION public.fluxora_prevent_observation_lineage_mutation() TO fluxora_rls_test`);
  await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.telemetry_sources TO fluxora_rls_test`);
  await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.observations TO fluxora_rls_test`);
  await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.evidence TO fluxora_rls_test`);
  await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.jobs TO fluxora_rls_test`);
  await pool.query(`GRANT SELECT ON TABLE public.repositories, public.repository_snapshots, public.analysis_runs, public.graph_nodes TO fluxora_rls_test`);
}

describe.skipIf(!hasDatabase)("Step 68: Telemetry Ingestion & Correlation (DB Integration)", () => {
  let pool: pg.Pool;
  let teardownDb: () => Promise<void>;
  let originalRoleEnv: string | undefined;
  const suffix = Math.random().toString(36).substring(2, 8);

  let orgA: { id: string };
  let orgB: { id: string };
  let repoA1: { id: string };
  let repoA2: { id: string };
  let repoNoRun: { id: string };
  let runA1: { id: string };
  let nodeExact: GraphNode;
  let nodeNormalized: GraphNode;
  let sourceA1: { id: string };
  let sourceNoRun: { id: string };
  let sourceDisabled: { id: string };

  beforeAll(async () => {
    const dbSetup = await setupIsolatedTestDatabase({ dbName: "fluxora_test_telemetry_corr" });
    pool = dbSetup.pool;
    teardownDb = dbSetup.teardown;

    await ensureRlsTestRoleForCorrelation(pool);

    orgA = await createOrganization(pool, { name: `OrgA-${suffix}` });
    orgB = await createOrganization(pool, { name: `OrgB-${suffix}` });

    repoA1 = await createRepository(pool, {
      organizationId: orgA.id,
      githubRepoId: "910001",
      name: `org-a/repo-1-${suffix}`,
      defaultBranch: "main",
    });
    repoA2 = await createRepository(pool, {
      organizationId: orgA.id,
      githubRepoId: "910002",
      name: `org-a/repo-2-${suffix}`,
      defaultBranch: "main",
    });
    repoNoRun = await createRepository(pool, {
      organizationId: orgA.id,
      githubRepoId: "910003",
      name: `org-a/repo-norun-${suffix}`,
      defaultBranch: "main",
    });

    const snapA1 = await createRepositorySnapshot(pool, {
      organizationId: orgA.id,
      repositoryId: repoA1.id,
      commitSha: "a".repeat(40),
      ref: "refs/heads/main",
      storageUri: "s3://snapshots/corr-a1",
      sha256: "a".repeat(64),
      fileCount: 5,
      sizeBytes: "1024",
    });
    runA1 = await createAnalysisRun(pool, {
      organizationId: orgA.id,
      snapshotId: snapA1.id,
      status: "completed",
    });

    const snapA2 = await createRepositorySnapshot(pool, {
      organizationId: orgA.id,
      repositoryId: repoA2.id,
      commitSha: "b".repeat(40),
      ref: "refs/heads/main",
      storageUri: "s3://snapshots/corr-a2",
      sha256: "b".repeat(64),
      fileCount: 5,
      sizeBytes: "1024",
    });
    const runA2 = await createAnalysisRun(pool, {
      organizationId: orgA.id,
      snapshotId: snapA2.id,
      status: "completed",
    });

    nodeExact = await createGraphNode(pool, {
      organizationId: orgA.id,
      analysisRunId: runA1.id,
      canonicalId: "svc:checkout-service",
      nodeType: "service",
      name: "checkout-service",
      path: "services/checkout/index.ts",
    });
    nodeNormalized = await createGraphNode(pool, {
      organizationId: orgA.id,
      analysisRunId: runA1.id,
      canonicalId: "app:payment-gateway",
      nodeType: "application",
      name: "payment-gateway",
      path: "apps/payment/index.ts",
    });
    // Ambiguous pair
    await createGraphNode(pool, {
      organizationId: orgA.id,
      analysisRunId: runA1.id,
      canonicalId: "svc:ambig-1",
      nodeType: "service",
      name: "worker-api",
    });
    await createGraphNode(pool, {
      organizationId: orgA.id,
      analysisRunId: runA1.id,
      canonicalId: "svc:ambig-2",
      nodeType: "service",
      name: "Worker_API",
    });
    // Module node should not be matched as a service
    await createGraphNode(pool, {
      organizationId: orgA.id,
      analysisRunId: runA1.id,
      canonicalId: "mod:helper-lib",
      nodeType: "module",
      name: "helper-lib",
    });
    // Cross-repository node in repoA2 must never be matched for repoA1
    await createGraphNode(pool, {
      organizationId: orgA.id,
      analysisRunId: runA2.id,
      canonicalId: "svc:other-repo-svc",
      nodeType: "service",
      name: "other-repo-svc",
    });

    sourceA1 = await createTelemetrySource(pool, {
      organizationId: orgA.id,
      repositoryId: repoA1.id,
      provider: "otel",
      connectionConfig: "enc:v1:synthetic-otel-a1",
      status: "active",
    });
    sourceNoRun = await createTelemetrySource(pool, {
      organizationId: orgA.id,
      repositoryId: repoNoRun.id,
      provider: "otel",
      connectionConfig: "enc:v1:synthetic-otel-norun",
      status: "active",
    });
    sourceDisabled = await createTelemetrySource(pool, {
      organizationId: orgA.id,
      repositoryId: repoA1.id,
      provider: "otel",
      connectionConfig: "enc:v1:synthetic-otel-disabled",
      status: "disabled",
    });

    originalRoleEnv = process.env[DATABASE_ROLE_ENV];
    process.env[DATABASE_ROLE_ENV] = RLS_TEST_ROLE;
  });

  afterAll(async () => {
    if (originalRoleEnv === undefined) {
      delete process.env[DATABASE_ROLE_ENV];
    } else {
      process.env[DATABASE_ROLE_ENV] = originalRoleEnv;
    }
    await teardownDb?.();
  });

  it("correlates exact, normalized, ambiguous, unmatched, and cross-repo services with EvidenceWriter provenance", async () => {
    const observedAt = new Date("2026-11-28T10:00:00.000Z");
    const result = await ingestTelemetryObservations(pool, {
      organizationId: orgA.id,
      telemetrySourceId: sourceA1.id,
      observations: [
        {
          serviceName: "checkout-service",
          metricName: "http.server.duration",
          value: "12.345",
          observedAt,
          signalType: "metric",
        },
        {
          serviceName: "Payment_Gateway",
          metricName: "trace.span.duration_ms",
          value: "45.5",
          observedAt,
          signalType: "trace",
        },
        {
          serviceName: "worker.api",
          metricName: "queue.depth",
          value: "7",
          observedAt,
          signalType: "metric",
        },
        {
          serviceName: "other-repo-svc",
          metricName: "cpu.usage",
          value: "0.42",
          observedAt,
          signalType: "metric",
        },
        {
          serviceName: "helper-lib",
          metricName: "calls.total",
          value: "1",
          observedAt,
          signalType: "metric",
        },
      ],
    });

    assert.equal(result.analysisRunId, runA1.id);
    assert.equal(result.observations.length, 5);
    assert.equal(result.observations[0]?.nodeId, nodeExact.id);
    assert.equal(result.observations[1]?.nodeId, nodeNormalized.id);
    assert.equal(result.observations[2]?.nodeId, null);
    assert.equal(result.observations[3]?.nodeId, null);
    assert.equal(result.observations[4]?.nodeId, null);

    const bySvc = new Map(
      result.correlations.map((c) => [c.correlation.serviceName, c.correlation]),
    );
    assert.equal(bySvc.get("checkout-service")?.matchType, "exact");
    assert.equal(bySvc.get("checkout-service")?.confidence, EXACT_MATCH_CONFIDENCE);
    assert.equal(bySvc.get("Payment_Gateway")?.matchType, "normalized");
    assert.equal(bySvc.get("Payment_Gateway")?.confidence, NORMALIZED_MATCH_CONFIDENCE);
    assert.equal(bySvc.get("worker.api")?.matchType, "ambiguous");
    assert.equal(bySvc.get("worker.api")?.confidence, 0);
    assert.equal(bySvc.get("other-repo-svc")?.matchType, "unmatched");
    assert.equal(bySvc.get("helper-lib")?.matchType, "unmatched");

    // Verify Evidence rows persisted with runtime-observed provenance
    const evidenceRows = await withTenant(pool, orgA.id, async (client) => {
      const res = await client.query<{
        id: string;
        subject_type: string;
        subject_id: string;
        confidence: number;
        metadata: Record<string, unknown>;
      }>(
        `SELECT id, subject_type, subject_id, confidence, metadata
         FROM public.evidence
         WHERE analysis_run_id = $1::uuid AND subject_type = 'telemetry_correlation'`,
        [runA1.id],
      );
      return res.rows;
    });
    assert.equal(evidenceRows.length, 5);
    const exactEv = evidenceRows.find((r) => r.subject_id === nodeExact.id);
    assert.ok(exactEv);
    assert.equal(exactEv.confidence, EXACT_MATCH_CONFIDENCE);
    assert.equal(exactEv.metadata.provenance, "runtime-observed");
    assert.equal(exactEv.metadata.inferred, true);
  });

  it("handles repositories with no eligible AnalysisRun by persisting unmapped observations", async () => {
    const result = await ingestTelemetryObservations(pool, {
      organizationId: orgA.id,
      telemetrySourceId: sourceNoRun.id,
      observations: [
        {
          serviceName: "checkout-service",
          metricName: "trace.span.error",
          value: "0",
          observedAt: new Date("2026-11-28T10:05:00.000Z"),
          signalType: "trace",
        },
      ],
    });

    assert.equal(result.analysisRunId, null);
    assert.equal(result.observations.length, 1);
    assert.equal(result.observations[0]?.nodeId, null);
    assert.equal(result.correlations[0]?.correlation.matchType, "no_graph_snapshot");
    assert.equal(result.correlations[0]?.correlation.evidenceId, null);
  });

  it("rejects cross-tenant ingestion via RLS and rejects disabled sources", async () => {
    await assert.rejects(
      () =>
        ingestTelemetryObservations(pool, {
          organizationId: orgB.id,
          telemetrySourceId: sourceA1.id,
          observations: [
            {
              serviceName: "checkout-service",
              metricName: "m1",
              value: "1",
              observedAt: new Date("2026-11-28T10:10:00.000Z"),
              signalType: "metric",
            },
          ],
        }),
      TelemetrySourceNotFoundError,
    );

    await assert.rejects(
      () =>
        ingestTelemetryObservations(pool, {
          organizationId: orgA.id,
          telemetrySourceId: sourceDisabled.id,
          observations: [],
        }),
      TelemetrySourceInactiveError,
    );

    // Also test transitioning to active allows ingestion
    await updateTelemetrySource(pool, orgA.id, sourceDisabled.id, { status: "active" });
    const queried = await queryObservations(pool, {
      organizationId: orgA.id,
      telemetrySourceId: sourceNoRun.id,
    });
    assert.equal(queried.length, 1);
  });

  it("preserves at-least-once observation delivery without mutating existing correlation evidence", async () => {
    const sourceDup = await createTelemetrySource(pool, {
      organizationId: orgA.id,
      repositoryId: repoA1.id,
      provider: "otel",
      connectionConfig: "enc:v1:synthetic-otel-dup",
      status: "active",
    });

    const observedAt = new Date("2026-11-28T11:00:00.000Z");
    const batch1 = {
      organizationId: orgA.id,
      telemetrySourceId: sourceDup.id,
      observations: [
        {
          serviceName: "checkout-service",
          metricName: "http.server.requests",
          value: "1",
          observedAt,
          signalType: "metric" as const,
          metricKind: "sum" as const,
          aggregationTemporality: "delta" as const,
          isMonotonic: true,
        },
      ],
    };
    const batch2 = {
      organizationId: orgA.id,
      telemetrySourceId: sourceDup.id,
      observations: [
        {
          serviceName: "checkout-service",
          metricName: "http.server.requests",
          value: "1",
          observedAt,
          signalType: "metric" as const,
          metricKind: "sum" as const,
          aggregationTemporality: "delta" as const,
          isMonotonic: true,
        },
        {
          serviceName: "checkout-service",
          metricName: "http.server.requests",
          value: "2",
          observedAt: new Date("2026-11-28T11:01:00.000Z"),
          signalType: "metric" as const,
          metricKind: "sum" as const,
          aggregationTemporality: "delta" as const,
          isMonotonic: true,
        },
      ],
    };

    const first = await ingestTelemetryObservations(pool, batch1);
    const second = await ingestTelemetryObservations(pool, batch2);

    assert.equal(first.observations.length, 1);
    assert.equal(second.observations.length, 2);
    assert.notEqual(first.observations[0]!.id, second.observations[0]!.id);

    const firstEvId = first.correlations[0]?.correlation.evidenceId;
    const secondEvId = second.correlations[0]?.correlation.evidenceId;
    assert.ok(firstEvId);
    assert.equal(firstEvId, secondEvId);

    const storedObservations = await queryObservations(pool, {
      organizationId: orgA.id,
      telemetrySourceId: sourceDup.id,
    });
    assert.equal(storedObservations.length, 3);

    const evidenceRows = await withTenant(pool, orgA.id, async (client) => {
      const res = await client.query<{
        id: string;
        confidence: number;
        relationship_description: string;
        metadata: Record<string, unknown>;
      }>(
        `SELECT id, confidence, relationship_description, metadata
         FROM public.evidence
         WHERE id = $1::uuid`,
        [firstEvId],
      );
      return res.rows;
    });
    assert.equal(evidenceRows.length, 1);
    const originalEv = evidenceRows[0]!;

    // Attempting to write different content under the same deterministic ID must fail
    // with EvidenceIntegrityError and leave the existing evidence row untouched.
    const tampered = EvidenceWriter.createTelemetryCorrelationEvidence({
      organizationId: orgA.id,
      analysisRunId: runA1.id,
      telemetrySourceId: sourceDup.id,
      repositoryId: repoA1.id,
      serviceName: "checkout-service",
      normalizedServiceName: "checkout-service",
      matchType: "exact",
      nodeId: nodeExact.id,
      nodeName: nodeExact.name,
      nodeType: nodeExact.nodeType,
      canonicalId: nodeExact.canonicalId,
      filePath: nodeExact.path,
      confidence: 0.5,
      candidateNodeIds: [nodeExact.id],
      id: firstEvId,
    });

    await assert.rejects(
      () => EvidenceWriter.writeEvidence(pool, tampered),
      EvidenceIntegrityError,
    );

    const afterAttempt = await withTenant(pool, orgA.id, async (client) => {
      const res = await client.query<{
        confidence: number;
        relationship_description: string;
        metadata: Record<string, unknown>;
      }>(
        `SELECT confidence, relationship_description, metadata
         FROM public.evidence
         WHERE id = $1::uuid`,
        [firstEvId],
      );
      return res.rows[0];
    });
    assert.equal(afterAttempt?.confidence, originalEv.confidence);
    assert.equal(afterAttempt?.relationship_description, originalEv.relationship_description);
    assert.deepEqual(afterAttempt?.metadata, originalEv.metadata);
  });

  it("preserves metric semantics and trace topology across PostgreSQL insert and read", async () => {
    const sourceSemantics = await createTelemetrySource(pool, {
      organizationId: orgA.id,
      repositoryId: repoA1.id,
      provider: "otel",
      connectionConfig: "enc:v1:synthetic-otel-semantics",
      status: "active",
    });

    const tStart = new Date("2026-11-28T12:00:00.000Z");
    const tEnd = new Date("2026-11-28T12:00:00.050Z");

    await ingestTelemetryObservations(pool, {
      organizationId: orgA.id,
      telemetrySourceId: sourceSemantics.id,
      observations: [
        {
          serviceName: "checkout-service",
          metricName: "process.cpu.utilization",
          value: "0.75",
          observedAt: tStart,
          signalType: "metric",
          metricKind: "gauge",
        },
        {
          serviceName: "checkout-service",
          metricName: "http.server.requests",
          value: "12",
          observedAt: tStart,
          signalType: "metric",
          metricKind: "sum",
          aggregationTemporality: "delta",
          isMonotonic: true,
        },
        {
          serviceName: "checkout-service",
          metricName: "queue.items",
          value: "42",
          observedAt: tStart,
          signalType: "metric",
          metricKind: "sum",
          aggregationTemporality: "cumulative",
          isMonotonic: false,
        },
        {
          serviceName: "unmatched-edge-service",
          metricName: "trace.span.duration_ms",
          value: "50",
          observedAt: tEnd,
          signalType: "trace",
          traceId: "5b8aa5a2d2c872e8321cf37308d69df2",
          spanId: "051581bf3cb55c13",
          parentSpanId: "0011223344556677",
          spanKind: "client",
          spanStatusCode: "error",
          spanStatusMessage: "upstream timeout",
          startTime: tStart,
          endTime: tEnd,
        },
      ],
    });

    const readBack = await queryObservations(pool, {
      organizationId: orgA.id,
      telemetrySourceId: sourceSemantics.id,
    });
    assert.equal(readBack.length, 4);

    const gaugeRow = readBack.find((r) => r.metricName === "process.cpu.utilization");
    assert.equal(gaugeRow?.signalType, "metric");
    assert.equal(gaugeRow?.metricKind, "gauge");
    assert.equal(gaugeRow?.aggregationTemporality, null);
    assert.equal(gaugeRow?.isMonotonic, null);
    assert.equal(gaugeRow?.serviceName, "checkout-service");

    const deltaSumRow = readBack.find((r) => r.metricName === "http.server.requests");
    assert.equal(deltaSumRow?.metricKind, "sum");
    assert.equal(deltaSumRow?.aggregationTemporality, "delta");
    assert.equal(deltaSumRow?.isMonotonic, true);

    const cumSumRow = readBack.find((r) => r.metricName === "queue.items");
    assert.equal(cumSumRow?.metricKind, "sum");
    assert.equal(cumSumRow?.aggregationTemporality, "cumulative");
    assert.equal(cumSumRow?.isMonotonic, false);

    const traceRow = readBack.find((r) => r.metricName === "trace.span.duration_ms");
    assert.equal(traceRow?.signalType, "trace");
    assert.equal(traceRow?.nodeId, null);
    assert.equal(traceRow?.serviceName, "unmatched-edge-service");
    assert.equal(traceRow?.traceId, "5b8aa5a2d2c872e8321cf37308d69df2");
    assert.equal(traceRow?.spanId, "051581bf3cb55c13");
    assert.equal(traceRow?.parentSpanId, "0011223344556677");
    assert.equal(traceRow?.spanKind, "client");
    assert.equal(traceRow?.spanStatusCode, "error");
    assert.equal(traceRow?.spanStatusMessage, "upstream timeout");
    assert.equal(traceRow?.startTime?.toISOString(), tStart.toISOString());
    assert.equal(traceRow?.endTime?.toISOString(), tEnd.toISOString());
  });
});
