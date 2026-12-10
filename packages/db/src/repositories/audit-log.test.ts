import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";
import type pg from "pg";

import { loadRootEnvFile } from "../cli/env.ts";
import { runMigrations } from "../migrate/runner.ts";
import { listAuditLogs, recordAuditLog } from "./audit-log.ts";
import { createOrganization } from "./organization.ts";
import { DATABASE_ROLE_ENV, withTenant } from "../tenant.ts";
import {
  ensureRlsTestRole,
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "../testing/test-database.ts";

loadRootEnvFile();

const hasDatabase =
  (typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
    process.env.MIGRATOR_DATABASE_URL.length > 0) ||
  (typeof process.env.DATABASE_URL === "string" &&
    process.env.DATABASE_URL.length > 0);

describe.skipIf(!hasDatabase)(
  "Step 75: Append-only audit_log RLS & immutability integration",
  () => {
    let dbSetup: IsolatedTestDatabaseResult;
    let rlsPool: pg.Pool;
    let originalRole: string | undefined;
    let orgAId: string;
    let orgBId: string;

    beforeAll(async () => {
      originalRole = process.env[DATABASE_ROLE_ENV];
      dbSetup = await setupIsolatedTestDatabase({
        dbName: `fluxora_test_audit_${Date.now()}`,
        cleanMigrations: false,
      });

      await runMigrations(dbSetup.migratorPool);
      await ensureRlsTestRole(dbSetup.migratorPool, {
        tables: ["organizations", "audit_log"],
      });

      rlsPool = dbSetup.pool;
      process.env[DATABASE_ROLE_ENV] = "fluxora_rls_test";

      const orgA = await createOrganization(rlsPool, {
        name: `Audit Org A ${Date.now()}`,
      });
      const orgB = await createOrganization(rlsPool, {
        name: `Audit Org B ${Date.now()}`,
      });
      orgAId = orgA.id;
      orgBId = orgB.id;
    });

    afterAll(async () => {
      if (originalRole === undefined) {
        delete process.env[DATABASE_ROLE_ENV];
      } else {
        process.env[DATABASE_ROLE_ENV] = originalRole;
      }
      await dbSetup?.teardown();
    });

    it("enforces tenant isolation and append-only immutability on audit_log", async () => {
      const entryA = await recordAuditLog(rlsPool, {
        organizationId: orgAId,
        action: "repository.connected",
        targetType: "repository",
        targetId: "repo-1",
        metadata: { fullName: "org-a/repo" },
        ipAddress: "127.0.0.1",
      });

      await recordAuditLog(rlsPool, {
        organizationId: orgBId,
        action: "repository.connected",
        targetType: "repository",
        targetId: "repo-2",
        metadata: { fullName: "org-b/repo" },
        ipAddress: "127.0.0.1",
      });

      const logsA = await listAuditLogs(rlsPool, orgAId);
      assert.equal(logsA.length, 1);
      assert.equal(logsA[0]!.id, entryA.id);
      assert.equal(logsA[0]!.organizationId, orgAId);

      // 1. Trigger-enforced immutability under roles with table privileges (fluxora_rls_test for UPDATE/DELETE; migrator for UPDATE/DELETE/TRUNCATE)
      for (const query of [
        {
          sql: `UPDATE public.audit_log SET action = 'tampered' WHERE id = $1`,
          params: [entryA.id],
          rlsExpectTrigger: true,
        },
        {
          sql: `DELETE FROM public.audit_log WHERE id = $1`,
          params: [entryA.id],
          rlsExpectTrigger: true,
        },
        {
          sql: `TRUNCATE TABLE public.audit_log`,
          params: [] as unknown[],
          rlsExpectTrigger: false,
        },
      ]) {
        await assert.rejects(
          () =>
            withTenant(rlsPool, orgAId, async (client) => {
              await client.query(query.sql, query.params);
            }),
          (err: unknown) => {
            const pgErr = err as { code?: string; message?: string };
            assert.equal(pgErr.code, "42501");
            assert.match(
              pgErr.message ?? "",
              query.rlsExpectTrigger
                ? /audit_log is append-only; UPDATE and DELETE are forbidden/
                : /permission denied/i,
            );
            return true;
          },
        );

        await assert.rejects(
          () => dbSetup.migratorPool.query(query.sql, query.params),
          (err: unknown) => {
            const pgErr = err as { code?: string; message?: string };
            assert.equal(pgErr.code, "42501");
            assert.match(
              pgErr.message ?? "",
              /audit_log is append-only; UPDATE and DELETE are forbidden/,
            );
            return true;
          },
        );
      }

      // 2. Privilege-denied failures under least-privilege runtime role fluxora_app
      const appClient = await dbSetup.migratorPool.connect();
      try {
        await appClient.query("BEGIN");
        await appClient.query("SET LOCAL ROLE fluxora_app");
        for (const query of [
          {
            sql: `UPDATE public.audit_log SET action = 'tampered' WHERE id = $1`,
            params: [entryA.id],
          },
          {
            sql: `DELETE FROM public.audit_log WHERE id = $1`,
            params: [entryA.id],
          },
          {
            sql: `TRUNCATE TABLE public.audit_log`,
            params: [] as unknown[],
          },
        ]) {
          await appClient.query("SAVEPOINT sp_audit_priv");
          await assert.rejects(
            () => appClient.query(query.sql, query.params),
            (err: unknown) => {
              const pgErr = err as { code?: string; message?: string };
              assert.equal(pgErr.code, "42501");
              assert.match(pgErr.message ?? "", /permission denied/i);
              return true;
            },
          );
          await appClient.query("ROLLBACK TO SAVEPOINT sp_audit_priv");
        }
        await appClient.query("ROLLBACK");
      } finally {
        appClient.release();
      }
    });
  },
);
