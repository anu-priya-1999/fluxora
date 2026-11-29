import assert from "node:assert/strict";
import http from "node:http";
import { afterAll, beforeAll, describe, it } from "vitest";

import type {
  EvidenceRecord,
  GraphEdge,
  GraphNode,
  GraphQueryResponse,
  GraphTraversalOptions,
  GraphTraversalResult,
} from "@fluxora/shared-types";

import type { GraphQueryHandlerDependencies } from "./graph-query.ts";
import { createApiServer } from "./server.ts";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RUN_ID = "bbbbbbbb-1111-4111-8111-111111111111";
const NODE_GW = "11111111-2222-4222-8222-222222222222";
const NODE_PAY = "22222222-3333-4333-8333-333333333333";
const NODE_BILL = "33333333-4444-4444-8444-444444444444";
const EDGE_CORR = "eeeeeeee-1111-4111-8111-111111111111";
const EDGE_RUNTIME_ONLY = "eeeeeeee-2222-4222-8222-222222222222";
const EV_STATIC = "ffffffff-1111-4111-8111-111111111111";
const EV_RUNTIME_CORR = "ffffffff-2222-4222-8222-222222222222";
const EV_RUNTIME_ONLY = "ffffffff-3333-4333-8333-333333333333";
const ENRICHMENT_CORR_ID = "cccccccc-1111-4111-8111-111111111111";

