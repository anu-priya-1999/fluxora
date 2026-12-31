import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, it } from "vitest";
import pg from "pg";

import {
  EnvelopeDecryptionError,
  KeyAccessDeniedError,
  LocalTestKeyProvider,
  createApiKeyIdentity,
  createRotationCliKeyIdentity,
  type TrustedKeyCallerIdentity,
} from "@fluxora/infrastructure";

import { loadRootEnvFile } from "../cli/env.ts";
import { runRotateTelemetryKeysCli } from "../cli/rotate-telemetry-keys.ts";
import { setupIsolatedTestDatabase } from "../testing/test-database.ts";
import { listAuditLogs } from "./audit-log.ts";
import { createOrganization } from "./organization.ts";
import { createRepository } from "./repository.ts";
import {
  createEncryptedTelemetrySource,
  decryptTelemetrySourceConfig,
  getTelemetrySourceById,
  listTelemetrySources,
  rotateTelemetrySourceKeysForTenant,
  updateEncryptedTelemetrySource,
} from "./telemetry.ts";

loadRootEnvFile();

const hasDatabase =
  (typeof process.env.FLUXORA_SCENARIO_TEST_DATABASE_URL === "string" &&
    process.env.FLUXORA_SCENARIO_TEST_DATABASE_URL.length > 0) ||
  (typeof process.env.FLUXORA_CLUSTER_LOCK_DATABASE_URL === "string" &&
    process.env.FLUXORA_CLUSTER_LOCK_DATABASE_URL.length > 0) ||
  (typeof process.env.DATABASE_URL === "string" && process.env.DATABASE_URL.length > 0);

const KEY_V1 = randomBytes(32);
const KEY_V2 = randomBytes(32);

