import assert from "node:assert/strict";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, it } from "vitest";

import { loadRootEnvFile } from "../cli/env.ts";
import { runMigrations } from "../migrate/runner.ts";
import { closePool, createPool } from "../pool.ts";
import { createOrganization } from "../repositories/organization.ts";
import { createRepository } from "../repositories/repository.ts";
import { createTelemetrySource, listTelemetrySources } from "../repositories/telemetry.ts";
import {
  assertValidPostgresIdentifier,
  cleanupOrphanTestDatabases,
  DEFAULT_ORPHAN_RETENTION_HOURS,
  deriveDatabaseLockKeys,
  derivePoolTestDatabaseUrl,
  deriveRuntimeTestDatabaseUrl,
  ensureRlsTestRole,
  generateIsolatedTestDatabaseName,
  getAdminDatabaseUrl,
  getScenarioTestDatabaseUrl,
  isApprovedTestDatabaseName,
  isOrphanCleanupCandidateName,
  MIN_ORPHAN_RETENTION_HOURS,
  parseOwnershipCreatedAt,
  setupIsolatedTestDatabase,
  TEST_DB_OWNERSHIP_HARNESS,
  TEST_DB_OWNERSHIP_SCHEMA_VERSION,
  verifyConnectionMarker,
  type IsolatedTestDatabaseResult,
} from "./test-database.ts";

loadRootEnvFile();

const isCi = process.env.CI === "true";

const hasMigratorDatabase =
  typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
  process.env.MIGRATOR_DATABASE_URL.trim().length > 0;

const hasWorkerIngestDatabase =
  hasMigratorDatabase &&
  typeof process.env.WORKER_INGEST_DATABASE_URL === "string" &&
  process.env.WORKER_INGEST_DATABASE_URL.trim().length > 0;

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

