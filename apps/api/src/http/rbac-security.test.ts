import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type pg from "pg";

import { handleChatQuery } from "./chat-query.ts";
import { handleCompleteGithubInstallation } from "./github-installations.ts";
import {
  handleAnalyzePullRequestImpact,
  handleGetImpactAnalysis,
} from "./impact-analysis.ts";
import { handleConnectRepository } from "./repositories.ts";
import { handleDummyTelemetry } from "./server.ts";
import { handleCreateScenario, handleRunScenario } from "./simulation.ts";
import { handleTelemetryIngest } from "./telemetry-ingest.ts";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "12121212-1212-4121-8121-121212121212";
const TARGET_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = "33333333-3333-4333-8333-333333333333";

function makeReq(body: unknown, headers: Record<string, string> = {}): IncomingMessage {
  const stream = Readable.from([JSON.stringify(body)]) as unknown as IncomingMessage;
  stream.headers = {
    authorization: "Bearer test-token",
    "content-type": "application/json",
    ...headers,
  };
  return stream;
}

function captureRes() {
  let statusCode = 0;
  let body: unknown = null;
  const sendJson = (_res: ServerResponse, status: number, payload: unknown) => {
    statusCode = status;
    body = payload;
  };
  return {
    res: {} as ServerResponse,
    sendJson,
    getStatus: () => statusCode,
    getBody: () => body as Record<string, unknown>,
  };
}

function makeRoleDeps(role: "owner" | "admin" | "member" | "viewer") {
  return {
    pool: {} as pg.Pool,
    authenticateClerkToken: vi.fn().mockResolvedValue(`clerk_${role}_1`),
    getClerkGithubIdentity: vi.fn().mockResolvedValue({
      ok: true,
      githubUserId: "99999",
      email: `${role}@example.com`,
      organizationName: `${role}-org`,
    }),
    provisionGithubUser: vi.fn().mockResolvedValue({
      id: USER_ID,
      organizationId: ORG_ID,
    }),
    getUserById: vi.fn().mockResolvedValue({
      id: USER_ID,
      organizationId: ORG_ID,
      githubUserId: "99999",
      email: `${role}@example.com`,
      role,
      createdAt: new Date(),
    }),
  };
}

function makeViewerDeps() {
  return makeRoleDeps("viewer");
}

