import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, it } from "vitest";
import pg from "pg";

import { loadRootEnvFile } from "../cli/env.ts";
import {
  getExpectedWorkerDatabaseRole,
  WORKER_POOL_DATABASE_URL_ENV,
  WORKER_POOL_NAMES,
  type WorkerPoolName,
} from "../config.ts";
import { createPool } from "../pool.ts";
import {
  deriveRuntimeTestDatabaseUrl,
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "../testing/test-database.ts";
import {
  completeJob,
  failJob,
  getJobById,
  renewJobLease,
  retryFailedJob,
} from "./job.ts";
import { createOrganization } from "./organization.ts";

loadRootEnvFile();

const migration0045Path = path.join(
  fileURLToPath(new URL("../../migrations/", import.meta.url)),
  "0045_strict_worker_lifecycle_identity.sql",
);

const migration0046Path = path.join(
  fileURLToPath(new URL("../../migrations/", import.meta.url)),
  "0046_lifecycle_resolver_internal_only.sql",
);

const hasMigratorDatabase =
  typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
  process.env.MIGRATOR_DATABASE_URL.trim().length > 0;

const missingPoolEnvVars = WORKER_POOL_NAMES.filter((poolName) => {
  const envName = WORKER_POOL_DATABASE_URL_ENV[poolName];
  const val = process.env[envName];
  return typeof val !== "string" || val.trim().length === 0;
}).map((poolName) => WORKER_POOL_DATABASE_URL_ENV[poolName]);

const hasAllWorkerPoolUrls = missingPoolEnvVars.length === 0;
const canRunIntegration = hasMigratorDatabase && hasAllWorkerPoolUrls;

if (!hasMigratorDatabase) {
  console.info(
    "[worker-pool-lifecycle-auth.test] Skipping PostgreSQL integration suite: MIGRATOR_DATABASE_URL is not set.",
  );
} else if (!hasAllWorkerPoolUrls) {
  console.info(
    `[worker-pool-lifecycle-auth.test] Skipping PostgreSQL integration suite: pre-provisioned worker pool LOGIN URLs are required (${missingPoolEnvVars.join(", ")}). ` +
      "Tests never overwrite existing cluster role passwords.",
  );
}

const describeIfDb = canRunIntegration ? describe : describe.skip;

const POOL_JOB_TYPES: Readonly<Record<WorkerPoolName, readonly string[]>> = {
  ingest: ["repository.ingest", "pull_request.webhook", "telemetry.enrich"],
  analysis: ["repository.analyze"],
  impact: ["pull_request.impact_analysis"],
  simulation: [],
  ai: ["simulation.narration", "chat.query"],
};

const ACTIVE_POOLS = ["ingest", "analysis", "impact", "ai"] as const;

const ALL_TARGET_JOB_SPECS: ReadonlyArray<{
  ownerPool: (typeof ACTIVE_POOLS)[number];
  jobType: string;
}> = [
  { ownerPool: "ingest", jobType: "repository.ingest" },
  { ownerPool: "ingest", jobType: "pull_request.webhook" },
  { ownerPool: "ingest", jobType: "telemetry.enrich" },
  { ownerPool: "analysis", jobType: "repository.analyze" },
  { ownerPool: "impact", jobType: "pull_request.impact_analysis" },
  { ownerPool: "ai", jobType: "simulation.narration" },
  { ownerPool: "ai", jobType: "chat.query" },
];

const INTERNAL_RESOLVER_SIGNATURE =
  "public.fluxora_resolve_lifecycle_caller_authorization()" as const;

const LIFECYCLE_FUNCTION_SIGNATURES = [
  "public.fluxora_complete_job(uuid, text)",
  "public.fluxora_fail_job(uuid, text, text)",
  "public.fluxora_retry_failed_job(uuid, text, integer, text)",
  "public.fluxora_renew_job_lease(uuid, text, integer)",
] as const;

const ALL_LIFECYCLE_AND_RESOLVER_SIGNATURES = [
  INTERNAL_RESOLVER_SIGNATURE,
  ...LIFECYCLE_FUNCTION_SIGNATURES,
] as const;

interface JobSnapshot {
  id: string;
  type: string;
  status: string;
  lockedBy: string | null;
  lockedAtMs: number | null;
  leaseExpiresAtMs: number | null;
  attemptCount: number;
  lastError: string | null;
  completedAtMs: number | null;
  failedAtMs: number | null;
  availableAtMs: number;
}

async function captureJobSnapshot(
  migratorPool: pg.Pool,
  orgId: string,
  jobId: string,
): Promise<JobSnapshot> {
  const job = await getJobById(orgId, jobId, migratorPool);
  assert.ok(job !== null, `Expected job ${jobId} to exist`);
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    lockedBy: job.lockedBy,
    lockedAtMs: job.lockedAt?.getTime() ?? null,
    leaseExpiresAtMs: job.leaseExpiresAt?.getTime() ?? null,
    attemptCount: job.attemptCount,
    lastError: job.lastError,
    completedAtMs: job.completedAt?.getTime() ?? null,
    failedAtMs: job.failedAt?.getTime() ?? null,
    availableAtMs: job.availableAt.getTime(),
  };
}

function assertJobUnchanged(
  before: JobSnapshot,
  after: JobSnapshot,
  context: string,
): void {
  assert.deepEqual(after, before, `${context}: job snapshot mutated`);
}

function isInsufficientPrivilegeError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: string }).code === "42501"
  );
}

function isResolverRejectionForRole(
  err: unknown,
  expectedRole: string,
): boolean {
  if (!isInsufficientPrivilegeError(err)) {
    return false;
  }
  const message = err instanceof Error ? err.message : String(err);
  return message.includes(
    `Caller role "${expectedRole}" is not authorized to invoke job lifecycle functions`,
  );
}

function isCrossPoolLifecycleRejection(
  err: unknown,
  expectedCallerRole: string,
  actionVerb: "complete" | "fail" | "retry" | "renew lease for",
  expectedJobId: string,
  expectedJobType: string,
): boolean {
  if (!isInsufficientPrivilegeError(err)) {
    return false;
  }
  const message = err instanceof Error ? err.message : String(err);
  return message.includes(
    `Worker role "${expectedCallerRole}" is not authorized to ${actionVerb} job "${expectedJobId}" of type "${expectedJobType}"`,
  );
}

function throwWithCleanupErrors(
  primaryError: unknown,
  cleanupErrors: readonly Error[],
  cleanupContext: string,
): void {
  if (primaryError !== null && cleanupErrors.length > 0) {
    throw new AggregateError(
      [primaryError, ...cleanupErrors],
      `Primary failure AND ${cleanupContext}:\nPrimary: ${
        primaryError instanceof Error
          ? primaryError.message
          : String(primaryError)
      }\nCleanup:\n${cleanupErrors.map((e) => ` - ${e.message}`).join("\n")}`,
    );
  }
  if (primaryError !== null) {
    throw primaryError;
  }
  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      cleanupErrors,
      `${cleanupContext}:\n${cleanupErrors.map((e) => ` - ${e.message}`).join("\n")}`,
    );
  }
}

