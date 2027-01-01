import assert from "node:assert/strict";
import http from "node:http";
import { describe, test, vi } from "vitest";

import {
  InMemoryRedisAdapter,
  type RedisClient,
} from "@fluxora/infrastructure";
import type { User } from "@fluxora/shared-types";

import { createApiServer } from "../http/server.ts";
import { OrganizationRateLimiter } from "./limiter.ts";
import { DEFAULT_RATE_LIMIT_CONFIG, loadRateLimitConfig } from "./policy.ts";
import { createApiRedisClient } from "./redis.ts";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const USER_A = "33333333-3333-4333-8333-333333333333";
const RUN_ID = "55555555-5555-4555-8555-555555555555";
const NODE_ID = "66666666-6666-4666-8666-666666666666";
const REPO_ID = "77777777-7777-4777-8777-777777777777";
const SOURCE_ID = "88888888-8888-4888-8888-888888888888";

function makeUser(organizationId: string, id: string, role: User["role"] = "owner"): User {
  return {
    id,
    organizationId,
    githubUserId: organizationId === ORG_A ? 1001 : 1002,
    email: `${id}@example.com`,
    role,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  };
}

async function sendRequest(
  server: http.Server,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: unknown }> {
  await new Promise<void>((resolve) => {
    if (server.listening) {
      resolve();
      return;
    }
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Server address unavailable");
  }

  const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: addr.port,
        path,
        method: options.method ?? "POST",
        headers: {
          "content-type": "application/json",
          ...(payload ? { "content-length": String(Buffer.byteLength(payload)) } : {}),
          ...options.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: unknown = text;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            // keep text
          }
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: parsed,
          });
        });
      },
    );
    req.on("error", reject);
    if (payload) {
      req.write(payload);
    }
    req.end();
  });
}

