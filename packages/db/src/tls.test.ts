import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import {
  PostgresTlsConfigurationError,
  getDatabaseUrl,
  getReadReplicaDatabaseUrl,
  getWorkerPoolDatabaseUrl,
  resolvePostgresSslOptions,
} from "./config.ts";
import { closePool, createPool, createReadReplicaPool } from "./pool.ts";

const VALID_CERT_PEM = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtestcertificatedata",
  "-----END CERTIFICATE-----",
].join("\n");

describe("Step 84: PostgreSQL TLS in-transit enforcement", () => {
  const originalEnv = { ...process.env };

  afterEach(async () => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
    await closePool();
  });

  it("rejects non-TLS PostgreSQL URLs in NODE_ENV=production without leaking credentials", () => {
    const prodEnv: NodeJS.ProcessEnv = { NODE_ENV: "production" };
    const secretUrl =
      "postgresql://fluxora_app:super_secret_pw@rds.internal:5432/fluxora_prod";

    assert.throws(
      () => resolvePostgresSslOptions(secretUrl, prodEnv),
      (err: unknown) => {
        assert.ok(err instanceof PostgresTlsConfigurationError);
        assert.ok(!err.message.includes("super_secret_pw"));
        assert.ok(!err.message.includes("fluxora_app"));
        assert.ok(!err.message.includes("rds.internal"));
        return true;
      },
    );

    process.env.NODE_ENV = "production";
    process.env.DATABASE_URL = secretUrl;
    assert.throws(() => getDatabaseUrl(), PostgresTlsConfigurationError);

    process.env.READ_REPLICA_DATABASE_URL = secretUrl;
    assert.throws(() => getReadReplicaDatabaseUrl(), PostgresTlsConfigurationError);

    process.env.WORKER_INGEST_DATABASE_URL = secretUrl;
    assert.throws(
      () => getWorkerPoolDatabaseUrl("ingest"),
      PostgresTlsConfigurationError,
    );

    assert.throws(() => createPool(secretUrl), PostgresTlsConfigurationError);
    assert.throws(
      () => createReadReplicaPool(secretUrl),
      PostgresTlsConfigurationError,
    );
  });

  it("rejects insecure sslmode values and certificate-verification bypasses in production", () => {
    const prodEnv: NodeJS.ProcessEnv = { NODE_ENV: "production" };

    for (const mode of ["disable", "allow", "prefer", "no-verify", "invalid"]) {
      assert.throws(
        () =>
          resolvePostgresSslOptions(
            `postgresql://fluxora_app:pw@rds.internal:5432/fluxora?sslmode=${mode}`,
            prodEnv,
          ),
        PostgresTlsConfigurationError,
      );
    }

    assert.throws(
      () =>
        resolvePostgresSslOptions(
          "postgresql://fluxora_app:pw@rds.internal:5432/fluxora?ssl=false",
          prodEnv,
        ),
      PostgresTlsConfigurationError,
    );

    assert.throws(
      () =>
        resolvePostgresSslOptions(
          "postgresql://fluxora_app:pw@rds.internal:5432/fluxora?sslmode=verify-full&sslrejectunauthorized=false",
          prodEnv,
        ),
      PostgresTlsConfigurationError,
    );

    assert.throws(
      () =>
        resolvePostgresSslOptions(
          "postgresql://fluxora_app:pw@rds.internal:5432/fluxora",
          { NODE_ENV: "production", PGSSLMODE: "disable" },
        ),
      PostgresTlsConfigurationError,
    );

    assert.throws(
      () =>
        resolvePostgresSslOptions(
          "postgresql://fluxora_app:pw@rds.internal:5432/fluxora?sslmode=verify-full",
          { NODE_ENV: "production", NODE_TLS_REJECT_UNAUTHORIZED: "0" },
        ),
      PostgresTlsConfigurationError,
    );
  });

  it("rejects sslmode=no-verify and sslrejectunauthorized=false even in non-production", () => {
    const devEnv: NodeJS.ProcessEnv = { NODE_ENV: "test" };

    assert.throws(
      () =>
        resolvePostgresSslOptions(
          "postgresql://fluxora_app:pw@localhost:5432/fluxora?sslmode=no-verify",
          devEnv,
        ),
      PostgresTlsConfigurationError,
    );

    assert.throws(
      () =>
        resolvePostgresSslOptions(
          "postgresql://fluxora_app:pw@localhost:5432/fluxora?sslmode=require&sslrejectunauthorized=false",
          devEnv,
        ),
      PostgresTlsConfigurationError,
    );
  });

  it("enforces rejectUnauthorized=true for valid TLS URLs in production and loads CA bundles", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "fluxora-pg-ca-"));
    const caPath = path.join(dir, "rds-ca.pem");
    await writeFile(caPath, VALID_CERT_PEM, "utf8");

    try {
      for (const mode of ["require", "verify-ca", "verify-full"]) {
        const ssl = resolvePostgresSslOptions(
          `postgresql://fluxora_app:pw@rds.internal:5432/fluxora?sslmode=${mode}`,
          { NODE_ENV: "production", DATABASE_SSL_CA_PATH: caPath },
        );
        assert.deepEqual(ssl, {
          rejectUnauthorized: true,
          ca: VALID_CERT_PEM,
        });
      }

      const inlineSsl = resolvePostgresSslOptions(
        "postgresql://fluxora_app:pw@rds.internal:5432/fluxora?sslmode=verify-full",
        { NODE_ENV: "production", DATABASE_SSL_CA: VALID_CERT_PEM },
      );
      assert.deepEqual(inlineSsl, {
        rejectUnauthorized: true,
        ca: VALID_CERT_PEM,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when configured CA certificate path is missing or invalid", async () => {
    assert.throws(
      () =>
        resolvePostgresSslOptions(
          "postgresql://fluxora_app:pw@rds.internal:5432/fluxora?sslmode=verify-full",
          {
            NODE_ENV: "production",
            DATABASE_SSL_CA_PATH: "/nonexistent/rds-ca.pem",
          },
        ),
      PostgresTlsConfigurationError,
    );

    assert.throws(
      () =>
        resolvePostgresSslOptions(
          "postgresql://fluxora_app:pw@rds.internal:5432/fluxora?sslmode=verify-full",
          {
            NODE_ENV: "production",
            DATABASE_SSL_CA: "not-a-pem-cert",
          },
        ),
      PostgresTlsConfigurationError,
    );
  });

  it("preserves local/test unencrypted connections outside production", () => {
    const ssl = resolvePostgresSslOptions(
      "postgresql://fluxora:fluxora@localhost:5433/fluxora_dev",
      { NODE_ENV: "development" },
    );
    assert.equal(ssl, undefined);
  });
});
