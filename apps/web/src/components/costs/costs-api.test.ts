import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { fetchOrganizationCosts } from "./costs-api.ts";

describe("fetchOrganizationCosts (Step 76)", () => {
  test("returns cost summary on 200 OK", async () => {
    const result = await fetchOrganizationCosts({
      apiUrl: "http://localhost:4000/",
      getToken: async () => "jwt-token",
      days: 7,
      fetchImpl: async (url, init) => {
        assert.equal(url, "http://localhost:4000/api/v1/costs?days=7");
        assert.equal((init.headers as Record<string, string>).authorization, "Bearer jwt-token");
        return new Response(JSON.stringify({ organization_id: "org-1" }), { status: 200 });
      },
    });

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.data.organization_id, "org-1");
    }
  });

  test("maps 403 to forbidden for non-admin users", async () => {
    const result = await fetchOrganizationCosts({
      apiUrl: "http://localhost:4000",
      getToken: async () => "jwt-token",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: {
              code: "insufficient_role",
              message: "Only organization owners or admins can view organization cost details.",
            },
          }),
          { status: 403 },
        ),
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, "forbidden");
    }
  });

  test("maps 429 to rate_limited with Retry-After", async () => {
    const result = await fetchOrganizationCosts({
      apiUrl: "http://localhost:4000",
      getToken: async () => "jwt-token",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: { code: "rate_limit_exceeded", message: "Rate limit exceeded." },
          }),
          { status: 429, headers: { "retry-after": "42" } },
        ),
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, "rate_limited");
      assert.equal(result.retryAfterSeconds, 42);
    }
  });

  test("returns unauthenticated when token is null", async () => {
    const result = await fetchOrganizationCosts({
      apiUrl: "http://localhost:4000",
      getToken: async () => null,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, "unauthenticated");
    }
  });
});
