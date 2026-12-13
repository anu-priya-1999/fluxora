import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type pg from "pg";
import {
  createAnalysisRun,
  createPool,
  getMigratorDatabaseUrl,
  getRepositorySnapshotById,
  loadRootEnvFile,
  persistGraphBuild,
  replayOutboxEventsForOrganization,
  runMigrations,
  updateAnalysisRunStatus,
} from "../../packages/db/src/index.ts";
import { FilesystemObjectStorage } from "../../packages/infrastructure/src/object-storage/filesystem.ts";
import { snapshotObjectKey } from "../../packages/infrastructure/src/object-storage/paths.ts";
import {
  parseRepositoryAnalyzeJobPayload,
  REPOSITORY_ANALYZE_JOB_TYPE,
} from "../../packages/shared-types/src/jobs.ts";
import { JobWorker } from "../../apps/workers/src/worker.ts";
import { verifyPostRestoreConsistency, type ConsistencyReport } from "./consistency.ts";
import { createDrFixture } from "./fixture.ts";
import {
  backupSnapshotObjects,
  restoreSnapshotObjects,
  sha256Hex,
} from "./object-storage-dr.ts";
import {
  assertApprovedDrHost,
  buildPgDumpArgs,
  buildPgRestoreArgs,
  buildPgRestoreListArgs,
  createTemporaryPgPassFile,
  DEFAULT_DR_RESTORE_DB,
  DEFAULT_DR_SOURCE_DB,
  isApprovedDrDatabaseName,
  quotePgIdentifier,
  redactConnectionUrl,
  redactSensitiveText,
  type TemporaryPgPassFile,
  validateBackupAndRestoreTargets,
} from "./safety.ts";

const execFileAsync = promisify(execFile);

export interface DrDrillCliOptions {
  readonly execute: boolean;
  readonly dryRun: boolean;
  readonly keepArtifacts: boolean;
  readonly reportPath?: string;
}

export function parseDrCliArgs(argv: readonly string[]): DrDrillCliOptions {
  const execute = argv.includes("--execute");
  const dryRun = argv.includes("--dry-run") || !execute;
  const keepArtifacts = argv.includes("--keep-artifacts");
  const reportArg = argv.find((arg) => arg.startsWith("--report-path="));
  const reportPath = reportArg ? reportArg.slice("--report-path=".length).trim() : undefined;

  return {
    execute,
    dryRun,
    keepArtifacts,
    ...(reportPath ? { reportPath } : {}),
  };
}

async function checkCliTool(command: string): Promise<string> {
  const { stdout } = await execFileAsync(command, ["--version"]);
  return stdout.trim();
}

function deriveIsolatedDbUrl(adminUrl: string, dbName: string): string {
  const validatedAdmin = assertApprovedDrHost(
    adminUrl,
    "DR admin/migrator database URL",
  );
  if (!isApprovedDrDatabaseName(dbName)) {
    throw new Error(`Refusing to derive non-DR database name "${dbName}"`);
  }
  const parsed = new URL(validatedAdmin.toString());
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
}

export function buildPgCliEnv(
  baseEnv: NodeJS.ProcessEnv,
  pgPassFilePath: string | undefined,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (key.toUpperCase() === "PGPASSWORD") {
      continue;
    }
    if (value !== undefined) {
      env[key] = value;
    }
  }
  if (pgPassFilePath !== undefined) {
    env.PGPASSFILE = pgPassFilePath;
  }
  return env;
}

export interface ExecPgCliOptions {
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly execFileFn?: (
    file: string,
    args: string[],
    opts: { env: NodeJS.ProcessEnv },
  ) => Promise<{ stdout: string; stderr: string }>;
}

