import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, it } from "vitest";
import pg from "pg";

import { loadRootEnvFile } from "../cli/env.ts";
import {
  getExpectedWorkerDatabaseRole,
  getWorkerPoolDatabaseUrl,
  verifyWorkerDatabaseIdentity,
  WORKER_POOL_DATABASE_URL_ENV,
  WORKER_POOL_NAMES,
  type WorkerPoolName,
} from "../config.ts";
import { createPool } from "../pool.ts";
import {
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "../testing/test-database.ts";
import { PostgresBrokerAuthStore } from "./broker-auth.ts";
import { enqueueJob } from "./job.ts";
import { createOrganization } from "./organization.ts";

loadRootEnvFile();

const hasMigratorDatabase =
  typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
  process.env.MIGRATOR_DATABASE_URL.trim().length > 0;

const describeIfDb = hasMigratorDatabase ? describe : describe.skip;

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "99999999-9999-4999-8999-999999999999";

async function withRole<T>(
  pool: pg.Pool,
  roleName: string,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`SET ROLE ${roleName}`);
    return await fn(client);
  } finally {
    await client.query("RESET ROLE").catch(() => {});
    client.release();
  }
}

describe("Worker pool database configuration (unit)", () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, originalEnv);
  });

  it("resolves pool-specific URLs and never falls back to WORKER_DATABASE_URL in production", () => {
    process.env.NODE_ENV = "production";
    process.env.WORKER_DATABASE_URL =
      "postgresql://fluxora_worker:shared_pw@localhost:5432/fluxora_dev";
    process.env.DATABASE_URL =
      "postgresql://fluxora_app:app_pw@localhost:5432/fluxora_dev";
    delete process.env.WORKER_ANALYSIS_DATABASE_URL;

    assert.throws(
      () => getWorkerPoolDatabaseUrl("analysis"),
      /WORKER_ANALYSIS_DATABASE_URL is not set/,
    );
    assert.throws(
      () =>
        getWorkerPoolDatabaseUrl("analysis", {
          allowWorkerDatabaseUrlFallback: true,
          allowDatabaseUrlFallback: true,
        }),
      /WORKER_ANALYSIS_DATABASE_URL is not set/,
    );

    process.env.WORKER_ANALYSIS_DATABASE_URL =
      "postgresql://fluxora_worker_analysis:analysis_pw@localhost:5432/fluxora_dev?sslmode=verify-full";
    assert.equal(
      getWorkerPoolDatabaseUrl("analysis"),
      process.env.WORKER_ANALYSIS_DATABASE_URL,
    );
    assert.equal(
      getExpectedWorkerDatabaseRole("analysis"),
      "fluxora_worker_analysis",
    );
  });

  it("allows explicit WORKER_DATABASE_URL fallback only outside production", () => {
    process.env.NODE_ENV = "test";
    process.env.WORKER_DATABASE_URL =
      "postgresql://fluxora_worker:shared_pw@localhost:5432/fluxora_dev";
    delete process.env.WORKER_INGEST_DATABASE_URL;

    assert.throws(
      () => getWorkerPoolDatabaseUrl("ingest"),
      /WORKER_INGEST_DATABASE_URL is not set/,
    );
    assert.equal(
      getWorkerPoolDatabaseUrl("ingest", {
        allowWorkerDatabaseUrlFallback: true,
      }),
      process.env.WORKER_DATABASE_URL,
    );
  });

  it("rejects invalid pool names", () => {
    assert.throws(
      () => getExpectedWorkerDatabaseRole("bogus" as "analysis"),
      /Invalid worker pool/,
    );
    assert.throws(
      () => getWorkerPoolDatabaseUrl("bogus" as "analysis"),
      /Invalid worker pool/,
    );
  });
});

