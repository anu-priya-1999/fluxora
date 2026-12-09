import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, it } from "vitest";
import type pg from "pg";

import { loadRootEnvFile } from "./cli/env.ts";
import { runMigrations } from "./migrate/runner.ts";
import {
  checkReadReplicaHealth,
  closePool,
  configureReadReplicaPool,
  createPool,
  ReplicaWriteForbiddenError,
} from "./pool.ts";
import {
  createAnalysisRun,
  getEvidenceById,
  getGraphNodeByCanonicalId,
  getGraphNodeById,
  persistGraphBuild,
  traverseGraph,
  updateAnalysisRunStatus,
} from "./repositories/graph.ts";
import { createOrganization } from "./repositories/organization.ts";
import { createRepository } from "./repositories/repository.ts";
import { createRepositorySnapshot } from "./repositories/repository-snapshot.ts";
import { withRoutedTenantRead } from "./routing.ts";
import {
  DATABASE_ROLE_ENV,
  READ_REPLICA_DATABASE_ROLE_ENV,
  setTenantOnClient,
  withTenantReadOnly,
} from "./tenant.ts";
import {
  ensureRlsTestRole,
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "./testing/test-database.ts";

loadRootEnvFile();

const PRIMARY_TEST_ROLE = "fluxora_rls_test";
const REPLICA_TEST_ROLE = "fluxora_read_replica";

const hasDatabase =
  (typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
    process.env.MIGRATOR_DATABASE_URL.length > 0) ||
  (typeof process.env.DATABASE_URL === "string" &&
    process.env.DATABASE_URL.length > 0);

describe.skipIf(!hasDatabase)(
  "Step 74: PostgreSQL Read-Replica Routing, Least-Privilege Role & FORCE RLS Integration",
  () => {
    let dbSetup: IsolatedTestDatabaseResult;
    let primaryPool: pg.Pool;
    let replicaPool: pg.Pool;
    let originalPrimaryRole: string | undefined;
    let originalReplicaRole: string | undefined;
    let originalReplicaUrl: string | undefined;

    let orgAId: string;
    let orgBId: string;
    let runAId: string;
    let nodeA1Id: string;
    let nodeA2Id: string;
    let evidenceAId: string;

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;

    beforeAll(async () => {
      originalPrimaryRole = process.env[DATABASE_ROLE_ENV];
      originalReplicaRole = process.env[READ_REPLICA_DATABASE_ROLE_ENV];
      originalReplicaUrl = process.env.READ_REPLICA_DATABASE_URL;

      dbSetup = await setupIsolatedTestDatabase({
        dbName: `fluxora_test_replica_${Date.now()}`,
        cleanMigrations: false,
      });

      // Pre-provision fluxora_read_replica with least-privilege attributes
      // before running migrations so Migration 0037 applies grants cleanly.
      await dbSetup.migratorPool.query(`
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

      await runMigrations(dbSetup.migratorPool);

      await ensureRlsTestRole(dbSetup.migratorPool, {
        tables: [
          "organizations",
          "repositories",
          "repository_snapshots",
          "analysis_runs",
          "graph_nodes",
          "graph_edges",
          "evidence",
          "events",
          "runtime_edge_enrichments",
        ],
        functions: [
          "fluxora_snapshot_in_current_tenant(uuid)",
          "fluxora_analysis_run_in_current_tenant(uuid)",
        ],
      });

      // Allow migrator test connection to SET LOCAL ROLE fluxora_read_replica
      await dbSetup.migratorPool.query(
        `GRANT fluxora_read_replica TO CURRENT_USER;`,
      );

      primaryPool = dbSetup.pool;
      replicaPool = configureReadReplicaPool(dbSetup.testUrl);
      process.env[DATABASE_ROLE_ENV] = PRIMARY_TEST_ROLE;
      process.env[READ_REPLICA_DATABASE_ROLE_ENV] = REPLICA_TEST_ROLE;

      const orgA = await createOrganization(primaryPool, {
        name: `Replica Org A ${suffix}`,
      });
      const orgB = await createOrganization(primaryPool, {
        name: `Replica Org B ${suffix}`,
      });
      orgAId = orgA.id;
      orgBId = orgB.id;

      const repoA = await createRepository(primaryPool, {
        organizationId: orgAId,
        githubRepoId: `${880001 + Math.floor(Math.random() * 10000)}`,
        name: `repo-a-${suffix}`,
        defaultBranch: "main",
      });

      const snapshotA = await createRepositorySnapshot(primaryPool, {
        organizationId: orgAId,
        repositoryId: repoA.id,
        commitSha: "a".repeat(40),
        ref: "refs/heads/main",
        storageUri: `s3://test/${orgAId}/${repoA.id}/aaa.tar.gz`,
        sha256: "a".repeat(64),
        fileCount: 2,
        sizeBytes: "1024",
      });

      const runA = await createAnalysisRun(primaryPool, {
        organizationId: orgAId,
        snapshotId: snapshotA.id,
      });
      runAId = runA.id;

      nodeA1Id = randomUUID();
      nodeA2Id = randomUUID();
      const edgeAId = randomUUID();

      const persisted = await persistGraphBuild(primaryPool, {
        organizationId: orgAId,
        analysisRunId: runAId,
        nodes: [
          {
            id: nodeA1Id,
            organizationId: orgAId,
            analysisRunId: runAId,
            canonicalId: "file:src/api.ts",
            nodeType: "file",
            name: "api.ts",
            path: "src/api.ts",
            confidence: 1,
          },
          {
            id: nodeA2Id,
            organizationId: orgAId,
            analysisRunId: runAId,
            canonicalId: "file:src/db.ts",
            nodeType: "file",
            name: "db.ts",
            path: "src/db.ts",
            confidence: 1,
          },
        ],
        edges: [
          {
            id: edgeAId,
            organizationId: orgAId,
            analysisRunId: runAId,
            sourceNodeId: nodeA1Id,
            targetNodeId: nodeA2Id,
            edgeType: "imports",
            confidence: 1,
          },
        ],
        evidence: [
          {
            organizationId: orgAId,
            analysisRunId: runAId,
            subjectType: "graph_node",
            subjectId: nodeA1Id,
            filePath: "src/api.ts",
            lineStart: 1,
            lineEnd: 10,
            relationshipDescription: "Module api.ts",
            confidence: 1,
          },
          {
            organizationId: orgAId,
            analysisRunId: runAId,
            subjectType: "graph_edge",
            subjectId: edgeAId,
            filePath: "src/api.ts",
            lineStart: 1,
            lineEnd: 1,
            relationshipDescription: "api.ts imports db.ts",
            confidence: 1,
          },
        ],
      });

      evidenceAId = persisted.evidence[0]!.id;

      await updateAnalysisRunStatus(primaryPool, orgAId, runAId, "completed");
    });

    afterAll(async () => {
      if (originalPrimaryRole === undefined) {
        delete process.env[DATABASE_ROLE_ENV];
      } else {
        process.env[DATABASE_ROLE_ENV] = originalPrimaryRole;
      }

      if (originalReplicaRole === undefined) {
        delete process.env[READ_REPLICA_DATABASE_ROLE_ENV];
      } else {
        process.env[READ_REPLICA_DATABASE_ROLE_ENV] = originalReplicaRole;
      }

      if (originalReplicaUrl === undefined) {
        delete process.env.READ_REPLICA_DATABASE_URL;
      } else {
        process.env.READ_REPLICA_DATABASE_URL = originalReplicaUrl;
      }

      if (dbSetup) {
        await dbSetup.teardown();
      }
    });

    it("1. replica-role SELECT succeeds inside BEGIN READ ONLY with tenant context", async () => {
      const traversal = await traverseGraph(
        primaryPool,
        {
          organizationId: orgAId,
          analysisRunId: runAId,
          startNodeId: nodeA1Id,
          maxDepth: 2,
          direction: "outgoing",
          includeEvidence: true,
        },
        {
          consistency: "eventual",
          replicaPool,
          replicaRole: REPLICA_TEST_ROLE,
        },
      );

      assert.equal(traversal.startNode?.id, nodeA1Id);
      assert.equal(traversal.nodes.length, 2);
      assert.equal(traversal.edges.length, 1);
      assert.equal(traversal.nodes[1]?.node.id, nodeA2Id);
      assert.ok((traversal.evidence?.length ?? 0) >= 2);

      const byId = await getGraphNodeById(primaryPool, orgAId, nodeA1Id, {
        consistency: "eventual",
        replicaPool,
        replicaRole: REPLICA_TEST_ROLE,
      });
      assert.equal(byId?.canonicalId, "file:src/api.ts");

      const byCanonical = await getGraphNodeByCanonicalId(
        primaryPool,
        orgAId,
        runAId,
        "file:src/db.ts",
        {
          consistency: "eventual",
          replicaPool,
          replicaRole: REPLICA_TEST_ROLE,
        },
      );
      assert.equal(byCanonical?.id, nodeA2Id);

      const ev = await getEvidenceById(primaryPool, orgAId, evidenceAId, {
        consistency: "eventual",
        replicaPool,
        replicaRole: REPLICA_TEST_ROLE,
      });
      assert.equal(ev?.filePath, "src/api.ts");
    });

    it("2. replica-role writes are denied both by BEGIN READ ONLY and by role privileges", async () => {
      // Denied by BEGIN READ ONLY (25006)
      await assert.rejects(
        () =>
          withTenantReadOnly(
            replicaPool,
            orgAId,
            async (client) => {
              await client.query(
                `INSERT INTO graph_nodes (id, analysis_run_id, canonical_id, node_type, name, confidence)
                 VALUES (gen_random_uuid(), $1::uuid, 'file:evil.ts', 'file', 'evil.ts', 1)`,
                [runAId],
              );
            },
            { role: REPLICA_TEST_ROLE },
          ),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          const code = (err as { code?: string }).code;
          assert.equal(code, "25006");
          return true;
        },
      );

      // Even in a regular read-write transaction, fluxora_read_replica has 42501 insufficient_privilege
      const client = await replicaPool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`SET LOCAL ROLE ${REPLICA_TEST_ROLE}`);
        await setTenantOnClient(client, orgAId);
        await assert.rejects(
          () =>
            client.query(
              `INSERT INTO graph_nodes (id, analysis_run_id, canonical_id, node_type, name, confidence)
               VALUES (gen_random_uuid(), $1::uuid, 'file:evil2.ts', 'file', 'evil2.ts', 1)`,
              [runAId],
            ),
          (err: unknown) => {
            const code = (err as { code?: string }).code;
            assert.equal(code, "42501");
            return true;
          },
        );
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    });

    it("3 & 4. FORCE RLS prevents cross-tenant graph reads on the replica", async () => {
      const crossTenantTraversal = await traverseGraph(
        primaryPool,
        {
          organizationId: orgBId,
          analysisRunId: runAId,
          startNodeId: nodeA1Id,
          maxDepth: 2,
          includeEvidence: true,
        },
        {
          consistency: "eventual",
          replicaPool,
          replicaRole: REPLICA_TEST_ROLE,
        },
      );

      assert.equal(crossTenantTraversal.startNode, null);
      assert.equal(crossTenantTraversal.nodes.length, 0);
      assert.equal(crossTenantTraversal.edges.length, 0);

      const crossTenantNode = await getGraphNodeById(
        primaryPool,
        orgBId,
        nodeA1Id,
        {
          consistency: "eventual",
          replicaPool,
          replicaRole: REPLICA_TEST_ROLE,
        },
      );
      assert.equal(crossTenantNode, null);

      const crossTenantEvidence = await getEvidenceById(
        primaryPool,
        orgBId,
        evidenceAId,
        {
          consistency: "eventual",
          replicaPool,
          replicaRole: REPLICA_TEST_ROLE,
        },
      );
      assert.equal(crossTenantEvidence, null);
    });

    it("5 & 6. strong-consistency reads use primary and graph persistence rejects replica pool", async () => {
      const outcome = await withRoutedTenantRead(
        primaryPool,
        orgAId,
        async (client) => {
          const res = await client.query<{ is_ro: string }>(
            "SELECT current_setting('transaction_read_only') AS is_ro",
          );
          return res.rows[0]?.is_ro;
        },
        {
          consistency: "primary",
          replicaPool,
          replicaRole: REPLICA_TEST_ROLE,
        },
      );

      assert.equal(outcome.target, "primary");
      assert.equal(outcome.result, "off");

      await assert.rejects(
        () =>
          persistGraphBuild(replicaPool, {
            organizationId: orgAId,
            analysisRunId: runAId,
            nodes: [],
            edges: [],
            evidence: [],
          }),
        ReplicaWriteForbiddenError,
      );
    });

    it("7 & 8. checkReadReplicaHealth and pool cleanup work cleanly", async () => {
      const health = await checkReadReplicaHealth();
      assert.equal(health.configured, true);
      assert.equal(health.available, true);
      assert.ok(health.latencyMs >= 0);

      // Verify separate ad-hoc pool closes cleanly without affecting shared setup
      const tempPool = createPool(dbSetup.testUrl);
      const ping = await tempPool.query("SELECT 1 AS ok");
      assert.equal(ping.rows[0]?.ok, 1);
      await tempPool.end();

      await closePool();
      delete process.env.READ_REPLICA_DATABASE_URL;
      const unconfiguredHealth = await checkReadReplicaHealth();
      assert.equal(unconfiguredHealth.configured, false);
      assert.equal(unconfiguredHealth.available, false);
    });
  },
);