export async function execPgCli(
  command: string,
  args: readonly string[],
  pgPassFilePath: string | undefined,
  sensitiveUrls: readonly (string | URL)[],
  options?: ExecPgCliOptions,
): Promise<{ stdout: string; stderr: string }> {
  const env = buildPgCliEnv(options?.baseEnv ?? process.env, pgPassFilePath);
  const execFn =
    options?.execFileFn ??
    ((file: string, execArgs: string[], opts: { env: NodeJS.ProcessEnv }) =>
      execFileAsync(file, execArgs, opts));

  try {
    return await execFn(command, [...args], { env });
  } catch (error) {
    const err = error as Error & { stderr?: string; stdout?: string };
    const message = redactSensitiveText(err.message ?? String(error), sensitiveUrls);
    const stderr =
      typeof err.stderr === "string"
        ? redactSensitiveText(err.stderr, sensitiveUrls)
        : "";
    const detail = stderr.trim().length > 0 ? `${message}\n${stderr.trim()}` : message;
    throw new Error(`${command} failed: ${detail}`);
  }
}

async function recreateIsolatedDatabase(
  adminPool: pg.Pool,
  dbName: string,
): Promise<void> {
  if (!isApprovedDrDatabaseName(dbName)) {
    throw new Error(`DR safety violation: refusing to recreate "${dbName}"`);
  }
  const quotedDb = quotePgIdentifier(dbName);

  await adminPool.query(
    `SELECT pg_terminate_backend(pid)
     FROM pg_stat_activity
     WHERE datname = $1
       AND pid <> pg_backend_pid()`,
    [dbName],
  );
  await adminPool.query(`DROP DATABASE IF EXISTS ${quotedDb}`);
  await adminPool.query(`CREATE DATABASE ${quotedDb}`);
}

async function dropIsolatedDatabase(
  adminPool: pg.Pool,
  dbName: string,
): Promise<void> {
  if (!isApprovedDrDatabaseName(dbName)) {
    throw new Error(`DR safety violation: refusing to drop "${dbName}"`);
  }
  const quotedDb = quotePgIdentifier(dbName);

  await adminPool.query(
    `SELECT pg_terminate_backend(pid)
     FROM pg_stat_activity
     WHERE datname = $1
       AND pid <> pg_backend_pid()`,
    [dbName],
  );
  await adminPool.query(`DROP DATABASE IF EXISTS ${quotedDb}`);
}

export interface DrDatabaseCleanupFailure {
  readonly dbName: string;
  readonly error: string;
}

export async function cleanupProvisionedDrDatabases(
  createdDatabases: ReadonlySet<string>,
  dropFn: (dbName: string) => Promise<void>,
  sensitiveUrls: readonly (string | URL)[] = [],
): Promise<readonly DrDatabaseCleanupFailure[]> {
  const failures: DrDatabaseCleanupFailure[] = [];
  for (const dbName of createdDatabases) {
    try {
      await dropFn(dbName);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push({
        dbName,
        error: redactSensitiveText(message, sensitiveUrls),
      });
    }
  }
  return failures;
}

