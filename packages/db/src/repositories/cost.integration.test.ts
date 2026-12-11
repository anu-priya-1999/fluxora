import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, it } from "vitest";
import type pg from "pg";

import { loadRootEnvFile } from "../cli/env.ts";
import { runMigrations } from "../migrate/runner.ts";
import { DATABASE_ROLE_ENV } from "../tenant.ts";
import {
  ensureRlsTestRole,
  setupIsolatedTestDatabase,
  type IsolatedTestDatabaseResult,
} from "../testing/test-database.ts";
import { saveAIAnalysis } from "./ai-analysis.ts";
import { getOrganizationCostSummary } from "./cost.ts";
import { createAnalysisRun } from "./graph.ts";
import { createOrganization } from "./organization.ts";
import { createRepository } from "./repository.ts";
import { createRepositorySnapshot } from "./repository-snapshot.ts";

loadRootEnvFile();

const hasDatabase =
  (typeof process.env.MIGRATOR_DATABASE_URL === "string" &&
    process.env.MIGRATOR_DATABASE_URL.length > 0) ||
  (typeof process.env.DATABASE_URL === "string" &&
    process.env.DATABASE_URL.length > 0);

describe.skipIf(!hasDatabase)(
  "Step 76: Organization Cost Summary PostgreSQL RLS integration",
  () => {
    let dbSetup: IsolatedTestDatabaseResult;
    let rlsPool: pg.Pool;
    let originalRole: string | undefined;
    let orgAId: string;
    let orgBId: string;

    beforeAll(async () => {
      originalRole = process.env[DATABASE_ROLE_ENV];
      dbSetup = await setupIsolatedTestDatabase({
        dbName: `fluxora_test_cost_${Date.now()}`,
        cleanMigrations: false,
      });

      await runMigrations(dbSetup.migratorPool);
      await ensureRlsTestRole(dbSetup.migratorPool, {
        tables: [
          "organizations",
          "repositories",
          "repository_snapshots",
          "analysis_runs",
          "ai_analyses",
        ],
      });
      await dbSetup.migratorPool.query(
        `GRANT EXECUTE ON FUNCTION public.fluxora_snapshot_in_current_tenant(uuid) TO fluxora_rls_test;
         GRANT EXECUTE ON FUNCTION public.fluxora_analysis_run_in_current_tenant(uuid) TO fluxora_rls_test;`,
      );

      rlsPool = dbSetup.pool;
      process.env[DATABASE_ROLE_ENV] = "fluxora_rls_test";

      const orgA = await createOrganization(rlsPool, {
        name: `Cost Org A ${Date.now()}`,
      });
      const orgB = await createOrganization(rlsPool, {
        name: `Cost Org B ${Date.now()}`,
      });
      orgAId = orgA.id;
      orgBId = orgB.id;

      const repoA = await createRepository(rlsPool, {
        organizationId: orgAId,
        githubRepoId: "100001",
        name: "org-a/app",
        defaultBranch: "main",
      });
      const repoB = await createRepository(rlsPool, {
        organizationId: orgBId,
        githubRepoId: "100002",
        name: "org-b/app",
        defaultBranch: "main",
      });

      const snapA = await createRepositorySnapshot(rlsPool, {
        organizationId: orgAId,
        repositoryId: repoA.id,
        commitSha: "a".repeat(40),
        ref: "refs/heads/main",
        storageUri: "s3://bucket/org-a/snap",
        sha256: "1".repeat(64),
        fileCount: 10,
        sizeBytes: "2048",
      });
      const snapB = await createRepositorySnapshot(rlsPool, {
        organizationId: orgBId,
        repositoryId: repoB.id,
        commitSha: "b".repeat(40),
        ref: "refs/heads/main",
        storageUri: "s3://bucket/org-b/snap",
        sha256: "2".repeat(64),
        fileCount: 20,
        sizeBytes: "8192",
      });

      await createAnalysisRun(rlsPool, {
        organizationId: orgAId,
        snapshotId: snapA.id,
        status: "completed",
        startedAt: new Date(Date.now() - 10_000),
        completedAt: new Date(Date.now()),
      });
      await createAnalysisRun(rlsPool, {
        organizationId: orgBId,
        snapshotId: snapB.id,
        status: "completed",
        startedAt: new Date(Date.now() - 50_000),
        completedAt: new Date(Date.now()),
      });

      await saveAIAnalysis(rlsPool, {
        organizationId: orgAId,
        subjectType: "impact_analysis",
        subjectId: randomUUID(),
        status: "completed",
        modelUsed: "claude-sonnet-5-5",
        tokenCount: 1000,
        costUsd: 0.005,
        metadata: { inputTokens: 600, outputTokens: 400 },
      });
      await saveAIAnalysis(rlsPool, {
        organizationId: orgBId,
        subjectType: "chat_query",
        subjectId: randomUUID(),
        status: "completed",
        modelUsed: "claude-sonnet-5-5",
        tokenCount: 9000,
        costUsd: 0.09,
        metadata: { inputTokens: 5000, outputTokens: 4000 },
      });
    });

    afterAll(async () => {
      if (originalRole === undefined) {
        delete process.env[DATABASE_ROLE_ENV];
      } else {
        process.env[DATABASE_ROLE_ENV] = originalRole;
      }
      await dbSetup?.teardown();
    });

    it("enforces RLS isolation between Org A and Org B and filters by date range", async () => {
      const now = new Date();
      const from = new Date(now.getTime() - 3_600_000);
      const to = new Date(now.getTime() + 60_000);

      const summaryA = await getOrganizationCostSummary(rlsPool, {
        organizationId: orgAId,
        from,
        to,
        rates: { computeUsdPerSecond: 0.001, storageUsdPerGiBMonth: 0.025 },
      });

      assert.equal(summaryA.organization_id, orgAId);
      assert.equal(summaryA.llm.request_count, 1);
      assert.equal(summaryA.llm.total_tokens, 1000);
      assert.equal(summaryA.llm.total_cost_usd, 0.005);
      assert.equal(summaryA.compute.analysis_run_count, 1);
      assert.equal(summaryA.storage.total_snapshot_count, 1);
      assert.equal(summaryA.storage.total_stored_bytes, 2048);

      const summaryB = await getOrganizationCostSummary(rlsPool, {
        organizationId: orgBId,
        from,
        to,
        rates: { computeUsdPerSecond: 0.001, storageUsdPerGiBMonth: 0.025 },
      });

      assert.equal(summaryB.organization_id, orgBId);
      assert.equal(summaryB.llm.request_count, 1);
      assert.equal(summaryB.llm.total_tokens, 9000);
      assert.equal(summaryB.llm.total_cost_usd, 0.09);
      assert.equal(summaryB.storage.total_stored_bytes, 8192);

      // Historical empty range returns empty without leaking other periods
      const emptySummary = await getOrganizationCostSummary(rlsPool, {
        organizationId: orgAId,
        from: new Date("2025-01-01T00:00:00.000Z"),
        to: new Date("2025-01-02T00:00:00.000Z"),
      });
      assert.equal(emptySummary.llm.request_count, 0);
      assert.equal(emptySummary.llm.cost_status, "empty");
      assert.equal(emptySummary.compute.analysis_run_count, 0);
      assert.equal(emptySummary.storage.period_snapshot_count, 0);
    });
  },
);