describe("Step 82 Migration 0045: static SQL verification", () => {
  it("derives caller identity exclusively from session_user and removes fluxora_rls_test and SET ROLE fallbacks", async () => {
    const rawSql = await readFile(migration0045Path, "utf8");
    const sql = rawSql.replace(/--[^\r\n]*/g, "");

    assert.match(sql, /caller_role\s*:=\s*session_user::text\s*;/);
    assert.doesNotMatch(sql, /is_rls_test_role/i);
    assert.doesNotMatch(sql, /v_is_rls_test/i);
    assert.doesNotMatch(sql, /current_setting\s*\(\s*'role'/i);
    assert.doesNotMatch(sql, /GRANT\s+EXECUTE[\s\S]*?TO\s+fluxora_rls_test/i);
    assert.match(sql, /REVOKE\s+EXECUTE[\s\S]*?FROM\s+fluxora_rls_test/i);
    assert.match(sql, /REVOKE\s+EXECUTE[\s\S]*?FROM\s+fluxora_worker/i);
    assert.match(sql, /REVOKE\s+ALL[\s\S]*?FROM\s+PUBLIC/i);

    for (const poolName of WORKER_POOL_NAMES) {
      assert.match(sql, new RegExp(getExpectedWorkerDatabaseRole(poolName)));
    }
  });
});

describe("Step 82 Migration 0046: static SQL verification", () => {
  it("revokes direct EXECUTE on internal resolver from all worker pool roles while preserving lifecycle EXECUTE grants", async () => {
    const rawSql = await readFile(migration0046Path, "utf8");
    const sql = rawSql.replace(/--[^\r\n]*/g, "");

    assert.match(
      sql,
      /REVOKE\s+EXECUTE\s+ON\s+FUNCTION\s+public\.fluxora_resolve_lifecycle_caller_authorization\(\)\s+FROM[\s\S]*?fluxora_worker_ingest[\s\S]*?fluxora_worker_analysis[\s\S]*?fluxora_worker_impact[\s\S]*?fluxora_worker_simulation[\s\S]*?fluxora_worker_ai/i,
    );
    assert.match(
      sql,
      /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.fluxora_resolve_lifecycle_caller_authorization\(\)\s+FROM\s+PUBLIC/i,
    );
    assert.match(
      sql,
      /REVOKE\s+EXECUTE\s+ON\s+FUNCTION\s+public\.fluxora_resolve_lifecycle_caller_authorization\(\)\s+FROM\s+fluxora_worker/i,
    );
    assert.match(
      sql,
      /REVOKE\s+EXECUTE\s+ON\s+FUNCTION\s+public\.fluxora_resolve_lifecycle_caller_authorization\(\)\s+FROM\s+fluxora_rls_test/i,
    );
    assert.doesNotMatch(
      sql,
      /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.fluxora_resolve_lifecycle_caller_authorization/i,
    );
  });
});

describeIfDb(
  "Step 82 Migration 0045/0046: Strict Worker Lifecycle Identity (PostgreSQL integration)",
  () => {
    let db: IsolatedTestDatabaseResult | undefined;
    const poolConnections = new Map<WorkerPoolName, pg.Pool>();
    let orgId = "";

    async function seedAndClaimJob(
      poolName: (typeof ACTIVE_POOLS)[number],
      jobType: string,
      workerId: string,
      maxAttempts = 3,
    ): Promise<{ id: string; workerId: string }> {
      const job = await enqueueJobHelper(jobType, poolName, maxAttempts);
      const directPool = poolConnections.get(poolName)!;
      const claimRes = await directPool.query<{
        id: string;
        type: string;
        status: string;
      }>(
        `SELECT id, type, status FROM public.fluxora_claim_next_job_for_types($1, 60, $2::text[])`,
        [workerId, [jobType]],
      );

      assert.equal(
        claimRes.rows.length,
        1,
        `Expected ${poolName} to claim ${jobType}`,
      );
      assert.equal(claimRes.rows[0]!.id, job.id);
      assert.equal(claimRes.rows[0]!.status, "running");

      return { id: job.id, workerId };
    }

    async function enqueueJobHelper(
      jobType: string,
      poolName: string,
      maxAttempts = 3,
    ): Promise<{ id: string }> {
      const res = await db!.migratorPool.query<{ id: string }>(
        `
        INSERT INTO public.jobs (organization_id, type, payload, idempotency_key, max_attempts, configured_max_attempts)
        VALUES ($1, $2, $3::jsonb, $4, $5, $5)
        RETURNING id
      `,
        [
          orgId,
          jobType,
          JSON.stringify({ test: "m0045-lifecycle-auth", poolName, jobType }),
          `m0045-${poolName}-${jobType}-${Date.now()}-${Math.random()}`,
          maxAttempts,
        ],
      );
      return { id: res.rows[0]!.id };
    }

    async function assertSingleRejectedOperationZeroMutation(
      context: string,
      jobId: string,
      op: () => Promise<unknown>,
      errorPredicate: (err: unknown) => boolean = isInsufficientPrivilegeError,
    ): Promise<void> {
      const before = await captureJobSnapshot(db!.migratorPool, orgId, jobId);
      await assert.rejects(op, errorPredicate, context);
      const after = await captureJobSnapshot(db!.migratorPool, orgId, jobId);
      assertJobUnchanged(before, after, context);
    }

    async function cleanupAllPoolsAndDb(): Promise<Error[]> {
      const cleanupErrors: Error[] = [];

      for (const [poolName, pool] of poolConnections.entries()) {
        try {
          await pool.end();
        } catch (err) {
          cleanupErrors.push(
            new Error(
              `Failed to close ${poolName} pool: ${(err as Error).message}`,
            ),
          );
        }
      }
      poolConnections.clear();

      if (db !== undefined) {
        const targetDb = db;
        db = undefined;
        try {
          await targetDb.teardown();
        } catch (err) {
          cleanupErrors.push(
            new Error(
              `Failed to tear down test database: ${(err as Error).message}`,
            ),
          );
        }
      }

      return cleanupErrors;
    }

    beforeAll(async () => {
      const createdDb = await setupIsolatedTestDatabase({
        dbName: `fluxora_test_m0045_lifecycle_${Date.now()}`,
      });
      db = createdDb;

      let setupError: unknown = null;
      try {
        const serverMetaRes = await createdDb.migratorPool.query<{
          pg_version: string;
          db_name: string;
          server_addr: string | null;
          server_port: number | null;
        }>(`
        SELECT
          pg_catalog.version() AS pg_version,
          pg_catalog.current_database() AS db_name,
          pg_catalog.inet_server_addr()::text AS server_addr,
          pg_catalog.inet_server_port() AS server_port
      `);
        const serverMeta = serverMetaRes.rows[0];
        assert.ok(
          serverMeta,
          "Failed to query disposable database server metadata",
        );
        assert.equal(serverMeta.db_name, createdDb.dbName);

        console.info(
          `[worker-pool-lifecycle-auth.test] Connected to disposable DB "${serverMeta.db_name}" ` +
            `(${serverMeta.server_addr ?? "local"}:${serverMeta.server_port ?? "socket"}) — ${serverMeta.pg_version.split(",")[0]}`,
        );

        // Unique per-run cryptographic marker handshake to prove all 5 worker URLs
        // connect to this exact disposable database on the same PostgreSQL cluster.
        const clusterMarker = randomBytes(32).toString("hex");
        const allPoolRoles = WORKER_POOL_NAMES.map((p) =>
          getExpectedWorkerDatabaseRole(p),
        );

        await createdDb.migratorPool.query(`
        CREATE TABLE public.fluxora_test_cluster_identity_marker (
          marker text NOT NULL
        );
      `);
        await createdDb.migratorPool.query(
          `INSERT INTO public.fluxora_test_cluster_identity_marker (marker) VALUES ($1)`,
          [clusterMarker],
        );
        await createdDb.migratorPool.query(
          `GRANT SELECT ON TABLE public.fluxora_test_cluster_identity_marker TO ${allPoolRoles.join(", ")}`,
        );

        const org = await createOrganization(createdDb.migratorPool, {
          name: `m0045-lifecycle-org-${Date.now()}`,
        });
        orgId = org.id;

        // Never mutate cluster-wide PostgreSQL worker passwords: use pre-provisioned
        // direct LOGIN connection URLs pointed at the isolated test database, and
        // fail closed if any URL's username or cluster marker handshake mismatches.
        for (const poolName of WORKER_POOL_NAMES) {
          const expectedRole = getExpectedWorkerDatabaseRole(poolName);
          const rawUrl =
            process.env[WORKER_POOL_DATABASE_URL_ENV[poolName]]!.trim();
          const parsedRaw = new URL(rawUrl);
          const configuredUser = decodeURIComponent(parsedRaw.username);
          assert.equal(
            configuredUser,
            expectedRole,
            `${WORKER_POOL_DATABASE_URL_ENV[poolName]} must configure username "${expectedRole}" (got "${configuredUser}")`,
          );

          const isolatedUrl = deriveRuntimeTestDatabaseUrl(
            rawUrl,
            createdDb.dbName,
          );
          const pool = createPool(isolatedUrl);
          poolConnections.set(poolName, pool);

          const handshakeRes = await pool.query<{
            marker: string;
            db_name: string;
            session_user: string;
            current_user: string;
          }>(`
          SELECT
            m.marker,
            pg_catalog.current_database() AS db_name,
            session_user::text AS session_user,
            current_user::text AS current_user
          FROM public.fluxora_test_cluster_identity_marker AS m
        `);

          assert.equal(
            handshakeRes.rows.length,
            1,
            `Cluster identity marker check failed for pool "${poolName}": expected 1 row`,
          );
          const row = handshakeRes.rows[0]!;
          assert.equal(
            row.marker,
            clusterMarker,
            `Cluster identity marker mismatch for pool "${poolName}": connection did not reach the disposable test database`,
          );
          assert.equal(
            row.db_name,
            createdDb.dbName,
            `Database name mismatch for pool "${poolName}"`,
          );
          assert.equal(
            row.session_user,
            expectedRole,
            `session_user mismatch for pool "${poolName}"`,
          );
          assert.equal(
            row.current_user,
            expectedRole,
            `current_user mismatch for pool "${poolName}"`,
          );
        }
      } catch (err) {
        setupError = err;
      }

      if (setupError !== null) {
        const cleanupErrors = await cleanupAllPoolsAndDb();
        throwWithCleanupErrors(
          setupError,
          cleanupErrors,
          "beforeAll setup cleanup failed",
        );
      }
    }, 60_000);

    afterAll(async () => {
      const cleanupErrors = await cleanupAllPoolsAndDb();
      throwWithCleanupErrors(
        null,
        cleanupErrors,
        "Lifecycle auth test cleanup failed",
      );
    });

    it("audits function ownership, SECURITY DEFINER, search_path, internal-only resolver ACLs, and complete role/membership isolation", async () => {
      const migratorPool = db!.migratorPool;

      for (const sig of ALL_LIFECYCLE_AND_RESOLVER_SIGNATURES) {
        const procRes = await migratorPool.query<{
          owner_name: string;
          prosecdef: boolean;
          proconfig: string[] | null;
          public_execute: boolean;
          legacy_execute: boolean;
          rls_test_execute: boolean | null;
        }>(
          `
          SELECT
            r.rolname AS owner_name,
            p.prosecdef,
            p.proconfig,
            COALESCE((
              SELECT bool_or(acl.privilege_type = 'EXECUTE' AND acl.grantee = 0)
              FROM pg_catalog.aclexplode(p.proacl) AS acl
            ), false) AS public_execute,
            CASE
              WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker')
                THEN pg_catalog.has_function_privilege('fluxora_worker', $1, 'EXECUTE')
              ELSE false
            END AS legacy_execute,
            CASE
              WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_rls_test')
                THEN pg_catalog.has_function_privilege('fluxora_rls_test', $1, 'EXECUTE')
              ELSE NULL
            END AS rls_test_execute
          FROM pg_catalog.pg_proc AS p
          JOIN pg_catalog.pg_roles AS r ON r.oid = p.proowner
          WHERE p.oid = $1::regprocedure
        `,
          [sig],
        );

        const row = procRes.rows[0];
        assert.ok(row, `Missing pg_proc entry for ${sig}`);
        assert.equal(
          row.owner_name,
          "fluxora_queue",
          `${sig} must be owned by fluxora_queue`,
        );
        assert.equal(row.prosecdef, true, `${sig} must be SECURITY DEFINER`);
        assert.ok(
          row.proconfig?.includes("search_path=pg_catalog, public, pg_temp"),
          `${sig} must pin search_path=pg_catalog, public, pg_temp`,
        );
        assert.equal(
          row.public_execute,
          false,
          `PUBLIC must not have EXECUTE on ${sig}`,
        );
        assert.equal(
          row.legacy_execute,
          false,
          `fluxora_worker must not have EXECUTE on ${sig}`,
        );
        if (row.rls_test_execute !== null) {
          assert.equal(
            row.rls_test_execute,
            false,
            `fluxora_rls_test must not have EXECUTE on ${sig}`,
          );
        }

        const isInternalResolver = sig === INTERNAL_RESOLVER_SIGNATURE;
        for (const poolName of WORKER_POOL_NAMES) {
          const roleName = getExpectedWorkerDatabaseRole(poolName);
          const grantRes = await migratorPool.query<{ can_execute: boolean }>(
            `SELECT pg_catalog.has_function_privilege($1, $2, 'EXECUTE') AS can_execute`,
            [roleName, sig],
          );
          assert.equal(
            grantRes.rows[0]?.can_execute,
            !isInternalResolver,
            isInternalResolver
              ? `${roleName} must NOT have direct EXECUTE on internal resolver ${sig}`
              : `${roleName} must have EXECUTE on ${sig}`,
          );
        }
      }

      // Owner fluxora_queue retains EXECUTE on internal resolver for nested SECURITY DEFINER calls
      const ownerResolverRes = await migratorPool.query<{
        can_execute: boolean;
      }>(
        `SELECT pg_catalog.has_function_privilege('fluxora_queue', $1, 'EXECUTE') AS can_execute`,
        [INTERNAL_RESOLVER_SIGNATURE],
      );
      assert.equal(
        ownerResolverRes.rows[0]?.can_execute,
        true,
        "fluxora_queue must retain EXECUTE on internal resolver",
      );

      // Every worker pool connection is denied direct execution of the internal resolver
      for (const poolName of WORKER_POOL_NAMES) {
        const directPool = poolConnections.get(poolName)!;
        await assert.rejects(
          () =>
            directPool.query(`SELECT * FROM ${INTERNAL_RESOLVER_SIGNATURE}`),
          isInsufficientPrivilegeError,
          `${poolName} must be denied direct EXECUTE on internal resolver`,
        );
      }

      // Comprehensive role attribute and full transitive membership audit for all 5 worker pool LOGIN roles
      // Explicit membership allowlist: worker pool roles must hold ZERO memberships.
      const allPoolRoles = WORKER_POOL_NAMES.map((p) =>
        getExpectedWorkerDatabaseRole(p),
      );
      const explicitAdminRoles = [
        "fluxora_queue",
        "fluxora_worker",
        "fluxora_auth",
        "fluxora_tenant_guard",
        "fluxora_app",
      ];

      for (const poolName of WORKER_POOL_NAMES) {
        const roleName = getExpectedWorkerDatabaseRole(poolName);
        const otherPoolRoles = allPoolRoles.filter((r) => r !== roleName);

        const attrRes = await migratorPool.query<{
          rolcanlogin: boolean;
          rolinherit: boolean;
          rolsuper: boolean;
          rolcreatedb: boolean;
          rolcreaterole: boolean;
          rolreplication: boolean;
          rolbypassrls: boolean;
          transitive_memberships: string[];
          set_role_capabilities: string[];
          forbidden_privileged_roles: string[];
          forbidden_explicit_roles: string[];
          in_other_pools: string[];
        }>(
          `
          WITH RECURSIVE membership_graph AS (
            SELECT m.roleid
            FROM pg_catalog.pg_auth_members AS m
            JOIN pg_catalog.pg_roles AS self ON self.oid = m.member
            WHERE self.rolname = $1
            UNION
            SELECT m.roleid
            FROM pg_catalog.pg_auth_members AS m
            JOIN membership_graph AS g ON g.roleid = m.member
          )
          SELECT
            r.rolcanlogin,
            r.rolinherit,
            r.rolsuper,
            r.rolcreatedb,
            r.rolcreaterole,
            r.rolreplication,
            r.rolbypassrls,
            COALESCE(
              ARRAY(
                SELECT target.rolname::text
                FROM membership_graph AS g
                JOIN pg_catalog.pg_roles AS target ON target.oid = g.roleid
                ORDER BY target.rolname
              ),
              ARRAY[]::text[]
            ) AS transitive_memberships,
            COALESCE(
              ARRAY(
                SELECT target.rolname::text
                FROM pg_catalog.pg_roles AS target
                WHERE target.rolname <> $1
                  AND pg_catalog.pg_has_role($1, target.rolname, 'SET')
                ORDER BY target.rolname
              ),
              ARRAY[]::text[]
            ) AS set_role_capabilities,
            COALESCE(
              ARRAY(
                SELECT priv.rolname::text
                FROM pg_catalog.pg_roles AS priv
                WHERE (
                  priv.rolsuper
                  OR priv.rolcreatedb
                  OR priv.rolcreaterole
                  OR priv.rolreplication
                  OR priv.rolbypassrls
                )
                  AND priv.rolname <> $1
                  AND (
                    pg_catalog.pg_has_role($1, priv.rolname, 'MEMBER')
                    OR pg_catalog.pg_has_role($1, priv.rolname, 'SET')
                  )
                ORDER BY priv.rolname
              ),
              ARRAY[]::text[]
            ) AS forbidden_privileged_roles,
            COALESCE(
              ARRAY(
                SELECT admin_role
                FROM unnest($3::text[]) AS admin_role
                WHERE EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = admin_role)
                  AND (
                    pg_catalog.pg_has_role($1, admin_role, 'MEMBER')
                    OR pg_catalog.pg_has_role($1, admin_role, 'SET')
                  )
                ORDER BY admin_role
              ),
              ARRAY[]::text[]
            ) AS forbidden_explicit_roles,
            COALESCE(
              ARRAY(
                SELECT other_role
                FROM unnest($2::text[]) AS other_role
                WHERE pg_catalog.pg_has_role($1, other_role, 'MEMBER')
                   OR pg_catalog.pg_has_role($1, other_role, 'SET')
                ORDER BY other_role
              ),
              ARRAY[]::text[]
            ) AS in_other_pools
          FROM pg_catalog.pg_roles AS r
          WHERE r.rolname = $1
        `,
          [roleName, otherPoolRoles, explicitAdminRoles],
        );

        const attrs = attrRes.rows[0];
        assert.ok(attrs, `Missing pg_roles entry for ${roleName}`);
        assert.equal(
          attrs.rolcanlogin,
          true,
          `${roleName}: rolcanlogin must be true`,
        );
        assert.equal(
          attrs.rolinherit,
          false,
          `${roleName}: rolinherit must be false`,
        );
        assert.equal(
          attrs.rolsuper,
          false,
          `${roleName}: rolsuper must be false`,
        );
        assert.equal(
          attrs.rolcreatedb,
          false,
          `${roleName}: rolcreatedb must be false`,
        );
        assert.equal(
          attrs.rolcreaterole,
          false,
          `${roleName}: rolcreaterole must be false`,
        );
        assert.equal(
          attrs.rolreplication,
          false,
          `${roleName}: rolreplication must be false`,
        );
        assert.equal(
          attrs.rolbypassrls,
          false,
          `${roleName}: rolbypassrls must be false`,
        );
        assert.deepEqual(
          attrs.transitive_memberships,
          [],
          `${roleName} must have empty membership allowlist in pg_auth_members`,
        );
        assert.deepEqual(
          attrs.set_role_capabilities,
          [],
          `${roleName} must have zero SET ROLE capabilities`,
        );
        assert.deepEqual(
          attrs.forbidden_privileged_roles,
          [],
          `${roleName} has forbidden privileged role memberships/SET capabilities`,
        );
        assert.deepEqual(
          attrs.forbidden_explicit_roles,
          [],
          `${roleName} has forbidden memberships in administrative/application roles`,
        );
        assert.deepEqual(
          attrs.in_other_pools,
          [],
          `${roleName} has forbidden cross-pool memberships`,
        );

        // Verify direct LOGIN connection identity and inability to SET ROLE to other pools or privileged roles
        const directPool = poolConnections.get(poolName)!;
        const idRes = await directPool.query<{
          session_user: string;
          current_user: string;
        }>(`SELECT session_user::text, current_user::text`);
        assert.equal(idRes.rows[0]?.session_user, roleName);
        assert.equal(idRes.rows[0]?.current_user, roleName);

        for (const forbiddenTarget of [
          ...otherPoolRoles,
          "fluxora_queue",
          "fluxora_worker",
        ]) {
          await assert.rejects(
            () => directPool.query(`SET ROLE ${forbiddenTarget}`),
            isInsufficientPrivilegeError,
            `${roleName} must not be able to SET ROLE ${forbiddenTarget}`,
          );
        }
      }

      // Legacy fluxora_worker remains NOLOGIN and NOINHERIT
      const legacyRes = await migratorPool.query<{
        rolcanlogin: boolean;
        rolinherit: boolean;
      }>(
        `SELECT rolcanlogin, rolinherit FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker'`,
      );
      assert.equal(
        legacyRes.rows[0]?.rolcanlogin,
        false,
        "fluxora_worker must be NOLOGIN",
      );
      assert.equal(
        legacyRes.rows[0]?.rolinherit,
        false,
        "fluxora_worker must be NOINHERIT",
      );
    });

    it("allows every active worker pool to execute all four lifecycle functions on all 7 permitted job types (28 operations)", async () => {
      let authorizedCount = 0;

      for (const poolName of ACTIVE_POOLS) {
        const directPool = poolConnections.get(poolName)!;
        const permittedTypes = POOL_JOB_TYPES[poolName];

        for (const jobType of permittedTypes) {
          // 1. renewJobLease + completeJob
          const completeTarget = await seedAndClaimJob(
            poolName,
            jobType,
            `auth-${poolName}-complete-${Date.now()}`,
          );
          const renewed = await renewJobLease(
            completeTarget.id,
            completeTarget.workerId,
            120,
            directPool,
          );
          assert.equal(renewed.id, completeTarget.id);
          assert.equal(renewed.status, "running");
          authorizedCount += 1;

          const completed = await completeJob(
            completeTarget.id,
            completeTarget.workerId,
            directPool,
          );
          assert.equal(completed.id, completeTarget.id);
          assert.equal(completed.status, "completed");
          authorizedCount += 1;

          // 2. failJob
          const failTarget = await seedAndClaimJob(
            poolName,
            jobType,
            `auth-${poolName}-fail-${Date.now()}`,
            2,
          );
          const failed = await failJob(
            failTarget.id,
            failTarget.workerId,
            `expected-${poolName}-failure`,
            directPool,
          );
          assert.equal(failed.id, failTarget.id);
          assert.equal(failed.status, "failed");
          assert.equal(failed.lastError, `expected-${poolName}-failure`);
          authorizedCount += 1;

          // 3. retryFailedJob
          const retryTarget = await seedAndClaimJob(
            poolName,
            jobType,
            `auth-${poolName}-retry-${Date.now()}`,
            3,
          );

          let retryPrimaryError: unknown = null;
          const retryCleanupErrors: Error[] = [];

          try {
            const retried = await retryFailedJob(
              retryTarget.id,
              retryTarget.workerId,
              5,
              `expected-${poolName}-retry`,
              directPool,
            );

            assert.equal(retried.id, retryTarget.id);
            assert.equal(retried.status, "pending");
            assert.equal(retried.lastError, `expected-${poolName}-retry`);
            authorizedCount += 1;
          } catch (error) {
            retryPrimaryError = error;
          }

          try {
            const cleanup = await db!.migratorPool.query<{ id: string }>(
              `
      DELETE FROM public.jobs
      WHERE id = $1::uuid
        AND organization_id = $2::uuid
      RETURNING id
    `,
              [retryTarget.id, orgId],
            );

            assert.equal(
              cleanup.rows.length,
              1,
              `Expected exactly one retry fixture to be cleaned up: ${retryTarget.id}`,
            );
          } catch (error) {
            retryCleanupErrors.push(error as Error);
          }

          throwWithCleanupErrors(
            retryPrimaryError,
            retryCleanupErrors,
            `Retry fixture cleanup failed for ${retryTarget.id}`,
          );
        }
      }

      assert.equal(authorizedCount, 28);
    });

    it("rejects all 112 cross-pool lifecycle attempts across all 7 job types at the resolver with immediate per-operation zero-mutation proofs", async () => {
      const runningTargets: Array<{
        ownerPool: (typeof ACTIVE_POOLS)[number];
        jobType: string;
        jobId: string;
        trueWorkerId: string;
      }> = [];

      for (const spec of ALL_TARGET_JOB_SPECS) {
        const claimed = await seedAndClaimJob(
          spec.ownerPool,
          spec.jobType,
          `true-owner-${spec.ownerPool}-${spec.jobType}-${Date.now()}`,
          3,
        );
        const claimedSnap = await captureJobSnapshot(
          db!.migratorPool,
          orgId,
          claimed.id,
        );
        assert.equal(claimedSnap.lockedBy, claimed.workerId);
        assert.equal(claimedSnap.type, spec.jobType);

        runningTargets.push({
          ownerPool: spec.ownerPool,
          jobType: spec.jobType,
          jobId: claimed.id,
          trueWorkerId: claimed.workerId,
        });
      }

      assert.equal(runningTargets.length, 7);

      let rejectedCount = 0;
      let simulationRejectedCount = 0;

      for (const attackerPool of WORKER_POOL_NAMES) {
        const attackerConn = poolConnections.get(attackerPool)!;
        const attackerRole = getExpectedWorkerDatabaseRole(attackerPool);
        const whoami = await attackerConn.query<{ session_user: string }>(
          `SELECT session_user::text`,
        );
        assert.equal(whoami.rows[0]?.session_user, attackerRole);

        for (const target of runningTargets) {
          if (attackerPool === target.ownerPool) {
            continue;
          }

          const ctx = `attacker=${attackerPool}(${attackerRole}) owner=${target.ownerPool} target=${target.jobType}`;

          await assertSingleRejectedOperationZeroMutation(
            `${ctx} completeJob`,
            target.jobId,
            () => completeJob(target.jobId, target.trueWorkerId, attackerConn),
            (err) =>
              isCrossPoolLifecycleRejection(
                err,
                attackerRole,
                "complete",
                target.jobId,
                target.jobType,
              ),
          );
          rejectedCount += 1;
          if (attackerPool === "simulation") simulationRejectedCount += 1;

          await assertSingleRejectedOperationZeroMutation(
            `${ctx} failJob`,
            target.jobId,
            () =>
              failJob(
                target.jobId,
                target.trueWorkerId,
                `cross-pool-fail-by-${attackerPool}`,
                attackerConn,
              ),
            (err) =>
              isCrossPoolLifecycleRejection(
                err,
                attackerRole,
                "fail",
                target.jobId,
                target.jobType,
              ),
          );
          rejectedCount += 1;
          if (attackerPool === "simulation") simulationRejectedCount += 1;

          await assertSingleRejectedOperationZeroMutation(
            `${ctx} retryFailedJob`,
            target.jobId,
            () =>
              retryFailedJob(
                target.jobId,
                target.trueWorkerId,
                0,
                `cross-pool-retry-by-${attackerPool}`,
                attackerConn,
              ),
            (err) =>
              isCrossPoolLifecycleRejection(
                err,
                attackerRole,
                "retry",
                target.jobId,
                target.jobType,
              ),
          );
          rejectedCount += 1;
          if (attackerPool === "simulation") simulationRejectedCount += 1;

          await assertSingleRejectedOperationZeroMutation(
            `${ctx} renewJobLease`,
            target.jobId,
            () =>
              renewJobLease(
                target.jobId,
                target.trueWorkerId,
                120,
                attackerConn,
              ),
            (err) =>
              isCrossPoolLifecycleRejection(
                err,
                attackerRole,
                "renew lease for",
                target.jobId,
                target.jobType,
              ),
          );
          rejectedCount += 1;
          if (attackerPool === "simulation") simulationRejectedCount += 1;
        }
      }

      // 7 target job types * 4 non-owner pools * 4 lifecycle functions = 112
      assert.equal(rejectedCount, 112);
      // simulation has 0 permitted job types: 7 * 4 = 28 rejections
      assert.equal(simulationRejectedCount, 28);

      // Every true owner can still complete its untouched target job
      for (const target of runningTargets) {
        const ownerConn = poolConnections.get(target.ownerPool)!;
        const completed = await completeJob(
          target.jobId,
          target.trueWorkerId,
          ownerConn,
        );
        assert.equal(completed.status, "completed");
      }
    });

    it("exercises SECURITY DEFINER resolver (not just EXECUTE ACL denial) for unknown login, legacy fluxora_worker, SET ROLE impersonation, and fluxora_rls_test with guaranteed cleanup", async () => {
      const migratorPool = db!.migratorPool;
      const target = await seedAndClaimJob(
        "analysis",
        "repository.analyze",
        `resolver-target-${Date.now()}`,
        3,
      );

      const cleanupErrors: Error[] = [];
      let primaryError: unknown = null;

      try {
        // 1. Dedicated unknown LOGIN identity with temporary EXECUTE granted so calls reach the resolver.
        // Cleanup protection starts immediately upon CREATE ROLE.
        const unknownRole = `fluxora_test_unknown_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
        const unknownPassword = randomBytes(24).toString("hex");
        let unknownRoleCreated = false;
        let unknownClient: pg.Client | null = null;
        let unknownPrimaryError: unknown = null;

        try {
          await migratorPool.query(
            `CREATE ROLE ${unknownRole} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${unknownPassword}'`,
          );
          unknownRoleCreated = true;

          await migratorPool.query(
            `GRANT USAGE ON SCHEMA public TO ${unknownRole}`,
          );
          await migratorPool.query(
            `GRANT EXECUTE ON FUNCTION ${LIFECYCLE_FUNCTION_SIGNATURES.join(", ")} TO ${unknownRole}`,
          );

          const unknownUrl = new URL(db!.testUrl);
          unknownUrl.username = unknownRole;
          unknownUrl.password = unknownPassword;
          unknownClient = new pg.Client({
            connectionString: unknownUrl.toString(),
          });
          await unknownClient.connect();

          const idRes = await unknownClient.query<{ session_user: string }>(
            `SELECT session_user::text`,
          );
          assert.equal(idRes.rows[0]?.session_user, unknownRole);

          await assertSingleRejectedOperationZeroMutation(
            "unknown-login completeJob",
            target.id,
            () =>
              unknownClient!.query(
                `SELECT * FROM public.fluxora_complete_job($1::uuid, $2)`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, unknownRole),
          );
          await assertSingleRejectedOperationZeroMutation(
            "unknown-login failJob",
            target.id,
            () =>
              unknownClient!.query(
                `SELECT * FROM public.fluxora_fail_job($1::uuid, $2, 'unknown-fail')`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, unknownRole),
          );
          await assertSingleRejectedOperationZeroMutation(
            "unknown-login retryFailedJob",
            target.id,
            () =>
              unknownClient!.query(
                `SELECT * FROM public.fluxora_retry_failed_job($1::uuid, $2, 0, 'unknown-retry')`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, unknownRole),
          );
          await assertSingleRejectedOperationZeroMutation(
            "unknown-login renewJobLease",
            target.id,
            () =>
              unknownClient!.query(
                `SELECT * FROM public.fluxora_renew_job_lease($1::uuid, $2, 120)`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, unknownRole),
          );
        } catch (err) {
          unknownPrimaryError = err;
        } finally {
          if (unknownClient !== null) {
            await unknownClient
              .end()
              .catch((err) => cleanupErrors.push(err as Error));
          }
          if (unknownRoleCreated) {
            await migratorPool
              .query(
                `REVOKE ALL ON FUNCTION ${LIFECYCLE_FUNCTION_SIGNATURES.join(", ")} FROM ${unknownRole}`,
              )
              .catch((err) => cleanupErrors.push(err as Error));
            await migratorPool
              .query(`REVOKE ALL ON SCHEMA public FROM ${unknownRole}`)
              .catch((err) => cleanupErrors.push(err as Error));
            await migratorPool
              .query(`DROP ROLE IF EXISTS ${unknownRole}`)
              .catch((err) => cleanupErrors.push(err as Error));
            const verifyDropped = await migratorPool
              .query<{
                exists: boolean;
              }>(
                `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1) AS exists`,
                [unknownRole],
              )
              .catch((err) => {
                cleanupErrors.push(err as Error);
                return null;
              });
            if (verifyDropped?.rows[0]?.exists) {
              cleanupErrors.push(
                new Error(
                  `Temporary role "${unknownRole}" remained after cleanup`,
                ),
              );
            }
          }
        }

        if (unknownPrimaryError !== null) {
          throw unknownPrimaryError;
        }

        // 2. Legacy fluxora_worker and SET ROLE impersonation cannot bypass session_user
        const sessionUserRes = await migratorPool.query<{
          session_user: string;
        }>(`SELECT session_user::text`);
        const migratorSessionUser = sessionUserRes.rows[0]!.session_user;

        const preLegacyMemberRes = await migratorPool.query<{
          in_legacy: boolean;
          in_analysis: boolean;
        }>(
          `
          SELECT
            pg_catalog.pg_has_role(current_user, 'fluxora_worker', 'MEMBER') AS in_legacy,
            pg_catalog.pg_has_role(current_user, 'fluxora_worker_analysis', 'MEMBER') AS in_analysis
        `,
        );
        const hadLegacyMembership =
          preLegacyMemberRes.rows[0]?.in_legacy ?? false;
        const hadAnalysisMembership =
          preLegacyMemberRes.rows[0]?.in_analysis ?? false;

        let grantedLegacyMembership = false;
        let grantedLegacyExecute = false;
        let grantedAnalysisMembership = false;
        let legacyClient: pg.PoolClient | null = null;
        let legacyPrimaryError: unknown = null;

        try {
          if (!hadLegacyMembership) {
            await migratorPool.query(`GRANT fluxora_worker TO CURRENT_USER`);
            grantedLegacyMembership = true;
          }
          await migratorPool.query(
            `GRANT EXECUTE ON FUNCTION ${LIFECYCLE_FUNCTION_SIGNATURES.join(", ")} TO fluxora_worker`,
          );
          grantedLegacyExecute = true;

          legacyClient = await migratorPool.connect();
          await legacyClient.query(`SET ROLE fluxora_worker`);

          const whoami = await legacyClient.query<{
            session_user: string;
            current_user: string;
          }>(`SELECT session_user::text, current_user::text`);
          assert.equal(whoami.rows[0]?.session_user, migratorSessionUser);
          assert.equal(whoami.rows[0]?.current_user, "fluxora_worker");

          await assertSingleRejectedOperationZeroMutation(
            "SET ROLE fluxora_worker completeJob",
            target.id,
            () =>
              legacyClient!.query(
                `SELECT * FROM public.fluxora_complete_job($1::uuid, $2)`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, migratorSessionUser),
          );
          await assertSingleRejectedOperationZeroMutation(
            "SET ROLE fluxora_worker failJob",
            target.id,
            () =>
              legacyClient!.query(
                `SELECT * FROM public.fluxora_fail_job($1::uuid, $2, 'legacy-fail')`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, migratorSessionUser),
          );
          await assertSingleRejectedOperationZeroMutation(
            "SET ROLE fluxora_worker retryFailedJob",
            target.id,
            () =>
              legacyClient!.query(
                `SELECT * FROM public.fluxora_retry_failed_job($1::uuid, $2, 0, 'legacy-retry')`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, migratorSessionUser),
          );
          await assertSingleRejectedOperationZeroMutation(
            "SET ROLE fluxora_worker renewJobLease",
            target.id,
            () =>
              legacyClient!.query(
                `SELECT * FROM public.fluxora_renew_job_lease($1::uuid, $2, 120)`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, migratorSessionUser),
          );

          // Prove SET ROLE fluxora_worker_analysis cannot impersonate an authenticated analysis login
          await legacyClient.query(`RESET ROLE`);
          if (!hadAnalysisMembership) {
            await migratorPool.query(
              `GRANT fluxora_worker_analysis TO CURRENT_USER`,
            );
            grantedAnalysisMembership = true;
          }
          await legacyClient.query(`SET ROLE fluxora_worker_analysis`);

          const spoofWhoami = await legacyClient.query<{
            session_user: string;
            current_user: string;
          }>(`SELECT session_user::text, current_user::text`);
          assert.equal(spoofWhoami.rows[0]?.session_user, migratorSessionUser);
          assert.equal(
            spoofWhoami.rows[0]?.current_user,
            "fluxora_worker_analysis",
          );

          await assertSingleRejectedOperationZeroMutation(
            "SET ROLE fluxora_worker_analysis impersonation",
            target.id,
            () =>
              legacyClient!.query(
                `SELECT * FROM public.fluxora_complete_job($1::uuid, $2)`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, migratorSessionUser),
          );
        } catch (err) {
          legacyPrimaryError = err;
        } finally {
          if (legacyClient !== null) {
            await legacyClient
              .query("RESET ROLE")
              .catch((err) => cleanupErrors.push(err as Error));
            legacyClient.release();
          }
          if (grantedAnalysisMembership) {
            await migratorPool
              .query(`REVOKE fluxora_worker_analysis FROM CURRENT_USER`)
              .catch((err) => cleanupErrors.push(err as Error));
          }
          if (grantedLegacyExecute) {
            await migratorPool
              .query(
                `REVOKE ALL ON FUNCTION ${LIFECYCLE_FUNCTION_SIGNATURES.join(", ")} FROM fluxora_worker`,
              )
              .catch((err) => cleanupErrors.push(err as Error));
          }
          if (grantedLegacyMembership) {
            await migratorPool
              .query(`REVOKE fluxora_worker FROM CURRENT_USER`)
              .catch((err) => cleanupErrors.push(err as Error));
          }
        }

        if (legacyPrimaryError !== null) {
          throw legacyPrimaryError;
        }

        // 3. fluxora_rls_test has no bypass, no production EXECUTE, and is rejected by resolver
        interface RlsRoleAttributes {
          rolcanlogin: boolean;
          rolinherit: boolean;
          rolsuper: boolean;
          rolcreatedb: boolean;
          rolcreaterole: boolean;
          rolreplication: boolean;
          rolbypassrls: boolean;
        }

        const fetchRlsRoleAttributes =
          async (): Promise<RlsRoleAttributes | null> => {
            const res = await migratorPool.query<RlsRoleAttributes>(
              `
            SELECT
              rolcanlogin,
              rolinherit,
              rolsuper,
              rolcreatedb,
              rolcreaterole,
              rolreplication,
              rolbypassrls
            FROM pg_catalog.pg_roles
            WHERE rolname = 'fluxora_rls_test'
          `,
            );
            return res.rows[0] ?? null;
          };

        let preExistingRlsAttrs = await fetchRlsRoleAttributes();
        let createdRlsTestRole = false;
        let grantedRlsMembership = false;
        let grantedRlsExecute = false;
        let rlsClient: pg.PoolClient | null = null;
        let rlsPrimaryError: unknown = null;

        try {
          if (preExistingRlsAttrs === null) {
            try {
              await migratorPool.query(
                `CREATE ROLE fluxora_rls_test NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
              );
              createdRlsTestRole = true;
            } catch (err) {
              if (
                typeof err === "object" &&
                err !== null &&
                "code" in err &&
                (err as { code: string }).code === "42710"
              ) {
                // Concurrent test created fluxora_rls_test first; treat as pre-existing and never drop it.
                createdRlsTestRole = false;
                preExistingRlsAttrs = await fetchRlsRoleAttributes();
              } else {
                throw err;
              }
            }
          }

          const rlsAttrs = await fetchRlsRoleAttributes();
          assert.ok(rlsAttrs, "fluxora_rls_test role must exist during audit");
          assert.equal(
            rlsAttrs.rolcanlogin,
            false,
            "fluxora_rls_test must be NOLOGIN",
          );
          assert.equal(
            rlsAttrs.rolinherit,
            false,
            "fluxora_rls_test must be NOINHERIT",
          );
          assert.equal(
            rlsAttrs.rolsuper,
            false,
            "fluxora_rls_test must be NOSUPERUSER",
          );
          assert.equal(
            rlsAttrs.rolcreatedb,
            false,
            "fluxora_rls_test must be NOCREATEDB",
          );
          assert.equal(
            rlsAttrs.rolcreaterole,
            false,
            "fluxora_rls_test must be NOCREATEROLE",
          );
          assert.equal(
            rlsAttrs.rolreplication,
            false,
            "fluxora_rls_test must be NOREPLICATION",
          );
          assert.equal(
            rlsAttrs.rolbypassrls,
            false,
            "fluxora_rls_test must be NOBYPASSRLS",
          );

          const allPoolRoles = WORKER_POOL_NAMES.map((p) =>
            getExpectedWorkerDatabaseRole(p),
          );
          const rlsMemberAuditRes = await migratorPool.query<{
            in_queue: boolean;
            in_legacy: boolean;
            in_pool_roles: string[];
            in_privileged_roles: string[];
          }>(
            `
            SELECT
              pg_catalog.pg_has_role('fluxora_rls_test', 'fluxora_queue', 'MEMBER') AS in_queue,
              CASE
                WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker')
                  THEN pg_catalog.pg_has_role('fluxora_rls_test', 'fluxora_worker', 'MEMBER')
                ELSE false
              END AS in_legacy,
              COALESCE(
                ARRAY(
                  SELECT pool_role
                  FROM unnest($1::text[]) AS pool_role
                  WHERE pg_catalog.pg_has_role('fluxora_rls_test', pool_role, 'MEMBER')
                ),
                ARRAY[]::text[]
              ) AS in_pool_roles,
              COALESCE(
                ARRAY(
                  SELECT priv.rolname::text
                  FROM pg_catalog.pg_roles AS priv
                  WHERE (
                    priv.rolsuper
                    OR priv.rolcreatedb
                    OR priv.rolcreaterole
                    OR priv.rolreplication
                    OR priv.rolbypassrls
                  )
                    AND pg_catalog.pg_has_role('fluxora_rls_test', priv.rolname, 'MEMBER')
                ),
                ARRAY[]::text[]
              ) AS in_privileged_roles
          `,
            [allPoolRoles],
          );
          const rlsMemberAudit = rlsMemberAuditRes.rows[0]!;
          assert.equal(
            rlsMemberAudit.in_queue,
            false,
            "fluxora_rls_test must not belong to fluxora_queue",
          );
          assert.equal(
            rlsMemberAudit.in_legacy,
            false,
            "fluxora_rls_test must not belong to fluxora_worker",
          );
          assert.deepEqual(
            rlsMemberAudit.in_pool_roles,
            [],
            "fluxora_rls_test must not belong to worker pool roles",
          );
          assert.deepEqual(
            rlsMemberAudit.in_privileged_roles,
            [],
            "fluxora_rls_test must not belong to privileged roles",
          );

          // Verify fluxora_rls_test lacks EXECUTE on all 5 functions in production migration state
          for (const sig of ALL_LIFECYCLE_AND_RESOLVER_SIGNATURES) {
            const execRes = await migratorPool.query<{ can_exec: boolean }>(
              `SELECT pg_catalog.has_function_privilege('fluxora_rls_test', $1, 'EXECUTE') AS can_exec`,
              [sig],
            );
            assert.equal(
              execRes.rows[0]?.can_exec,
              false,
              `fluxora_rls_test must not have EXECUTE on ${sig} in production state`,
            );
          }

          const preRlsMemberRes = await migratorPool.query<{
            is_member: boolean;
          }>(
            `SELECT pg_catalog.pg_has_role(current_user, 'fluxora_rls_test', 'MEMBER') AS is_member`,
          );
          const hadRlsMembership = preRlsMemberRes.rows[0]?.is_member ?? false;

          if (!hadRlsMembership) {
            await migratorPool.query(`GRANT fluxora_rls_test TO CURRENT_USER`);
            grantedRlsMembership = true;
          }
          await migratorPool.query(
            `GRANT EXECUTE ON FUNCTION ${LIFECYCLE_FUNCTION_SIGNATURES.join(", ")} TO fluxora_rls_test`,
          );
          grantedRlsExecute = true;

          rlsClient = await migratorPool.connect();
          await rlsClient.query(`SET ROLE fluxora_rls_test`);

          await assertSingleRejectedOperationZeroMutation(
            "fluxora_rls_test completeJob",
            target.id,
            () =>
              rlsClient!.query(
                `SELECT * FROM public.fluxora_complete_job($1::uuid, $2)`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, migratorSessionUser),
          );
          await assertSingleRejectedOperationZeroMutation(
            "fluxora_rls_test failJob",
            target.id,
            () =>
              rlsClient!.query(
                `SELECT * FROM public.fluxora_fail_job($1::uuid, $2, 'rls-fail')`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, migratorSessionUser),
          );
          await assertSingleRejectedOperationZeroMutation(
            "fluxora_rls_test retryFailedJob",
            target.id,
            () =>
              rlsClient!.query(
                `SELECT * FROM public.fluxora_retry_failed_job($1::uuid, $2, 0, 'rls-retry')`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, migratorSessionUser),
          );
          await assertSingleRejectedOperationZeroMutation(
            "fluxora_rls_test renewJobLease",
            target.id,
            () =>
              rlsClient!.query(
                `SELECT * FROM public.fluxora_renew_job_lease($1::uuid, $2, 120)`,
                [target.id, target.workerId],
              ),
            (err) => isResolverRejectionForRole(err, migratorSessionUser),
          );
        } catch (err) {
          rlsPrimaryError = err;
        } finally {
          if (rlsClient !== null) {
            await rlsClient
              .query("RESET ROLE")
              .catch((err) => cleanupErrors.push(err as Error));
            rlsClient.release();
          }
          if (grantedRlsExecute) {
            await migratorPool
              .query(
                `REVOKE ALL ON FUNCTION ${LIFECYCLE_FUNCTION_SIGNATURES.join(", ")} FROM fluxora_rls_test`,
              )
              .catch((err) => cleanupErrors.push(err as Error));
          }
          if (grantedRlsMembership) {
            await migratorPool
              .query(`REVOKE fluxora_rls_test FROM CURRENT_USER`)
              .catch((err) => cleanupErrors.push(err as Error));
          }
          if (createdRlsTestRole) {
            await migratorPool
              .query(`DROP ROLE IF EXISTS fluxora_rls_test`)
              .catch((err) => cleanupErrors.push(err as Error));
            const verifyDropped = await migratorPool
              .query<{
                exists: boolean;
              }>(
                `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_rls_test') AS exists`,
              )
              .catch((err) => {
                cleanupErrors.push(err as Error);
                return null;
              });
            if (verifyDropped?.rows[0]?.exists) {
              cleanupErrors.push(
                new Error(
                  'Temporary role "fluxora_rls_test" remained after cleanup',
                ),
              );
            }
          } else if (preExistingRlsAttrs !== null) {
            const postAttrs = await fetchRlsRoleAttributes().catch((err) => {
              cleanupErrors.push(err as Error);
              return null;
            });
            if (postAttrs !== null) {
              try {
                assert.deepEqual(
                  postAttrs,
                  preExistingRlsAttrs,
                  "Pre-existing fluxora_rls_test role attributes were modified",
                );
              } catch (err) {
                cleanupErrors.push(err as Error);
              }
            }
          }
        }

        if (rlsPrimaryError !== null) {
          throw rlsPrimaryError;
        }

        // Clean up target job as authorized analysis pool
        const analysisConn = poolConnections.get("analysis")!;
        const completed = await completeJob(
          target.id,
          target.workerId,
          analysisConn,
        );
        assert.equal(completed.status, "completed");
      } catch (err) {
        primaryError = err;
      }

      throwWithCleanupErrors(
        primaryError,
        cleanupErrors,
        "Resolver test cleanup failed",
      );
    });

    it("enforces p_worker_id lease ownership within the same authorized pool with per-operation zero-mutation proofs", async () => {
      const target = await seedAndClaimJob(
        "ingest",
        "repository.ingest",
        `owner-ingest-${Date.now()}`,
        3,
      );
      const ingestConn = poolConnections.get("ingest")!;

      await assertSingleRejectedOperationZeroMutation(
        "wrong-worker-id completeJob",
        target.id,
        () => completeJob(target.id, "wrong-ingest-worker", ingestConn),
        (err) =>
          err instanceof Error && /Job completion rejected/.test(err.message),
      );

      await assertSingleRejectedOperationZeroMutation(
        "wrong-worker-id failJob",
        target.id,
        () => failJob(target.id, "wrong-ingest-worker", "nope", ingestConn),
        (err) =>
          err instanceof Error && /Job failure rejected/.test(err.message),
      );

      await assertSingleRejectedOperationZeroMutation(
        "wrong-worker-id retryFailedJob",
        target.id,
        () =>
          retryFailedJob(
            target.id,
            "wrong-ingest-worker",
            0,
            "nope",
            ingestConn,
          ),
        (err) => err instanceof Error && /Job retry rejected/.test(err.message),
      );

      await assertSingleRejectedOperationZeroMutation(
        "wrong-worker-id renewJobLease",
        target.id,
        () => renewJobLease(target.id, "wrong-ingest-worker", 120, ingestConn),
        (err) =>
          err instanceof Error &&
          /Job lease renewal rejected/.test(err.message),
      );

      const completed = await completeJob(
        target.id,
        target.workerId,
        ingestConn,
      );
      assert.equal(completed.status, "completed");
    });
  },
);