describe("Per-Organization Rate Limiting (Step 76)", () => {
  test("createApiRedisClient refuses in-memory fallback in production without REDIS_URL", () => {
    assert.throws(
      () => createApiRedisClient({ NODE_ENV: "production" }),
      /REDIS_URL is required in production/,
    );
  });

  test("Step 84: createApiRedisClient rejects non-TLS redis:// URL in production without leaking secrets", () => {
    assert.throws(
      () =>
        createApiRedisClient({
          NODE_ENV: "production",
          REDIS_URL: "redis://:super_secret_redis_pw@valkey.internal:6379",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /rediss:\/\//);
        assert.ok(!err.message.includes("super_secret_redis_pw"));
        assert.ok(!err.message.includes("valkey.internal"));
        return true;
      },
    );
  });

  test("loadRateLimitConfig parses environment overrides and rejects invalid values", () => {
    const config = loadRateLimitConfig({
      FLUXORA_RATE_LIMIT_CHAT_QUERY_MAX: "5",
      FLUXORA_RATE_LIMIT_CHAT_QUERY_WINDOW_SECONDS: "30",
    });
    assert.equal(config.chat_query.maxRequests, 5);
    assert.equal(config.chat_query.windowSeconds, 30);
    assert.equal(config.graph_query.maxRequests, DEFAULT_RATE_LIMIT_CONFIG.graph_query.maxRequests);

    assert.throws(
      () => loadRateLimitConfig({ FLUXORA_RATE_LIMIT_CHAT_QUERY_MAX: "0" }),
      /positive integer/,
    );
  });

  test("enforces independent counters per organization, 429 Retry-After headers, and window reset", async () => {
    const redis = new InMemoryRedisAdapter();
    let now = 1_700_000_000_000;
    const viNow = () => now;
    const origDateNow = Date.now;
    Date.now = viNow;

    try {
      const limiter = new OrganizationRateLimiter({
        redis,
        nowMs: viNow,
        config: {
          ...DEFAULT_RATE_LIMIT_CONFIG,
          chat_query: { maxRequests: 2, windowSeconds: 10 },
        },
      });

      const d1 = await limiter.check(ORG_A, "chat_query");
      const d2 = await limiter.check(ORG_A, "chat_query");
      const d3 = await limiter.check(ORG_A, "chat_query");
      const orgB = await limiter.check(ORG_B, "chat_query");

      assert.equal(d1.allowed, true);
      assert.equal(d1.remaining, 1);
      assert.equal(d2.allowed, true);
      assert.equal(d2.remaining, 0);
      assert.equal(d3.allowed, false);
      assert.equal(d3.remaining, 0);
      assert.equal(d3.retryAfterSeconds, 10);

      // Org B is completely independent
      assert.equal(orgB.allowed, true);
      assert.equal(orgB.remaining, 1);

      // Advance past window expiry -> counter resets
      now += 11_000;
      const afterReset = await limiter.check(ORG_A, "chat_query");
      assert.equal(afterReset.allowed, true);
      assert.equal(afterReset.remaining, 1);
    } finally {
      Date.now = origDateNow;
      await redis.close();
    }
  });

  test("shares rate-limit state across multiple API server instances and enforces concurrent boundary", async () => {
    const sharedRedis = new InMemoryRedisAdapter();
    const sharedLimiter = new OrganizationRateLimiter({
      redis: sharedRedis,
      config: {
        ...DEFAULT_RATE_LIMIT_CONFIG,
        graph_query: { maxRequests: 3, windowSeconds: 60 },
      },
    });

    const traverseSpy = vi.fn(async () => ({
      analysisRunId: RUN_ID,
      startNode: {
        id: NODE_ID,
        canonicalId: "svc:api",
        nodeType: "service" as const,
        name: "api",
        filePath: "src/index.ts",
        metadata: {},
      },
      nodes: [],
      edges: [],
      evidenceById: {},
      runtimeEnrichments: [],
    }));

    const sharedDeps = {
      authenticateClerkToken: async () => "clerk-user-a",
      getClerkGithubIdentity: async () => ({
        ok: true as const,
        githubUserId: "1001",
        email: "a@example.com",
        organizationName: "Org A",
      }),
      provisionGithubUser: async () => ({
        id: USER_A,
        organizationId: ORG_A,
        githubUserId: 1001,
        email: "a@example.com",
        role: "owner" as const,
        createdAt: new Date(),
      }),
      getUserById: async () => makeUser(ORG_A, USER_A),
      traverseGraph: traverseSpy as never,
      pool: {} as never,
    };

    const server1 = createApiServer({
      wsOptions: { autoStartListener: false },
      rateLimiter: sharedLimiter,
      graphQueryDeps: sharedDeps,
    });
    const server2 = createApiServer({
      wsOptions: { autoStartListener: false },
      rateLimiter: sharedLimiter,
      graphQueryDeps: sharedDeps,
    });

    try {
      const body = {
        analysis_run_id: RUN_ID,
        start_node_id: NODE_ID,
      };

      // Send 5 concurrent requests split across two API instances (limit = 3)
      const responses = await Promise.all([
        sendRequest(server1, "/api/v1/graph/query", { body, headers: { authorization: "Bearer tok" } }),
        sendRequest(server2, "/api/v1/graph/query", { body, headers: { authorization: "Bearer tok" } }),
        sendRequest(server1, "/api/v1/graph/query", { body, headers: { authorization: "Bearer tok" } }),
        sendRequest(server2, "/api/v1/graph/query", { body, headers: { authorization: "Bearer tok" } }),
        sendRequest(server1, "/api/v1/graph/query", { body, headers: { authorization: "Bearer tok" } }),
      ]);

      const okCount = responses.filter((r) => r.status === 200).length;
      const limited = responses.filter((r) => r.status === 429);

      assert.equal(okCount, 3);
      assert.equal(limited.length, 2);
      assert.equal(traverseSpy.mock.calls.length, 3);

      for (const res of limited) {
        assert.ok(Number(res.headers["retry-after"]) >= 1);
        assert.equal(res.headers["x-ratelimit-limit"], "3");
        assert.equal(res.headers["x-ratelimit-remaining"], "0");
      }
    } finally {
      server1.close();
      server2.close();
      await sharedRedis.close();
    }
  });

  test("ignores spoofed organization_id in headers/body and blocks before expensive enqueueing", async () => {
    const sharedRedis = new InMemoryRedisAdapter();
    const limiter = new OrganizationRateLimiter({
      redis: sharedRedis,
      config: {
        ...DEFAULT_RATE_LIMIT_CONFIG,
        chat_query: { maxRequests: 1, windowSeconds: 60 },
      },
    });

    const enqueueSpy = vi.fn(async () => ({}) as never);
    const server = createApiServer({
      wsOptions: { autoStartListener: false },
      rateLimiter: limiter,
      chatQueryDeps: {
        authenticateClerkToken: async () => "clerk-user-a",
        getClerkGithubIdentity: async () => ({
          ok: true as const,
          githubUserId: "1001",
          email: "a@example.com",
          organizationName: "Org A",
        }),
        provisionGithubUser: async () => ({
          id: USER_A,
          organizationId: ORG_A,
          githubUserId: 1001,
          email: "a@example.com",
          role: "owner" as const,
          createdAt: new Date(),
        }),
        getUserById: async () => makeUser(ORG_A, USER_A),
        getRepositoryById: async () => ({ id: REPO_ID, organizationId: ORG_A }) as never,
        getAnalysisRunById: async () => ({ id: RUN_ID, status: "completed" }) as never,
        getAIAnalysisBySubject: async () => null,
        saveAIAnalysis: async () => ({ id: "ai-1", status: "pending" }) as never,
        enqueueJob: enqueueSpy,
        pool: {} as never,
      },
    });

    try {
      const r1 = await sendRequest(server, "/api/v1/chat/query", {
        headers: {
          authorization: "Bearer tok",
          "x-organization-id": ORG_B,
        },
        body: {
          organization_id: ORG_B,
          repository_id: REPO_ID,
          analysis_run_id: RUN_ID,
          question: "What breaks if auth fails?",
        },
      });
      assert.equal(r1.status, 202);
      assert.equal(enqueueSpy.mock.calls.length, 1);

      // Second request still hits ORG_A's exhausted bucket even with spoofed ORG_B header/body
      const r2 = await sendRequest(server, "/api/v1/chat/query", {
        headers: {
          authorization: "Bearer tok",
          "x-organization-id": ORG_B,
        },
        body: {
          organization_id: ORG_B,
          repository_id: REPO_ID,
          analysis_run_id: RUN_ID,
          question: "Second question",
        },
      });
      assert.equal(r2.status, 429);
      // Expensive enqueue was never called on the rate-limited request
      assert.equal(enqueueSpy.mock.calls.length, 1);
    } finally {
      server.close();
      await sharedRedis.close();
    }
  });

  test("returns OTLP RESOURCE_EXHAUSTED (code 8) with Retry-After on telemetry ingestion rate limit", async () => {
    const sharedRedis = new InMemoryRedisAdapter();
    const limiter = new OrganizationRateLimiter({
      redis: sharedRedis,
      config: {
        ...DEFAULT_RATE_LIMIT_CONFIG,
        telemetry_ingest: { maxRequests: 1, windowSeconds: 60 },
      },
    });

    const ingestSpy = vi.fn(async () => ({
      repositoryId: REPO_ID,
      analysisRunId: null,
      observations: [],
      enrichmentJob: null,
    }));

    const server = createApiServer({
      wsOptions: { autoStartListener: false },
      rateLimiter: limiter,
      telemetryIngestDeps: {
        authenticateClerkToken: async () => "clerk-user-a",
        getClerkGithubIdentity: async () => ({
          ok: true as const,
          githubUserId: "1001",
          email: "a@example.com",
          organizationName: "Org A",
        }),
        provisionGithubUser: async () => ({
          id: USER_A,
          organizationId: ORG_A,
          githubUserId: 1001,
          email: "a@example.com",
          role: "owner" as const,
          createdAt: new Date(),
        }),
        getUserById: async () => makeUser(ORG_A, USER_A, "admin"),
        ingestTelemetryObservations: ingestSpy as never,
        pool: {} as never,
      },
    });

    try {
      const otlpPayload = { resourceSpans: [] };
      const r1 = await sendRequest(
        server,
        `/api/v1/telemetry/sources/${SOURCE_ID}/ingest`,
        {
          headers: { authorization: "Bearer tok" },
          body: otlpPayload,
        },
      );
      assert.equal(r1.status, 200);

      const r2 = await sendRequest(
        server,
        `/api/v1/telemetry/sources/${SOURCE_ID}/ingest`,
        {
          headers: { authorization: "Bearer tok" },
          body: otlpPayload,
        },
      );
      assert.equal(r2.status, 429);
      assert.ok(Number(r2.headers["retry-after"]) >= 1);
      assert.deepEqual(r2.body, {
        code: 8,
        message: "Organization rate limit exceeded.",
      });
      assert.equal(ingestSpy.mock.calls.length, 1);
    } finally {
      server.close();
      await sharedRedis.close();
    }
  });

  test("fails closed with 503 when Redis is unavailable", async () => {
    const failingRedis: RedisClient = {
      get: async () => null,
      set: async () => {},
      delete: async () => false,
      setIfAbsent: async () => false,
      increment: async () => {
        throw new Error("ECONNREFUSED");
      },
      incrementWithWindow: async () => {
        throw new Error("ECONNREFUSED");
      },
      expire: async () => false,
      ping: async () => false,
      close: async () => {},
    };

    const limiter = new OrganizationRateLimiter({ redis: failingRedis });
    const traverseSpy = vi.fn();

    const server = createApiServer({
      wsOptions: { autoStartListener: false },
      rateLimiter: limiter,
      graphQueryDeps: {
        authenticateClerkToken: async () => "clerk-user-a",
        getClerkGithubIdentity: async () => ({
          ok: true as const,
          githubUserId: "1001",
          email: "a@example.com",
          organizationName: "Org A",
        }),
        provisionGithubUser: async () => ({
          id: USER_A,
          organizationId: ORG_A,
          githubUserId: 1001,
          email: "a@example.com",
          role: "owner" as const,
          createdAt: new Date(),
        }),
        getUserById: async () => makeUser(ORG_A, USER_A),
        traverseGraph: traverseSpy as never,
        pool: {} as never,
      },
    });

    try {
      const res = await sendRequest(server, "/api/v1/graph/query", {
        headers: { authorization: "Bearer tok" },
        body: { analysis_run_id: RUN_ID, start_node_id: NODE_ID },
      });
      assert.equal(res.status, 503);
      assert.equal(traverseSpy.mock.calls.length, 0);
      assert.equal((res.body as { error: { code: string } }).error.code, "rate_limiter_unavailable");
    } finally {
      server.close();
    }
  });
});
