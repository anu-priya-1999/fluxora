import assert from "node:assert/strict";
import { test } from "vitest";

import { githubApiBaseUrl } from "./config.ts";

test("worker githubApiBaseUrl enforces HTTPS in production and preserves GitHub Enterprise HTTPS", () => {
  assert.equal(
    githubApiBaseUrl(undefined, { NODE_ENV: "production" }),
    "https://api.github.com",
  );
  assert.equal(
    githubApiBaseUrl("https://github.enterprise.internal/api/v3", {
      NODE_ENV: "production",
    }),
    "https://github.enterprise.internal",
  );
  assert.equal(
    githubApiBaseUrl("https://ghe.corp.local:8443", {
      NODE_ENV: "production",
    }),
    "https://ghe.corp.local:8443",
  );

  for (const insecureUrl of [
    "http://localhost:8080",
    "http://127.0.0.1:8080",
    "http://github.enterprise.internal",
    "http://api.github.com",
    "http://10.0.0.5:8080",
    "ftp://api.github.com",
  ]) {
    assert.throws(
      () => githubApiBaseUrl(insecureUrl, { NODE_ENV: "production" }),
      /must use https:\/\/ in NODE_ENV=production/,
    );
  }

  assert.throws(
    () =>
      githubApiBaseUrl("https://user:pass@github.enterprise.internal", {
        NODE_ENV: "production",
      }),
    /must not include credentials/,
  );

  assert.equal(
    githubApiBaseUrl("http://localhost:8080", { NODE_ENV: "development" }),
    "http://localhost:8080",
  );
  assert.throws(
    () =>
      githubApiBaseUrl("http://github.enterprise.internal", {
        NODE_ENV: "development",
      }),
    /must use https, or http on localhost/,
  );
});
