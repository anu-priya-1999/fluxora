import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";

import {
  InMemoryRedisAdapter,
  KeyAccessDeniedError,
  SecretsBootstrapError,
  createApiKeyIdentity,
  createIngestWorkerKeyIdentity,
  createRotationCliKeyIdentity,
  type SecretsClient,
} from "@fluxora/infrastructure";

import { loadAuthConfigFromSecrets } from "./config.ts";
import { loadRootEnv, shouldLoadRootEnv } from "./env.ts";
import {
  loadGithubAppConfig,
  loadGithubAppConfigFromSecrets,
  loadGithubWebhookSecret,
  loadGithubWebhookSecretFromSecrets,
} from "./github/config.ts";
import { createApiServer } from "./http/server.ts";
import { OrganizationRateLimiter } from "./rate-limit/limiter.ts";
import { establishApiServiceIdentity } from "./runtime-identity.ts";

const { privateKey: TEST_GITHUB_PEM } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

describe("API .env protection & SecretsClient bootstrap", () => {
  it("skips .env loading when NODE_ENV=production", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "fluxora-api-env-"));
    try {
      const envPath = path.join(tmpDir, ".env");
      writeFileSync(
        envPath,
        "CLERK_SECRET_KEY=synthetic_clerk_dotenv_value_should_not_load_in_prod\n",
        "utf8",
      );

      assert.equal(shouldLoadRootEnv("production"), false);
      assert.equal(shouldLoadRootEnv("development"), true);

      const prodTarget: NodeJS.ProcessEnv = { NODE_ENV: "production" };
      const loadedInProd = loadRootEnv({
        nodeEnv: "production",
        envPath,
        targetEnv: prodTarget,
      });
      assert.equal(loadedInProd, false);
      assert.equal(prodTarget.CLERK_SECRET_KEY, undefined);

      const devTarget: NodeJS.ProcessEnv = { NODE_ENV: "development" };
      const loadedInDev = loadRootEnv({
        nodeEnv: "development",
        envPath,
        targetEnv: devTarget,
      });
      assert.equal(loadedInDev, true);
      assert.equal(
        devTarget.CLERK_SECRET_KEY,
        "synthetic_clerk_dotenv_value_should_not_load_in_prod",
      );
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("loads auth config via injected SecretsClient without .env", async () => {
    const fakeSecrets: SecretsClient = {
      async getSecret(name) {
        if (name === "CLERK_SECRET_KEY") {
          return { value: "synthetic-clerk-secret-fixture-00000000000001" };
        }
        throw new Error("not found");
      },
    };

    const config = await loadAuthConfigFromSecrets(fakeSecrets, {
      API_PORT: "4100",
    });
    assert.equal(config.port, 4100);
    assert.equal(
      config.clerkSecretKey,
      "synthetic-clerk-secret-fixture-00000000000001",
    );
  });

  it("fails closed with sanitized error when production SecretsClient is unavailable", async () => {
    const failingSecrets: SecretsClient = {
      async getSecret() {
        throw new Error("AWS outage raw-secret-leak-check");
      },
    };

    await assert.rejects(
      () =>
        loadAuthConfigFromSecrets(failingSecrets, {
          NODE_ENV: "production",
          CLERK_SECRET_KEY: "env-fallback-must-be-ignored-1234567890",
        }),
      (err: unknown) =>
        err instanceof SecretsBootstrapError &&
        !err.message.includes("raw-secret-leak-check") &&
        !err.message.includes("env-fallback-must-be-ignored"),
    );
  });

  it("resolves GitHub App private key via SecretsClient without mutating process.env and injects into createApiServer", async () => {
    const prevEnvKey = process.env.GITHUB_APP_PRIVATE_KEY;
    const escapedPem = TEST_GITHUB_PEM.replace(/\n/g, "\\n");
    const fakeSecrets: SecretsClient = {
      async getSecret(name) {
        if (name === "GITHUB_APP_PRIVATE_KEY") {
          return { value: `"${escapedPem}"` };
        }
        if (name === "GITHUB_WEBHOOK_SECRET") {
          return { value: "whsec_from_secrets_client" };
        }
        throw new Error(`Unexpected secret ${name}`);
      },
    };

    const githubAppConfig = await loadGithubAppConfigFromSecrets({
      secretsClient: fakeSecrets,
      env: {
        NODE_ENV: "production",
        GITHUB_APP_ID: "12345",
        GITHUB_WEBHOOK_SECRET: "whsec_env_must_be_ignored_in_prod",
      },
    });

    assert.ok(githubAppConfig);
    assert.equal(githubAppConfig.appId, "12345");
    assert.ok(githubAppConfig.privateKeyPem.includes("-----BEGIN PRIVATE KEY-----"));
    assert.equal(githubAppConfig.webhookSecret, "whsec_from_secrets_client");
    assert.equal(process.env.GITHUB_APP_PRIVATE_KEY, prevEnvKey);

    const server = createApiServer({
      wsOptions: { autoStartListener: false },
      githubAppConfig,
      rateLimiter: new OrganizationRateLimiter({
        redis: new InMemoryRedisAdapter(),
      }),
    });
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it("fails closed in production on missing/failing GitHub secret, missing SecretsClient, or invalid PEM without leaking key material", async () => {
    const failingSecrets: SecretsClient = {
      async getSecret() {
        throw new Error(`Provider outage containing ${TEST_GITHUB_PEM}`);
      },
    };

    await assert.rejects(
      () =>
        loadGithubAppConfigFromSecrets({
          secretsClient: failingSecrets,
          env: {
            NODE_ENV: "production",
            GITHUB_APP_ID: "12345",
            GITHUB_APP_PRIVATE_KEY: TEST_GITHUB_PEM,
          },
        }),
      (err: unknown) =>
        err instanceof SecretsBootstrapError &&
        !err.message.includes("PRIVATE KEY"),
    );

    await assert.rejects(
      () =>
        loadGithubAppConfigFromSecrets({
          env: {
            NODE_ENV: "production",
            GITHUB_APP_ID: "12345",
            GITHUB_APP_PRIVATE_KEY: TEST_GITHUB_PEM,
          },
        }),
      SecretsBootstrapError,
    );

    assert.throws(
      () =>
        loadGithubAppConfig({
          NODE_ENV: "production",
          GITHUB_APP_ID: "12345",
          GITHUB_APP_PRIVATE_KEY: TEST_GITHUB_PEM,
        }),
      SecretsBootstrapError,
    );

    const invalidPemSecrets: SecretsClient = {
      async getSecret() {
        return { value: "not-a-valid-pem-secret-material" };
      },
    };
    await assert.rejects(
      () =>
        loadGithubAppConfigFromSecrets({
          secretsClient: invalidPemSecrets,
          env: { NODE_ENV: "production", GITHUB_APP_ID: "12345" },
        }),
      (err: unknown) =>
        err instanceof Error &&
        err.message === "GITHUB_APP_PRIVATE_KEY must be a PEM private key." &&
        !err.message.includes("not-a-valid-pem-secret-material"),
    );
  });

  it("preserves optional GitHub App config, local dev compatibility, and separated webhook secret loading", async () => {
    const optional = await loadGithubAppConfigFromSecrets({
      env: { NODE_ENV: "production" },
    });
    assert.equal(optional, null);

    const devLoaded = await loadGithubAppConfigFromSecrets({
      env: {
        NODE_ENV: "development",
        GITHUB_APP_ID: "99",
        GITHUB_APP_PRIVATE_KEY: TEST_GITHUB_PEM,
      },
    });
    assert.equal(devLoaded?.appId, "99");
    assert.equal(
      loadGithubWebhookSecret({ GITHUB_WEBHOOK_SECRET: "whsec_only" }),
      "whsec_only",
    );
    assert.throws(
      () =>
        loadGithubWebhookSecret({
          NODE_ENV: "production",
          GITHUB_WEBHOOK_SECRET: "whsec_forbidden_in_prod",
        }),
      SecretsBootstrapError,
    );
    await assert.rejects(
      () =>
        loadGithubWebhookSecretFromSecrets({
          env: {
            NODE_ENV: "production",
            GITHUB_WEBHOOK_SECRET: "whsec_forbidden_in_prod",
          },
        }),
      SecretsBootstrapError,
    );
  });

  it("establishes API service identity at composition root and denies rotation-cli/worker identities", () => {
    const prevRole = process.env.FLUXORA_SERVICE_ROLE;
    const prevPool = process.env.FLUXORA_WORKER_POOL;

    try {
      delete process.env.FLUXORA_WORKER_POOL;
      delete process.env.FLUXORA_SERVICE_ROLE;

      establishApiServiceIdentity();
      assert.equal(process.env.FLUXORA_SERVICE_ROLE, "api");

      const apiId = createApiKeyIdentity();
      assert.equal(apiId.service, "api");

      assert.throws(
        () =>
          createRotationCliKeyIdentity({
            organizationId: "11111111-1111-4111-8111-111111111111",
          }),
        KeyAccessDeniedError,
      );
      assert.throws(() => createIngestWorkerKeyIdentity(), KeyAccessDeniedError);

      assert.throws(
        () =>
          establishApiServiceIdentity({
            FLUXORA_WORKER_POOL: "ingest",
          }),
        /cannot start with FLUXORA_WORKER_POOL/,
      );
      assert.throws(
        () =>
          establishApiServiceIdentity({
            FLUXORA_SERVICE_ROLE: "rotation-cli",
          }),
        /cannot start with FLUXORA_SERVICE_ROLE/,
      );
      assert.throws(
        () =>
          establishApiServiceIdentity({
            NODE_ENV: "production",
            NODE_TLS_REJECT_UNAUTHORIZED: "0",
          }),
        /NODE_TLS_REJECT_UNAUTHORIZED=0 is prohibited in NODE_ENV=production/,
      );
    } finally {
      if (prevRole === undefined) {
        delete process.env.FLUXORA_SERVICE_ROLE;
      } else {
        process.env.FLUXORA_SERVICE_ROLE = prevRole;
      }
      if (prevPool === undefined) {
        delete process.env.FLUXORA_WORKER_POOL;
      } else {
        process.env.FLUXORA_WORKER_POOL = prevPool;
      }
    }
  });
});