describeIfDb("PostgresBrokerAuthStore & worker pool isolation (PostgreSQL integration)", () => {
  let db: IsolatedTestDatabaseResult;

  beforeAll(async () => {
    db = await setupIsolatedTestDatabase({
      dbName: `fluxora_test_broker_auth_${Date.now()}`,
    });

    // Grant membership in the 5 pool roles to CURRENT_USER on the disposable test DB
    // so tests can exercise SET ROLE <pool_role> on real PostgreSQL connections.
    for (const poolName of WORKER_POOL_NAMES) {
      const roleName = getExpectedWorkerDatabaseRole(poolName);
      await db.migratorPool.query(`GRANT ${roleName} TO CURRENT_USER`);
    }
  });

  afterAll(async () => {
    await db?.teardown();
  });

  it("1-3. issues authorization, stores only SHA-256 nonce hash, and consumes once", async () => {
    const tokenId = randomUUID();
    const plaintextNonce = "secret-nonce-never-stored-plaintext";
    const nonceHash = sha256Hex(plaintextNonce);
    const expiresAt = new Date(Date.now() + 60_000);

    await withRole(db.migratorPool, "fluxora_worker_analysis", async (client) => {
      const store = new PostgresBrokerAuthStore(
        client as unknown as pg.Pool,
      );
      await store.issue({
        tokenId,
        organizationId: ORG_A,
        taskId: "task-1",
        workloadType: "analysis",
        workerId: "worker-analysis-1",
        nonceHash,
        expiresAt,
      });

      const outcome = await store.consumeOnce({
        tokenId,
        organizationId: ORG_A,
        taskId: "task-1",
        workloadType: "analysis",
        workerId: "worker-analysis-1",
        nonceHash,
      });
      assert.equal(outcome, "consumed");
    });

    // Verify stored row as migrator: nonce_hash is SHA-256 hex, plaintext nonce/proofKey absent.
    const rowRes = await db.migratorPool.query<{
      nonce_hash: string;
      consumed_at: Date | null;
      revoked_at: Date | null;
    }>(
      `SELECT nonce_hash, consumed_at, revoked_at FROM public.broker_task_authorizations WHERE token_id = $1`,
      [tokenId],
    );
    assert.equal(rowRes.rows.length, 1);
    assert.equal(rowRes.rows[0]?.nonce_hash, nonceHash);
    assert.notEqual(rowRes.rows[0]?.nonce_hash, plaintextNonce);
    assert.ok(rowRes.rows[0]?.consumed_at instanceof Date);
    assert.equal(rowRes.rows[0]?.revoked_at, null);
  });

  it("4-9. rejects replay, wrong org, wrong task, wrong worker, wrong workload, and wrong nonce hash", async () => {
    const tokenId = randomUUID();
    const nonceHash = sha256Hex("nonce-2");
    const expiresAt = new Date(Date.now() + 60_000);

    await withRole(db.migratorPool, "fluxora_worker_analysis", async (client) => {
      const store = new PostgresBrokerAuthStore(client as unknown as pg.Pool);
      await store.issue({
        tokenId,
        organizationId: ORG_A,
        taskId: "task-2",
        workloadType: "analysis",
        workerId: "worker-analysis-1",
        nonceHash,
        expiresAt,
      });

      // 5. Wrong organization
      assert.equal(
        await store.consumeOnce({
          tokenId,
          organizationId: ORG_B,
          taskId: "task-2",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
          nonceHash,
        }),
        "scope_mismatch",
      );

      // 6. Wrong task
      assert.equal(
        await store.consumeOnce({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-other",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
          nonceHash,
        }),
        "scope_mismatch",
      );

      // 7. Wrong worker
      assert.equal(
        await store.consumeOnce({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-2",
          workloadType: "analysis",
          workerId: "worker-rogue",
          nonceHash,
        }),
        "scope_mismatch",
      );

      // 8. Wrong workload
      assert.equal(
        await store.consumeOnce({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-2",
          workloadType: "ingest",
          workerId: "worker-analysis-1",
          nonceHash,
        }),
        "scope_mismatch",
      );

      // 9. Wrong nonce hash
      assert.equal(
        await store.consumeOnce({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-2",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
          nonceHash: sha256Hex("wrong-nonce"),
        }),
        "scope_mismatch",
      );

      // Valid consume succeeds
      assert.equal(
        await store.consumeOnce({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-2",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
          nonceHash,
        }),
        "consumed",
      );

      // 4. Replay rejected
      assert.equal(
        await store.consumeOnce({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-2",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
          nonceHash,
        }),
        "replayed",
      );
    });
  });

  it("10. rejects expired authorization", async () => {
    const tokenId = randomUUID();
    const nonceHash = sha256Hex("nonce-exp");

    // Issue slightly in future, then backdate expires_at as migrator to test DB clock check
    await withRole(db.migratorPool, "fluxora_worker_analysis", async (client) => {
      const store = new PostgresBrokerAuthStore(client as unknown as pg.Pool);
      await store.issue({
        tokenId,
        organizationId: ORG_A,
        taskId: "task-exp",
        workloadType: "analysis",
        workerId: "worker-analysis-1",
        nonceHash,
        expiresAt: new Date(Date.now() + 30_000),
      });
    });

    await db.migratorPool.query(
      `UPDATE public.broker_task_authorizations SET expires_at = now() - interval '1 second' WHERE token_id = $1`,
      [tokenId],
    );

    await withRole(db.migratorPool, "fluxora_worker_analysis", async (client) => {
      const store = new PostgresBrokerAuthStore(client as unknown as pg.Pool);
      assert.equal(
        await store.consumeOnce({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-exp",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
          nonceHash,
        }),
        "expired",
      );
    });
  });

  it("11-13. enforces scoped revocation, denies cross-tenant/mismatched/already-consumed revocation", async () => {
    const tokenId = randomUUID();
    const nonceHash = sha256Hex("nonce-rev");
    const expiresAt = new Date(Date.now() + 60_000);

    await withRole(db.migratorPool, "fluxora_worker_analysis", async (client) => {
      const store = new PostgresBrokerAuthStore(client as unknown as pg.Pool);
      await store.issue({
        tokenId,
        organizationId: ORG_A,
        taskId: "task-rev",
        workloadType: "analysis",
        workerId: "worker-analysis-1",
        nonceHash,
        expiresAt,
      });

      // 12. Cross-tenant & scope-mismatched revocation denied
      assert.equal(
        await store.revoke({
          tokenId,
          organizationId: ORG_B,
          taskId: "task-rev",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
        }),
        "scope_mismatch",
      );
      assert.equal(
        await store.revoke({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-other",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
        }),
        "scope_mismatch",
      );
      assert.equal(
        await store.revoke({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-rev",
          workloadType: "ingest",
          workerId: "worker-analysis-1",
        }),
        "scope_mismatch",
      );
      assert.equal(
        await store.revoke({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-rev",
          workloadType: "analysis",
          workerId: "worker-other",
        }),
        "scope_mismatch",
      );

      // Token remains consumable after failed revocation attempts -> test valid revoke
      assert.equal(
        await store.revoke({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-rev",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
        }),
        "revoked",
      );

      // Consuming a revoked token returns 'revoked'
      assert.equal(
        await store.consumeOnce({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-rev",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
          nonceHash,
        }),
        "revoked",
      );
    });

    // 13. Already-consumed token cannot be revoked
    const consumedTokenId = randomUUID();
    await withRole(db.migratorPool, "fluxora_worker_analysis", async (client) => {
      const store = new PostgresBrokerAuthStore(client as unknown as pg.Pool);
      await store.issue({
        tokenId: consumedTokenId,
        organizationId: ORG_A,
        taskId: "task-consumed",
        workloadType: "analysis",
        workerId: "worker-analysis-1",
        nonceHash,
        expiresAt,
      });
      assert.equal(
        await store.consumeOnce({
          tokenId: consumedTokenId,
          organizationId: ORG_A,
          taskId: "task-consumed",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
          nonceHash,
        }),
        "consumed",
      );
      assert.equal(
        await store.revoke({
          tokenId: consumedTokenId,
          organizationId: ORG_A,
          taskId: "task-consumed",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
        }),
        "already_consumed",
      );
    });
  });

  it("14. allows only one winner on concurrent consumption across independent PostgreSQL connections", async () => {
    const tokenId = randomUUID();
    const nonceHash = sha256Hex("nonce-concurrent-consume");
    const expiresAt = new Date(Date.now() + 60_000);

    await withRole(db.migratorPool, "fluxora_worker_analysis", async (client) => {
      const store = new PostgresBrokerAuthStore(client as unknown as pg.Pool);
      await store.issue({
        tokenId,
        organizationId: ORG_A,
        taskId: "task-concurrent",
        workloadType: "analysis",
        workerId: "worker-analysis-1",
        nonceHash,
        expiresAt,
      });
    });

    const pools = Array.from({ length: 5 }, () => createPool(db.testUrl));
    const clients = await Promise.all(
      pools.map(async (p) => {
        const client = await p.connect();
        await client.query("SET ROLE fluxora_worker_analysis");
        return client;
      }),
    );

    try {
      const outcomes = await Promise.all(
        clients.map((client) =>
          new PostgresBrokerAuthStore(client as unknown as pg.Pool).consumeOnce({
            tokenId,
            organizationId: ORG_A,
            taskId: "task-concurrent",
            workloadType: "analysis",
            workerId: "worker-analysis-1",
            nonceHash,
          }),
        ),
      );

      assert.equal(outcomes.filter((o) => o === "consumed").length, 1);
      assert.equal(outcomes.filter((o) => o === "replayed").length, 4);
    } finally {
      await Promise.all(
        clients.map(async (c) => {
          await c.query("RESET ROLE").catch(() => {});
          c.release();
        }),
      );
      await Promise.all(pools.map((p) => p.end().catch(() => {})));
    }
  });

  it("15. serializes concurrent consume and revoke across independent PostgreSQL connections", async () => {
    const tokenId = randomUUID();
    const nonceHash = sha256Hex("nonce-race");
    const expiresAt = new Date(Date.now() + 60_000);

    await withRole(db.migratorPool, "fluxora_worker_analysis", async (client) => {
      const store = new PostgresBrokerAuthStore(client as unknown as pg.Pool);
      await store.issue({
        tokenId,
        organizationId: ORG_A,
        taskId: "task-race",
        workloadType: "analysis",
        workerId: "worker-analysis-1",
        nonceHash,
        expiresAt,
      });
    });

    const p1 = createPool(db.testUrl);
    const p2 = createPool(db.testUrl);
    const [c1, c2] = await Promise.all([p1.connect(), p2.connect()]);
    await Promise.all([
      c1.query("SET ROLE fluxora_worker_analysis"),
      c2.query("SET ROLE fluxora_worker_analysis"),
    ]);

    try {
      const [consumeOutcome, revokeOutcome] = await Promise.all([
        new PostgresBrokerAuthStore(c1 as unknown as pg.Pool).consumeOnce({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-race",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
          nonceHash,
        }),
        new PostgresBrokerAuthStore(c2 as unknown as pg.Pool).revoke({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-race",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
        }),
      ]);

      const valid =
        (consumeOutcome === "consumed" && revokeOutcome === "already_consumed") ||
        (consumeOutcome === "revoked" && revokeOutcome === "revoked");
      assert.equal(
        valid,
        true,
        `unexpected race outcomes: consume=${consumeOutcome}, revoke=${revokeOutcome}`,
      );
    } finally {
      await Promise.all([
        c1.query("RESET ROLE").catch(() => {}).then(() => c1.release()),
        c2.query("RESET ROLE").catch(() => {}).then(() => c2.release()),
      ]);
      await Promise.all([p1.end().catch(() => {}), p2.end().catch(() => {})]);
    }
  });

  it("16-17. rejects duplicate tokenId and fails closed on database outage", async () => {
    const tokenId = randomUUID();
    const nonceHash = sha256Hex("nonce-dup");
    const expiresAt = new Date(Date.now() + 60_000);

    await withRole(db.migratorPool, "fluxora_worker_analysis", async (client) => {
      const store = new PostgresBrokerAuthStore(client as unknown as pg.Pool);
      await store.issue({
        tokenId,
        organizationId: ORG_A,
        taskId: "task-dup",
        workloadType: "analysis",
        workerId: "worker-analysis-1",
        nonceHash,
        expiresAt,
      });

      await assert.rejects(() =>
        store.issue({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-dup",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
          nonceHash,
          expiresAt,
        }),
      );
    });

    const deadPool = createPool("postgresql://postgres:postgres@127.0.0.1:1/dead");
    try {
      const deadStore = new PostgresBrokerAuthStore(deadPool);
      await assert.rejects(() =>
        deadStore.consumeOnce({
          tokenId,
          organizationId: ORG_A,
          taskId: "task-dup",
          workloadType: "analysis",
          workerId: "worker-analysis-1",
          nonceHash,
        }),
      );
    } finally {
      await deadPool.end().catch(() => {});
    }
  });

  it("18-20. verifies RLS, role attributes, direct table denial, and pool-level function/job isolation across all 5 pools", async () => {
    // Verify role attributes and no membership in fluxora_queue or fluxora_worker.
    const roleAttrs = await db.migratorPool.query<{
      rolname: string;
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolbypassrls: boolean;
      rolreplication: boolean;
      in_queue: boolean;
      in_legacy_worker: boolean;
    }>(`
      SELECT
        r.rolname,
        r.rolsuper,
        r.rolcreatedb,
        r.rolcreaterole,
        r.rolbypassrls,
        r.rolreplication,
        pg_catalog.pg_has_role(r.rolname, 'fluxora_queue', 'MEMBER') AS in_queue,
        CASE
          WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker')
            THEN pg_catalog.pg_has_role(r.rolname, 'fluxora_worker', 'MEMBER')
          ELSE false
        END AS in_legacy_worker
      FROM pg_catalog.pg_roles AS r
      WHERE r.rolname = ANY($1::text[])
    `, [WORKER_POOL_NAMES.map((p) => getExpectedWorkerDatabaseRole(p))]);

    assert.equal(roleAttrs.rows.length, 5);
    for (const row of roleAttrs.rows) {
      assert.equal(row.rolsuper, false, `${row.rolname} must not be superuser`);
      assert.equal(row.rolcreatedb, false, `${row.rolname} must not be createdb`);
      assert.equal(row.rolcreaterole, false, `${row.rolname} must not be createrole`);
      assert.equal(row.rolbypassrls, false, `${row.rolname} must not bypass RLS`);
      assert.equal(row.rolreplication, false, `${row.rolname} must not have replication`);
      assert.equal(row.in_queue, false, `${row.rolname} must not inherit fluxora_queue`);
      assert.equal(row.in_legacy_worker, false, `${row.rolname} must not inherit fluxora_worker`);
    }

    // Verify direct table access on broker_task_authorizations is denied for all 5 pool roles.
    for (const poolName of WORKER_POOL_NAMES) {
      const roleName = getExpectedWorkerDatabaseRole(poolName);
      await withRole(db.migratorPool, roleName, async (client) => {
        await assert.rejects(
          () => client.query("SELECT * FROM public.broker_task_authorizations LIMIT 1"),
          /permission denied/i,
        );
        // Legacy unrestricted claim function must be denied for all 5 pool roles.
        await assert.rejects(
          () => client.query("SELECT * FROM public.fluxora_claim_next_job('w-1', 60)"),
          /permission denied/i,
        );
      });
    }

    // Verify non-analysis pools are denied broker auth functions.
    for (const poolName of WORKER_POOL_NAMES.filter((p) => p !== "analysis")) {
      const roleName = getExpectedWorkerDatabaseRole(poolName);
      await withRole(db.migratorPool, roleName, async (client) => {
        await assert.rejects(
          () =>
            client.query(
              "SELECT public.fluxora_issue_broker_task_auth($1, $2, 't', 'analysis', 'w', $3, now() + interval '1 minute')",
              [randomUUID(), ORG_A, sha256Hex("n")],
            ),
          /permission denied/i,
        );
        await assert.rejects(
          () =>
            client.query(
              "SELECT public.fluxora_consume_broker_task_auth($1, $2, 't', 'analysis', 'w', $3)",
              [randomUUID(), ORG_A, sha256Hex("n")],
            ),
          /permission denied/i,
        );
        await assert.rejects(
          () =>
            client.query(
              "SELECT public.fluxora_revoke_broker_task_auth($1, $2, 't', 'analysis', 'w')",
              [randomUUID(), ORG_A],
            ),
          /permission denied/i,
        );
      });
    }

    // Verify database-enforced job-type authorization per pool role.
    await withRole(db.migratorPool, "fluxora_worker_analysis", async (client) => {
      await assert.rejects(
        () =>
          client.query(
            "SELECT * FROM public.fluxora_claim_next_job_for_types('w-1', 60, ARRAY['repository.ingest']::text[])",
          ),
        /not authorized to claim job type/i,
      );
      const allowed = await client.query(
        "SELECT * FROM public.fluxora_claim_next_job_for_types('w-1', 60, ARRAY['repository.analyze']::text[])",
      );
      assert.equal(allowed.rows.length, 0);
    });

    await withRole(db.migratorPool, "fluxora_worker_simulation", async (client) => {
      await assert.rejects(
        () =>
          client.query(
            "SELECT * FROM public.fluxora_claim_next_job_for_types('w-sim', 60, ARRAY['simulation.narration']::text[])",
          ),
        /not authorized to claim job type/i,
      );
      const empty = await client.query(
        "SELECT * FROM public.fluxora_claim_next_job_for_types('w-sim', 60, ARRAY[]::text[])",
      );
      assert.equal(empty.rows.length, 0);
    });

    // Verify FORCE RLS is enabled on broker_task_authorizations.
    const rlsRes = await db.migratorPool.query<{
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(`
      SELECT c.relrowsecurity, c.relforcerowsecurity
      FROM pg_catalog.pg_class AS c
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'broker_task_authorizations'
    `);
    assert.equal(rlsRes.rows[0]?.relrowsecurity, true);
    assert.equal(rlsRes.rows[0]?.relforcerowsecurity, true);

    // Verify verifyWorkerDatabaseIdentity fails closed when session_user != expectedRole in strict mode.
    await assert.rejects(
      () =>
        verifyWorkerDatabaseIdentity(db.migratorPool, "analysis", {
          requireExactRole: true,
        }),
      /privileged role|instead of expected/i,
    );
  });

  it("21. verifies migration 0043 direct LOGIN, legacy fluxora_worker retirement, fail-closed job claim, and pool isolation via independent connections", async () => {
    const poolRoles = WORKER_POOL_NAMES.map((p) => getExpectedWorkerDatabaseRole(p));

    // 1-2. All five pool roles have LOGIN, NOINHERIT, and non-privileged attributes.
    const roleAttrs = await db.migratorPool.query<{
      rolname: string;
      rolcanlogin: boolean;
      rolinherit: boolean;
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolbypassrls: boolean;
      rolreplication: boolean;
    }>(
      `
      SELECT
        rolname,
        rolcanlogin,
        rolinherit,
        rolsuper,
        rolcreatedb,
        rolcreaterole,
        rolbypassrls,
        rolreplication
      FROM pg_catalog.pg_roles
      WHERE rolname = ANY($1::text[])
    `,
      [poolRoles],
    );
    assert.equal(roleAttrs.rows.length, 5);
    for (const row of roleAttrs.rows) {
      assert.equal(row.rolcanlogin, true, `${row.rolname} must have LOGIN`);
      assert.equal(row.rolinherit, false, `${row.rolname} must have NOINHERIT`);
      assert.equal(row.rolsuper, false, `${row.rolname} must not be superuser`);
      assert.equal(row.rolcreatedb, false, `${row.rolname} must not be createdb`);
      assert.equal(row.rolcreaterole, false, `${row.rolname} must not be createrole`);
      assert.equal(row.rolbypassrls, false, `${row.rolname} must not bypass RLS`);
      assert.equal(row.rolreplication, false, `${row.rolname} must not have replication`);
    }

    // 3. Zero cross-pool memberships exist.
    for (const roleA of poolRoles) {
      for (const roleB of poolRoles) {
        if (roleA === roleB) continue;
        const memberRes = await db.migratorPool.query<{ is_member: boolean }>(
          `SELECT pg_catalog.pg_has_role($1, $2, 'MEMBER') AS is_member`,
          [roleA, roleB],
        );
        assert.equal(
          memberRes.rows[0]?.is_member,
          false,
          `${roleA} must not be a member of ${roleB}`,
        );
      }
    }

    // 4-5. Legacy fluxora_worker is NOLOGIN, NOINHERIT, cannot log in, and cannot execute either claim function.
    const legacyRoleRes = await db.migratorPool.query<{
      rolcanlogin: boolean;
      rolinherit: boolean;
      can_claim_legacy: boolean;
      can_claim_pool: boolean;
      can_issue_broker: boolean;
      can_consume_broker: boolean;
      can_revoke_broker: boolean;
    }>(`
      SELECT
        r.rolcanlogin,
        r.rolinherit,
        pg_catalog.has_function_privilege('fluxora_worker', 'public.fluxora_claim_next_job(text, integer)', 'EXECUTE') AS can_claim_legacy,
        pg_catalog.has_function_privilege('fluxora_worker', 'public.fluxora_claim_next_job_for_types(text, integer, text[])', 'EXECUTE') AS can_claim_pool,
        pg_catalog.has_function_privilege('fluxora_worker', 'public.fluxora_issue_broker_task_auth(uuid, uuid, text, text, text, text, timestamptz)', 'EXECUTE') AS can_issue_broker,
        pg_catalog.has_function_privilege('fluxora_worker', 'public.fluxora_consume_broker_task_auth(uuid, uuid, text, text, text, text)', 'EXECUTE') AS can_consume_broker,
        pg_catalog.has_function_privilege('fluxora_worker', 'public.fluxora_revoke_broker_task_auth(uuid, uuid, text, text, text)', 'EXECUTE') AS can_revoke_broker
      FROM pg_catalog.pg_roles AS r
      WHERE r.rolname = 'fluxora_worker'
    `);
    assert.equal(legacyRoleRes.rows.length, 1);
    assert.equal(legacyRoleRes.rows[0]?.rolcanlogin, false);
    assert.equal(legacyRoleRes.rows[0]?.rolinherit, false);
    assert.equal(legacyRoleRes.rows[0]?.can_claim_legacy, false);
    assert.equal(legacyRoleRes.rows[0]?.can_claim_pool, false);
    assert.equal(legacyRoleRes.rows[0]?.can_issue_broker, false);
    assert.equal(legacyRoleRes.rows[0]?.can_consume_broker, false);
    assert.equal(legacyRoleRes.rows[0]?.can_revoke_broker, false);

    // Direct LOGIN attempt as fluxora_worker must fail.
    const legacyLoginUrl = new URL(db.testUrl);
    legacyLoginUrl.username = "fluxora_worker";
    legacyLoginUrl.password = randomBytes(16).toString("hex");
    const legacyClient = new pg.Client({ connectionString: legacyLoginUrl.toString() });
    await assert.rejects(
      () => legacyClient.connect(),
      /not permitted to log in|password authentication failed|28000/i,
    );
    await legacyClient.end().catch(() => {});

    // 9. Unknown identities fail closed on fluxora_claim_next_job_for_types with SQLSTATE 42501.
    await assert.rejects(
      () =>
        db.migratorPool.query(
          "SELECT * FROM public.fluxora_claim_next_job_for_types('unknown-caller', 60, ARRAY['repository.ingest']::text[])",
        ),
      (err: unknown) =>
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code: string }).code === "42501",
    );

    // Provision ephemeral in-memory passwords for pool roles without a password so we can
    // open real independent PostgreSQL LOGIN connections for all 5 pools.
    const rolesToClearPassword: string[] = [];
    const poolConnections = new Map<WorkerPoolName, pg.Pool>();

    try {
      const authStatusRes = await db.migratorPool.query<{
        rolname: string;
        has_pw: boolean;
      }>(
        `SELECT rolname, rolpassword IS NOT NULL AS has_pw FROM pg_catalog.pg_authid WHERE rolname = ANY($1::text[])`,
        [poolRoles],
      );
      const hasPwMap = new Map(
        authStatusRes.rows.map((r) => [r.rolname, r.has_pw]),
      );

      for (const poolName of WORKER_POOL_NAMES) {
        const roleName = getExpectedWorkerDatabaseRole(poolName);
        const envUrl = process.env[WORKER_POOL_DATABASE_URL_ENV[poolName]]?.trim();
        let connectionString: string;

        if (envUrl && envUrl.length > 0 && hasPwMap.get(roleName) === true) {
          const parsed = new URL(envUrl);
          parsed.pathname = `/${db.dbName}`;
          connectionString = parsed.toString();
        } else {
          const ephemeralPassword = randomBytes(24).toString("hex");
          await db.migratorPool.query(
            `ALTER ROLE ${roleName} WITH PASSWORD '${ephemeralPassword}'`,
          );
          if (hasPwMap.get(roleName) === false) {
            rolesToClearPassword.push(roleName);
          }
          const url = new URL(db.testUrl);
          url.username = roleName;
          url.password = ephemeralPassword;
          connectionString = url.toString();
        }

        poolConnections.set(poolName, createPool(connectionString));
      }

      // 13-14. Direct connections produce expected session_user/current_user and pass/fail verifyWorkerDatabaseIdentity.
      for (const poolName of WORKER_POOL_NAMES) {
        const directPool = poolConnections.get(poolName)!;
        const expectedRole = getExpectedWorkerDatabaseRole(poolName);
        const identity = await verifyWorkerDatabaseIdentity(directPool, poolName);
        assert.equal(identity.sessionUser, expectedRole);
        assert.equal(identity.currentUser, expectedRole);
        assert.equal(identity.expectedRole, expectedRole);

        const wrongPoolName: WorkerPoolName =
          poolName === "analysis" ? "ingest" : "analysis";
        await assert.rejects(
          () => verifyWorkerDatabaseIdentity(directPool, wrongPoolName),
          /authenticated as .* instead of expected/i,
        );
      }

      // Seed one job of each of the 7 job types and verify pool-enforced claiming on direct connections.
      const org = await createOrganization(db.migratorPool, {
        name: `step82-pool-claim-${Date.now()}`,
      });
      const allJobTypes = [
        "repository.ingest",
        "pull_request.webhook",
        "telemetry.enrich",
        "repository.analyze",
        "pull_request.impact_analysis",
        "simulation.narration",
        "chat.query",
      ] as const;

      for (const jobType of allJobTypes) {
        await enqueueJob(
          {
            organizationId: org.id,
            type: jobType,
            payload: { test: jobType },
            idempotencyKey: `step82-${jobType}-${Date.now()}`,
          },
          db.migratorPool,
        );
      }

      const expectedPoolClaims: Record<WorkerPoolName, readonly string[]> = {
        ingest: ["repository.ingest", "pull_request.webhook", "telemetry.enrich"],
        analysis: ["repository.analyze"],
        impact: ["pull_request.impact_analysis"],
        simulation: [],
        ai: ["simulation.narration", "chat.query"],
      };

      // 6, 7, 8, 10. Each pool claims only its permitted job types, rejects unauthorized types with 42501,
      // and simulation claims 0 jobs.
      for (const poolName of WORKER_POOL_NAMES) {
        const directPool = poolConnections.get(poolName)!;
        const unauthorizedType =
          poolName === "analysis" ? "repository.ingest" : "repository.analyze";

        await assert.rejects(
          () =>
            directPool.query(
              "SELECT * FROM public.fluxora_claim_next_job_for_types($1, 60, $2::text[])",
              [`direct-${poolName}`, [unauthorizedType]],
            ),
          (err: unknown) =>
            typeof err === "object" &&
            err !== null &&
            "code" in err &&
            (err as { code: string }).code === "42501",
        );

        const claimedTypes: string[] = [];
        for (;;) {
          const claimRes = await directPool.query<{ type: string }>(
            "SELECT type FROM public.fluxora_claim_next_job_for_types($1, 60, NULL)",
            [`direct-${poolName}`],
          );
          if (claimRes.rows.length === 0) break;
          claimedTypes.push(claimRes.rows[0]!.type);
        }

        assert.deepEqual(
          claimedTypes.sort(),
          [...expectedPoolClaims[poolName]].sort(),
          `Pool "${poolName}" claimed unexpected job types`,
        );
      }

      // 11-12. Only analysis can execute broker auth functions on direct connections; others receive 42501.
      const analysisPool = poolConnections.get("analysis")!;
      const brokerTokenId = randomUUID();
      const brokerNonceHash = sha256Hex("direct-login-broker-nonce");
      const analysisStore = new PostgresBrokerAuthStore(analysisPool);
      await analysisStore.issue({
        tokenId: brokerTokenId,
        organizationId: ORG_A,
        taskId: "direct-login-task",
        workloadType: "analysis",
        workerId: "direct-analysis-worker",
        nonceHash: brokerNonceHash,
        expiresAt: new Date(Date.now() + 60_000),
      });
      const consumed = await analysisStore.consumeOnce({
        tokenId: brokerTokenId,
        organizationId: ORG_A,
        taskId: "direct-login-task",
        workloadType: "analysis",
        workerId: "direct-analysis-worker",
        nonceHash: brokerNonceHash,
      });
      assert.equal(consumed, "consumed");

      for (const nonAnalysisPool of WORKER_POOL_NAMES.filter((p) => p !== "analysis")) {
        const directPool = poolConnections.get(nonAnalysisPool)!;
        await assert.rejects(
          () =>
            directPool.query(
              "SELECT public.fluxora_issue_broker_task_auth($1, $2, 't', 'analysis', 'w', $3, now() + interval '1 minute')",
              [randomUUID(), ORG_A, sha256Hex("denied")],
            ),
          (err: unknown) =>
            typeof err === "object" &&
            err !== null &&
            "code" in err &&
            (err as { code: string }).code === "42501",
        );
      }
    } finally {
      await Promise.all(
        Array.from(poolConnections.values()).map((p) => p.end().catch(() => {})),
      );
      for (const roleName of rolesToClearPassword) {
        await db.migratorPool
          .query(`ALTER ROLE ${roleName} WITH PASSWORD NULL`)
          .catch(() => {});
      }
    }
  });
});