async function grantFixtureReadAccessForRlsCheck(pool: pg.Pool): Promise<void> {
  await pool.query(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_app') THEN
        GRANT USAGE ON SCHEMA public TO fluxora_app;
        GRANT SELECT ON TABLE
          public.organizations,
          public.users,
          public.repositories,
          public.repository_snapshots,
          public.events,
          public.jobs,
          public.analysis_runs
        TO fluxora_app;
      END IF;

      IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_worker') THEN
        GRANT USAGE ON SCHEMA public TO fluxora_worker;
        GRANT SELECT ON TABLE
          public.organizations,
          public.users,
          public.repositories,
          public.repository_snapshots,
          public.events,
          public.analysis_runs
        TO fluxora_worker;
      END IF;
    END
    $$;
  `);
}

export interface DrDrillCleanupSummary {
  readonly pgPassFileDeleted: boolean;
  readonly pgPassFileCleanupError?: string;
  readonly failedDatabaseDrops: readonly DrDatabaseCleanupFailure[];
  readonly tempRootDeleted: boolean;
  readonly tempRootCleanupError?: string;
}

export interface DrDrillReport {
  readonly status: "passed" | "dry_run";
  readonly executedAt: string;
  readonly environment: {
    readonly pgDumpVersion: string;
    readonly pgRestoreVersion: string;
    readonly psqlVersion: string;
    readonly sourceDatabase: string;
    readonly restoreDatabase: string;
  };
  readonly backup?: {
    readonly archiveFormat: "custom";
    readonly archiveSizeBytes: number;
    readonly archiveSha256: string;
    readonly archiveTocEntries: number;
    readonly objectCount: number;
    readonly backupTimestampIso: string;
    readonly latestSourceTxIso: string;
  };
  readonly replay?: {
    readonly firstPassOrgACounts: Record<string, number>;
    readonly firstPassOrgBCounts: Record<string, number>;
    readonly secondPassOrgACounts: Record<string, number>;
    readonly secondPassOrgBCounts: Record<string, number>;
    readonly processedJobsCount: number;
  };
  readonly consistency?: ConsistencyReport;
  readonly measurements?: {
    readonly measuredLocalRtoMs: number;
    readonly measuredBackupDurationMs: number;
    readonly measuredRestoreOnlyMs: number;
    readonly fixtureToBackupCompletionMs: number;
    readonly localRpoMeasured: false;
    readonly provisionalLocalRtoTargetMs: number;
    readonly provisionalLocalRpoTargetDesc: string;
    readonly productionGuaranteesConfigured: false;
  };
  readonly cleanup?: DrDrillCleanupSummary;
}

export function resolveDrDrillOutcome(
  report: DrDrillReport | undefined,
  drillError: unknown,
  cleanup: DrDrillCleanupSummary,
): DrDrillReport {
  const cleanupFailureMessages: string[] = [];
  if (cleanup.pgPassFileCleanupError !== undefined) {
    cleanupFailureMessages.push(
      `Temporary PGPASSFILE removal failed: ${cleanup.pgPassFileCleanupError}`,
    );
  }
  if (cleanup.failedDatabaseDrops.length > 0) {
    const dbList = cleanup.failedDatabaseDrops
      .map((failure) => `${failure.dbName} (${failure.error})`)
      .join(", ");
    cleanupFailureMessages.push(`Failed to drop approved DR database(s): ${dbList}`);
  }
  if (cleanup.tempRootCleanupError !== undefined) {
    cleanupFailureMessages.push(
      `Temporary drill directory removal failed: ${cleanup.tempRootCleanupError}`,
    );
  }

  if (drillError !== undefined) {
    if (cleanupFailureMessages.length > 0) {
      const baseMessage =
        drillError instanceof Error ? drillError.message : String(drillError);
      const cleanupError = new Error(
        `DR cleanup failed: ${cleanupFailureMessages.join("; ")}`,
      );
      throw new AggregateError(
        [drillError, cleanupError],
        `${baseMessage}; additionally, ${cleanupError.message}`,
      );
    }
    throw drillError;
  }

  if (cleanupFailureMessages.length > 0) {
    throw new Error(
      `DR drill completed but cleanup failed: ${cleanupFailureMessages.join("; ")}`,
    );
  }

  if (report === undefined) {
    throw new Error("DR drill finished without a report or error.");
  }

  return {
    ...report,
    cleanup,
  };
}

export async function runDrDrill(options: DrDrillCliOptions): Promise<DrDrillReport> {
  loadRootEnvFile();

  const pgDumpVersion = await checkCliTool("pg_dump");
  const pgRestoreVersion = await checkCliTool("pg_restore");
  const psqlVersion = await checkCliTool("psql");

  const adminMigratorUrl = getMigratorDatabaseUrl({
    allowDatabaseUrlFallback: false,
  });
  assertApprovedDrHost(adminMigratorUrl, "DR admin/migrator database URL");

  const sourceDbUrl =
    process.env.FLUXORA_DR_SOURCE_DATABASE_URL?.trim() ||
    deriveIsolatedDbUrl(adminMigratorUrl, DEFAULT_DR_SOURCE_DB);
  const restoreDbUrl =
    process.env.FLUXORA_DR_RESTORE_DATABASE_URL?.trim() ||
    deriveIsolatedDbUrl(adminMigratorUrl, DEFAULT_DR_RESTORE_DB);

  const targets = validateBackupAndRestoreTargets(
    sourceDbUrl,
    restoreDbUrl,
    process.env.DATABASE_URL,
    adminMigratorUrl,
  );

  console.log("=== Fluxora Disaster Recovery Drill ===");
  console.log(`Mode: ${options.execute ? "EXECUTE" : "DRY-RUN"}`);
  console.log(`pg_dump: ${pgDumpVersion}`);
  console.log(`pg_restore: ${pgRestoreVersion}`);
  console.log(`psql: ${psqlVersion}`);
  console.log(`Source DR DB: ${redactConnectionUrl(targets.sourceUrl)}`);
  console.log(`Restore DR DB: ${redactConnectionUrl(targets.restoreUrl)}`);

  if (!options.execute) {
    console.log("Dry-run prerequisites validated. Re-run with --execute and FLUXORA_DR_OPT_IN=true to run.");
    return {
      status: "dry_run",
      executedAt: new Date().toISOString(),
      environment: {
        pgDumpVersion,
        pgRestoreVersion,
        psqlVersion,
        sourceDatabase: targets.sourceDbName,
        restoreDatabase: targets.restoreDbName,
      },
    };
  }

  if (
    process.env.FLUXORA_DR_OPT_IN !== "true" &&
    !process.argv.includes("--confirm-isolated-dr")
  ) {
    throw new Error(
      "DR drill execution requires explicit opt-in: set FLUXORA_DR_OPT_IN=true (or pass --confirm-isolated-dr).",
    );
  }

  const adminUrlObj = new URL(adminMigratorUrl);
  adminUrlObj.pathname = "/postgres";
  const adminPool = createPool(adminUrlObj.toString());

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fluxora-dr-drill-"));
  const sourceStorageDir = path.join(tempRoot, "source-storage");
  const backupDir = path.join(tempRoot, "backup");
  const restoreStorageDir = path.join(tempRoot, "restore-storage");
  const dumpFilePath = path.join(backupDir, "fluxora_dr_backup.dump");

  const sourceStorage = new FilesystemObjectStorage({ rootDirectory: sourceStorageDir });
  const targetStorage = new FilesystemObjectStorage({ rootDirectory: restoreStorageDir });

  let sourcePool: pg.Pool | undefined;
  let restorePool: pg.Pool | undefined;
  let pgPassFile: TemporaryPgPassFile | undefined;
  const createdDatabases = new Set<string>();
  const sensitiveUrls = [adminMigratorUrl, targets.sourceUrl, targets.restoreUrl];

  let report: DrDrillReport | undefined;
  let drillError: unknown;
  let pgPassFileDeleted = false;
  let pgPassFileCleanupError: string | undefined;
  let failedDatabaseDrops: readonly DrDatabaseCleanupFailure[] = [];
  let tempRootDeleted = false;
  let tempRootCleanupError: string | undefined;

  try {
    pgPassFile = await createTemporaryPgPassFile([
      targets.sourceUrl,
      targets.restoreUrl,
    ]);

    // 1. Provision fresh isolated source DR database & migrate
    await recreateIsolatedDatabase(adminPool, targets.sourceDbName);
    createdDatabases.add(targets.sourceDbName);
    sourcePool = createPool(targets.sourceUrl.toString());
    const migrationRes = await runMigrations(sourcePool);
    const totalMigrations = migrationRes.applied.length + migrationRes.skipped;
    await grantFixtureReadAccessForRlsCheck(sourcePool);

    // 2. Create deterministic fixture & object storage blobs
    const fixture = await createDrFixture(sourcePool, sourceStorage);

    const latestTxRes = await sourcePool.query<{ latest_tx: Date }>(`
      SELECT GREATEST(
        (SELECT max(created_at) FROM organizations),
        (SELECT max(created_at) FROM repositories),
        (SELECT max(created_at) FROM repository_snapshots),
        (SELECT max(created_at) FROM events),
        (SELECT max(created_at) FROM jobs),
        (SELECT max(created_at) FROM analysis_runs)
      ) AS latest_tx
    `);
    const latestSourceTx = latestTxRes.rows[0]?.latest_tx ?? new Date();

    // 3. Generate PostgreSQL custom-format backup & object storage backup
    const backupStartMs = performance.now();
    await fs.mkdir(backupDir, { recursive: true });
    await execPgCli(
      "pg_dump",
      buildPgDumpArgs(targets.sourceUrl.toString(), dumpFilePath),
      pgPassFile.filePath,
      sensitiveUrls,
    );
    const dumpBytes = await fs.readFile(dumpFilePath);
    const archiveSha256 = sha256Hex(dumpBytes);

    // 4. Validate backup archive with pg_restore --list
    const listRes = await execPgCli(
      "pg_restore",
      buildPgRestoreListArgs(dumpFilePath),
      undefined,
      sensitiveUrls,
    );
    const tocLines = listRes.stdout
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0 && !line.trim().startsWith(";"));
    if (tocLines.length === 0) {
      throw new Error("Backup validation failed: pg_restore --list returned empty TOC");
    }

    const objectManifest = await backupSnapshotObjects(
      sourceStorage,
      backupDir,
      fixture.snapshotObjects,
    );
    const backupTimestamp = new Date();
    const measuredBackupDurationMs = Math.round(performance.now() - backupStartMs);

    // 5. Create independent fresh restore database & start RTO timer
    const rtoStartMs = performance.now();
    await recreateIsolatedDatabase(adminPool, targets.restoreDbName);
    createdDatabases.add(targets.restoreDbName);

    // 6. Restore PostgreSQL backup
    const pgRestoreStartMs = performance.now();
    await execPgCli(
      "pg_restore",
      buildPgRestoreArgs(targets.restoreUrl.toString(), dumpFilePath),
      pgPassFile.filePath,
      sensitiveUrls,
    );
    const measuredRestoreOnlyMs = Math.round(performance.now() - pgRestoreStartMs);

    restorePool = createPool(targets.restoreUrl.toString());

    // 7-8. Restore object storage & verify SHA-256 checksums
    await restoreSnapshotObjects(backupDir, targetStorage, objectManifest);

    // 9. Controlled outbox replay (Pass 1)
    const replayOrgA1 = await replayOutboxEventsForOrganization(
      restorePool,
      fixture.orgAId,
    );
    const replayOrgB1 = await replayOutboxEventsForOrganization(
      restorePool,
      fixture.orgBId,
    );

    if (replayOrgA1.counts.enqueued !== 1) {
      throw new Error(
        `Expected 1 enqueued job for Org A on pass 1, got ${replayOrgA1.counts.enqueued}`,
      );
    }
    if (replayOrgB1.counts.enqueued !== 0 || replayOrgB1.counts.manualReviewRequired !== 1) {
      throw new Error(
        `Expected 0 enqueued and 1 manual_review_required for Org B, got ${JSON.stringify(replayOrgB1.counts)}`,
      );
    }

    // 10-11. Start test worker with deterministic handler & process recovered job
    const worker = new JobWorker({
      workerId: "dr-drill-worker-1",
      databaseUrl: targets.restoreUrl.toString(),
      useThreadedLeaseRenewal: false,
      jobStore: {
        claimNextJob: (workerId, leaseSeconds) =>
          import("../../packages/db/src/index.ts").then((m) =>
            m.claimNextJob(workerId, leaseSeconds, restorePool),
          ),
        completeJob: (jobId, workerId) =>
          import("../../packages/db/src/index.ts").then((m) =>
            m.completeJob(jobId, workerId, restorePool),
          ),
        failJob: (jobId, workerId, msg) =>
          import("../../packages/db/src/index.ts").then((m) =>
            m.failJob(jobId, workerId, msg, restorePool),
          ),
        retryFailedJob: (jobId, workerId, delay, msg) =>
          import("../../packages/db/src/index.ts").then((m) =>
            m.retryFailedJob(jobId, workerId, delay, msg, restorePool),
          ),
      },
      handlers: {
        [REPOSITORY_ANALYZE_JOB_TYPE]: async (job) => {
          const parsed = parseRepositoryAnalyzeJobPayload(job.payload);
          if (parsed === null) {
            throw new Error("Invalid repository.analyze payload in DR worker");
          }
          const snap = await getRepositorySnapshotById(
            restorePool!,
            job.organizationId,
            parsed.snapshotId,
          );
          if (snap === null) {
            throw new Error(`Snapshot ${parsed.snapshotId} not found in restored DB`);
          }
          const key = snapshotObjectKey(
            job.organizationId,
            parsed.repositoryId,
            parsed.snapshotId,
            "snapshot.tar.gz",
          );
          const bytes = await targetStorage.get(key);
          if (sha256Hex(bytes) !== snap.sha256) {
            throw new Error(`Snapshot ${snap.id} SHA-256 mismatch during worker execution`);
          }
          const run = await createAnalysisRun(restorePool!, {
            organizationId: job.organizationId,
            snapshotId: snap.id,
            status: "running",
            parserVersions: { drWorker: "1.0.0" },
          });
          const recoveredNodeId = randomUUID();
          await persistGraphBuild(restorePool!, {
            organizationId: job.organizationId,
            analysisRunId: run.id,
            nodes: [
              {
                id: recoveredNodeId,
                organizationId: job.organizationId,
                analysisRunId: run.id,
                canonicalId: "module:src/index.ts",
                nodeType: "module",
                name: "src/index.ts",
                path: "src/index.ts",
                confidence: 1,
              },
            ],
            edges: [],
            evidence: [
              {
                organizationId: job.organizationId,
                analysisRunId: run.id,
                subjectType: "graph_node",
                subjectId: recoveredNodeId,
                filePath: "src/index.ts",
                lineStart: 1,
                lineEnd: 1,
                relationshipDescription: "Recovered snapshot module in DR drill",
                confidence: 1,
              },
            ],
            emitEvent: false,
          });
          await updateAnalysisRunStatus(restorePool!, {
            organizationId: job.organizationId,
            analysisRunId: run.id,
            status: "completed",
            completedAt: new Date(),
          });
        },
      },
    });

    let processedJobsCount = 0;
    while (await worker.runOnce()) {
      processedJobsCount += 1;
    }
    if (processedJobsCount !== 1) {
      throw new Error(`Expected 1 recovered job to be processed, got ${processedJobsCount}`);
    }

    // 12. Repeated replay must be idempotent (0 new jobs)
    const replayOrgA2 = await replayOutboxEventsForOrganization(
      restorePool,
      fixture.orgAId,
    );
    const replayOrgB2 = await replayOutboxEventsForOrganization(
      restorePool,
      fixture.orgBId,
    );
    if (replayOrgA2.counts.enqueued !== 0 || replayOrgB2.counts.enqueued !== 0) {
      throw new Error("Repeated outbox replay created unexpected new jobs");
    }

    // 13. Full post-restore consistency & RLS verification
    const consistency = await verifyPostRestoreConsistency(
      restorePool,
      targetStorage,
      fixture,
      totalMigrations,
    );
    const measuredLocalRtoMs = Math.round(performance.now() - rtoStartMs);
    // Elapsed wall-clock time between latest fixture created_at and backup completion on an idle DB.
    // This does NOT measure RPO or data loss (no concurrent writes or pre-backup sentinel transaction).
    const fixtureToBackupCompletionMs = Math.max(
      0,
      backupTimestamp.getTime() - latestSourceTx.getTime(),
    );

    report = {
      status: "passed",
      executedAt: new Date().toISOString(),
      environment: {
        pgDumpVersion,
        pgRestoreVersion,
        psqlVersion,
        sourceDatabase: targets.sourceDbName,
        restoreDatabase: targets.restoreDbName,
      },
      backup: {
        archiveFormat: "custom",
        archiveSizeBytes: dumpBytes.byteLength,
        archiveSha256,
        archiveTocEntries: tocLines.length,
        objectCount: objectManifest.entries.length,
        backupTimestampIso: backupTimestamp.toISOString(),
        latestSourceTxIso: latestSourceTx.toISOString(),
      },
      replay: {
        firstPassOrgACounts: replayOrgA1.counts,
        firstPassOrgBCounts: replayOrgB1.counts,
        secondPassOrgACounts: replayOrgA2.counts,
        secondPassOrgBCounts: replayOrgB2.counts,
        processedJobsCount,
      },
      consistency,
      measurements: {
        measuredLocalRtoMs,
        measuredBackupDurationMs,
        measuredRestoreOnlyMs,
        fixtureToBackupCompletionMs,
        localRpoMeasured: false,
        provisionalLocalRtoTargetMs: 60_000,
        provisionalLocalRpoTargetDesc:
          "Not measured in local drill (static idle fixture; no sentinel or concurrent-write RPO test); <= 24h daily or <= 5m PITR provisional prod target (unconfigured)",
        productionGuaranteesConfigured: false,
      },
    };
  } catch (error) {
    drillError = error;
  } finally {
    if (pgPassFile !== undefined) {
      try {
        await pgPassFile.cleanup();
        pgPassFileDeleted = true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        pgPassFileCleanupError = redactSensitiveText(message, sensitiveUrls);
        console.error(
          `[dr-drill] CRITICAL: failed to delete temporary PGPASSFILE: ${pgPassFileCleanupError}`,
        );
      }
    }

    await sourceStorage.close().catch(() => {});
    await targetStorage.close().catch(() => {});
    await sourcePool?.end().catch(() => {});
    await restorePool?.end().catch(() => {});

    if (!options.keepArtifacts) {
      failedDatabaseDrops = await cleanupProvisionedDrDatabases(
        createdDatabases,
        (dbName) => dropIsolatedDatabase(adminPool, dbName),
        sensitiveUrls,
      );
      for (const failure of failedDatabaseDrops) {
        console.error(
          `[dr-drill] WARNING: failed to drop approved DR database "${failure.dbName}": ${failure.error}`,
        );
      }

      try {
        await fs.rm(tempRoot, { recursive: true, force: true });
        tempRootDeleted = true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        tempRootCleanupError = redactSensitiveText(message, sensitiveUrls);
        console.error(
          `[dr-drill] WARNING: failed to remove temporary drill directory "${tempRoot}": ${tempRootCleanupError}`,
        );
      }
    }

    await adminPool.end().catch(() => {});
  }

  const cleanupSummary: DrDrillCleanupSummary = {
    pgPassFileDeleted,
    ...(pgPassFileCleanupError !== undefined ? { pgPassFileCleanupError } : {}),
    failedDatabaseDrops,
    tempRootDeleted,
    ...(tempRootCleanupError !== undefined ? { tempRootCleanupError } : {}),
  };

  if (report !== undefined && (options.reportPath !== undefined || options.keepArtifacts)) {
    const reportWithCleanup: DrDrillReport = {
      ...report,
      cleanup: cleanupSummary,
    };
    const outputReportPath =
      options.reportPath ?? path.join(tempRoot, "dr-drill-report.json");
    await fs.mkdir(path.dirname(outputReportPath), { recursive: true });
    await fs.writeFile(
      outputReportPath,
      JSON.stringify(reportWithCleanup, null, 2),
      "utf8",
    );
  }

  const finalReport = resolveDrDrillOutcome(report, drillError, cleanupSummary);
  console.log(
    `DR drill PASSED in ${finalReport.measurements!.measuredLocalRtoMs} ms.`,
  );
  return finalReport;
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] === currentFile) {
  const options = parseDrCliArgs(process.argv.slice(2));
  runDrDrill(options)
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((error: unknown) => {
      console.error("[dr-drill] failed:", error);
      process.exitCode = 1;
    });
}
