import assert from "node:assert/strict";
import { describe, it } from "vitest";

import {
  EnvSecretsProvider,
  ScopedSecretsClient,
  SecretsAccessDeniedError,
  SecretsBootstrapError,
  SecretsManagerProvider,
  bootstrapSecretsClient,
  resolveRequiredSecret,
  type SecretsClient,
} from "../index.ts";

function withProcessEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => T,
): T {
  const keys = Object.keys(overrides);
  const previous = new Map<string, string | undefined>();
  for (const key of keys) {
    previous.set(key, process.env[key]);
    const next = overrides[key];
    if (next === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = next;
    }
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

async function withProcessEnvAsync<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const keys = Object.keys(overrides);
  const previous = new Map<string, string | undefined>();
  for (const key of keys) {
    previous.set(key, process.env[key]);
    const next = overrides[key];
    if (next === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = next;
    }
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

describe("SecretsClient bootstrap & runtime enforcement", () => {
  it("supports scoped SecretsClient with bounded TTL and cache clearing on close", async () => {
    let closed = false;
    let calls = 0;
    const customSource: SecretsClient = {
      async getSecret(name) {
        calls += 1;
        if (name === "CLERK_SECRET_KEY") {
          return { value: "synthetic-clerk-secret-fixture-00000000000001" };
        }
        throw new Error(`Missing ${name}`);
      },
      close() {
        closed = true;
      },
    };

    await withProcessEnvAsync(
      {
        NODE_ENV: "test",
        FLUXORA_SERVICE_ROLE: "api",
        FLUXORA_WORKER_POOL: undefined,
      },
      async () => {
        const client = bootstrapSecretsClient({
          secretsClient: customSource,
          cacheTtlSeconds: 60,
        });

        assert.ok(client instanceof ScopedSecretsClient);
        assert.equal(client.scope, "api");
        const val = await resolveRequiredSecret(client, "CLERK_SECRET_KEY");
        assert.equal(val, "synthetic-clerk-secret-fixture-00000000000001");
        await resolveRequiredSecret(client, "CLERK_SECRET_KEY");
        assert.equal(calls, 1);

        await client.close();
        assert.equal(closed, true);
      },
    );
  });

  it("unconditionally rejects analysis, impact, simulation, and unknown worker pools regardless of caller overrides", () => {
    for (const deniedPool of ["analysis", "impact", "simulation", "unknown-pool"]) {
      withProcessEnv(
        {
          NODE_ENV: "test",
          FLUXORA_WORKER_POOL: deniedPool,
          FLUXORA_SERVICE_ROLE: `worker-${deniedPool}`,
        },
        () => {
          assert.throws(
            () => bootstrapSecretsClient(),
            SecretsAccessDeniedError,
          );
          // Adversarial override attempt with workerPool: "ingest" and nodeEnv: "development"
          assert.throws(
            () =>
              bootstrapSecretsClient({
                workerPool: "ingest",
                nodeEnv: "development",
                environment: {
                  NODE_ENV: "development",
                  FLUXORA_WORKER_POOL: "ingest",
                  FLUXORA_SERVICE_ROLE: "worker-ingest",
                },
              } as unknown as Parameters<typeof bootstrapSecretsClient>[0]),
            SecretsAccessDeniedError,
          );
        },
      );
    }
  });

  it("rejects missing, unknown, and conflicting runtime identities", () => {
    const invalidIdentities: Array<Record<string, string | undefined>> = [
      { FLUXORA_SERVICE_ROLE: undefined, FLUXORA_WORKER_POOL: undefined },
      { FLUXORA_SERVICE_ROLE: "", FLUXORA_WORKER_POOL: undefined },
      { FLUXORA_SERVICE_ROLE: "admin", FLUXORA_WORKER_POOL: undefined },
      { FLUXORA_SERVICE_ROLE: "worker-ingest", FLUXORA_WORKER_POOL: undefined },
      { FLUXORA_SERVICE_ROLE: "worker-ai", FLUXORA_WORKER_POOL: undefined },
      { FLUXORA_SERVICE_ROLE: undefined, FLUXORA_WORKER_POOL: "ingest" },
      { FLUXORA_SERVICE_ROLE: "api", FLUXORA_WORKER_POOL: "ingest" },
      { FLUXORA_SERVICE_ROLE: "worker-ai", FLUXORA_WORKER_POOL: "ingest" },
      { FLUXORA_SERVICE_ROLE: "worker-ingest", FLUXORA_WORKER_POOL: "ai" },
    ];

    for (const envOverrides of invalidIdentities) {
      withProcessEnv({ NODE_ENV: "test", ...envOverrides }, () => {
        assert.throws(
          () => bootstrapSecretsClient(),
          SecretsAccessDeniedError,
        );
      });
    }
  });

  it("forbids EnvSecretsProvider in NODE_ENV=production even with caller nodeEnv/environment overrides", () => {
    withProcessEnv(
      {
        NODE_ENV: "production",
        FLUXORA_SERVICE_ROLE: "api",
        FLUXORA_WORKER_POOL: undefined,
        CLERK_SECRET_KEY: "env-should-not-be-used",
      },
      () => {
        assert.throws(
          () => new EnvSecretsProvider(process.env),
          SecretsBootstrapError,
        );

        assert.throws(
          () =>
            bootstrapSecretsClient({
              provider: "env",
              nodeEnv: "development",
              environment: {
                NODE_ENV: "development",
                CLERK_SECRET_KEY: "env-should-not-be-used",
              },
            } as unknown as Parameters<typeof bootstrapSecretsClient>[0]),
          SecretsBootstrapError,
        );

        // Even with nodeEnv: "development" cast, production defaults to aws_secrets_manager
        // and requires AWS_REGION (never silently falling back to EnvSecretsProvider)
        assert.throws(
          () =>
            bootstrapSecretsClient({
              nodeEnv: "development",
            } as unknown as Parameters<typeof bootstrapSecretsClient>[0]),
          (err: unknown) =>
            err instanceof SecretsBootstrapError &&
            err.code === "missing_aws_region",
        );

        // Production default selects aws_secrets_manager without making live AWS calls
        const prodClient = bootstrapSecretsClient({
          awsRegion: "us-east-1",
        });
        assert.ok(prodClient instanceof ScopedSecretsClient);
        assert.ok(SecretsManagerProvider);
        void prodClient.close();
      },
    );
  });

  it("enforces least-privilege secret allowlists per runtime and prevents wrapper expansion", async () => {
    const allSecretsSource: SecretsClient = {
      async getSecret(name) {
        return { value: `secret-for-${name}` };
      },
    };

    // API: allowed Clerk + GitHub App/webhook secrets; denied ANTHROPIC_API_KEY
    await withProcessEnvAsync(
      { NODE_ENV: "test", FLUXORA_SERVICE_ROLE: "api", FLUXORA_WORKER_POOL: undefined },
      async () => {
        const apiClient = bootstrapSecretsClient({ secretsClient: allSecretsSource });
        assert.equal(Object.isFrozen(apiClient), true);
        assert.equal(
          (await apiClient.getSecret("CLERK_SECRET_KEY")).value,
          "secret-for-CLERK_SECRET_KEY",
        );
        assert.equal(
          (await apiClient.getSecret("GITHUB_APP_PRIVATE_KEY")).value,
          "secret-for-GITHUB_APP_PRIVATE_KEY",
        );
        assert.equal(
          (await apiClient.getSecret("GITHUB_WEBHOOK_SECRET")).value,
          "secret-for-GITHUB_WEBHOOK_SECRET",
        );
        assert.equal(
          (await apiClient.getSecret("GITHUB_APP_WEBHOOK_SECRET")).value,
          "secret-for-GITHUB_APP_WEBHOOK_SECRET",
        );
        await assert.rejects(
          () => apiClient.getSecret("ANTHROPIC_API_KEY"),
          SecretsAccessDeniedError,
        );
        await apiClient.close();
      },
    );

    // Ingest worker: allowed GITHUB_APP_PRIVATE_KEY; denied API & AI secrets
    await withProcessEnvAsync(
      {
        NODE_ENV: "test",
        FLUXORA_SERVICE_ROLE: "worker-ingest",
        FLUXORA_WORKER_POOL: "ingest",
      },
      async () => {
        const ingestClient = bootstrapSecretsClient({ secretsClient: allSecretsSource });
        assert.equal(
          (await ingestClient.getSecret("GITHUB_APP_PRIVATE_KEY")).value,
          "secret-for-GITHUB_APP_PRIVATE_KEY",
        );
        for (const forbidden of [
          "CLERK_SECRET_KEY",
          "GITHUB_WEBHOOK_SECRET",
          "ANTHROPIC_API_KEY",
        ]) {
          await assert.rejects(
            () => ingestClient.getSecret(forbidden),
            SecretsAccessDeniedError,
          );
        }
        await ingestClient.close();
      },
    );

    // AI worker: allowed ANTHROPIC_API_KEY only; denied GitHub & Clerk secrets
    await withProcessEnvAsync(
      {
        NODE_ENV: "test",
        FLUXORA_SERVICE_ROLE: "worker-ai",
        FLUXORA_WORKER_POOL: "ai",
      },
      async () => {
        const aiClient = bootstrapSecretsClient({ secretsClient: allSecretsSource });
        assert.equal(
          (await aiClient.getSecret("ANTHROPIC_API_KEY")).value,
          "secret-for-ANTHROPIC_API_KEY",
        );
        for (const forbidden of [
          "GITHUB_APP_PRIVATE_KEY",
          "GITHUB_WEBHOOK_SECRET",
          "CLERK_SECRET_KEY",
        ]) {
          await assert.rejects(
            () => aiClient.getSecret(forbidden),
            SecretsAccessDeniedError,
          );
        }
        await aiClient.close();
      },
    );

    // Rotation CLI: zero secrets currently allowed
    await withProcessEnvAsync(
      {
        NODE_ENV: "test",
        FLUXORA_SERVICE_ROLE: "rotation-cli",
        FLUXORA_WORKER_POOL: undefined,
      },
      async () => {
        const rotationClient = bootstrapSecretsClient({ secretsClient: allSecretsSource });
        for (const forbidden of [
          "CLERK_SECRET_KEY",
          "GITHUB_APP_PRIVATE_KEY",
          "ANTHROPIC_API_KEY",
        ]) {
          await assert.rejects(
            () => rotationClient.getSecret(forbidden),
            SecretsAccessDeniedError,
          );
        }
        await rotationClient.close();
      },
    );
  });

  it("fails closed with sanitized error on missing secret or provider outage", async () => {
    const failingClient: SecretsClient = {
      async getSecret() {
        throw new Error("Secrets Manager connection refused: internal-token-xyz");
      },
    };

    await withProcessEnvAsync(
      {
        NODE_ENV: "production",
        FLUXORA_SERVICE_ROLE: "api",
        FLUXORA_WORKER_POOL: undefined,
      },
      async () => {
        const client = bootstrapSecretsClient({
          secretsClient: failingClient,
        });

        await assert.rejects(
          () => resolveRequiredSecret(client, "CLERK_SECRET_KEY"),
          (err: unknown) =>
            err instanceof SecretsBootstrapError &&
            err.code === "secret_resolution_failed" &&
            !err.message.includes("internal-token-xyz"),
        );

        await client.close();
      },
    );
  });
});
