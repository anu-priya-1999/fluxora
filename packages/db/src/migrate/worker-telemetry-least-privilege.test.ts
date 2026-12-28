import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, it } from "vitest";

import { loadRootEnvFile } from "../cli/env.ts";
import {
  getAdminDatabaseUrl,
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "../testing/test-database.ts";

loadRootEnvFile();

const migration0035Path = path.join(
  fileURLToPath(new URL("../../migrations/", import.meta.url)),
  "0035_worker_telemetry_least_privilege.sql",
);

const TELEMETRY_TABLES = [
  "public.observations",
  "public.telemetry_sources",
  "public.runtime_edge_enrichments",
] as const;

const QUEUE_LEASE_FUNCTIONS = [
  "public.fluxora_claim_next_job(text, integer)",
  "public.fluxora_renew_job_lease(uuid, text, integer)",
  "public.fluxora_complete_job(uuid, text)",
  "public.fluxora_fail_job(uuid, text, text)",
  "public.fluxora_retry_failed_job(uuid, text, integer, text)",
] as const;

const hasDbEnv =
  (typeof process.env.FLUXORA_SCENARIO_TEST_DATABASE_URL === "string" &&
    process.env.FLUXORA_SCENARIO_TEST_DATABASE_URL.trim().length > 0) ||
  (typeof process.env.FLUXORA_CLUSTER_LOCK_DATABASE_URL === "string" &&
    process.env.FLUXORA_CLUSTER_LOCK_DATABASE_URL.trim().length > 0) ||
  (typeof process.env.FLUXORA_QUEUE_TEST_DATABASE_URL === "string" &&
    process.env.FLUXORA_QUEUE_TEST_DATABASE_URL.trim().length > 0) ||
  (typeof process.env.DATABASE_URL === "string" &&
    process.env.DATABASE_URL.trim().length > 0);

const describeIfDb = hasDbEnv ? describe : describe.skip;

describe("Migration 0035: static SQL verification", () => {
  it("conditionally revokes DELETE from fluxora_worker on telemetry tables without touching fluxora_app", async () => {
    const sql = await readFile(migration0035Path, "utf8");

    assert.match(sql, /rolname\s*=\s*'fluxora_worker'/i);
    assert.match(
      sql,
      /REVOKE\s+DELETE\s+ON\s+TABLE\s+public\.observations\s+FROM\s+fluxora_worker/i,
    );
    assert.match(
      sql,
      /REVOKE\s+DELETE\s+ON\s+TABLE\s+public\.telemetry_sources\s+FROM\s+fluxora_worker/i,
    );
    assert.match(
      sql,
      /REVOKE\s+DELETE\s+ON\s+TABLE\s+public\.runtime_edge_enrichments\s+FROM\s+fluxora_worker/i,
    );
    assert.doesNotMatch(sql, /REVOKE\s+.*\s+FROM\s+fluxora_app/i);
  });
});

describeIfDb("Migration 0035: worker telemetry least-privilege integration", () => {
  let db: IsolatedTestDatabaseResult;

  beforeAll(async () => {
    db = await setupIsolatedTestDatabase({
      dbName: "fluxora_test_worker_priv",
    });
  }, 60_000);

  afterAll(async () => {
    if (db !== undefined) {
      await db.teardown();
    }
  });

  it("denies DELETE to fluxora_worker on observations, telemetry_sources, and runtime_edge_enrichments while preserving SELECT/INSERT/UPDATE", async () => {
    const roleExistsRes = await db.pool.query<{ exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') AS exists`,
    );
    assert.equal(roleExistsRes.rows[0]?.exists, true);

    for (const tableName of TELEMETRY_TABLES) {
      const privs = await db.pool.query<{
        can_select: boolean;
        can_insert: boolean;
        can_update: boolean;
        can_delete: boolean;
        app_can_delete: boolean;
      }>(
        `SELECT
          has_table_privilege('fluxora_worker', $1, 'SELECT') AS can_select,
          has_table_privilege('fluxora_worker', $1, 'INSERT') AS can_insert,
          has_table_privilege('fluxora_worker', $1, 'UPDATE') AS can_update,
          has_table_privilege('fluxora_worker', $1, 'DELETE') AS can_delete,
          has_table_privilege('fluxora_app', $1, 'DELETE') AS app_can_delete`,
        [tableName],
      );

      const row = privs.rows[0];
      assert.ok(row, `Missing privilege row for ${tableName}`);
      assert.equal(row.can_select, true, `${tableName}: SELECT should be preserved`);
      assert.equal(row.can_insert, true, `${tableName}: INSERT should be preserved`);
      assert.equal(row.can_update, true, `${tableName}: UPDATE should be preserved`);
      assert.equal(row.can_delete, false, `${tableName}: DELETE must be denied`);
      assert.equal(
        row.app_can_delete,
        true,
        `${tableName}: fluxora_app DELETE must remain intact`,
      );
    }
  });

  it("rejects actual DELETE statements executed as fluxora_worker on telemetry tables", async () => {
    const client = await db.pool.connect();
    try {
      for (const tableName of TELEMETRY_TABLES) {
        await client.query("BEGIN");
        await client.query("SET LOCAL ROLE fluxora_worker");
        await client.query(
          `SELECT set_config('app.current_org_id', '00000000-0000-4000-8000-000000000001', true)`,
        );

        // SELECT must succeed
        await client.query(`SELECT 1 FROM ${tableName} LIMIT 1`);

        // DELETE must fail with permission denied (42501)
        await assert.rejects(
          () => client.query(`DELETE FROM ${tableName}`),
          (error: unknown) =>
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            (error as { code: string }).code === "42501",
        );

        await client.query("ROLLBACK");
      }
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  });

  it("preserves RLS and FORCE ROW LEVEL SECURITY on all three telemetry tables", async () => {
    const res = await db.pool.query<{
      relname: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_catalog.pg_class c
       JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname = ANY($1::text[])
       ORDER BY c.relname`,
      [["observations", "telemetry_sources", "runtime_edge_enrichments"]],
    );

    assert.equal(res.rows.length, 3);
    for (const row of res.rows) {
      assert.equal(row.relrowsecurity, true, `${row.relname} must have RLS enabled`);
      assert.equal(
        row.relforcerowsecurity,
        true,
        `${row.relname} must have FORCE ROW LEVEL SECURITY enabled`,
      );
    }
  });

  it("revokes queue/lease EXECUTE permissions from retired legacy fluxora_worker", async () => {
    for (const fnSig of QUEUE_LEASE_FUNCTIONS) {
      const res = await db.pool.query<{ can_execute: boolean }>(
        `SELECT has_function_privilege('fluxora_worker', $1, 'EXECUTE') AS can_execute`,
        [fnSig],
      );
      assert.equal(
        res.rows[0]?.can_execute,
        false,
        `fluxora_worker must have EXECUTE revoked on ${fnSig} after migrations 0043-0044`,
      );
    }
  });

  it("verifies real separate API and worker login connections (session_user, current_user, rolsuper, rolbypassrls)", async () => {
    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const apiLoginRole = `fluxora_test_api_login_${suffix}`;
    const workerLoginRole = `fluxora_test_worker_login_${suffix}`;
    const testPassword = `TestPass_${suffix}_!`;

    const adminClient = new pg.Client({ connectionString: getAdminDatabaseUrl() });
    await adminClient.connect();

    try {
      await adminClient.query(
        `CREATE ROLE ${apiLoginRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '${testPassword}'`,
      );
      await adminClient.query(`GRANT fluxora_app TO ${apiLoginRole}`);

      await adminClient.query(
        `CREATE ROLE ${workerLoginRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '${testPassword}'`,
      );
      await adminClient.query(`GRANT fluxora_worker TO ${workerLoginRole}`);

      const apiUrl = new URL(db.testUrl);
      apiUrl.username = apiLoginRole;
      apiUrl.password = testPassword;

      const workerUrl = new URL(db.testUrl);
      workerUrl.username = workerLoginRole;
      workerUrl.password = testPassword;

      const apiClient = new pg.Client({ connectionString: apiUrl.toString() });
      const workerClient = new pg.Client({ connectionString: workerUrl.toString() });

      try {
        await apiClient.connect();
        await workerClient.connect();

        const apiIdentity = await apiClient.query<{
          session_user: string;
          current_user: string;
          rolsuper: boolean;
          rolbypassrls: boolean;
        }>(
          `SELECT session_user, current_user, r.rolsuper, r.rolbypassrls
           FROM pg_catalog.pg_roles r
           WHERE r.rolname = current_user`,
        );

        const workerIdentity = await workerClient.query<{
          session_user: string;
          current_user: string;
          rolsuper: boolean;
          rolbypassrls: boolean;
        }>(
          `SELECT session_user, current_user, r.rolsuper, r.rolbypassrls
           FROM pg_catalog.pg_roles r
           WHERE r.rolname = current_user`,
        );

        assert.equal(apiIdentity.rows[0]?.session_user, apiLoginRole);
        assert.equal(apiIdentity.rows[0]?.current_user, apiLoginRole);
        assert.equal(apiIdentity.rows[0]?.rolsuper, false);
        assert.equal(apiIdentity.rows[0]?.rolbypassrls, false);

        assert.equal(workerIdentity.rows[0]?.session_user, workerLoginRole);
        assert.equal(workerIdentity.rows[0]?.current_user, workerLoginRole);
        assert.equal(workerIdentity.rows[0]?.rolsuper, false);
        assert.equal(workerIdentity.rows[0]?.rolbypassrls, false);

        // Verify the real worker login connection is denied DELETE on telemetry tables
        for (const tableName of TELEMETRY_TABLES) {
          await workerClient.query("BEGIN");
          await workerClient.query(
            `SELECT set_config('app.current_org_id', '00000000-0000-4000-8000-000000000001', true)`,
          );
          await assert.rejects(
            () => workerClient.query(`DELETE FROM ${tableName}`),
            (error: unknown) =>
              typeof error === "object" &&
              error !== null &&
              "code" in error &&
              (error as { code: string }).code === "42501",
          );
          await workerClient.query("ROLLBACK");
        }
      } finally {
        await apiClient.end().catch(() => {});
        await workerClient.end().catch(() => {});
      }
    } finally {
      await adminClient.query(`DROP ROLE IF EXISTS ${apiLoginRole}`).catch(() => {});
      await adminClient.query(`DROP ROLE IF EXISTS ${workerLoginRole}`).catch(() => {});
      await adminClient.end().catch(() => {});
    }
  });
});
