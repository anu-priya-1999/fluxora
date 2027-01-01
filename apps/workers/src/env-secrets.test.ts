import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "vitest";

import {
  KeyAccessDeniedError,
  SecretsAccessDeniedError,
  SecretsBootstrapError,
  bootstrapSecretsClient,
  createApiKeyIdentity,
  createIngestWorkerKeyIdentity,
  createRotationCliKeyIdentity,
  type SecretsClient,
} from "@fluxora/infrastructure";
import {
  PULL_REQUEST_WEBHOOK_JOB_TYPE,
  REPOSITORY_ANALYZE_JOB_TYPE,
  REPOSITORY_INGEST_JOB_TYPE,
} from "@fluxora/shared-types";

import { loadModelGatewayConfig } from "./ai/config.ts";
import { ModelGatewayError } from "./ai/errors.ts";
import { loadRootEnv, shouldLoadRootEnv } from "./env.ts";
import { loadGithubAppConfig, loadGithubAppConfigFromSecrets } from "./github/config.ts";
import { createDefaultJobHandlers } from "./handlers.ts";
import { createProductionIngestDependencies } from "./ingest/handler.ts";
import { establishWorkerServiceIdentity } from "./pools.ts";
import { createProductionPullRequestDependencies } from "./pull-request/handler.ts";
import { createWorkerShutdownHandler } from "./shutdown.ts";

const { privateKey: TEST_GITHUB_PEM } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