describe.skipIf(!isCi && !hasWorkerIngestDatabase)(
  "Test database provisioning vs runtime identity separation (PostgreSQL integration)",
  () => {
    let dbSetup: IsolatedTestDatabaseResult;
    const originalDatabaseUrl = process.env.DATABASE_URL;

    beforeAll(async () => {
      dbSetup = await setupIsolatedTestDatabase({
        dbName: "fluxora_test_identity_sep",
        requiredWorkerPools: ["ingest"],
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

    it("runtime roles (fluxora_app and fluxora_worker_ingest) cannot perform privileged provisioning operations, enforce cross-tenant RLS, and legacy fluxora_worker is NOLOGIN", async () => {
      assert.ok(dbSetup.appUrl, "DATABASE_URL must be configured");
      assert.ok(
        dbSetup.workerPoolUrls.ingest,
        "WORKER_INGEST_DATABASE_URL must be configured",
      );
      assert.equal("workerUrl" in dbSetup, false);

      const legacyStatusRes = await dbSetup.migratorPool.query<{
        rolcanlogin: boolean;
      }>(`SELECT rolcanlogin FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker'`);
      assert.equal(
        legacyStatusRes.rows[0]?.rolcanlogin,
        false,
        "Legacy fluxora_worker must be NOLOGIN after migration 0043",
      );

      const membershipsBeforeRes = await dbSetup.migratorPool.query<{
        role: string;
        member: string;
      }>(
        `SELECT r.rolname AS role, m.rolname AS member
         FROM pg_catalog.pg_auth_members am
         JOIN pg_catalog.pg_roles r ON r.oid = am.roleid
         JOIN pg_catalog.pg_roles m ON m.oid = am.member
         WHERE r.rolname = 'fluxora_worker_ingest'
         ORDER BY 1, 2`,
      );

      const appPool = createPool(dbSetup.appUrl);
      const workerPool = createPool(dbSetup.workerPoolUrls.ingest);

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
        assert.equal(workerIdRes.rows[0]?.session_user, "fluxora_worker_ingest");
        assert.equal(workerIdRes.rows[0]?.current_user, "fluxora_worker_ingest");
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

        // Verify no cluster-wide role memberships were added for fluxora_worker_ingest
        const membershipsAfterRes = await dbSetup.migratorPool.query<{
          role: string;
          member: string;
        }>(
          `SELECT r.rolname AS role, m.rolname AS member
           FROM pg_catalog.pg_auth_members am
           JOIN pg_catalog.pg_roles r ON r.oid = am.roleid
           JOIN pg_catalog.pg_roles m ON m.oid = am.member
           WHERE r.rolname = 'fluxora_worker_ingest'
           ORDER BY 1, 2`,
        );
        assert.deepEqual(membershipsAfterRes.rows, membershipsBeforeRes.rows);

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
        await workerPool.end().catch(() => {});
        await appPool.end().catch(() => {});
      }
    });
  },
);

describe("Reusable isolated test-database naming, URL safety, and pool derivation (unit)", () => {
  const originalEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    WORKER_DATABASE_URL: process.env.WORKER_DATABASE_URL,
    WORKER_INGEST_DATABASE_URL: process.env.WORKER_INGEST_DATABASE_URL,
    WORKER_ANALYSIS_DATABASE_URL: process.env.WORKER_ANALYSIS_DATABASE_URL,
    MIGRATOR_DATABASE_URL: process.env.MIGRATOR_DATABASE_URL,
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

  it("generates unique, valid PostgreSQL identifiers with fluxora_it_ prefix", () => {
    const fixedDate = new Date("2026-12-22T10:00:00.000Z");
    const a = generateIsolatedTestDatabaseName(fixedDate);
    const b = generateIsolatedTestDatabaseName(fixedDate);
    assert.notEqual(a, b);
    assert.match(a, /^fluxora_it_20261222_[0-9a-f]{12}$/);
    assert.match(b, /^fluxora_it_20261222_[0-9a-f]{12}$/);
    assert.ok(Buffer.byteLength(a, "utf8") <= 63);
    assert.equal(isApprovedTestDatabaseName(a), true);
    assert.equal(isOrphanCleanupCandidateName(a), true);
  });

  it("rejects invalid, malicious, over-length, and reserved database names", () => {
    for (const bad of [
      "",
      "fluxora_it_UPPER",
      "fluxora_it_bad-name",
      "fluxora_it_bad;DROP DATABASE fluxora_dev",
      "1starts_with_digit",
      `fluxora_it_${"a".repeat(60)}`,
    ]) {
      assert.throws(() => assertValidPostgresIdentifier(bad), /Safety violation/);
      assert.equal(isApprovedTestDatabaseName(bad), false);
    }

    for (const reserved of [
      "postgres",
      "template0",
      "template1",
      "fluxora_dev",
      "fluxora_step72_bench_test",
      "fluxora_step82_role_audit",
      "nimphy_dev",
      "nimphy_e2e",
      "anything_prod",
      "staging_dev",
    ]) {
      assert.equal(isApprovedTestDatabaseName(reserved), false, `${reserved} must be rejected`);
      assert.equal(isOrphanCleanupCandidateName(reserved), false, `${reserved} must never be orphan-cleaned`);
    }

    // fluxora_queue_test is approved for job-queue-rls.test.ts, but never orphan cleanup
    assert.equal(isApprovedTestDatabaseName("fluxora_queue_test"), true);
    assert.equal(isOrphanCleanupCandidateName("fluxora_queue_test"), false);

    // Non-fluxora_it_ test databases are approved for explicit setup but never orphan cleanup
    assert.equal(isApprovedTestDatabaseName("fluxora_test_manual"), true);
    assert.equal(isOrphanCleanupCandidateName("fluxora_test_manual"), false);
  });

  it("preserves URI-special characters in passwords when deriving runtime and pool URLs", () => {
    process.env.DATABASE_URL =
      "postgresql://fluxora_app:app%40pw%2F1%3A2@localhost:5432/fluxora_dev";
    process.env.WORKER_INGEST_DATABASE_URL =
      "postgresql://fluxora_worker_ingest:ing%40pw%2F%231@localhost:5432/fluxora_dev";
    process.env.WORKER_ANALYSIS_DATABASE_URL =
      "postgresql://fluxora_worker_analysis:ana%2Bpw%3D2@127.0.0.1:5432/fluxora_dev";

    const dbName = "fluxora_it_20261222_a1b2c3d4e5f6";
    const appDerived = new URL(
      deriveRuntimeTestDatabaseUrl(process.env.DATABASE_URL, dbName),
    );
    assert.equal(appDerived.username, "fluxora_app");
    assert.equal(appDerived.password, "app%40pw%2F1%3A2");
    assert.equal(appDerived.pathname, `/${dbName}`);

    const ingestDerived = new URL(derivePoolTestDatabaseUrl("ingest", dbName));
    assert.equal(ingestDerived.username, "fluxora_worker_ingest");
    assert.equal(ingestDerived.password, "ing%40pw%2F%231");
    assert.equal(ingestDerived.pathname, `/${dbName}`);

    const analysisDerived = new URL(derivePoolTestDatabaseUrl("analysis", dbName));
    assert.equal(analysisDerived.username, "fluxora_worker_analysis");
    assert.equal(analysisDerived.password, "ana%2Bpw%3D2");
    assert.equal(analysisDerived.pathname, `/${dbName}`);
  });

  it("rejects missing pool URLs, legacy WORKER_DATABASE_URL fallback, and migrator/wrong roles", () => {
    const dbName = "fluxora_it_20261222_a1b2c3d4e5f6";
    process.env.DATABASE_URL =
      "postgresql://fluxora_app:app_pw@localhost:5432/fluxora_dev";
    process.env.WORKER_DATABASE_URL =
      "postgresql://fluxora_worker:legacy_pw@localhost:5432/fluxora_dev";
    delete process.env.WORKER_INGEST_DATABASE_URL;

    // Missing pool URL fails clearly and does NOT fall back to WORKER_DATABASE_URL
    assert.throws(
      () => derivePoolTestDatabaseUrl("ingest", dbName),
      /WORKER_INGEST_DATABASE_URL is required/,
    );

    // Legacy fluxora_worker username is rejected
    process.env.WORKER_INGEST_DATABASE_URL =
      "postgresql://fluxora_worker:legacy_pw@localhost:5432/fluxora_dev";
    assert.throws(
      () => derivePoolTestDatabaseUrl("ingest", dbName),
      /retired legacy role "fluxora_worker"/,
    );

    // Migrator or wrong pool username is rejected
    process.env.WORKER_INGEST_DATABASE_URL =
      "postgresql://postgres:mig_pw@localhost:5432/fluxora_dev";
    assert.throws(
      () => derivePoolTestDatabaseUrl("ingest", dbName),
      /must configure username "fluxora_worker_ingest"/,
    );
  });

  it("derives deterministic int4 advisory lock keys per database name", () => {
    const k1 = deriveDatabaseLockKeys("fluxora_it_20261222_a1b2c3d4e5f6");
    const k2 = deriveDatabaseLockKeys("fluxora_it_20261222_a1b2c3d4e5f6");
    const k3 = deriveDatabaseLockKeys("fluxora_it_20261222_b92e4f123456");

    assert.deepEqual(k1, k2);
    assert.notDeepEqual(k1, k3);
    assert.ok(Number.isInteger(k1[0]) && k1[0] >= -2147483648 && k1[0] <= 2147483647);
    assert.ok(Number.isInteger(k1[1]) && k1[1] >= -2147483648 && k1[1] <= 2147483647);
  });

  it("enforces minimum 24-hour orphan retention period", async () => {
    assert.equal(MIN_ORPHAN_RETENTION_HOURS, 24);
    assert.equal(DEFAULT_ORPHAN_RETENTION_HOURS, 24);

    for (const invalidHours of [23, 1, 0, -5, Number.NaN]) {
      await assert.rejects(
        () => cleanupOrphanTestDatabases({ minRetentionHours: invalidHours }),
        /Orphan retention period must be at least 24 hours/,
      );
    }
  });

  it("rejects missing, invalid, non-string/non-Date, and future created_at timestamps", () => {
    const now = new Date("2026-12-23T12:00:00.000Z");

    for (const bad of [
      null,
      undefined,
      "",
      "   ",
      "not-a-date",
      0,
      false,
      {},
      new Date(Number.NaN),
      "2026-12-23T12:00:01.000Z",
      new Date("2026-12-24T00:00:00.000Z"),
    ]) {
      assert.equal(
        parseOwnershipCreatedAt(bad, now),
        null,
        `Expected ${String(bad)} to fail closed`,
      );
    }

    const valid = parseOwnershipCreatedAt("2026-12-22T11:00:00.000Z", now);
    assert.ok(valid instanceof Date);
    assert.equal(valid.toISOString(), "2026-12-22T11:00:00.000Z");
  });
});

const hasPoolUrlsForLifecycle =
  hasMigratorDatabase &&
  typeof process.env.WORKER_INGEST_DATABASE_URL === "string" &&
  process.env.WORKER_INGEST_DATABASE_URL.trim().length > 0 &&
  typeof process.env.WORKER_ANALYSIS_DATABASE_URL === "string" &&
  process.env.WORKER_ANALYSIS_DATABASE_URL.trim().length > 0;

describe.skipIf(!isCi && !hasPoolUrlsForLifecycle)(
  "Reusable isolated test-database lifecycle & orphan cleanup (PostgreSQL integration)",
  () => {
    it("provisions unique fluxora_it_ databases, verifies pool identities + marker, isolates concurrent runs, and cleans up", async () => {
      const [db1, db2] = await Promise.all([
        setupIsolatedTestDatabase({
          requiredWorkerPools: ["ingest", "analysis"],
          requireAppUrl: true,
        }),
        setupIsolatedTestDatabase({
          requiredWorkerPools: ["ingest"],
        }),
      ]);

      try {
        assert.notEqual(db1.dbName, db2.dbName);
        assert.match(db1.dbName, /^fluxora_it_\d{8}_[0-9a-f]{12}$/);
        assert.match(db2.dbName, /^fluxora_it_\d{8}_[0-9a-f]{12}$/);

        assert.equal(db1.identityVerification.migrator.currentDatabase, db1.dbName);
        assert.equal(db1.identityVerification.app?.sessionUser, "fluxora_app");
        assert.equal(db1.identityVerification.workers.ingest?.sessionUser, "fluxora_worker_ingest");
        assert.equal(db1.identityVerification.workers.analysis?.sessionUser, "fluxora_worker_analysis");
        assert.equal(
          db1.identityVerification.workers.ingest?.currentDatabase,
          db1.dbName,
        );

        // Wrong marker and wrong role are rejected
        await assert.rejects(
          () => verifyConnectionMarker(db1.migratorPool, db1.dbName, "wrong-marker"),
          /run marker mismatch/,
        );
        await assert.rejects(
          () =>
            verifyConnectionMarker(
              db1.migratorPool,
              db1.dbName,
              db1.identityVerification.runMarker,
              "fluxora_worker_ingest",
            ),
          /expected session_user\/current_user "fluxora_worker_ingest"/,
        );

        // Active-run advisory locks prevent orphan cleanup from dropping db1 or db2
        const orphanReportDuringRun = await cleanupOrphanTestDatabases();
        assert.equal(orphanReportDuringRun.dropped.includes(db1.dbName), false);
        assert.equal(orphanReportDuringRun.dropped.includes(db2.dbName), false);
        assert.equal(orphanReportDuringRun.skippedActiveLock.includes(db1.dbName), true);
        assert.equal(orphanReportDuringRun.skippedActiveLock.includes(db2.dbName), true);
      } finally {
        await db1.teardown();
        await db2.teardown();
      }

      // Confirm both databases were dropped after teardown
      const adminClient = new pg.Client({ connectionString: getAdminDatabaseUrl() });
      await adminClient.connect();
      try {
        const res = await adminClient.query<{ datname: string }>(
          `SELECT datname::text AS datname FROM pg_catalog.pg_database WHERE datname = ANY($1::text[])`,
          [[db1.dbName, db2.dbName]],
        );
        assert.equal(res.rows.length, 0);
      } finally {
        await adminClient.end();
      }
    }, 120_000);

    it("cleans up partially provisioned database when worker pool verification fails", async () => {
      const prevIngest = process.env.WORKER_INGEST_DATABASE_URL;
      process.env.WORKER_INGEST_DATABASE_URL =
        "postgresql://fluxora_worker:legacy_pw@localhost:5432/fluxora_dev";

      const adminClient = new pg.Client({ connectionString: getAdminDatabaseUrl() });
      await adminClient.connect();
      const beforeRes = await adminClient.query<{ datname: string }>(
        `SELECT datname::text AS datname FROM pg_catalog.pg_database WHERE datname LIKE 'fluxora_it_%'`,
      );
      const beforeSet = new Set(beforeRes.rows.map((r) => r.datname));

      try {
        await assert.rejects(
          () =>
            setupIsolatedTestDatabase({
              requiredWorkerPools: ["ingest"],
              cleanupOrphans: false,
            }),
          /retired legacy role "fluxora_worker"/,
        );

        const afterRes = await adminClient.query<{ datname: string }>(
          `SELECT datname::text AS datname FROM pg_catalog.pg_database WHERE datname LIKE 'fluxora_it_%'`,
        );
        const leaked = afterRes.rows
          .map((r) => r.datname)
          .filter((name) => !beforeSet.has(name));
        assert.deepEqual(leaked, []);
      } finally {
        if (prevIngest === undefined) {
          delete process.env.WORKER_INGEST_DATABASE_URL;
        } else {
          process.env.WORKER_INGEST_DATABASE_URL = prevIngest;
        }
        await adminClient.end();
      }
    }, 60_000);

    it("never drops a pre-existing unmarked database, enforces 24h retention on reclamation, and only reclaims expired harness-owned databases", async () => {
      const unmarkedDbName = "fluxora_test_preexisting_unmarked";
      const youngOwnedDbName = "fluxora_test_reclaim_young";
      const expiredOwnedDbName = "fluxora_test_reclaim_expired";
      const adminClient = new pg.Client({ connectionString: getAdminDatabaseUrl() });
      await adminClient.connect();
      try {
        await adminClient.query(`DROP DATABASE IF EXISTS "${unmarkedDbName}";`);
        await adminClient.query(`CREATE DATABASE "${unmarkedDbName}";`);

        await assert.rejects(
          () =>
            setupIsolatedTestDatabase({
              dbName: unmarkedDbName,
              cleanupOrphans: false,
            }),
          /does not have a verified "fluxora-isolated-test-db" ownership marker/,
        );

        const existsRes = await adminClient.query<{ exists: boolean }>(
          `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = $1) AS exists`,
          [unmarkedDbName],
        );
        assert.equal(existsRes.rows[0]?.exists, true);

        // Seed a young (< 24h) pre-existing harness-owned database; setupIsolatedTestDatabase must NOT bypass retention
        await adminClient.query(`DROP DATABASE IF EXISTS "${youngOwnedDbName}";`);
        await adminClient.query(`CREATE DATABASE "${youngOwnedDbName}";`);
        const youngClient = new pg.Client({
          connectionString: getScenarioTestDatabaseUrl(youngOwnedDbName),
        });
        await youngClient.connect();
        try {
          await youngClient.query(`
            CREATE TABLE public.fluxora_test_db_ownership (
              schema_version integer NOT NULL,
              harness text NOT NULL,
              db_name text NOT NULL,
              run_marker text NOT NULL,
              created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
            );
          `);
          await youngClient.query(
            `INSERT INTO public.fluxora_test_db_ownership (schema_version, harness, db_name, run_marker)
             VALUES ($1, $2, $3, $4)`,
            [
              TEST_DB_OWNERSHIP_SCHEMA_VERSION,
              TEST_DB_OWNERSHIP_HARNESS,
              youngOwnedDbName,
              "recent-crashed-run",
            ],
          );
        } finally {
          await youngClient.end();
        }

        await assert.rejects(
          () =>
            setupIsolatedTestDatabase({
              dbName: youngOwnedDbName,
              cleanMigrations: false,
              cleanupOrphans: false,
            }),
          /within the 24-hour retention period/,
        );

        // Seed an expired (> 24h) pre-existing harness-owned database with no active connections
        await adminClient.query(`DROP DATABASE IF EXISTS "${expiredOwnedDbName}";`);
        await adminClient.query(`CREATE DATABASE "${expiredOwnedDbName}";`);
        const ownedClient = new pg.Client({
          connectionString: getScenarioTestDatabaseUrl(expiredOwnedDbName),
        });
        await ownedClient.connect();
        try {
          await ownedClient.query(`
            CREATE TABLE public.fluxora_test_db_ownership (
              schema_version integer NOT NULL,
              harness text NOT NULL,
              db_name text NOT NULL,
              run_marker text NOT NULL,
              created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
            );
          `);
          await ownedClient.query(
            `INSERT INTO public.fluxora_test_db_ownership (schema_version, harness, db_name, run_marker, created_at)
             VALUES ($1, $2, $3, $4, pg_catalog.now() - interval '25 hours')`,
            [
              TEST_DB_OWNERSHIP_SCHEMA_VERSION,
              TEST_DB_OWNERSHIP_HARNESS,
              expiredOwnedDbName,
              "prior-crashed-run",
            ],
          );
        } finally {
          await ownedClient.end();
        }

        const reclaimed = await setupIsolatedTestDatabase({
          dbName: expiredOwnedDbName,
          cleanMigrations: false,
          cleanupOrphans: false,
        });
        await reclaimed.teardown();
      } finally {
        await adminClient.query(`DROP DATABASE IF EXISTS "${unmarkedDbName}";`).catch(() => {});
        await adminClient.query(`DROP DATABASE IF EXISTS "${youngOwnedDbName}";`).catch(() => {});
        await adminClient.query(`DROP DATABASE IF EXISTS "${expiredOwnedDbName}";`).catch(() => {});
        await adminClient.end();
      }
    }, 60_000);

    it("enforces 24h orphan retention and skips young, active, unmarked, invalid-marker, future-timestamp, and concurrently owned databases while dropping old orphans", async () => {
      // 1. Concurrently owned active database (advisory lock held)
      const activeOwned = await setupIsolatedTestDatabase({
        cleanMigrations: false,
        cleanupOrphans: false,
      });

      const youngDirectName = generateIsolatedTestDatabaseName();
      const oldOrphanName = generateIsolatedTestDatabaseName();
      const activeOrphanName = generateIsolatedTestDatabaseName();
      const unmarkedDbName = generateIsolatedTestDatabaseName();
      const invalidMarkerDbName = generateIsolatedTestDatabaseName();
      const futureTimestampDbName = generateIsolatedTestDatabaseName();

      const adminClient = new pg.Client({ connectionString: getAdminDatabaseUrl() });
      await adminClient.connect();
      let activeConnClient: pg.Client | undefined;

      const seedOrphan = async (
        name: string,
        ageHours: number,
        opts?: { harness?: string; createdAtExpr?: string },
      ): Promise<void> => {
        await adminClient.query(`CREATE DATABASE "${name}";`);
        const url = new URL(getScenarioTestDatabaseUrl(name));
        const c = new pg.Client({ connectionString: url.toString() });
        await c.connect();
        try {
          await c.query(`
            CREATE TABLE public.fluxora_test_db_ownership (
              schema_version integer NOT NULL,
              harness text NOT NULL,
              db_name text NOT NULL,
              run_marker text NOT NULL,
              created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
            );
          `);
          if (opts?.createdAtExpr) {
            await c.query(
              `INSERT INTO public.fluxora_test_db_ownership (schema_version, harness, db_name, run_marker, created_at)
               VALUES ($1, $2, $3, $4, ${opts.createdAtExpr})`,
              [
                TEST_DB_OWNERSHIP_SCHEMA_VERSION,
                opts.harness ?? TEST_DB_OWNERSHIP_HARNESS,
                name,
                "test-orphan-marker",
              ],
            );
          } else {
            await c.query(
              `INSERT INTO public.fluxora_test_db_ownership (schema_version, harness, db_name, run_marker, created_at)
               VALUES ($1, $2, $3, $4, pg_catalog.now() - ($5 || ' hours')::interval)`,
              [
                TEST_DB_OWNERSHIP_SCHEMA_VERSION,
                opts?.harness ?? TEST_DB_OWNERSHIP_HARNESS,
                name,
                "test-orphan-marker",
                String(ageHours),
              ],
            );
          }
        } finally {
          await c.end();
        }
      };

      try {
        await seedOrphan(youngDirectName, 1);
        await seedOrphan(oldOrphanName, 25);
        await seedOrphan(activeOrphanName, 25);
        await seedOrphan(invalidMarkerDbName, 25, { harness: "other-harness" });
        await seedOrphan(futureTimestampDbName, 0, {
          createdAtExpr: "pg_catalog.now() + interval '2 hours'",
        });
        await adminClient.query(`CREATE DATABASE "${unmarkedDbName}";`);

        // Keep an active connection open on activeOrphanName
        activeConnClient = new pg.Client({
          connectionString: getScenarioTestDatabaseUrl(activeOrphanName),
        });
        await activeConnClient.connect();

        const report = await cleanupOrphanTestDatabases();

        // Concurrently owned -> skippedActiveLock
        assert.equal(report.skippedActiveLock.includes(activeOwned.dbName), true);
        assert.equal(report.dropped.includes(activeOwned.dbName), false);

        // Young (< 24h) -> skippedRetention
        assert.equal(report.skippedRetention.includes(youngDirectName), true);
        assert.equal(report.dropped.includes(youngDirectName), false);

        // Active connections (even though > 24h) -> skippedActiveConnections
        assert.equal(report.skippedActiveConnections.includes(activeOrphanName), true);
        assert.equal(report.dropped.includes(activeOrphanName), false);

        // Unmarked, invalid-marker, and future timestamp -> skippedMissingMarker
        assert.equal(report.skippedMissingMarker.includes(unmarkedDbName), true);
        assert.equal(report.dropped.includes(unmarkedDbName), false);
        assert.equal(report.skippedMissingMarker.includes(invalidMarkerDbName), true);
        assert.equal(report.dropped.includes(invalidMarkerDbName), false);
        assert.equal(report.skippedMissingMarker.includes(futureTimestampDbName), true);
        assert.equal(report.dropped.includes(futureTimestampDbName), false);

        // Old (> 24h, unlocked, no active connections, valid marker) -> dropped
        assert.equal(report.dropped.includes(oldOrphanName), true);

        // Verify ownership table schema constants match what was written
        assert.equal(TEST_DB_OWNERSHIP_SCHEMA_VERSION, 1);
        assert.equal(TEST_DB_OWNERSHIP_HARNESS, "fluxora-isolated-test-db");
      } finally {
        if (activeConnClient) {
          await activeConnClient.end().catch(() => {});
        }
        await activeOwned.teardown().catch(() => {});
        for (const name of [
          youngDirectName,
          oldOrphanName,
          activeOrphanName,
          unmarkedDbName,
          invalidMarkerDbName,
          futureTimestampDbName,
        ]) {
          await adminClient.query(`DROP DATABASE IF EXISTS "${name}";`).catch(() => {});
        }
        await adminClient.end();
      }
    }, 120_000);

    it("reports teardown failures without hiding them", async () => {
      const db = await setupIsolatedTestDatabase({
        cleanMigrations: false,
        cleanupOrphans: false,
      });

      // Open an untracked external connection to trigger a non-FORCE DROP DATABASE failure
      const lingeringClient = new pg.Client({ connectionString: db.migratorUrl });
      await lingeringClient.connect();

      await assert.rejects(
        () => db.teardown(),
        (err: unknown) =>
          err instanceof AggregateError &&
          err.message.includes(db.dbName),
      );

      await lingeringClient.end();
      const adminClient = new pg.Client({ connectionString: getAdminDatabaseUrl() });
      await adminClient.connect();
      try {
        await adminClient.query(`DROP DATABASE IF EXISTS "${db.dbName}";`);
      } finally {
        await adminClient.end();
      }
    }, 60_000);
  },
);