describe("API RBAC enforcement (Step 75)", () => {
  it("rejects viewer role with 403 on POST /api/v1/pull-requests/:id/analyze-impact", async () => {
    const cap = captureRes();
    await handleAnalyzePullRequestImpact(
      makeReq({}),
      cap.res,
      TARGET_ID,
      cap.sendJson,
      makeViewerDeps() as never,
    );
    expect(cap.getStatus()).toBe(403);
    expect((cap.getBody()["error"] as Record<string, unknown>)["code"]).toBe(
      "insufficient_role",
    );
  });

  it("rejects viewer role with 403 on POST /api/v1/scenarios", async () => {
    const cap = captureRes();
    await handleCreateScenario(
      makeReq({
        name: "test",
        repository_id: TARGET_ID,
        analysis_run_id: RUN_ID,
        target_node_id: TARGET_ID,
        failure_type: "service_down",
      }),
      cap.res,
      cap.sendJson,
      makeViewerDeps() as never,
    );
    expect(cap.getStatus()).toBe(403);
    expect((cap.getBody()["error"] as Record<string, unknown>)["code"]).toBe(
      "insufficient_role",
    );
  });

  it("rejects viewer role with 403 on POST /api/v1/scenarios/:id/run", async () => {
    const cap = captureRes();
    await handleRunScenario(
      makeReq({}),
      cap.res,
      TARGET_ID,
      cap.sendJson,
      makeViewerDeps() as never,
    );
    expect(cap.getStatus()).toBe(403);
    expect((cap.getBody()["error"] as Record<string, unknown>)["code"]).toBe(
      "insufficient_role",
    );
  });

  it("allows viewer role on read-only GET /api/v1/impact-analyses/:id", async () => {
    const cap = captureRes();
    const viewerDeps = {
      ...makeViewerDeps(),
      getImpactAnalysisById: vi.fn().mockResolvedValue({
        id: TARGET_ID,
        organizationId: ORG_ID,
        pullRequestId: TARGET_ID,
        analysisRunId: RUN_ID,
        status: "completed",
        directImpact: [],
        downstreamImpact: [],
        affectedApis: [],
        affectedEvents: [],
        affectedServices: [],
        workflowImpactSummary: [],
        unresolvedFiles: [],
        truncated: false,
        truncationReason: null,
        maxDepthReached: 0,
        executionMetrics: {
          totalSeedNodes: 0,
          totalAffectedNodes: 0,
          totalEdgesTraversed: 0,
          durationMs: 0,
        },
        createdAt: new Date(),
      }),
    };
    await handleGetImpactAnalysis(
      makeReq({}),
      cap.res,
      TARGET_ID,
      cap.sendJson,
      viewerDeps as never,
    );
    expect(cap.getStatus()).toBe(200);
  });

  it("rejects viewer role with 403 on POST /api/v1/chat/query before body parsing or DB writes", async () => {
    const cap = captureRes();
    const saveAIAnalysis = vi.fn();
    const enqueueJob = vi.fn();
    await handleChatQuery(
      makeReq({
        repository_id: TARGET_ID,
        analysis_run_id: RUN_ID,
        question: "What breaks if auth goes down?",
      }),
      cap.res,
      cap.sendJson,
      {
        ...makeViewerDeps(),
        saveAIAnalysis,
        enqueueJob,
      } as never,
    );
    expect(cap.getStatus()).toBe(403);
    expect((cap.getBody()["error"] as Record<string, unknown>)["code"]).toBe(
      "insufficient_role",
    );
    expect(saveAIAnalysis).not.toHaveBeenCalled();
    expect(enqueueJob).not.toHaveBeenCalled();
  });

  for (const role of ["member", "viewer"] as const) {
    it(`rejects ${role} role with 403 on POST /api/v1/telemetry/sources/:id/ingest`, async () => {
      const cap = captureRes();
      await handleTelemetryIngest(
        makeReq({ resourceSpans: [] }),
        cap.res,
        TARGET_ID,
        cap.sendJson,
        makeRoleDeps(role) as never,
      );
      expect(cap.getStatus()).toBe(403);
      expect(cap.getBody()["code"]).toBe(7);
    });

    it(`rejects ${role} role with 403 on POST /api/v1/repositories/connect`, async () => {
      const cap = captureRes();
      const connectRepository = vi.fn();
      await handleConnectRepository(
        makeReq({
          github_installation_id: "12345",
          repo_full_name: "org/repo",
          ref: "main",
        }),
        cap.res,
        {
          appId: "1",
          privateKeyPem: "unused",
          apiBaseUrl: "https://api.github.com",
          webhookSecret: "unused",
        } as never,
        cap.sendJson,
        {
          ...makeRoleDeps(role),
          connectRepository,
        },
      );
      expect(cap.getStatus()).toBe(403);
      expect((cap.getBody()["error"] as Record<string, unknown>)["code"]).toBe(
        "insufficient_role",
      );
      expect(connectRepository).not.toHaveBeenCalled();
    });

    it(`rejects ${role} role with 403 on POST /api/v1/github/installations/complete`, async () => {
      const cap = captureRes();
      const completeInstallation = vi.fn();
      await handleCompleteGithubInstallation(
        makeReq({ github_installation_id: "12345" }),
        cap.res,
        {
          appId: "1",
          privateKeyPem: "unused",
          apiBaseUrl: "https://api.github.com",
          webhookSecret: "unused",
        } as never,
        cap.sendJson,
        {
          ...makeRoleDeps(role),
          completeInstallation,
        },
      );
      expect(cap.getStatus()).toBe(403);
      expect((cap.getBody()["error"] as Record<string, unknown>)["code"]).toBe(
        "insufficient_role",
      );
      expect(completeInstallation).not.toHaveBeenCalled();
    });
  }

  it("fails with 500 when durable audit logging fails during GitHub installation completion", async () => {
    const cap = captureRes();
    await handleCompleteGithubInstallation(
      makeReq({ github_installation_id: "12345" }),
      cap.res,
      {
        appId: "1",
        privateKeyPem: "unused",
        apiBaseUrl: "https://api.github.com",
        webhookSecret: "unused",
      } as never,
      cap.sendJson,
      {
        ...makeRoleDeps("admin"),
        withTenant: vi.fn(async (_pool, _orgId, fn) => fn({} as pg.PoolClient)),
        saveGithubInstallationTx: vi.fn().mockResolvedValue({
          installation: {
            id: TARGET_ID,
            organizationId: ORG_ID,
            githubInstallationId: "12345",
            githubAccountId: "99999",
            githubAccountLogin: "admin",
            githubAccountType: "User",
          },
          created: true,
        }),
        recordAuditLogTx: vi
          .fn()
          .mockRejectedValue(new Error("audit_log insert failed")),
        completeInstallation: vi.fn(async (input) =>
          input.writer.save({
            organizationId: input.organizationId,
            githubInstallationId: "12345",
            githubAccountId: "99999",
            githubAccountLogin: "admin",
            githubAccountType: "User",
          }),
        ),
      },
    );
    expect(cap.getStatus()).toBe(500);
  });

  it("rejects unauthenticated GET /api/v1/telemetry/dummy with 401", async () => {
    const cap = captureRes();
    const req = Readable.from([]) as unknown as IncomingMessage;
    req.headers = {};
    await handleDummyTelemetry(req, cap.res, cap.sendJson, {
      authenticateClerkToken: vi
        .fn()
        .mockRejectedValue(new Error("Missing Bearer token")),
    });
    expect(cap.getStatus()).toBe(401);
    expect((cap.getBody()["error"] as Record<string, unknown>)["code"]).toBe(
      "invalid_session",
    );
  });
});
