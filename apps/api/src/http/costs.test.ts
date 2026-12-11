import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, test, vi } from "vitest";

import { InMemoryRedisAdapter } from "@fluxora/infrastructure";
import type { OrganizationCostSummaryResponse, User } from "@fluxora/shared-types";

import { OrganizationRateLimiter } from "../rate-limit/limiter.ts";
import { DEFAULT_RATE_LIMIT_CONFIG } from "../rate-limit/policy.ts";
import { handleGetOrganizationCosts } from "./costs.ts";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";

function makeReq(headers: Record<string, string> = {}): IncomingMessage {
  return {
    headers: {
      authorization: "Bearer test-token",
      ...headers,
    },
  } as unknown as IncomingMessage;
}

function captureRes() {
  let statusCode = 0;
  let body: unknown = null;
  const headers: Record<string, string> = {};
  const res = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
  } as unknown as ServerResponse;

  return {
    res,
    headers,
    sendJson(_r: ServerResponse, status: number, payload: unknown) {
      statusCode = status;
      body = payload;
    },
    getStatus: () => statusCode,
    getBody: () => body as Record<string, unknown>,
  };
}

function makeSummary(organizationId: string): OrganizationCostSummaryResponse {
  return {
    organization_id: organizationId,
    period: {
      from: "2026-11-11T00:00:00.000Z",
      to: "2026-12-11T00:00:00.000Z",
      days: 30,
    },
    currency: "USD",
    rates: {
      compute_usd_per_second: null,
      storage_usd_per_gib_month: null,
      llm_pricing_source: "DefaultModelPricingRegistry",
    },
    llm: {
      total_cost_usd: 0.0125,
      cost_status: "measured",
      request_count: 2,
      priced_request_count: 2,
      unpriced_request_count: 0,
      total_tokens: 2500,
      input_tokens: 1500,
      output_tokens: 1000,
      by_model: [],
      by_task: [],
    },
    compute: {
      analysis_run_count: 1,
      measured_run_count: 1,
      unmeasured_run_count: 0,
      total_duration_seconds: 12.5,
      estimated_cost_usd: null,
      cost_status: "unavailable",
    },
    storage: {
      total_snapshot_count: 1,
      total_stored_bytes: 1048576,
      period_snapshot_count: 1,
      period_stored_bytes: 1048576,
      estimated_monthly_cost_usd: null,
      estimated_period_cost_usd: null,
      cost_status: "unavailable",
    },
    daily: [],
    totals: {
      measured_llm_cost_usd: 0.0125,
      estimated_infrastructure_cost_usd: null,
      combined_known_cost_usd: 0.0125,
      has_unavailable_costs: true,
      disclaimer: "Operational visibility only.",
    },
  };
}

function makeDeps(role: User["role"], fetchSpy = vi.fn(async (_pool, opts) => makeSummary(opts.organizationId))) {
  return {
    pool: {} as never,
    authenticateClerkToken: vi.fn(async () => "clerk-1"),
    getClerkGithubIdentity: vi.fn(async () => ({
      ok: true as const,
      githubUserId: "1001",
      email: "user@example.com",
      organizationName: "Org A",
    })),
    provisionGithubUser: vi.fn(async () => ({
      id: USER_ID,
      organizationId: ORG_A,
      githubUserId: 1001,
      email: "user@example.com",
      role,
      createdAt: new Date(),
    })),
    getUserById: vi.fn(async () => ({
      id: USER_ID,
      organizationId: ORG_A,
      githubUserId: 1001,
      email: "user@example.com",
      role,
      createdAt: new Date(),
    })),
    getOrganizationCostSummary: fetchSpy as never,
    now: () => new Date("2026-12-11T00:00:00.000Z"),
  };
}

describe("GET /api/v1/costs (Step 76)", () => {
  test("rejects unauthenticated requests with 401", async () => {
    const cap = captureRes();
    await handleGetOrganizationCosts(
      makeReq({ authorization: "" }),
      cap.res,
      new URL("http://localhost/api/v1/costs"),
      cap.sendJson,
      {
        authenticateClerkToken: async () => {
          throw new Error("invalid");
        },
        pool: {} as never,
      },
    );
    assert.equal(cap.getStatus(), 401);
  });

  test("rejects member and viewer roles with 403 insufficient_role", async () => {
    for (const role of ["member", "viewer"] as const) {
      const cap = captureRes();
      const fetchSpy = vi.fn();
      await handleGetOrganizationCosts(
        makeReq(),
        cap.res,
        new URL("http://localhost/api/v1/costs"),
        cap.sendJson,
        makeDeps(role, fetchSpy as never),
      );
      assert.equal(cap.getStatus(), 403);
      assert.equal((cap.getBody().error as { code: string }).code, "insufficient_role");
      assert.equal(fetchSpy.mock.calls.length, 0);
    }
  });

  test("allows owner and admin, ignores spoofed organization_id, and returns 200", async () => {
    for (const role of ["owner", "admin"] as const) {
      const cap = captureRes();
      const fetchSpy = vi.fn(async (_pool, opts) => makeSummary(opts.organizationId));
      await handleGetOrganizationCosts(
        makeReq({ "x-organization-id": ORG_B }),
        cap.res,
        new URL(`http://localhost/api/v1/costs?organization_id=${ORG_B}&days=7`),
        cap.sendJson,
        makeDeps(role, fetchSpy),
      );
      assert.equal(cap.getStatus(), 200);
      assert.equal(fetchSpy.mock.calls.length, 1);
      assert.equal(fetchSpy.mock.calls[0]?.[1].organizationId, ORG_A);
      assert.equal(cap.getBody().organization_id, ORG_A);
    }
  });

  test("validates date range query parameters", async () => {
    const cap = captureRes();
    await handleGetOrganizationCosts(
      makeReq(),
      cap.res,
      new URL("http://localhost/api/v1/costs?from=2026-12-10T00:00:00Z&to=2026-12-01T00:00:00Z"),
      cap.sendJson,
      makeDeps("owner"),
    );
    assert.equal(cap.getStatus(), 400);
  });

  test("enforces per-organization rate limit on cost_read", async () => {
    const redis = new InMemoryRedisAdapter();
    const limiter = new OrganizationRateLimiter({
      redis,
      config: {
        ...DEFAULT_RATE_LIMIT_CONFIG,
        cost_read: { maxRequests: 1, windowSeconds: 60 },
      },
    });

    try {
      const deps = { ...makeDeps("owner"), rateLimiter: limiter };
      const c1 = captureRes();
      await handleGetOrganizationCosts(
        makeReq(),
        c1.res,
        new URL("http://localhost/api/v1/costs"),
        c1.sendJson,
        deps,
      );
      assert.equal(c1.getStatus(), 200);

      const c2 = captureRes();
      await handleGetOrganizationCosts(
        makeReq(),
        c2.res,
        new URL("http://localhost/api/v1/costs"),
        c2.sendJson,
        deps,
      );
      assert.equal(c2.getStatus(), 429);
      assert.ok(Number(c2.headers["retry-after"]) >= 1);
    } finally {
      await redis.close();
    }
  });
});
