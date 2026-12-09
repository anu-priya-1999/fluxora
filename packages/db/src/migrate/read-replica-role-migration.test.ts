import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, it } from "vitest";

import { loadRootEnvFile } from "../cli/env.ts";
import {
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "../testing/test-database.ts";

loadRootEnvFile();

const migration0037Path = path.join(
  fileURLToPath(new URL("../../migrations/", import.meta.url)),
  "0037_read_replica_role.sql",
);

const REPLICA_TABLES = [
  "public.organizations",
  "public.repositories",
  "public.repository_snapshots",
  "public.commits",
  "public.analysis_runs",
  "public.graph_nodes",
  "public.graph_edges",
  "public.evidence",
  "public.runtime_edge_enrichments",
] as const;

const GUARD_FUNCTIONS = [
  "public.fluxora_snapshot_in_current_tenant(uuid)",
  "public.fluxora_analysis_run_in_current_tenant(uuid)",
] as const;

const hasDbEnv =
  (typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
    process.env.MIGRATOR_DATABASE_URL.trim().length > 0) ||
  (typeof process.env.DATABASE_URL === "string" &&
    process.env.DATABASE_URL.trim().length > 0);

const describeIfDb = hasDbEnv ? describe : describe.skip;

describe("Migration 0037: static SQL verification", () => {
  it("fails explicitly when fluxora_read_replica is missing or lacks grant authority", async () => {
    const sql = await readFile(migration0037Path, "utf8");

    assert.match(sql, /NOT EXISTS\s*\(\s*SELECT 1 FROM pg_catalog\.pg_roles WHERE rolname = 'fluxora_read_replica'\s*\)/i);
    assert.match(sql, /RAISE EXCEPTION/i);
    assert.match(sql, /fluxora_snapshot_in_current_tenant\(uuid\)/);
    assert.match(sql, /fluxora_analysis_run_in_current_tenant\(uuid\)/);
    assert.match(sql, /EXECUTE WITH GRANT OPTION/i);
  });
});

describeIfDb("Migration 0037: read-replica role prerequisites & grants", () => {
  let db: IsolatedTestDatabaseResult;
  let migrationSql: string;

  beforeAll(async () => {
    migrationSql = await readFile(migration0037Path, "utf8");
    db = await setupIsolatedTestDatabase({
      dbName: `fluxora_test_m0037_${Date.now()}`,
    });

    // Ensure fluxora_read_replica exists with least-privilege attributes for baseline tests
    await db.migratorPool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_read_replica') THEN
          CREATE ROLE fluxora_read_replica
            NOLOGIN
            NOSUPERUSER
            NOCREATEDB
            NOCREATEROLE
            NOINHERIT
            NOREPLICATION
            NOBYPASSRLS;
        END IF;
      END
      $$;
    `);
  }, 60_000);

  afterAll(async () => {
    if (db !== undefined) {
      await db.teardown();
    }
  });

  it("fails explicitly when fluxora_read_replica does not exist", async () => {
    const client = await db.migratorPool.connect();
    try {
      await client.query("BEGIN");
      const tempName = `fluxora_read_replica_absent_${Date.now()}`;
      await client.query(`ALTER ROLE fluxora_read_replica RENAME TO ${tempName}`);

      await assert.rejects(
        () => client.query(migrationSql),
        (err: Error) => {
          assert.match(err.message, /Required role "fluxora_read_replica" does not exist/i);
          return true;
        },
      );
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  });

  it("rejects fluxora_read_replica with any elevated security attribute", async () => {
    const unsafeAttributes = [
      "SUPERUSER",
      "BYPASSRLS",
      "CREATEDB",
      "CREATEROLE",
      "REPLICATION",
    ] as const;

    for (const attr of unsafeAttributes) {
      const client = await db.migratorPool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`ALTER ROLE fluxora_read_replica WITH ${attr}`);

        await assert.rejects(
          () => client.query(migrationSql),
          (err: Error) => {
            assert.match(err.message, /unsafe attributes/i);
            return true;
          },
        );
      } finally {
        await client.query("ROLLBACK").catch(() => {});
        client.release();
      }
    }
  });

  it("fails with an actionable exception when migrator lacks grant authority and does not partially succeed", async () => {
    const client = await db.migratorPool.connect();
    try {
      await client.query("BEGIN");

      // Revoke existing EXECUTE so we can prove no partial grant occurs
      await client.query(`
        REVOKE EXECUTE ON FUNCTION public.fluxora_snapshot_in_current_tenant(uuid) FROM fluxora_read_replica;
        REVOKE EXECUTE ON FUNCTION public.fluxora_analysis_run_in_current_tenant(uuid) FROM fluxora_read_replica;
      `);

      const unprivRole = `fluxora_unpriv_migrator_${Date.now()}`;
      await client.query(`
        CREATE ROLE ${unprivRole} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
        GRANT USAGE ON SCHEMA public TO ${unprivRole};
      `);

      // Transfer table ownership so table grants wouldn't fail first, isolating function-grant authority
      for (const tableName of REPLICA_TABLES) {
        await client.query(`ALTER TABLE ${tableName} OWNER TO ${unprivRole}`);
      }

      await client.query(`SET LOCAL ROLE ${unprivRole}`);

      await assert.rejects(
        () => client.query(migrationSql),
        (err: Error) => {
          assert.match(err.message, /lacks authority to grant EXECUTE/i);
          assert.match(err.message, /fluxora_tenant_guard/);
          return true;
        },
      );

      // Verify transaction aborted (cannot partially commit)
      await assert.rejects(
        () => client.query("SELECT 1"),
        (err: { code?: string }) => err.code === "25P02",
      );
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  });

  it("succeeds under a non-superuser migrator with fluxora_tenant_guard membership and preserves least privilege", async () => {
    const client = await db.migratorPool.connect();
    try {
      await client.query("BEGIN");

      await client.query(`
        REVOKE EXECUTE ON FUNCTION public.fluxora_snapshot_in_current_tenant(uuid) FROM fluxora_read_replica;
        REVOKE EXECUTE ON FUNCTION public.fluxora_analysis_run_in_current_tenant(uuid) FROM fluxora_read_replica;
      `);

      const nonSuperMigrator = `fluxora_nonsuper_migrator_${Date.now()}`;
      await client.query(`
        CREATE ROLE ${nonSuperMigrator} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
        GRANT USAGE ON SCHEMA public TO ${nonSuperMigrator};
        GRANT fluxora_tenant_guard TO ${nonSuperMigrator} WITH INHERIT TRUE;
      `);

      for (const tableName of REPLICA_TABLES) {
        await client.query(`ALTER TABLE ${tableName} OWNER TO ${nonSuperMigrator}`);
      }

      await client.query(`SET LOCAL ROLE ${nonSuperMigrator}`);
      await client.query(migrationSql);
      await client.query("RESET ROLE");

      for (const fnSig of GUARD_FUNCTIONS) {
        const res = await client.query<{ can_exec: boolean; owner: string }>(
          `SELECT
            pg_catalog.has_function_privilege('fluxora_read_replica', $1::regprocedure, 'EXECUTE') AS can_exec,
            r.rolname AS owner
          FROM pg_catalog.pg_proc p
          JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
          WHERE p.oid = $1::regprocedure`,
          [fnSig],
        );
        assert.equal(res.rows[0]?.can_exec, true, `${fnSig}: replica must have EXECUTE`);
        assert.equal(res.rows[0]?.owner, "fluxora_tenant_guard", `${fnSig}: owner must remain fluxora_tenant_guard`);
      }

      for (const tableName of REPLICA_TABLES) {
        const privRes = await client.query<{
          can_select: boolean;
          can_insert: boolean;
          can_update: boolean;
          can_delete: boolean;
        }>(
          `SELECT
            has_table_privilege('fluxora_read_replica', $1, 'SELECT') AS can_select,
            has_table_privilege('fluxora_read_replica', $1, 'INSERT') AS can_insert,
            has_table_privilege('fluxora_read_replica', $1, 'UPDATE') AS can_update,
            has_table_privilege('fluxora_read_replica', $1, 'DELETE') AS can_delete`,
          [tableName],
        );
        const row = privRes.rows[0];
        assert.ok(row);
        assert.equal(row.can_select, true, `${tableName}: SELECT required`);
        assert.equal(row.can_insert, false, `${tableName}: INSERT forbidden`);
        assert.equal(row.can_update, false, `${tableName}: UPDATE forbidden`);
        assert.equal(row.can_delete, false, `${tableName}: DELETE forbidden`);
      }
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  });

  it("succeeds under a non-superuser migrator with SET-only (NOINHERIT) membership in fluxora_tenant_guard", async () => {
    const client = await db.migratorPool.connect();
    try {
      await client.query("BEGIN");

      await client.query(`
        REVOKE EXECUTE ON FUNCTION public.fluxora_snapshot_in_current_tenant(uuid) FROM fluxora_read_replica;
        REVOKE EXECUTE ON FUNCTION public.fluxora_analysis_run_in_current_tenant(uuid) FROM fluxora_read_replica;
      `);

      const setOnlyMigrator = `fluxora_setonly_migrator_${Date.now()}`;
      await client.query(`
        CREATE ROLE ${setOnlyMigrator} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
        GRANT USAGE ON SCHEMA public TO ${setOnlyMigrator};
        DO $$
        BEGIN
          IF pg_catalog.current_setting('server_version_num')::int >= 160000 THEN
            GRANT fluxora_tenant_guard TO ${setOnlyMigrator} WITH SET TRUE, INHERIT FALSE, ADMIN FALSE;
          ELSE
            GRANT fluxora_tenant_guard TO ${setOnlyMigrator};
          END IF;
        END $$;
      `);

      for (const tableName of REPLICA_TABLES) {
        await client.query(`ALTER TABLE ${tableName} OWNER TO ${setOnlyMigrator}`);
      }

      await client.query(`SET LOCAL ROLE ${setOnlyMigrator}`);
      await client.query(migrationSql);
      await client.query("RESET ROLE");

      for (const fnSig of GUARD_FUNCTIONS) {
        const res = await client.query<{ can_exec: boolean }>(
          `SELECT pg_catalog.has_function_privilege('fluxora_read_replica', $1::regprocedure, 'EXECUTE') AS can_exec`,
          [fnSig],
        );
        assert.equal(res.rows[0]?.can_exec, true, `${fnSig}: replica must have EXECUTE`);
      }
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  });

  it("is idempotent when rerun on an already-migrated database", async () => {
    await db.migratorPool.query(migrationSql);
    await db.migratorPool.query(migrationSql);

    for (const fnSig of GUARD_FUNCTIONS) {
      const res = await db.migratorPool.query<{ can_exec: boolean }>(
        `SELECT pg_catalog.has_function_privilege('fluxora_read_replica', $1::regprocedure, 'EXECUTE') AS can_exec`,
        [fnSig],
      );
      assert.equal(res.rows[0]?.can_exec, true);
    }
  });
});
