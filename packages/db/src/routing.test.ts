import assert from "node:assert/strict";
import { afterEach, describe, it, vi } from "vitest";
import type pg from "pg";

import {
  getReadReplicaConnectionTimeoutMs,
  getReadReplicaDatabaseUrl,
  getReadReplicaIdleTimeoutMs,
  getReadReplicaPoolMax,
} from "./config.ts";
import {
  assertPrimaryPool,
  closePool,
  configurePool,
  configureReadReplicaPool,
  getConfiguredReadReplicaPoolUrl,
  getPool,
  getReadReplicaPool,
  hasReadReplicaPool,
  ReplicaWriteForbiddenError,
} from "./pool.ts";
import {
  batchCreateGraphEdges,
  batchCreateGraphNodes,
  createAnalysisRun,
  createGraphEdge,
  createGraphNode,
  getEvidenceById,
  getGraphNodeByCanonicalId,
  getGraphNodeById,
  persistGraphBuild,
  traverseGraph,
  updateAnalysisRunStatus,
} from "./repositories/graph.ts";
import { isTransientReplicaError, withRoutedTenantRead } from "./routing.ts";
import { TENANT_SESSION_VARIABLE } from "./tenant.ts";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "22222222-2222-4222-8222-222222222222";
const NODE_ID = "33333333-3333-4333-8333-333333333333";
const EDGE_ID = "44444444-4444-4444-8444-444444444444";
const SNAPSHOT_ID = "55555555-5555-4555-8555-555555555555";
const EVIDENCE_ID = "66666666-6666-4666-8666-666666666666";

function createFakePool(
  label: string,
  options?: {
    onConnect?: (sqlLog: string[]) => Promise<pg.PoolClient> | pg.PoolClient;
    onQuery?: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
  },
): { pool: pg.Pool; sqlLogs: string[][]; endMock: ReturnType<typeof vi.fn> } {
  const sqlLogs: string[][] = [];
  const endMock = vi.fn().mockResolvedValue(undefined);

  const pool = {
    label,
    connect: vi.fn(async () => {
      const log: string[] = [];
      sqlLogs.push(log);
      if (options?.onConnect) {
        return options.onConnect(log);
      }
      const client = {
        query: vi.fn(async (sql: string, params?: unknown[]) => {
          log.push(sql);
          if (options?.onQuery) {
            return options.onQuery(sql, params);
          }
          return { rows: [] };
        }),
        release: vi.fn(),
      };
      return client as unknown as pg.PoolClient;
    }),
    query: vi.fn(async () => ({ rows: [] })),
    end: endMock,
  } as unknown as pg.Pool;

  return { pool, sqlLogs, endMock };
}

