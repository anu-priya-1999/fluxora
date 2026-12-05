import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  closePool,
  createOrganization,
  createPool,
  enqueueJob,
  getPool,
} from "@fluxora/db";

import {
  prepareBenchDatabase,
  resolveBenchWorkerDatabaseUrl,
} from "./bench-db.ts";
import type { WorkerAnalyzePayload, WorkerJobReport } from "./worker-process.ts";

export const MAX_BENCHMARK_WORKERS = 8;

export interface ConcurrencyCliArgs {
  readonly workers?: number | undefined;
  readonly goldenOnly: boolean;
}

export function parseConcurrencyArgs(argv: readonly string[]): ConcurrencyCliArgs {
  let workers: number | undefined;
  let goldenOnly = false;

  for (const arg of argv) {
    if (arg.startsWith("--workers=")) {
      const raw = arg.slice("--workers=".length).trim();
      if (!/^\d+$/.test(raw)) {
        throw new Error(`Invalid --workers value "${raw}": expected an integer between 1 and ${MAX_BENCHMARK_WORKERS}.`);
      }
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_BENCHMARK_WORKERS) {
        throw new Error(
          `Invalid --workers value ${parsed}: must be between 1 and ${MAX_BENCHMARK_WORKERS}.`,
        );
      }
      workers = parsed;
    } else if (arg === "--golden-only") {
      goldenOnly = true;
    } else {
      throw new Error(`Unknown argument "${arg}"`);
    }
  }

  return { workers, goldenOnly };
}

export interface ConcurrencyJobSpec {
  readonly repoName: string;
  readonly repoPath?: string | undefined;
  readonly golden?: boolean | undefined;
}

export interface ScenarioConfig {
  readonly name: string;
  readonly workerCount: number;
  readonly jobs: readonly ConcurrencyJobSpec[];
  readonly minFreeMemMiB: number;
  readonly perWorkerRssBudgetMiB: number;
  readonly timeoutMs: number;
  readonly leaseSeconds: number;
}

interface DbJobMetricsRow {
  id: string;
  status: string;
  attempt_count: number;
  locked_by: string | null;
  created_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  failed_at: Date | null;
  last_error: string | null;
}

type ScenarioStatus =
  | "completed"
  | "failed"
  | "skipped due to insufficient memory"
  | "timed out";