function withServiceRoleEnv<T>(
  serviceRole: string | undefined,
  fn: () => T,
): T {
  const prevRole = process.env.FLUXORA_SERVICE_ROLE;
  const prevPool = process.env.FLUXORA_WORKER_POOL;
  delete process.env.FLUXORA_WORKER_POOL;
  if (serviceRole === undefined) {
    delete process.env.FLUXORA_SERVICE_ROLE;
  } else {
    process.env.FLUXORA_SERVICE_ROLE = serviceRole;
  }
  try {
    return fn();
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
}

async function withServiceRoleEnvAsync<T>(
  serviceRole: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  const prevRole = process.env.FLUXORA_SERVICE_ROLE;
  const prevPool = process.env.FLUXORA_WORKER_POOL;
  delete process.env.FLUXORA_WORKER_POOL;
  if (serviceRole === undefined) {
    delete process.env.FLUXORA_SERVICE_ROLE;
  } else {
    process.env.FLUXORA_SERVICE_ROLE = serviceRole;
  }
  try {
    return await fn();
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
}

describe("Step 83: Rotation CLI import isolation", () => {
  it("importing rotate-telemetry-keys.ts does not grant rotation-cli identity to an API or unset runtime", async () => {
    const provider = new LocalTestKeyProvider({
      keys: [{ keyId: "telemetry-cmk", keyVersion: 1, keyMaterial: KEY_V1 }],
      currentKey: { keyId: "telemetry-cmk", keyVersion: 1 },
    });
    const fakePool = {} as pg.Pool;

    try {
      await withServiceRoleEnvAsync(undefined, async () => {
        await assert.rejects(
          () =>
            runRotateTelemetryKeysCli(fakePool, provider, {
              organizationId: "11111111-1111-4111-8111-111111111111",
              dryRun: true,
            }),
          KeyAccessDeniedError,
        );
      });

      await withServiceRoleEnvAsync("api", async () => {
        await assert.rejects(
          () =>
            runRotateTelemetryKeysCli(fakePool, provider, {
              organizationId: "11111111-1111-4111-8111-111111111111",
              dryRun: true,
            }),
          KeyAccessDeniedError,
        );
      });
    } finally {
      provider.close();
    }
  });
});

describe.skipIf(!hasDatabase)("Step 83: Telemetry Envelope Encryption & Audit Integration", () => {
  let pool: pg.Pool;
  let rlsPool: pg.Pool;
  let teardownDb: () => Promise<void>;

  beforeAll(async () => {
    const setup = await setupIsolatedTestDatabase({
      dbName: "fluxora_test_telemetry_enc",
    });
    pool = setup.pool;
    teardownDb = setup.teardown;
    if (setup.appUrl) {
      rlsPool = new pg.Pool({ connectionString: setup.appUrl });
      setup.trackPool(rlsPool);
    } else {
      rlsPool = pool;
    }
  });

  afterAll(async () => {
    await teardownDb();
  });

  it("encrypts telemetry connection_config at rest, decrypts only for authorized org/identity, and records safe audit logs", async () => {
    const orgA = await createOrganization(pool, {
      name: `Telemetry Enc Org A ${Date.now()}`,
    });
    const orgB = await createOrganization(pool, {
      name: `Telemetry Enc Org B ${Date.now()}`,
    });

    const repoA = await createRepository(pool, {
      organizationId: orgA.id,
      githubRepoId: `${Math.floor(Math.random() * 1_000_000_000) + 1000}`,
      name: `enc-repo-${Date.now()}`,
      defaultBranch: "main",
    });

    const keyProvider = new LocalTestKeyProvider({
      keys: [
        { keyId: "telemetry-cmk", keyVersion: 1, keyMaterial: KEY_V1 },
        { keyId: "telemetry-cmk", keyVersion: 2, keyMaterial: KEY_V2 },
      ],
      currentKey: { keyId: "telemetry-cmk", keyVersion: 1 },
    });

    const apiIdentity = withServiceRoleEnv("api", () => createApiKeyIdentity());
    const plaintextSecret = JSON.stringify({
      apiKey: "dd-super-secret-api-key-987654",
      endpoint: "https://api.datadoghq.com",
    });

    const created = await createEncryptedTelemetrySource(
      rlsPool,
      {
        organizationId: orgA.id,
        repositoryId: repoA.id,
        provider: "datadog",
        plaintextConnectionConfig: plaintextSecret,
      },
      {
        keyProvider,
        callerIdentity: apiIdentity,
        correlationId: "corr-create-1",
      },
    );

    // Persisted value is an opaque kms:v1: envelope, never plaintext
    assert.ok(created.connectionConfig.startsWith("kms:v1:"));
    assert.equal(created.connectionConfig.includes("dd-super-secret-api-key-987654"), false);

    // Standard retrieval / listing returns only the opaque envelope
    const fetched = await getTelemetrySourceById(rlsPool, orgA.id, created.id);
    assert.ok(fetched);
    assert.equal(fetched.connectionConfig, created.connectionConfig);

    const listed = await listTelemetrySources(rlsPool, orgA.id, { repositoryId: repoA.id });
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.connectionConfig, created.connectionConfig);

    // Authorized decryption succeeds
    const decrypted = await decryptTelemetrySourceConfig(
      rlsPool,
      { organizationId: orgA.id, telemetrySourceId: created.id },
      { keyProvider, callerIdentity: apiIdentity, correlationId: "corr-dec-1" },
    );
    assert.ok(decrypted);
    assert.equal(decrypted.plaintextConnectionConfig, plaintextSecret);
    assert.equal(decrypted.metadata.keyVersion, 1);

    // Cross-tenant RLS blocks orgB from seeing or decrypting orgA's source
    const crossTenant = await decryptTelemetrySourceConfig(
      rlsPool,
      { organizationId: orgB.id, telemetrySourceId: created.id },
      { keyProvider, callerIdentity: apiIdentity },
    );
    assert.equal(crossTenant, null);

    // Forged/analysis identity is denied and audited
    const forgedAnalysisIdentity = {
      service: "worker-analysis",
      workerPool: "analysis",
    } as unknown as TrustedKeyCallerIdentity;

    await assert.rejects(
      () =>
        decryptTelemetrySourceConfig(
          rlsPool,
          { organizationId: orgA.id, telemetrySourceId: created.id },
          { keyProvider, callerIdentity: forgedAnalysisIdentity },
        ),
      KeyAccessDeniedError,
    );

    // Update encrypts new plaintext and never overwrites with plaintext
    const updatedSecret = JSON.stringify({
      apiKey: "dd-rotated-secret-key-000111",
    });
    const updated = await updateEncryptedTelemetrySource(
      rlsPool,
      orgA.id,
      created.id,
      { plaintextConnectionConfig: updatedSecret, status: "active" },
      { keyProvider, callerIdentity: apiIdentity },
    );
    assert.ok(updated);
    assert.ok(updated.connectionConfig.startsWith("kms:v1:"));
    assert.notEqual(updated.connectionConfig, created.connectionConfig);
    assert.equal(updated.status, "active");

    // Key rotation v1 -> v2 (dry-run then live, then idempotent)
    keyProvider.setCurrentKey("telemetry-cmk", 2);
    const rotationCliIdentity = withServiceRoleEnv("rotation-cli", () =>
      createRotationCliKeyIdentity({
        organizationId: orgA.id,
      }),
    );

    const drySummary = await rotateTelemetrySourceKeysForTenant(
      rlsPool,
      { organizationId: orgA.id, dryRun: true, correlationId: "rot-dry-1" },
      { keyProvider, callerIdentity: rotationCliIdentity },
    );
    assert.equal(drySummary.wouldRotateCount, 1);
    assert.equal(drySummary.rotatedCount, 0);

    const liveSummary = await withServiceRoleEnvAsync("rotation-cli", () =>
      runRotateTelemetryKeysCli(rlsPool, keyProvider, {
        organizationId: orgA.id,
        dryRun: false,
        correlationId: "rot-live-1",
      }),
    );
    assert.equal(liveSummary.rotatedCount, 1);
    assert.equal(liveSummary.failedCount, 0);

    // Idempotent second run
    const secondSummary = await withServiceRoleEnvAsync("rotation-cli", () =>
      runRotateTelemetryKeysCli(rlsPool, keyProvider, {
        organizationId: orgA.id,
        dryRun: false,
      }),
    );
    assert.equal(secondSummary.skippedCount, 1);
    assert.equal(secondSummary.rotatedCount, 0);

    // Decrypting after rotation returns updatedSecret with keyVersion 2
    const afterRotation = await decryptTelemetrySourceConfig(
      rlsPool,
      { organizationId: orgA.id, telemetrySourceId: created.id },
      { keyProvider, callerIdentity: apiIdentity },
    );
    assert.ok(afterRotation);
    assert.equal(afterRotation.plaintextConnectionConfig, updatedSecret);
    assert.equal(afterRotation.metadata.keyVersion, 2);

    // Verify tamper failure is audited and does not expose secrets
    await pool.query(
      `UPDATE public.telemetry_sources SET connection_config = $2 WHERE id = $1::uuid`,
      [created.id, "kms:v1:invalid-tampered-envelope"],
    );
    await assert.rejects(
      () =>
        decryptTelemetrySourceConfig(
          rlsPool,
          { organizationId: orgA.id, telemetrySourceId: created.id },
          { keyProvider, callerIdentity: apiIdentity },
        ),
      (err: unknown) => err instanceof Error,
    );

    // Verify audit_log records are tenant-scoped and contain zero secrets
    const logsA = await listAuditLogs(rlsPool, orgA.id, { limit: 50 });
    const actionsA = logsA.map((l) => l.action);
    assert.ok(actionsA.includes("crypto.encrypt"));
    assert.ok(actionsA.includes("crypto.decrypt"));
    assert.ok(actionsA.includes("crypto.key_access_denied"));
    assert.ok(actionsA.includes("crypto.key_rotation"));

    const serializedLogsA = JSON.stringify(logsA);
    assert.equal(serializedLogsA.includes("dd-super-secret-api-key-987654"), false);
    assert.equal(serializedLogsA.includes("dd-rotated-secret-key-000111"), false);

    const logsB = await listAuditLogs(rlsPool, orgB.id, { limit: 50 });
    assert.equal(logsB.length, 0);

    // Wrong key rejection
    const wrongProvider = new LocalTestKeyProvider({
      keys: [{ keyId: "telemetry-cmk", keyVersion: 2, keyMaterial: KEY_V1 }],
    });
    const source2 = await createEncryptedTelemetrySource(
      rlsPool,
      {
        organizationId: orgA.id,
        repositoryId: repoA.id,
        provider: "otel",
        plaintextConnectionConfig: { token: "otel-secret" },
      },
      { keyProvider, callerIdentity: apiIdentity },
    );
    await assert.rejects(
      () =>
        decryptTelemetrySourceConfig(
          rlsPool,
          { organizationId: orgA.id, telemetrySourceId: source2.id },
          { keyProvider: wrongProvider, callerIdentity: apiIdentity },
        ),
      (err: unknown) => err instanceof EnvelopeDecryptionError || err instanceof Error,
    );

    keyProvider.close();
    wrongProvider.close();
  });
});