describe("Step 74: Read-Replica Configuration, Pool Lifecycle, and Query Routing", () => {
  const originalEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    READ_REPLICA_DATABASE_URL: process.env.READ_REPLICA_DATABASE_URL,
    READ_REPLICA_MAX_POOL_SIZE: process.env.READ_REPLICA_MAX_POOL_SIZE,
    READ_REPLICA_CONNECTION_TIMEOUT_MS:
      process.env.READ_REPLICA_CONNECTION_TIMEOUT_MS,
    READ_REPLICA_IDLE_TIMEOUT_MS: process.env.READ_REPLICA_IDLE_TIMEOUT_MS,
    FLUXORA_DATABASE_ROLE: process.env.FLUXORA_DATABASE_ROLE,
    FLUXORA_READ_REPLICA_DATABASE_ROLE:
      process.env.FLUXORA_READ_REPLICA_DATABASE_ROLE,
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

  it("1. missing READ_REPLICA_DATABASE_URL preserves primary-only behavior", async () => {
    delete process.env.READ_REPLICA_DATABASE_URL;
    assert.equal(getReadReplicaDatabaseUrl(), undefined);
    assert.equal(hasReadReplicaPool(), false);
    assert.equal(getReadReplicaPool(), undefined);

    const primary = createFakePool("primary");
    const outcome = await withRoutedTenantRead(
      primary.pool,
      ORG_ID,
      async (client) => {
        await client.query("SELECT 1");
        return "ok";
      },
      { consistency: "eventual", operation: "test.unconfigured" },
    );

    assert.equal(outcome.result, "ok");
    assert.equal(outcome.target, "primary");
    assert.equal(outcome.fellBackToPrimary, false);
    assert.equal(primary.sqlLogs.length, 1);
    assert.equal(primary.sqlLogs[0]![0], "BEGIN");
  });

  it("validates replica URL and bounded pool settings without leaking secrets", () => {
    process.env.READ_REPLICA_DATABASE_URL =
      "http://fluxora_ro:super_secret_replica_pw@replica.internal:5432/fluxora";
    assert.throws(
      () => getReadReplicaDatabaseUrl(),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /must use a postgres:\/\/ or postgresql:\/\/ protocol/);
        assert.doesNotMatch(err.message, /super_secret_replica_pw/);
        return true;
      },
    );

    process.env.READ_REPLICA_DATABASE_URL =
      "postgresql://fluxora_read_replica:replica_pw@replica.internal:5432/fluxora";
    assert.equal(
      getReadReplicaDatabaseUrl(),
      process.env.READ_REPLICA_DATABASE_URL,
    );

    process.env.READ_REPLICA_MAX_POOL_SIZE = "999";
    assert.throws(
      () => getReadReplicaPoolMax(),
      /READ_REPLICA_MAX_POOL_SIZE must be an integer between 1 and 50/,
    );
    process.env.READ_REPLICA_MAX_POOL_SIZE = "12";
    assert.equal(getReadReplicaPoolMax(), 12);

    delete process.env.READ_REPLICA_MAX_POOL_SIZE;
    assert.equal(getReadReplicaPoolMax(), 10);
    assert.equal(getReadReplicaConnectionTimeoutMs(), 5000);
    assert.equal(getReadReplicaIdleTimeoutMs(), 30000);
  });

  it("2. explicitly eligible eventual reads choose the replica with BEGIN READ ONLY", async () => {
    const primary = createFakePool("primary");
    const replica = createFakePool("replica");
    process.env.FLUXORA_READ_REPLICA_DATABASE_ROLE = "fluxora_read_replica";

    const outcome = await withRoutedTenantRead(
      primary.pool,
      ORG_ID,
      async (client) => {
        await client.query("SELECT * FROM graph_nodes");
        return 42;
      },
      {
        consistency: "eventual",
        operation: "test.replica_read",
        replicaPool: replica.pool,
      },
    );

    assert.equal(outcome.result, 42);
    assert.equal(outcome.target, "replica");
    assert.equal(outcome.fellBackToPrimary, false);
    assert.equal(primary.sqlLogs.length, 0);
    assert.equal(replica.sqlLogs.length, 1);
    assert.deepEqual(replica.sqlLogs[0], [
      "BEGIN READ ONLY",
      "SET LOCAL ROLE fluxora_read_replica",
      "SELECT set_config($1, $2, true)",
      "SELECT * FROM graph_nodes",
      "COMMIT",
    ]);
  });

  it("3. primary-consistency reads choose the primary even when replica is provided", async () => {
    const primary = createFakePool("primary");
    const replica = createFakePool("replica");

    const explicitPrimary = await withRoutedTenantRead(
      primary.pool,
      ORG_ID,
      async () => "primary-result",
      {
        consistency: "primary",
        operation: "test.primary_read",
        replicaPool: replica.pool,
      },
    );

    assert.equal(explicitPrimary.target, "primary");
    assert.equal(explicitPrimary.fellBackToPrimary, false);
    assert.equal(primary.sqlLogs.length, 1);
    assert.equal(replica.sqlLogs.length, 0);

    // Omitted consistency defaults safely to primary
    const defaultPrimary = await withRoutedTenantRead(
      primary.pool,
      ORG_ID,
      async () => "default-primary",
      { replicaPool: replica.pool },
    );

    assert.equal(defaultPrimary.target, "primary");
    assert.equal(primary.sqlLogs.length, 2);
    assert.equal(replica.sqlLogs.length, 0);
  });

  it("4. repository helpers route eligible reads to replica when consistency is eventual", async () => {
    const primary = createFakePool("primary");
    const replica = createFakePool("replica", {
      onQuery: async (sql) => {
        if (sql.includes("FROM graph_nodes")) {
          return {
            rows: [
              {
                id: NODE_ID,
                analysis_run_id: RUN_ID,
                canonical_id: "file:src/index.ts",
                node_type: "file",
                name: "index.ts",
                path: "src/index.ts",
                metadata: {},
                confidence: 1,
                created_at: new Date("2026-01-01T00:00:00Z"),
              },
            ],
          };
        }
        if (sql.includes("FROM evidence")) {
          return {
            rows: [
              {
                id: EVIDENCE_ID,
                analysis_run_id: RUN_ID,
                subject_type: "graph_node",
                subject_id: NODE_ID,
                file_path: "src/index.ts",
                symbol_id: null,
                line_start: 1,
                line_end: 5,
                column_start: null,
                column_end: null,
                relationship_description: "File definition",
                confidence: 1,
                metadata: {},
                created_at: new Date("2026-01-01T00:00:00Z"),
              },
            ],
          };
        }
        return { rows: [] };
      },
    });

    const node = await getGraphNodeById(primary.pool, ORG_ID, NODE_ID, {
      consistency: "eventual",
      replicaPool: replica.pool,
    });
    assert.equal(node?.id, NODE_ID);

    const nodeByCanonical = await getGraphNodeByCanonicalId(
      primary.pool,
      ORG_ID,
      RUN_ID,
      "file:src/index.ts",
      { consistency: "eventual", replicaPool: replica.pool },
    );
    assert.equal(nodeByCanonical?.canonicalId, "file:src/index.ts");

    const ev = await getEvidenceById(primary.pool, ORG_ID, EVIDENCE_ID, {
      consistency: "eventual",
      replicaPool: replica.pool,
    });
    assert.equal(ev?.id, EVIDENCE_ID);

    const traversal = await traverseGraph(
      primary.pool,
      {
        organizationId: ORG_ID,
        analysisRunId: RUN_ID,
        startNodeId: NODE_ID,
        maxDepth: 0,
        includeEvidence: true,
      },
      { consistency: "eventual", replicaPool: replica.pool },
    );
    assert.equal(traversal.startNode?.id, NODE_ID);
    assert.equal(traversal.evidence?.length, 1);
    assert.equal(primary.sqlLogs.length, 0);
    assert.equal(replica.sqlLogs.length, 4);
  });

  it("5. writes cannot select the replica pool", async () => {
    const replicaUrl =
      "postgresql://fluxora_read_replica:pw@localhost:5432/fluxora_test";
    const replicaPool = configureReadReplicaPool(replicaUrl);

    assert.throws(
      () => assertPrimaryPool(replicaPool, "testWrite"),
      ReplicaWriteForbiddenError,
    );

    await assert.rejects(
      () =>
        createAnalysisRun(replicaPool, {
          organizationId: ORG_ID,
          snapshotId: SNAPSHOT_ID,
        }),
      ReplicaWriteForbiddenError,
    );

    await assert.rejects(
      () =>
        updateAnalysisRunStatus(replicaPool, ORG_ID, RUN_ID, "completed"),
      ReplicaWriteForbiddenError,
    );

    await assert.rejects(
      () =>
        createGraphNode(replicaPool, {
          organizationId: ORG_ID,
          analysisRunId: RUN_ID,
          canonicalId: "file:a.ts",
          nodeType: "file",
          name: "a.ts",
        }),
      ReplicaWriteForbiddenError,
    );

    await assert.rejects(
      () => batchCreateGraphNodes(replicaPool, ORG_ID, []),
      ReplicaWriteForbiddenError,
    );

    await assert.rejects(
      () =>
        createGraphEdge(replicaPool, {
          organizationId: ORG_ID,
          analysisRunId: RUN_ID,
          sourceNodeId: NODE_ID,
          targetNodeId: EDGE_ID,
          edgeType: "imports",
        }),
      ReplicaWriteForbiddenError,
    );

    await assert.rejects(
      () => batchCreateGraphEdges(replicaPool, ORG_ID, []),
      ReplicaWriteForbiddenError,
    );

    await assert.rejects(
      () =>
        persistGraphBuild(replicaPool, {
          organizationId: ORG_ID,
          analysisRunId: RUN_ID,
          nodes: [],
          edges: [],
          evidence: [],
        }),
      ReplicaWriteForbiddenError,
    );
  });

  it("6 & 7. pool initialization is lazy, rejects secret-leaking reconfiguration, and closePool closes both pools", async () => {
    process.env.DATABASE_URL =
      "postgresql://fluxora_app:primary_secret@localhost:5432/fluxora_test";
    process.env.READ_REPLICA_DATABASE_URL =
      "postgresql://fluxora_read_replica:replica_secret@localhost:5432/fluxora_test";

    assert.equal(getConfiguredReadReplicaPoolUrl(), undefined);
    assert.equal(hasReadReplicaPool(), true);

    const primaryPool = getPool();
    const replicaPool = getReadReplicaPool();
    assert.ok(replicaPool !== undefined);
    assert.notEqual(primaryPool, replicaPool);
    assert.equal(
      getConfiguredReadReplicaPoolUrl(),
      process.env.READ_REPLICA_DATABASE_URL,
    );

    assert.throws(
      () =>
        configureReadReplicaPool(
          "postgresql://fluxora_read_replica:other_secret@localhost:5432/fluxora_test",
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /already initialized/);
        assert.doesNotMatch(err.message, /other_secret/);
        assert.doesNotMatch(err.message, /replica_secret/);
        return true;
      },
    );

    // Ensure configurePool still works independently
    await closePool();
    assert.equal(getConfiguredReadReplicaPoolUrl(), undefined);
    const configuredPrimary = configurePool(process.env.DATABASE_URL);
    const configuredReplica = configureReadReplicaPool(
      process.env.READ_REPLICA_DATABASE_URL,
    );
    assert.ok(configuredPrimary);
    assert.ok(configuredReplica);
    await closePool();
    assert.equal(getConfiguredReadReplicaPoolUrl(), undefined);
  });

  it("8. transient replica connection errors trigger bounded single-attempt fallback to primary", async () => {
    const primary = createFakePool("primary");
    const transientError = Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
    });
    const replica = createFakePool("replica", {
      onConnect: async () => {
        throw transientError;
      },
    });

    assert.equal(isTransientReplicaError(transientError), true);

    const outcome = await withRoutedTenantRead(
      primary.pool,
      ORG_ID,
      async () => "recovered-on-primary",
      {
        consistency: "eventual",
        operation: "test.fallback",
        replicaPool: replica.pool,
      },
    );

    assert.equal(outcome.result, "recovered-on-primary");
    assert.equal(outcome.target, "primary");
    assert.equal(outcome.fellBackToPrimary, true);
    assert.equal(outcome.fallbackReason, "ECONNREFUSED");
    assert.equal(primary.sqlLogs.length, 1);

    // When allowPrimaryFallback is false, transient errors are surfaced explicitly
    await assert.rejects(
      () =>
        withRoutedTenantRead(
          primary.pool,
          ORG_ID,
          async () => "should-not-run",
          {
            consistency: "eventual",
            allowPrimaryFallback: false,
            replicaPool: replica.pool,
          },
        ),
      /ECONNREFUSED/,
    );
    assert.equal(primary.sqlLogs.length, 1);
  });

  it("9. non-retryable query/RLS/read-only errors do not trigger fallback to primary", async () => {
    const primary = createFakePool("primary");
    const rlsError = Object.assign(
      new Error("permission denied for table graph_nodes"),
      { code: "42501" },
    );
    const readOnlyTxError = Object.assign(
      new Error("cannot execute INSERT in a read-only transaction"),
      { code: "25006" },
    );

    assert.equal(isTransientReplicaError(rlsError), false);
    assert.equal(isTransientReplicaError(readOnlyTxError), false);

    const replica = createFakePool("replica", {
      onQuery: async () => {
        throw rlsError;
      },
    });

    await assert.rejects(
      () =>
        withRoutedTenantRead(
          primary.pool,
          ORG_ID,
          async (client) => client.query("SELECT * FROM graph_nodes"),
          {
            consistency: "eventual",
            operation: "test.non_transient",
            replicaPool: replica.pool,
          },
        ),
      /permission denied/,
    );

    assert.equal(primary.sqlLogs.length, 0);
  });

  it("10. routing remains correct under concurrent mixed primary and eventual requests", async () => {
    const primary = createFakePool("primary");
    const replica = createFakePool("replica");

    const tasks = Array.from({ length: 20 }, (_, index) => {
      const consistency = index % 2 === 0 ? "eventual" : "primary";
      return withRoutedTenantRead(
        primary.pool,
        ORG_ID,
        async () => ({ index, consistency }),
        {
          consistency,
          operation: "test.concurrent",
          replicaPool: replica.pool,
        },
      );
    });

    const results = await Promise.all(tasks);
    for (const item of results) {
      if (item.result.consistency === "eventual") {
        assert.equal(item.target, "replica");
      } else {
        assert.equal(item.target, "primary");
      }
      assert.equal(item.fellBackToPrimary, false);
    }

    assert.equal(primary.sqlLogs.length, 10);
    assert.equal(replica.sqlLogs.length, 10);
  });

  it("11. replica-originated 40001 recovery conflict falls back at most once to a fresh primary transaction with tenant context", async () => {
    const primaryParamsLog: Array<unknown[] | undefined> = [];
    const primary = createFakePool("primary", {
      onQuery: async (_sql, params) => {
        primaryParamsLog.push(params);
        return { rows: [] };
      },
    });
    const recoveryConflictError = Object.assign(
      new Error("canceling statement due to conflict with recovery"),
      { code: "40001" },
    );
    const replicaClients: pg.PoolClient[] = [];
    const replica = createFakePool("replica", {
      onConnect: async (log) => {
        const client = {
          query: vi.fn(async (sql: string) => {
            log.push(sql);
            if (sql.includes("FROM graph_nodes")) {
              throw recoveryConflictError;
            }
            return { rows: [] };
          }),
          release: vi.fn(),
        } as unknown as pg.PoolClient;
        replicaClients.push(client);
        return client;
      },
    });

    assert.equal(isTransientReplicaError(recoveryConflictError), true);

    const seenClients: pg.PoolClient[] = [];
    const outcome = await withRoutedTenantRead(
      primary.pool,
      ORG_ID,
      async (client) => {
        seenClients.push(client);
        await client.query("SELECT * FROM graph_nodes");
        return "recovered-from-40001";
      },
      {
        consistency: "eventual",
        operation: "test.recovery_conflict",
        replicaPool: replica.pool,
      },
    );

    assert.equal(outcome.result, "recovered-from-40001");
    assert.equal(outcome.target, "primary");
    assert.equal(outcome.fellBackToPrimary, true);
    assert.equal(outcome.fallbackReason, "40001");

    // Replica transaction was rolled back and never reused on primary
    assert.equal(replica.sqlLogs.length, 1);
    assert.deepEqual(replica.sqlLogs[0], [
      "BEGIN READ ONLY",
      "SELECT set_config($1, $2, true)",
      "SELECT * FROM graph_nodes",
      "ROLLBACK",
    ]);
    assert.equal(seenClients.length, 2);
    assert.notEqual(seenClients[0], seenClients[1]);
    assert.equal(seenClients[0], replicaClients[0]);

    // Primary attempt used a fresh BEGIN transaction with tenant context
    assert.equal(primary.sqlLogs.length, 1);
    assert.deepEqual(primary.sqlLogs[0], [
      "BEGIN",
      "SELECT set_config($1, $2, true)",
      "SELECT * FROM graph_nodes",
      "COMMIT",
    ]);
    assert.deepEqual(primaryParamsLog[1], [TENANT_SESSION_VARIABLE, ORG_ID]);

    // Bounded to at most one primary fallback: if primary also throws 40001, no retry occurs
    const failingPrimary = createFakePool("failing-primary", {
      onQuery: async (sql) => {
        if (sql.includes("FROM graph_nodes")) {
          throw Object.assign(new Error("could not serialize access"), {
            code: "40001",
          });
        }
        return { rows: [] };
      },
    });

    await assert.rejects(
      () =>
        withRoutedTenantRead(
          failingPrimary.pool,
          ORG_ID,
          async (client) => client.query("SELECT * FROM graph_nodes"),
          {
            consistency: "eventual",
            operation: "test.bounded_single_fallback",
            replicaPool: replica.pool,
          },
        ),
      /could not serialize access/,
    );
    assert.equal(replica.sqlLogs.length, 2);
    assert.equal(failingPrimary.sqlLogs.length, 1);
  });

  it("12. allowPrimaryFallback: false surfaces replica 40001 without primary fallback", async () => {
    const primary = createFakePool("primary");
    const replica = createFakePool("replica", {
      onQuery: async (sql) => {
        if (sql.includes("FROM graph_nodes")) {
          throw Object.assign(
            new Error("canceling statement due to conflict with recovery"),
            { code: "40001" },
          );
        }
        return { rows: [] };
      },
    });

    await assert.rejects(
      () =>
        withRoutedTenantRead(
          primary.pool,
          ORG_ID,
          async (client) => client.query("SELECT * FROM graph_nodes"),
          {
            consistency: "eventual",
            allowPrimaryFallback: false,
            operation: "test.40001_no_fallback",
            replicaPool: replica.pool,
          },
        ),
      /conflict with recovery/,
    );
    assert.equal(primary.sqlLogs.length, 0);
  });

  it("13. primary-originated 40001 fails immediately without retrying or touching replica", async () => {
    const primary = createFakePool("primary", {
      onQuery: async (sql) => {
        if (sql.includes("FROM graph_nodes")) {
          throw Object.assign(new Error("could not serialize access"), {
            code: "40001",
          });
        }
        return { rows: [] };
      },
    });
    const replica = createFakePool("replica");

    await assert.rejects(
      () =>
        withRoutedTenantRead(
          primary.pool,
          ORG_ID,
          async (client) => client.query("SELECT * FROM graph_nodes"),
          {
            consistency: "primary",
            operation: "test.primary_40001",
            replicaPool: replica.pool,
          },
        ),
      /could not serialize access/,
    );

    assert.equal(primary.sqlLogs.length, 1);
    assert.equal(replica.sqlLogs.length, 0);
  });

  it("14. caller cancellation (AbortSignal and SQLSTATE 57014) does not trigger primary fallback", async () => {
    const primary = createFakePool("primary");
    const replica = createFakePool("replica");

    // Pre-aborted signal rejects before touching either pool
    const preAborted = new AbortController();
    preAborted.abort(new Error("caller_aborted_early"));
    await assert.rejects(
      () =>
        withRoutedTenantRead(
          primary.pool,
          ORG_ID,
          async () => "unreachable",
          {
            consistency: "eventual",
            replicaPool: replica.pool,
            signal: preAborted.signal,
          },
        ),
      /caller_aborted_early/,
    );
    assert.equal(primary.sqlLogs.length, 0);
    assert.equal(replica.sqlLogs.length, 0);

    // Mid-flight AbortSignal abort during replica query prevents fallback even if 40001 is thrown
    const midFlight = new AbortController();
    const conflictReplica = createFakePool("replica", {
      onQuery: async (sql) => {
        if (sql.includes("FROM graph_nodes")) {
          midFlight.abort(new Error("caller_cancelled_mid_flight"));
          throw Object.assign(
            new Error("canceling statement due to conflict with recovery"),
            { code: "40001" },
          );
        }
        return { rows: [] };
      },
    });

    await assert.rejects(
      () =>
        withRoutedTenantRead(
          primary.pool,
          ORG_ID,
          async (client) => client.query("SELECT * FROM graph_nodes"),
          {
            consistency: "eventual",
            replicaPool: conflictReplica.pool,
            signal: midFlight.signal,
          },
        ),
      /conflict with recovery/,
    );
    assert.equal(primary.sqlLogs.length, 0);

    // PostgreSQL 57014 (query_canceled) is not classified as transient and never falls back
    const cancelError = Object.assign(
      new Error("canceling statement due to user request"),
      { code: "57014" },
    );
    assert.equal(isTransientReplicaError(cancelError), false);
    const canceledReplica = createFakePool("replica", {
      onQuery: async (sql) => {
        if (sql.includes("FROM graph_nodes")) {
          throw cancelError;
        }
        return { rows: [] };
      },
    });

    await assert.rejects(
      () =>
        withRoutedTenantRead(
          primary.pool,
          ORG_ID,
          async (client) => client.query("SELECT * FROM graph_nodes"),
          {
            consistency: "eventual",
            replicaPool: canceledReplica.pool,
          },
        ),
      /user request/,
    );
    assert.equal(primary.sqlLogs.length, 0);
  });

  it("15. broken replica client where ROLLBACK fails preserves original error, destroys client, and falls back once", async () => {
    const primary = createFakePool("primary");
    const releaseMock = vi.fn();
    const replica = createFakePool("replica", {
      onConnect: async (log) =>
        ({
          query: vi.fn(async (sql: string) => {
            log.push(sql);
            if (sql === "ROLLBACK") {
              throw new Error("Client has encountered a connection error");
            }
            if (sql.includes("FROM graph_nodes")) {
              throw Object.assign(
                new Error("canceling statement due to conflict with recovery"),
                { code: "40001" },
              );
            }
            return { rows: [] };
          }),
          release: releaseMock,
        }) as unknown as pg.PoolClient,
    });

    const outcome = await withRoutedTenantRead(
      primary.pool,
      ORG_ID,
      async (client) => {
        await client.query("SELECT * FROM graph_nodes");
        return "ok-after-broken-rollback";
      },
      {
        consistency: "eventual",
        replicaPool: replica.pool,
      },
    );

    assert.equal(outcome.result, "ok-after-broken-rollback");
    assert.equal(outcome.target, "primary");
    assert.equal(outcome.fellBackToPrimary, true);
    assert.equal(outcome.fallbackReason, "40001");
    assert.equal(releaseMock.mock.calls[0]?.[0], true);
    assert.equal(primary.sqlLogs.length, 1);
  });
});