function formatMiB(bytes: number): number {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

async function runScenario(
  scenario: ScenarioConfig,
  benchUrl: string,
  workerBenchUrl: string,
  organizationId: string,
  adminPool: ReturnType<typeof getPool>,
): Promise<{ result: Record<string, unknown>; ok: boolean }> {
  const freeMemMiB = formatMiB(os.freemem());
  const totalMemMiB = formatMiB(os.totalmem());

  if (freeMemMiB < scenario.minFreeMemMiB) {
    return {
      ok: true,
      result: {
        scenario: scenario.name,
        status: "skipped due to insufficient memory" satisfies ScenarioStatus,
        freeMemMiB,
        totalMemMiB,
        requiredFreeMemMiB: scenario.minFreeMemMiB,
      },
    };
  }

  const runTag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const enqueuedIds: string[] = [];

  for (let i = 0; i < scenario.jobs.length; i++) {
    const jobSpec = scenario.jobs[i]!;
    const payload: WorkerAnalyzePayload = {
      repoName: jobSpec.repoName,
      repoPath: jobSpec.repoPath,
      golden: jobSpec.golden,
      budgets: {
        maxRssBytes: scenario.perWorkerRssBudgetMiB * 1024 * 1024,
        timeoutMs: scenario.timeoutMs,
      },
    };
    const job = await enqueueJob(
      {
        organizationId,
        type: "benchmark.analyze",
        payload: payload as unknown as Record<string, unknown>,
        idempotencyKey: `bench-${scenario.name}-${runTag}-${i}`,
        maxAttempts: 2,
      },
      adminPool,
    );
    enqueuedIds.push(job.id);
  }

  const workerScriptPath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "worker-process.ts",
  );

  const workerReports: WorkerJobReport[] = [];
  const workerErrors: string[] = [];
  const childSpawnErrors: string[] = [];
  let timedOut = false;
  const wallStart = performance.now();

  const childPromises: Array<Promise<{ code: number | null; signal: NodeJS.Signals | null }>> = [];
  const children: Array<ReturnType<typeof spawn>> = [];

  for (let w = 0; w < scenario.workerCount; w++) {
    const workerId = `bench-worker-${runTag}-${w + 1}`;
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      DATABASE_URL: benchUrl,
      WORKER_DATABASE_URL: workerBenchUrl,
      FLUXORA_DATABASE_ROLE: "fluxora_worker",
    };
    delete childEnv.MIGRATOR_DATABASE_URL;

    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        workerScriptPath,
        `--worker-id=${workerId}`,
        "--max-jobs=1",
        `--idle-timeout-ms=${scenario.timeoutMs}`,
        "--poll-interval-ms=25",
        `--lease-seconds=${scenario.leaseSeconds}`,
      ],
      {
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    children.push(child);

    let stdoutBuffer = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuffer += chunk.toString("utf8");
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("BENCH_WORKER_EVENT:")) {
          const raw = line.slice("BENCH_WORKER_EVENT:".length);
          workerReports.push(JSON.parse(raw) as WorkerJobReport);
        }
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text.length > 0) {
        workerErrors.push(`[${workerId}] ${text}`);
      }
    });

    child.on("error", (err: Error) => {
      childSpawnErrors.push(`[${workerId}] ${err.message}`);
    });

    childPromises.push(
      new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
        child.on("close", (code, signal) => resolve({ code, signal }));
      }),
    );
  }

  const watchdog = setTimeout(() => {
    timedOut = true;
    for (const child of children) {
      if (!child.killed) {
        child.kill("SIGKILL");
      }
    }
  }, scenario.timeoutMs + 10_000);

  const exitResults = await Promise.all(childPromises);
  clearTimeout(watchdog);
  const totalElapsedMs = Number((performance.now() - wallStart).toFixed(2));

  // Query actual PostgreSQL job queue rows for queue wait time, status, and retries
  const dbRowsRes = await adminPool.query<DbJobMetricsRow>(
    `SELECT id, status, attempt_count, locked_by, created_at, started_at, completed_at, failed_at, last_error
     FROM jobs
     WHERE id = ANY($1::uuid[])
       AND organization_id = $2::uuid
     ORDER BY created_at ASC`,
    [enqueuedIds, organizationId],
  );

  let succeeded = 0;
  let failed = 0;
  let totalRetries = 0;
  const queueWaitTimesMs: number[] = [];

  for (const row of dbRowsRes.rows) {
    if (row.status === "completed") {
      succeeded += 1;
    } else if (row.status === "failed" || row.status === "dead_letter") {
      failed += 1;
    }
    if (row.attempt_count > 1) {
      totalRetries += row.attempt_count - 1;
    }
    if (row.started_at && row.created_at) {
      queueWaitTimesMs.push(
        Math.max(0, row.started_at.getTime() - row.created_at.getTime()),
      );
    }
  }

  const enqueuedSet = new Set(enqueuedIds);
  const reportedJobIds = new Set(workerReports.map((r) => r.jobId));
  const missingReportJobIds = enqueuedIds.filter((id) => !reportedJobIds.has(id));
  const unexpectedReportJobIds = workerReports
    .map((r) => r.jobId)
    .filter((id) => !enqueuedSet.has(id));
  const abortedReports = workerReports.filter((r) => r.status !== "completed");
  const unsuccessfulExits = exitResults.filter((r) => r.code !== 0);

  const failureReasons: string[] = [];
  if (timedOut) {
    failureReasons.push("Watchdog timeout killed one or more worker processes.");
  }
  if (unsuccessfulExits.length > 0) {
    failureReasons.push(
      `One or more worker processes exited unsuccessfully: ${JSON.stringify(exitResults)}`,
    );
  }
  if (childSpawnErrors.length > 0) {
    failureReasons.push(`Child process errors: ${childSpawnErrors.join("; ")}`);
  }
  if (workerErrors.length > 0) {
    failureReasons.push(`Worker stderr errors: ${workerErrors.join("; ")}`);
  }
  if (failed > 0 || abortedReports.length > 0) {
    failureReasons.push(
      `One or more jobs failed (dbFailed=${failed}, abortedReports=${abortedReports.length}).`,
    );
  }
  if (missingReportJobIds.length > 0 || workerReports.length !== enqueuedIds.length) {
    failureReasons.push(
      `Missing worker reports for enqueued jobs: ${missingReportJobIds.join(", ") || "count mismatch"}`,
    );
  }
  if (unexpectedReportJobIds.length > 0) {
    failureReasons.push(
      `Worker processed unexpected job IDs not owned by this scenario: ${unexpectedReportJobIds.join(", ")}`,
    );
  }
  if (succeeded !== enqueuedIds.length || dbRowsRes.rows.length !== enqueuedIds.length) {
    failureReasons.push(
      `Job reconciliation mismatch: enqueued=${enqueuedIds.length}, dbRows=${dbRowsRes.rows.length}, succeeded=${succeeded}.`,
    );
  }

  const scenarioStatus: ScenarioStatus = timedOut
    ? "timed out"
    : failureReasons.length > 0
      ? "failed"
      : "completed";

  const totalFiles = workerReports.reduce((acc, r) => acc + r.loadedFiles, 0);
  const totalBytes = workerReports.reduce((acc, r) => acc + r.loadedBytes, 0);
  const sumOfPerWorkerPeakRssBytes = workerReports.reduce(
    (acc, r) => acc + r.processPeakRssBytes,
    0,
  );
  const totalCpuMs = workerReports.reduce(
    (acc, r) => acc + r.cpuUserMs + r.cpuSystemMs,
    0,
  );
  const wallSeconds = totalElapsedMs / 1000;

  return {
    ok: scenarioStatus === "completed",
    result: {
      scenario: scenario.name,
      status: scenarioStatus,
      failureReasons,
      workerCount: scenario.workerCount,
      executionModel: "separate_os_processes_via_JobWorker_and_pg_queue",
      handlerType:
        "benchmark.analyze (benchmark-specific handler using JobWorker + PostgreSQL queue; not full production repository.analyze)",
      leaseSeconds: scenario.leaseSeconds,
      leaseScope: "benchmark_only_does_not_modify_production_default",
      freeMemBeforeMiB: freeMemMiB,
      freeMemAfterMiB: formatMiB(os.freemem()),
      perWorkerRssBudgetMiB: scenario.perWorkerRssBudgetMiB,
      perWorkerRssBudgetEnforcement:
        "cooperative_in_process_check_not_os_hard_limit",
      totalElapsedMs,
      exitCodes: exitResults.map((r) => r.code),
      exitSignals: exitResults.map((r) => r.signal),
      counts: {
        enqueued: enqueuedIds.length,
        dbRowsFound: dbRowsRes.rows.length,
        workerReportsReceived: workerReports.length,
        succeeded,
        failed,
        retries: totalRetries,
      },
      enqueuedJobIds: enqueuedIds,
      queueWaitMs: queueWaitTimesMs,
      aggregateThroughput: {
        jobsPerSecond:
          wallSeconds > 0 ? Number((succeeded / wallSeconds).toFixed(3)) : 0,
        filesPerSecond:
          wallSeconds > 0 ? Number((totalFiles / wallSeconds).toFixed(2)) : 0,
        mibPerSecond:
          wallSeconds > 0
            ? Number((totalBytes / (1024 * 1024) / wallSeconds).toFixed(4))
            : 0,
      },
      memory: {
        sumOfPerWorkerPeakRssMiB: formatMiB(sumOfPerWorkerPeakRssBytes),
        memoryAggregationNote:
          "Sum of individual worker process peak RSS values; not simultaneous aggregate sampling.",
        perWorkerRssMiB: workerReports.map((r) => ({
          workerId: r.workerId,
          pid: r.pid,
          repoName: r.repoName,
          processPeakRssMiB: formatMiB(r.processPeakRssBytes),
          jobPeakRssMiB: formatMiB(r.jobPeakRssBytes),
        })),
      },
      cpu: {
        totalCpuMs: Number(totalCpuMs.toFixed(2)),
        aggregateCpuUtilizationPct:
          totalElapsedMs > 0
            ? Number(((totalCpuMs / totalElapsedMs) * 100).toFixed(1))
            : 0,
      },
      jobs: workerReports.map((r) => ({
        workerId: r.workerId,
        pid: r.pid,
        jobId: r.jobId,
        repoName: r.repoName,
        jobDurationMs: r.jobDurationMs,
        cpuUserMs: r.cpuUserMs,
        cpuSystemMs: r.cpuSystemMs,
        loadedFiles: r.loadedFiles,
        loadedMiB: formatMiB(r.loadedBytes),
        graphNodes: r.graphNodes,
        graphEdges: r.graphEdges,
        evidenceCount: r.evidenceCount,
        status: r.status,
      })),
      workerErrors,
      childSpawnErrors,
    },
  };
}

