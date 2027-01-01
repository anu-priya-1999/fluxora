import assert from "node:assert/strict";
import { afterEach, describe, it } from "vitest";

import {
  getDatabaseUrl,
  getMigratorDatabaseUrl,
  getWorkerDatabaseUrl,
} from "./config.ts";
import {
  closePool,
  configurePool,
  getConfiguredPoolUrl,
  getPool,
} from "./pool.ts";

describe("Runtime database identity configuration and pool isolation", () => {
  const originalEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    WORKER_DATABASE_URL: process.env.WORKER_DATABASE_URL,
    MIGRATOR_DATABASE_URL: process.env.MIGRATOR_DATABASE_URL,
    NODE_ENV: process.env.NODE_ENV,
  };

  afterEach(async () => {
    await closePool();

    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it("API pool resolves DATABASE_URL and ignores WORKER_DATABASE_URL and MIGRATOR_DATABASE_URL", async () => {
    process.env.DATABASE_URL =
      "postgresql://fluxora_app:api_secret@localhost:5432/fluxora_dev";
    process.env.WORKER_DATABASE_URL =
      "postgresql://fluxora_worker:worker_secret@localhost:5432/fluxora_dev";
    process.env.MIGRATOR_DATABASE_URL =
      "postgresql://postgres:migrator_secret@localhost:5432/fluxora_dev";

    assert.equal(getDatabaseUrl(), process.env.DATABASE_URL);

    getPool();
    assert.equal(getConfiguredPoolUrl(), process.env.DATABASE_URL);
  });

  it("getWorkerDatabaseUrl resolves WORKER_DATABASE_URL and never falls back in production", () => {
    process.env.DATABASE_URL =
      "postgresql://fluxora_app:api_secret@localhost:5432/fluxora_dev";
    delete process.env.WORKER_DATABASE_URL;
    process.env.NODE_ENV = "production";

    assert.throws(
      () => getWorkerDatabaseUrl(),
      /WORKER_DATABASE_URL is not set/,
    );
    assert.throws(
      () => getWorkerDatabaseUrl({ allowDatabaseUrlFallback: true }),
      /WORKER_DATABASE_URL is not set/,
    );

    process.env.WORKER_DATABASE_URL =
      "postgresql://fluxora_worker:worker_secret@localhost:5432/fluxora_dev?sslmode=verify-full";
    assert.equal(getWorkerDatabaseUrl(), process.env.WORKER_DATABASE_URL);
  });

  it("getWorkerDatabaseUrl allows explicit fallback only in non-production scenarios", () => {
    process.env.DATABASE_URL =
      "postgresql://postgres:dev_secret@localhost:5432/fluxora_dev";
    delete process.env.WORKER_DATABASE_URL;
    process.env.NODE_ENV = "test";

    assert.throws(
      () => getWorkerDatabaseUrl(),
      /WORKER_DATABASE_URL is not set/,
    );
    assert.equal(
      getWorkerDatabaseUrl({ allowDatabaseUrlFallback: true }),
      process.env.DATABASE_URL,
    );
  });

  it("configurePool sets the process-local pool URL and rejects reconfiguration with a different URL", async () => {
    const workerUrl =
      "postgresql://fluxora_worker:worker_secret@localhost:5432/fluxora_dev";
    const apiUrl =
      "postgresql://fluxora_app:api_secret@localhost:5432/fluxora_dev";

    const configured = configurePool(workerUrl);
    assert.equal(getPool(), configured);
    assert.equal(getConfiguredPoolUrl(), workerUrl);

    // Same URL is idempotent
    assert.equal(configurePool(workerUrl), configured);

    // Different URL is rejected without leaking secrets
    assert.throws(
      () => configurePool(apiUrl),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /already initialized/);
        assert.doesNotMatch(err.message, /api_secret/);
        assert.doesNotMatch(err.message, /worker_secret/);
        return true;
      },
    );
  });

  it("keeps connection strings and passwords out of validation errors", () => {
    process.env.WORKER_DATABASE_URL = "http://user:super_secret_pw@localhost/db";
    assert.throws(
      () => getWorkerDatabaseUrl(),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /must use a postgres:\/\/ or postgresql:\/\/ protocol/);
        assert.doesNotMatch(err.message, /super_secret_pw/);
        return true;
      },
    );

    process.env.MIGRATOR_DATABASE_URL = "not-a-url-secret_pw";
    assert.throws(
      () => getMigratorDatabaseUrl({ allowDatabaseUrlFallback: false }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /not a valid PostgreSQL connection URL/);
        assert.doesNotMatch(err.message, /secret_pw/);
        return true;
      },
    );
  });

  it("getMigratorDatabaseUrl prefers MIGRATOR_DATABASE_URL and falls back to DATABASE_URL without affecting getDatabaseUrl", () => {
    process.env.DATABASE_URL =
      "postgresql://fluxora_app:api_secret@localhost:5432/fluxora_dev";
    delete process.env.MIGRATOR_DATABASE_URL;

    assert.equal(getMigratorDatabaseUrl(), process.env.DATABASE_URL);

    process.env.MIGRATOR_DATABASE_URL =
      "postgresql://postgres:migrator_secret@localhost:5432/fluxora_dev";
    assert.equal(getMigratorDatabaseUrl(), process.env.MIGRATOR_DATABASE_URL);
    assert.equal(getDatabaseUrl(), process.env.DATABASE_URL);
    assert.equal(getConfiguredPoolUrl(), undefined);
  });
});
