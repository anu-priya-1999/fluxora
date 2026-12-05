import assert from "node:assert/strict";
import { afterAll, afterEach, beforeAll, describe, it } from "vitest";

import { loadRootEnvFile } from "../cli/env.ts";
import { runMigrations } from "../migrate/runner.ts";
import { closePool, createPool } from "../pool.ts";
import { createOrganization } from "../repositories/organization.ts";
import { createRepository } from "../repositories/repository.ts";
import { createTelemetrySource, listTelemetrySources } from "../repositories/telemetry.ts";
import {
  deriveRuntimeTestDatabaseUrl,
  ensureRlsTestRole,
  getAdminDatabaseUrl,
  getScenarioTestDatabaseUrl,
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "./test-database.ts";

loadRootEnvFile();

const hasMigratorDatabase =
  typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
  process.env.MIGRATOR_DATABASE_URL.trim().length > 0;

describe("Test database provisioning identity separation (unit)", () => {
  const originalEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    WORKER_DATABASE_URL: process.env.WORKER_DATABASE_URL,
    MIGRATOR_DATABASE_URL: process.env.MIGRATOR_DATABASE_URL,
    FLUXORA_SCENARIO_TEST_DATABASE_URL:
      process.env.FLUXORA_SCENARIO_TEST_DATABASE_URL,
    FLUXORA_TEST_DATABASE_URL: process.env.FLUXORA_TEST_DATABASE_URL,
  };

  afterEach(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it("getAdminDatabaseUrl and getScenarioTestDatabaseUrl use MIGRATOR_DATABASE_URL and never fall back to DATABASE_URL", () => {
    process.env.DATABASE_URL =
      "postgresql://fluxora_app:app_pw@localhost:5432/fluxora_dev";
    process.env.MIGRATOR_DATABASE_URL =
      "postgresql://postgres:mig_pw@localhost:5432/fluxora_dev";
    delete process.env.FLUXORA_SCENARIO_TEST_DATABASE_URL;
    delete process.env.FLUXORA_TEST_DATABASE_URL;

    const adminUrl = new URL(getAdminDatabaseUrl());
    assert.equal(adminUrl.username, "postgres");
    assert.equal(adminUrl.pathname, "/postgres");

    const testUrl = new URL(getScenarioTestDatabaseUrl("fluxora_test_unit"));
    assert.equal(testUrl.username, "postgres");
    assert.equal(testUrl.pathname, "/fluxora_test_unit");
  });

  it("fails clearly when MIGRATOR_DATABASE_URL is missing or invalid", () => {
    process.env.DATABASE_URL =
      "postgresql://fluxora_app:app_pw@localhost:5432/fluxora_dev";
    delete process.env.FLUXORA_SCENARIO_TEST_DATABASE_URL;
    delete process.env.FLUXORA_TEST_DATABASE_URL;
    delete process.env.MIGRATOR_DATABASE_URL;

    assert.throws(
      () => getAdminDatabaseUrl(),
      /MIGRATOR_DATABASE_URL is not set/,
    );
    assert.throws(
      () => getScenarioTestDatabaseUrl("fluxora_test_missing"),
      /MIGRATOR_DATABASE_URL is not set/,
    );

    process.env.MIGRATOR_DATABASE_URL = "not-a-valid-url";
    assert.throws(
      () => getAdminDatabaseUrl(),
      /MIGRATOR_DATABASE_URL is not a valid PostgreSQL connection URL/,
    );

    process.env.MIGRATOR_DATABASE_URL =
      "postgresql://postgres:pw@db.example.com:5432/fluxora_dev";
    assert.throws(
      () => getAdminDatabaseUrl(),
      /unapproved remote host/,
    );
  });

  it("deriveRuntimeTestDatabaseUrl preserves runtime credentials and rejects fluxora_dev", () => {
    process.env.DATABASE_URL =
      "postgresql://fluxora_app:app_pw@localhost:5432/fluxora_dev";

    const appTestUrl = new URL(
      deriveRuntimeTestDatabaseUrl(
        "postgresql://fluxora_app:app_pw@localhost:5432/fluxora_dev",
        "fluxora_test_derived",
      ),
    );
    assert.equal(appTestUrl.username, "fluxora_app");
    assert.equal(appTestUrl.pathname, "/fluxora_test_derived");

    const workerTestUrl = new URL(
      deriveRuntimeTestDatabaseUrl(
        "postgresql://fluxora_worker:wrk_pw@localhost:5432/fluxora_dev",
        "fluxora_test_derived",
      ),
    );
    assert.equal(workerTestUrl.username, "fluxora_worker");
    assert.equal(workerTestUrl.pathname, "/fluxora_test_derived");

    assert.throws(
      () =>
        deriveRuntimeTestDatabaseUrl(
          "postgresql://fluxora_app:app_pw@localhost:5432/fluxora_dev",
          "fluxora_dev",
        ),
      /Safety violation/,
    );
  });
});

describe.skipIf(!hasMigratorDatabase)(
  "Test database provisioning vs runtime identity separation (PostgreSQL integration)",
  () => {
    let dbSetup: IsolatedTestDatabaseResult;
    const originalDatabaseUrl = process.env.DATABASE_URL;

    beforeAll(async () => {
      dbSetup = await setupIsolatedTestDatabase({
        dbName: "fluxora_test_identity_sep",
      });
    }, 60_000);

    afterAll(async () => {
      await closePool().catch(() => {});
      if (originalDatabaseUrl !== undefined) {
        process.env.DATABASE_URL = originalDatabaseUrl;
      }
      if (dbSetup) {
        await dbSetup.teardown();
      }
    });

    it("provisions and migrates using MIGRATOR_DATABASE_URL without overriding DATABASE_URL", async () => {
      assert.equal(process.env.DATABASE_URL, originalDatabaseUrl);

      const migIdentity = await dbSetup.migratorPool.query<{
        current_user: string;
        current_database: string;
      }>(`SELECT current_user, current_database()`);

      assert.equal(
        migIdentity.rows[0]?.current_database,
        "fluxora_test_identity_sep",
      );
      const migratorUsername = new URL(process.env.MIGRATOR_DATABASE_URL!)
        .username;
      assert.equal(migIdentity.rows[0]?.current_user, migratorUsername);

      const rerun = await runMigrations(dbSetup.migratorPool);
      assert.equal(rerun.applied.length, 0);
    });

    it("runtime roles (fluxora_app and fluxora_worker) cannot perform privileged provisioning operations and enforce cross-tenant RLS", async () => {
      assert.ok(dbSetup.appUrl, "DATABASE_URL must be configured");
      assert.ok(dbSetup.workerUrl, "WORKER_DATABASE_URL must be configured");

      const appPool = createPool(dbSetup.appUrl);
      const workerPool = createPool(dbSetup.workerUrl);

      try {
        const appIdRes = await appPool.query<{
          session_user: string;
          current_user: string;
          rolsuper: boolean;
          rolbypassrls: boolean;
        }>(
          `SELECT session_user, current_user, r.rolsuper, r.rolbypassrls
           FROM pg_catalog.pg_roles r
           WHERE r.rolname = current_user`,
        );
        assert.equal(appIdRes.rows[0]?.session_user, "fluxora_app");
        assert.equal(appIdRes.rows[0]?.current_user, "fluxora_app");
        assert.equal(appIdRes.rows[0]?.rolsuper, false);
        assert.equal(appIdRes.rows[0]?.rolbypassrls, false);

        const workerIdRes = await workerPool.query<{
          session_user: string;
          current_user: string;
          rolsuper: boolean;
          rolbypassrls: boolean;
        }>(
          `SELECT session_user, current_user, r.rolsuper, r.rolbypassrls
           FROM pg_catalog.pg_roles r
           WHERE r.rolname = current_user`,
        );
        assert.equal(workerIdRes.rows[0]?.session_user, "fluxora_worker");
        assert.equal(workerIdRes.rows[0]?.current_user, "fluxora_worker");
        assert.equal(workerIdRes.rows[0]?.rolsuper, false);
        assert.equal(workerIdRes.rows[0]?.rolbypassrls, false);

        // Runtime roles cannot run migrations, create databases, or create roles
        await assert.rejects(
          () => runMigrations(appPool),
          (err: unknown) =>
            typeof err === "object" &&
            err !== null &&
            "code" in err &&
            (err as { code: string }).code === "42501",
        );
        await assert.rejects(
          () => workerPool.query(`CREATE ROLE fluxora_should_fail`),
          (err: unknown) =>
            typeof err === "object" &&
            err !== null &&
            "code" in err &&
            (err as { code: string }).code === "42501",
        );
        await assert.rejects(
          () => appPool.query(`CREATE DATABASE fluxora_should_fail_test`),
          (err: unknown) =>
            typeof err === "object" &&
            err !== null &&
            "code" in err &&
            (err as { code: string }).code === "42501",
        );

        // Verify runtime roles can query telemetry_sources and worker cannot DELETE
        await appPool.query(`SELECT 1 FROM public.telemetry_sources LIMIT 1`);
        await workerPool.query(`SELECT 1 FROM public.telemetry_sources LIMIT 1`);
        await assert.rejects(
          () => workerPool.query(`DELETE FROM public.telemetry_sources`),
          (err: unknown) =>
            typeof err === "object" &&
            err !== null &&
            "code" in err &&
            (err as { code: string }).code === "42501",
        );

        // Provision telemetry source using migratorPool, then verify cross-tenant RLS via fluxora_rls_test
        await ensureRlsTestRole(dbSetup.migratorPool, {
          functions: ["public.fluxora_repository_in_current_tenant(uuid)"],
          tables: ["public.repositories", "public.telemetry_sources"],
        });

        const orgA = await createOrganization(dbSetup.migratorPool, {
          name: `id-sep-org-a-${Date.now()}`,
        });
        const orgB = await createOrganization(dbSetup.migratorPool, {
          name: `id-sep-org-b-${Date.now()}`,
        });
        const repoA = await createRepository(dbSetup.migratorPool, {
          organizationId: orgA.id,
          githubRepoId: String(Math.floor(Math.random() * 1_000_000) + 90_000),
          name: "id-sep-repo-a",
          defaultBranch: "main",
        });

        const sourceA = await createTelemetrySource(dbSetup.migratorPool, {
          organizationId: orgA.id,
          repositoryId: repoA.id,
          provider: "otel",
          connectionConfig: "enc:v1:test-kms-key:opaque-ciphertext-payload",
        });

        const prevRole = process.env.FLUXORA_DATABASE_ROLE;
        process.env.FLUXORA_DATABASE_ROLE = "fluxora_rls_test";
        try {
          const orgASources = await listTelemetrySources(
            dbSetup.migratorPool,
            orgA.id,
          );
          assert.equal(orgASources.some((s) => s.id === sourceA.id), true);

          const orgBSources = await listTelemetrySources(
            dbSetup.migratorPool,
            orgB.id,
          );
          assert.equal(orgBSources.some((s) => s.id === sourceA.id), false);
        } finally {
          if (prevRole === undefined) {
            delete process.env.FLUXORA_DATABASE_ROLE;
          } else {
            process.env.FLUXORA_DATABASE_ROLE = prevRole;
          }
        }
      } finally {
        await appPool.end().catch(() => {});
        await workerPool.end().catch(() => {});
      }
    });
  },
);