export function buildConcurrencyScenarios(options: {
  readonly workers?: number | undefined;
  readonly goldenOnly?: boolean | undefined;
  readonly hasRealRepos: boolean;
  readonly nestPath: string;
  readonly typeormPath: string;
}): ScenarioConfig[] {
  const { workers, goldenOnly = false, hasRealRepos, nestPath, typeormPath } = options;

  if (workers !== undefined) {
    const goldenJobs: ConcurrencyJobSpec[] = Array.from(
      { length: workers },
      (_, idx) => ({
        repoName: `shadcn-ui/taxonomy-${idx + 1}`,
        golden: true,
      }),
    );

    const scenarios: ScenarioConfig[] = [
      {
        name: `${workers}_workers_golden_taxonomy_concurrent`,
        workerCount: workers,
        jobs: goldenJobs,
        minFreeMemMiB: 200 + workers * 200,
        perWorkerRssBudgetMiB: 1024,
        timeoutMs: 60_000 + Math.max(0, workers - 2) * 30_000,
        leaseSeconds: 60,
      },
    ];

    if (hasRealRepos && !goldenOnly) {
      const realJobs: ConcurrencyJobSpec[] = Array.from(
        { length: workers },
        (_, idx) =>
          idx % 2 === 0
            ? { repoName: `nestjs/nest-${idx + 1}`, repoPath: nestPath }
            : { repoName: `typeorm/typeorm-${idx + 1}`, repoPath: typeormPath },
      );
      scenarios.push({
        name: `${workers}_workers_real_concurrent`,
        workerCount: workers,
        jobs: realJobs,
        minFreeMemMiB: 600 + (workers - 1) * 400,
        perWorkerRssBudgetMiB: 1024,
        timeoutMs: 240_000 + Math.max(0, workers - 2) * 60_000,
        leaseSeconds: 300,
      });
    }

    return scenarios;
  }

  const scenarios: ScenarioConfig[] = [
    {
      name: "1_worker_golden_taxonomy",
      workerCount: 1,
      jobs: [{ repoName: "shadcn-ui/taxonomy", golden: true }],
      minFreeMemMiB: 400,
      perWorkerRssBudgetMiB: 1024,
      timeoutMs: 60_000,
      leaseSeconds: 60,
    },
    {
      name: "2_workers_golden_taxonomy_concurrent",
      workerCount: 2,
      jobs: [
        { repoName: "shadcn-ui/taxonomy-A", golden: true },
        { repoName: "shadcn-ui/taxonomy-B", golden: true },
      ],
      minFreeMemMiB: 600,
      perWorkerRssBudgetMiB: 1024,
      timeoutMs: 60_000,
      leaseSeconds: 60,
    },
  ];

  if (hasRealRepos && !goldenOnly) {
    scenarios.push(
      {
        name: "1_worker_real_nest",
        workerCount: 1,
        jobs: [{ repoName: "nestjs/nest", repoPath: nestPath }],
        minFreeMemMiB: 800,
        perWorkerRssBudgetMiB: 1024,
        timeoutMs: 180_000,
        leaseSeconds: 300,
      },
      {
        name: "2_workers_real_nest_and_typeorm_concurrent",
        workerCount: 2,
        jobs: [
          { repoName: "nestjs/nest", repoPath: nestPath },
          { repoName: "typeorm/typeorm", repoPath: typeormPath },
        ],
        minFreeMemMiB: 1400,
        perWorkerRssBudgetMiB: 1024,
        timeoutMs: 240_000,
        leaseSeconds: 300,
      },
    );
  }

  return scenarios;
}