describe("Worker .env protection, SecretsClient & analysis pool exclusion", () => {
  it("skips .env loading when NODE_ENV=production", () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "fluxora-worker-env-"));
    try {
      const envPath = path.join(tmpDir, ".env");
      writeFileSync(
        envPath,
        "ANTHROPIC_API_KEY=synthetic-anthropic-dotenv-fixture-must-not-load\n",
        "utf8",
      );

      assert.equal(shouldLoadRootEnv("production"), false);
      const prodTarget: NodeJS.ProcessEnv = { NODE_ENV: "production" };
      assert.equal(
        loadRootEnv({
          nodeEnv: "production",
          envPath,
          targetEnv: prodTarget,
        }),
        false,
      );
      assert.equal(prodTarget.ANTHROPIC_API_KEY, undefined);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("does not fall back to env ANTHROPIC_API_KEY when SecretsClient fails", async () => {
    const failingSecrets: SecretsClient = {
      async getSecret() {
        throw new Error("Secrets provider unavailable");
      },
    };

    await assert.rejects(
      () =>
        loadModelGatewayConfig({
          environment: {
            NODE_ENV: "production",
            USE_REAL_LLM: "true",
            ANTHROPIC_API_KEY: "synthetic-anthropic-env-fallback-fixture",
          },
          secretsClient: failingSecrets,
        }),
      (err: unknown) =>
        err instanceof ModelGatewayError &&
        err.code === "CONFIGURATION_ERROR",
    );
  });

  it("fails closed in production if no SecretsClient is provided to loadModelGatewayConfig", async () => {
    await assert.rejects(
      () =>
        loadModelGatewayConfig({
          environment: {
            NODE_ENV: "production",
            USE_REAL_LLM: "true",
            ANTHROPIC_API_KEY: "synthetic-anthropic-env-only-fixture",
          },
        }),
      (err: unknown) =>
        err instanceof ModelGatewayError &&
        err.code === "CONFIGURATION_ERROR",
    );
  });

  it("excludes analysis, impact, and simulation worker pools from SecretsClient bootstrap and handler injection", () => {
    const prevPool = process.env.FLUXORA_WORKER_POOL;
    const prevRole = process.env.FLUXORA_SERVICE_ROLE;
    try {
      for (const deniedPool of ["analysis", "impact", "simulation"] as const) {
        process.env.FLUXORA_WORKER_POOL = deniedPool;
        process.env.FLUXORA_SERVICE_ROLE = `worker-${deniedPool}`;
        assert.throws(
          () =>
            bootstrapSecretsClient({
              nodeEnv: "test",
              workerPool: "ingest",
            } as unknown as Parameters<typeof bootstrapSecretsClient>[0]),
          SecretsAccessDeniedError,
        );
      }
    } finally {
      if (prevPool === undefined) {
        delete process.env.FLUXORA_WORKER_POOL;
      } else {
        process.env.FLUXORA_WORKER_POOL = prevPool;
      }
      if (prevRole === undefined) {
        delete process.env.FLUXORA_SERVICE_ROLE;
      } else {
        process.env.FLUXORA_SERVICE_ROLE = prevRole;
      }
    }

    const fakeSecrets: SecretsClient = {
      async getSecret() {
        return { value: "secret" };
      },
    };

    for (const deniedPool of ["analysis", "impact", "simulation"] as const) {
      assert.throws(
        () =>
          createDefaultJobHandlers({
            pool: deniedPool,
            secretsClient: fakeSecrets,
          }),
        new RegExp(
          `SecretsClient and GitHub credentials cannot be injected into the "${deniedPool}" worker pool`,
        ),
      );
    }
  });

  it("closes SecretsClient during graceful worker shutdown", async () => {
    let closed = false;
    const abortController = new AbortController();
    const stop = createWorkerShutdownHandler({
      abortController,
      workerRunPromise: Promise.resolve(),
      closePool: async () => undefined,
      closeSecretsClient: () => {
        closed = true;
      },
      shutdownTelemetry: async () => undefined,
      onExit: () => undefined,
    });

    await stop();
    assert.equal(closed, true);
  });

  it("resolves worker GitHub App private key via SecretsClient and rejects analysis injection", async () => {
    const prevEnvKey = process.env.GITHUB_APP_PRIVATE_KEY;
    let secretLookups = 0;
    const fakeSecrets: SecretsClient = {
      async getSecret(name) {
        if (name === "GITHUB_APP_PRIVATE_KEY") {
          secretLookups += 1;
          return { value: TEST_GITHUB_PEM };
        }
        throw new Error(`Unexpected secret ${name}`);
      },
    };

    const config = await loadGithubAppConfigFromSecrets({
      secretsClient: fakeSecrets,
      env: {
        NODE_ENV: "production",
        GITHUB_APP_ID: "54321",
      },
    });
    assert.ok(config);
    assert.equal(config.appId, "54321");
    assert.equal(secretLookups, 1);
    assert.equal(process.env.GITHUB_APP_PRIVATE_KEY, prevEnvKey);

    const ingestHandlers = createDefaultJobHandlers({
      pool: "ingest",
      secretsClient: fakeSecrets,
      githubAppConfig: config,
    });
    assert.ok(ingestHandlers[REPOSITORY_INGEST_JOB_TYPE]);
    assert.ok(ingestHandlers[PULL_REQUEST_WEBHOOK_JOB_TYPE]);

    const analysisHandlers = createDefaultJobHandlers({
      pool: "analysis",
    });
    assert.deepEqual(Object.keys(analysisHandlers), [REPOSITORY_ANALYZE_JOB_TYPE]);

    assert.throws(
      () =>
        createDefaultJobHandlers({
          pool: "analysis",
          githubAppConfig: config,
        }),
      /SecretsClient and GitHub credentials cannot be injected into the "analysis" worker pool/,
    );
    assert.throws(
      () =>
        createDefaultJobHandlers({
          pool: "ai",
          githubAppConfig: config,
        }),
      /GitHub credentials cannot be injected into the "ai" worker pool/,
    );
  });

  it("fails closed in production when worker GitHub SecretsClient fails, is missing, or returns invalid PEM", async () => {
    const failingSecrets: SecretsClient = {
      async getSecret() {
        throw new Error(`Provider outage ${TEST_GITHUB_PEM}`);
      },
    };

    await assert.rejects(
      () =>
        loadGithubAppConfigFromSecrets({
          secretsClient: failingSecrets,
          env: {
            NODE_ENV: "production",
            GITHUB_APP_ID: "54321",
            GITHUB_APP_PRIVATE_KEY: TEST_GITHUB_PEM,
          },
        }),
      (err: unknown) =>
        err instanceof SecretsBootstrapError &&
        !err.message.includes("PRIVATE KEY"),
    );

    assert.throws(
      () =>
        loadGithubAppConfig({
          NODE_ENV: "production",
          GITHUB_APP_ID: "54321",
          GITHUB_APP_PRIVATE_KEY: TEST_GITHUB_PEM,
        }),
      SecretsBootstrapError,
    );

    // Production ingest & pull-request dependencies without SecretsClient fail closed on use
    const ingestDeps = createProductionIngestDependencies({
      env: {
        NODE_ENV: "production",
        GITHUB_APP_ID: "54321",
        OBJECT_STORAGE_DRIVER: "s3",
        S3_BUCKET: "fluxora-prod-snapshots",
        AWS_REGION: "us-east-1",
        S3_KMS_KEY_ID: "arn:aws:kms:us-east-1:123456789012:key/test-key",
      },
    });
    await assert.rejects(
      () => ingestDeps.github.mintInstallationToken("123"),
      /SecretsClient is required/,
    );

    const prDeps = createProductionPullRequestDependencies({
      env: { NODE_ENV: "production", GITHUB_APP_ID: "54321" },
    });
    await assert.rejects(
      () => prDeps.github.mintInstallationToken("123"),
      /SecretsClient is required/,
    );
  });

  it("binds worker-ingest identity to ingest runtime and denies api/rotation-cli and non-ingest pools", () => {
    const prevRole = process.env.FLUXORA_SERVICE_ROLE;
    const prevPool = process.env.FLUXORA_WORKER_POOL;

    try {
      process.env.FLUXORA_WORKER_POOL = "ingest";
      delete process.env.FLUXORA_SERVICE_ROLE;
      establishWorkerServiceIdentity("ingest");
      assert.equal(process.env.FLUXORA_SERVICE_ROLE, "worker-ingest");

      const ingestId = createIngestWorkerKeyIdentity();
      assert.equal(ingestId.service, "worker-ingest");
      assert.throws(() => createApiKeyIdentity(), KeyAccessDeniedError);
      assert.throws(
        () =>
          createRotationCliKeyIdentity({
            organizationId: "11111111-1111-4111-8111-111111111111",
          }),
        KeyAccessDeniedError,
      );

      for (const deniedPool of ["analysis", "impact", "simulation", "ai"] as const) {
        process.env.FLUXORA_WORKER_POOL = deniedPool;
        delete process.env.FLUXORA_SERVICE_ROLE;
        establishWorkerServiceIdentity(deniedPool);
        assert.equal(process.env.FLUXORA_SERVICE_ROLE, `worker-${deniedPool}`);
        assert.throws(() => createApiKeyIdentity(), KeyAccessDeniedError);
        assert.throws(() => createIngestWorkerKeyIdentity(), KeyAccessDeniedError);
        assert.throws(
          () =>
            createRotationCliKeyIdentity({
              organizationId: "11111111-1111-4111-8111-111111111111",
            }),
          KeyAccessDeniedError,
        );
      }

      assert.throws(
        () =>
          establishWorkerServiceIdentity("ingest", {
            FLUXORA_SERVICE_ROLE: "api",
          }),
        /cannot start with FLUXORA_SERVICE_ROLE/,
      );
      assert.throws(
        () =>
          establishWorkerServiceIdentity("ingest", {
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