describe("Phase 10 Step 69: Graph Query API Runtime Enrichment Contract", () => {
  let server: http.Server;
  let baseUrl: string;
  let capturedOptions: GraphTraversalOptions | null = null;

  const nodeGw: GraphNode = {
    id: NODE_GW,
    analysisRunId: RUN_ID,
    canonicalId: "svc:api-gateway",
    nodeType: "service",
    name: "api-gateway",
    path: "services/api-gateway",
    metadata: {},
    confidence: 1.0,
    createdAt: new Date("2026-11-29T10:00:00Z"),
  };
  const nodePay: GraphNode = {
    id: NODE_PAY,
    analysisRunId: RUN_ID,
    canonicalId: "svc:payments",
    nodeType: "service",
    name: "payments",
    path: "services/payments",
    metadata: {},
    confidence: 1.0,
    createdAt: new Date("2026-11-29T10:00:00Z"),
  };
  const nodeBill: GraphNode = {
    id: NODE_BILL,
    analysisRunId: RUN_ID,
    canonicalId: "svc:billing",
    nodeType: "service",
    name: "billing",
    path: "services/billing",
    metadata: {},
    confidence: 1.0,
    createdAt: new Date("2026-11-29T10:00:00Z"),
  };

  const corrEdge: GraphEdge = {
    id: EDGE_CORR,
    analysisRunId: RUN_ID,
    sourceNodeId: NODE_GW,
    targetNodeId: NODE_PAY,
    edgeType: "CALLS",
    confidence: 0.88,
    provenance: "runtime-observed",
    staticConfidence: 0.65,
    effectiveConfidence: 0.88,
    staticallyVerified: true,
    runtimeCorroborated: true,
    runtimeEvidenceCount: 5,
    lastObservedAt: new Date("2026-11-29T11:00:00Z"),
    evidenceIds: [EV_STATIC, EV_RUNTIME_CORR],
    metadata: { enrichmentId: ENRICHMENT_CORR_ID },
    createdAt: new Date("2026-11-29T10:00:00Z"),
  };

  const runtimeOnlyEdge: GraphEdge = {
    id: EDGE_RUNTIME_ONLY,
    analysisRunId: RUN_ID,
    sourceNodeId: NODE_PAY,
    targetNodeId: NODE_BILL,
    edgeType: "CALLS",
    confidence: 0.57,
    provenance: "runtime-observed",
    staticConfidence: null,
    effectiveConfidence: 0.57,
    staticallyVerified: false,
    runtimeCorroborated: false,
    runtimeEvidenceCount: 3,
    lastObservedAt: new Date("2026-11-29T11:05:00Z"),
    evidenceIds: [EV_RUNTIME_ONLY],
    metadata: { relationshipCategory: "runtime_only" },
    createdAt: new Date("2026-11-29T11:05:00Z"),
  };

  const evidence: EvidenceRecord[] = [
    {
      id: EV_STATIC,
      analysisRunId: RUN_ID,
      subjectType: "graph_edge",
      subjectId: EDGE_CORR,
      filePath: "services/api-gateway/client.ts",
      relationshipDescription: "Static HTTP call",
      confidence: 0.65,
      metadata: {},
      createdAt: new Date("2026-11-29T10:00:00Z"),
    },
    {
      id: EV_RUNTIME_CORR,
      analysisRunId: RUN_ID,
      subjectType: "runtime_edge_enrichment",
      subjectId: ENRICHMENT_CORR_ID,
      filePath: "runtime://otel/enrichment",
      relationshipDescription: "Runtime corroboration",
      confidence: 0.88,
      metadata: { matchedStaticEdgeId: EDGE_CORR },
      createdAt: new Date("2026-11-29T11:00:00Z"),
    },
    {
      id: EV_RUNTIME_ONLY,
      analysisRunId: RUN_ID,
      subjectType: "runtime_edge_enrichment",
      subjectId: EDGE_RUNTIME_ONLY,
      filePath: "runtime://otel/enrichment",
      relationshipDescription: "Runtime-only call",
      confidence: 0.57,
      metadata: { matchedStaticEdgeId: null },
      createdAt: new Date("2026-11-29T11:05:00Z"),
    },
  ];

  const deps: GraphQueryHandlerDependencies = {
    authenticateClerkToken: async () => "clerk-user-1",
    getClerkGithubIdentity: async () => ({
      ok: true,
      githubUserId: "12345",
      email: "dev@example.com",
      organizationName: "Acme",
    }),
    provisionGithubUser: async () => ({
      id: USER_ID,
      organizationId: ORG_ID,
      email: "dev@example.com",
      githubUserId: 12345,
      role: "owner",
      createdAt: new Date(),
    }),
    getUserById: async () => ({
      id: USER_ID,
      organizationId: ORG_ID,
      email: "dev@example.com",
      githubUserId: 12345,
      role: "owner",
      createdAt: new Date(),
    }),
    pool: {} as never,
    traverseGraph: async (_pool, options): Promise<GraphTraversalResult> => {
      capturedOptions = options;
      return {
        startNode: nodeGw,
        nodes: [
          { node: nodeGw, depth: 0, path: [NODE_GW] },
          { node: nodePay, depth: 1, path: [NODE_GW, NODE_PAY] },
          { node: nodeBill, depth: 2, path: [NODE_GW, NODE_PAY, NODE_BILL] },
        ],
        edges:
          options.includeRuntimeEnrichment === false
            ? [
                {
                  ...corrEdge,
                  confidence: 0.65,
                  provenance: "static-analysis",
                  staticConfidence: 0.65,
                  effectiveConfidence: 0.65,
                  staticallyVerified: true,
                  runtimeCorroborated: false,
                  runtimeEvidenceCount: 0,
                  lastObservedAt: null,
                },
              ]
            : [corrEdge, runtimeOnlyEdge],
        maxDepthReached: 2,
        evidence,
      };
    },
  };

  beforeAll(async () => {
    server = createApiServer({
      wsOptions: { autoStartListener: false },
      graphQueryDeps: deps,
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    if (typeof addr === "object" && addr) {
      baseUrl = `http://127.0.0.1:${addr.port}`;
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("exposes corroborated and runtime-only edge metadata and honors include_runtime_enrichment=false", async () => {
    const res = await fetch(`${baseUrl}/api/v1/graph/query`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-token",
      },
      body: JSON.stringify({
        analysis_run_id: RUN_ID,
        start_node_id: NODE_GW,
        include_evidence: true,
      }),
    });

    assert.equal(res.status, 200);
    const body = (await res.json()) as GraphQueryResponse;
    assert.equal(body.edges.length, 2);

    const apiCorr = body.edges.find((e) => e.id === EDGE_CORR)!;
    assert.equal(apiCorr.static_confidence, 0.65);
    assert.equal(apiCorr.effective_confidence, 0.88);
    assert.equal(apiCorr.statically_verified, true);
    assert.equal(apiCorr.runtime_corroborated, true);
    assert.equal(apiCorr.runtime_evidence_count, 5);
    assert.equal(apiCorr.last_observed_at, "2026-11-29T11:00:00.000Z");
    assert.deepEqual(apiCorr.evidence_ids, [EV_STATIC, EV_RUNTIME_CORR]);

    const apiRt = body.edges.find((e) => e.id === EDGE_RUNTIME_ONLY)!;
    assert.equal(apiRt.static_confidence, null);
    assert.equal(apiRt.effective_confidence, 0.57);
    assert.equal(apiRt.statically_verified, false);
    assert.equal(apiRt.runtime_corroborated, false);
    assert.equal(apiRt.provenance, "runtime-observed");

    assert.equal(body.evidence?.length, 3);

    // Opt-out via include_runtime_enrichment: false
    const resStatic = await fetch(`${baseUrl}/api/v1/graph/query`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-token",
      },
      body: JSON.stringify({
        analysis_run_id: RUN_ID,
        start_node_id: NODE_GW,
        include_runtime_enrichment: false,
      }),
    });
    assert.equal(resStatic.status, 200);
    assert.equal(capturedOptions?.includeRuntimeEnrichment, false);
    const staticBody = (await resStatic.json()) as GraphQueryResponse;
    assert.equal(staticBody.edges.length, 1);
    assert.equal(staticBody.edges[0]!.provenance, "static-analysis");
  });
});