async function main(): Promise<void> {
  const args = parseConcurrencyArgs(process.argv.slice(2));
  const verified = await prepareBenchDatabase();
  const workerBenchUrl = resolveBenchWorkerDatabaseUrl(verified.dbName, process.env);
  const adminPool =
    verified.migratorBenchUrl !== null
      ? createPool(verified.migratorBenchUrl)
      : getPool();

  try {
    const org = await createOrganization(adminPool, {
      name: `bench-concurrency-${Date.now()}`,
    });

    const nestPath = path.join(os.tmpdir(), "fluxora-bench", "nest");
    const typeormPath = path.join(os.tmpdir(), "fluxora-bench", "typeorm");
    const hasRealRepos = existsSync(nestPath) && existsSync(typeormPath);

    const scenarios = buildConcurrencyScenarios({
      workers: args.workers,
      goldenOnly: args.goldenOnly,
      hasRealRepos,
      nestPath,
      typeormPath,
    });

    const results: Array<Record<string, unknown>> = [];
    let allPassed = true;
    for (const scenario of scenarios) {
      const { result, ok } = await runScenario(
        scenario,
        verified.benchUrl,
        workerBenchUrl,
        org.id,
        adminPool,
      );
      results.push(result);
      if (!ok) {
        allPassed = false;
      }
    }

    const output = {
      benchmark: "worker_concurrency",
      status: allPassed ? "completed" : "failed",
      database: {
        dbName: verified.currentDatabase,
        roleUsedByWorkers: "fluxora_worker",
        migrationsApplied: verified.migrationsApplied,
      },
      retainedData: {
        note: "Benchmark organization and scenario job rows are retained in the disposable benchmark database under a run-scoped organizationId; no pre-existing benchmark jobs are deleted.",
        organizationId: org.id,
      },
      host: {
        platform: os.platform(),
        arch: os.arch(),
        cpus: os.cpus().length,
        totalMemMiB: formatMiB(os.totalmem()),
        freeMemEndMiB: formatMiB(os.freemem()),
      },
      scenarios: results,
    };

    console.log(JSON.stringify(output, null, 2));
    if (!allPassed) {
      process.exitCode = 1;
    }
  } finally {
    if (verified.migratorBenchUrl !== null) {
      await adminPool.end();
    }
    await closePool();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  void main().catch(async (error: unknown) => {
    console.error("[worker-concurrency] fatal:", error);
    await closePool().catch(() => {});
    process.exitCode = 1;
  });
}
