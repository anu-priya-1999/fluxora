import assert from "node:assert/strict";
import { afterEach, describe, expect, it, vi } from "vitest";

const { recordHttpServerRequestSpy } = vi.hoisted(() => ({
  recordHttpServerRequestSpy: vi.fn(),
}));

vi.mock("@fluxora/observability", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@fluxora/observability")>();
  return {
    ...actual,
    recordHttpServerRequest: recordHttpServerRequestSpy,
  };
});

import { classifyHttpRouteGroup, createApiServer } from "./server.ts";

describe("API HTTP telemetry (Step 86)", () => {
  afterEach(() => {
    recordHttpServerRequestSpy.mockClear();
  });

  it("maps dynamic URLs to bounded low-cardinality route groups", () => {
    assert.equal(classifyHttpRouteGroup("/livez"), "health");
    assert.equal(classifyHttpRouteGroup("/readyz"), "health");
    assert.equal(classifyHttpRouteGroup("/healthz"), "health");
    assert.equal(classifyHttpRouteGroup("/api/v1/auth/me"), "auth");
    assert.equal(classifyHttpRouteGroup("/api/v1/graph/query"), "graph_query");
    assert.equal(
      classifyHttpRouteGroup("/api/v1/pull-requests/pr-123/analyze-impact"),
      "impact_analysis",
    );
    assert.equal(
      classifyHttpRouteGroup("/api/v1/impact-analyses/ia-456"),
      "impact_analysis",
    );
    assert.equal(
      classifyHttpRouteGroup("/api/v1/ai-analyses/ai-789"),
      "ai_analysis",
    );
    assert.equal(classifyHttpRouteGroup("/api/v1/scenarios"), "simulation");
    assert.equal(
      classifyHttpRouteGroup("/api/v1/scenarios/sc-1/run"),
      "simulation",
    );
    assert.equal(classifyHttpRouteGroup("/api/v1/chat/query"), "chat_query");
    assert.equal(classifyHttpRouteGroup("/unknown/path/123"), "other");
  });

  it("records bounded HTTP request telemetry on response finish", async () => {
    const server = createApiServer({
      wsOptions: { autoStartListener: false },
      readinessDeps: {
        checkPrimaryDb: async () => {
          throw new Error("db_down");
        },
      },
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });

    try {
      const address = server.address();
      assert.ok(address && typeof address === "object");
      const baseUrl = `http://127.0.0.1:${address.port}`;

      const livezRes = await fetch(`${baseUrl}/livez`);
      assert.equal(livezRes.status, 200);

      const healthzRes = await fetch(`${baseUrl}/healthz`);
      assert.equal(healthzRes.status, 503);

      const notFoundRes = await fetch(`${baseUrl}/api/v1/does-not-exist/abc`);
      assert.equal(notFoundRes.status, 404);

      expect(recordHttpServerRequestSpy).toHaveBeenCalledTimes(3);
      expect(recordHttpServerRequestSpy).toHaveBeenNthCalledWith(
        1,
        expect.any(Number),
        { routeGroup: "health", method: "GET", statusCode: 200 },
      );
      expect(recordHttpServerRequestSpy).toHaveBeenNthCalledWith(
        2,
        expect.any(Number),
        { routeGroup: "health", method: "GET", statusCode: 503 },
      );
      expect(recordHttpServerRequestSpy).toHaveBeenNthCalledWith(
        3,
        expect.any(Number),
        { routeGroup: "other", method: "GET", statusCode: 404 },
      );
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
