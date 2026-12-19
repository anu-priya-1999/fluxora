import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  buildContentSecurityPolicy,
  buildSecurityHeaders,
  extractClerkOriginFromPublishableKey,
  isHttpsDeployment,
} from "./headers.ts";

function toHeaderMap(
  headers: ReturnType<typeof buildSecurityHeaders>,
): Map<string, string> {
  return new Map(headers.map((h) => [h.key, h.value]));
}

describe("Next.js production security headers", () => {
  it("omits HSTS and upgrade-insecure-requests for local HTTP runs", () => {
    const headers = toHeaderMap(
      buildSecurityHeaders({
        NODE_ENV: "production",
        NEXT_PUBLIC_APP_URL: "http://localhost:3000",
      }),
    );

    assert.equal(headers.has("Strict-Transport-Security"), false);
    assert.equal(headers.get("X-Frame-Options"), "DENY");
    assert.equal(headers.get("X-Content-Type-Options"), "nosniff");

    const csp = headers.get("Content-Security-Policy") ?? "";
    assert.equal(csp.includes("unsafe-eval"), false);
    assert.equal(csp.includes("upgrade-insecure-requests"), false);
    assert.equal(csp.includes("frame-ancestors 'none'"), true);
    assert.equal(csp.includes("object-src 'none'"), true);
  });

  it("enables HSTS (without includeSubDomains/preload) only for HTTPS production", () => {
    assert.equal(
      isHttpsDeployment({
        NODE_ENV: "development",
        NEXT_PUBLIC_APP_URL: "https://app.fluxora.io",
      }),
      false,
    );

    const headers = toHeaderMap(
      buildSecurityHeaders({
        NODE_ENV: "production",
        NEXT_PUBLIC_APP_URL: "https://app.fluxora.io",
        FLUXORA_API_URL: "https://api.fluxora.io",
      }),
    );

    assert.equal(headers.get("Strict-Transport-Security"), "max-age=31536000");

    const csp = headers.get("Content-Security-Policy") ?? "";
    assert.equal(csp.includes("upgrade-insecure-requests"), true);
    assert.equal(csp.includes("https://api.fluxora.io"), true);
    assert.equal(csp.includes("wss://api.fluxora.io"), true);
    assert.equal(csp.includes("wss://app.fluxora.io"), true);
    assert.equal(csp.includes("wss: "), false);
    assert.equal(csp.includes("unsafe-eval"), false);
  });

  it("extracts exact Clerk FAPI origin from publishable key when available", () => {
    const encoded = Buffer.from("clerk.fluxora.io$", "utf8").toString("base64");
    const pk = `pk_live_${encoded}`;

    assert.equal(
      extractClerkOriginFromPublishableKey(pk),
      "https://clerk.fluxora.io",
    );

    const csp = buildContentSecurityPolicy({
      NODE_ENV: "production",
      NEXT_PUBLIC_APP_URL: "https://app.fluxora.io",
      NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: pk,
    });

    assert.equal(csp.includes("https://clerk.fluxora.io"), true);
    assert.equal(csp.includes("*.clerk.accounts.dev"), false);
  });
});
