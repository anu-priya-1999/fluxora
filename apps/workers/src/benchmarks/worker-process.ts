import {
  closePool,
  configurePool,
  getPool,
  getWorkerDatabaseUrl,
  localDatabaseRole,
} from "@fluxora/db";
import type { Job } from "@fluxora/shared-types";

import { PermanentJobError } from "../errors.ts";
import { JobWorker } from "../worker.ts";
import { assertSafeBenchDatabaseUrl } from "./bench-db.ts";
import { runAnalysisBenchmark } from "./runner.ts";
import type { BenchmarkBudgets } from "./types.ts";

export interface WorkerAnalyzePayload {
  readonly repoName: string;
  readonly repoPath?: string | undefined;
  readonly golden?: boolean | undefined;
  readonly budgets?: Partial<BenchmarkBudgets> | undefined;
}

export interface WorkerJobReport {
  readonly workerId: string;
  readonly pid: number;
  readonly jobId: string;
  readonly repoName: string;
  readonly jobDurationMs: number;
  readonly processPeakRssBytes: number;
  readonly jobPeakRssBytes: number;
  readonly cpuUserMs: number;
  readonly cpuSystemMs: number;
  readonly loadedFiles: number;
  readonly loadedBytes: number;
  readonly graphNodes: number;
  readonly graphEdges: number;
  readonly evidenceCount: number;
  readonly status: "completed" | "aborted";
  readonly abortMessage: string | null;
}

function parseArgs(argv: readonly string[]): {
  workerId: string;
  maxJobs: number;
  idleTimeoutMs: number;
  pollIntervalMs: number;
  leaseSeconds: number;
} {
  let workerId = `bench-worker-${process.pid}`;
  let maxJobs = 1;
  let idleTimeoutMs = 15_000;
  let pollIntervalMs = 50;
  let leaseSeconds = 60;

  for (const arg of argv) {
    if (arg.startsWith("--worker-id=")) {
      workerId = arg.slice("--worker-id=".length);
    } else if (arg.startsWith("--max-jobs=")) {
      maxJobs = Number(arg.slice("--max-jobs=".length));
    } else if (arg.startsWith("--idle-timeout-ms=")) {
      idleTimeoutMs = Number(arg.slice("--idle-timeout-ms=".length));
    } else if (arg.startsWith("--poll-interval-ms=")) {
      pollIntervalMs = Number(arg.slice("--poll-interval-ms=".length));
    } else if (arg.startsWith("--lease-seconds=")) {
      leaseSeconds = Number(arg.slice("--lease-seconds=".length));
    }
  }

  return { workerId, maxJobs, idleTimeoutMs, pollIntervalMs, leaseSeconds };
}

async function main(): Promise<void> {
  const { workerId, maxJobs, idleTimeoutMs, pollIntervalMs, leaseSeconds } =
    parseArgs(process.argv.slice(2));

  const workerDatabaseUrl = getWorkerDatabaseUrl({
    allowDatabaseUrlFallback:
      process.env.NODE_ENV !== "production" && localDatabaseRole() !== null,
  });
  const { dbName: expectedDbName } = assertSafeBenchDatabaseUrl(workerDatabaseUrl);
  configurePool(workerDatabaseUrl);

  const identityRes = await getPool().query<{
    current_database: string;
    current_user: string;
    is_superuser: boolean;
    bypass_rls: boolean;
  }>(
    `SELECT
       current_database() AS current_database,
       current_user AS current_user,
       (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
       (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass_rls`,
  );

  const identity = identityRes.rows[0];
  if (!identity || identity.current_database !== expectedDbName) {
    throw new Error(
      `Worker DB identity mismatch: expected "${expectedDbName}", got "${identity?.current_database ?? "unknown"}".`,
    );
  }
  if (
    identity.current_database.toLowerCase() === "fluxora_dev" ||
    identity.current_database.toLowerCase().includes("prod")
  ) {
    throw new Error(
      `Safety violation: Benchmark worker refused to run on "${identity.current_database}".`,
    );
  }
  if (identity.is_superuser) {
    throw new Error(
      `Safety violation: Benchmark worker role "${identity.current_user}" has rolsuper = true.`,
    );
  }
  if (identity.bypass_rls) {
    throw new Error(
      `Safety violation: Benchmark worker role "${identity.current_user}" has rolbypassrls = true.`,
    );
  }
  const expectedRole = process.env.FLUXORA_DATABASE_ROLE?.trim();
  if (expectedRole && identity.current_user !== expectedRole) {
    throw new Error(
      `Worker role mismatch: expected "${expectedRole}", got "${identity.current_user}".`,
    );
  }

  let processedCount = 0;
  let processPeakRss = process.memoryUsage().rss;

  const worker = new JobWorker({
    workerId,
    pollIntervalMs,
    retryDelaySeconds: 1,
    leaseSeconds,
    handlers: {
      "benchmark.analyze": async (job: Job) => {
        const payload = job.payload as unknown as WorkerAnalyzePayload;
        const started = performance.now();
        const cpuBefore = process.cpuUsage();

        const summary = await runAnalysisBenchmark({
          repoName: payload.repoName,
          repoPath: payload.repoPath,
          golden: payload.golden,
          budgets: payload.budgets,
        });

        const cpuDelta = process.cpuUsage(cpuBefore);
        const durationMs = performance.now() - started;
        const currentRss = process.memoryUsage().rss;
        processPeakRss = Math.max(
          processPeakRss,
          currentRss,
          summary.peakRssBytes,
        );

        const report: WorkerJobReport = {
          workerId,
          pid: process.pid,
          jobId: job.id,
          repoName: payload.repoName,
          jobDurationMs: Number(durationMs.toFixed(2)),
          processPeakRssBytes: processPeakRss,
          jobPeakRssBytes: summary.peakRssBytes,
          cpuUserMs: Number((cpuDelta.user / 1000).toFixed(2)),
          cpuSystemMs: Number((cpuDelta.system / 1000).toFixed(2)),
          loadedFiles: summary.dataset.loadedFiles,
          loadedBytes: summary.dataset.loadedBytes,
          graphNodes: summary.graphProjectionMetrics?.nodeCount ?? 0,
          graphEdges: summary.graphProjectionMetrics?.edgeCount ?? 0,
          evidenceCount: summary.graphProjectionMetrics?.evidenceCount ?? 0,
          status: summary.status,
          abortMessage: summary.abortReason?.message ?? null,
        };

        process.stdout.write(`BENCH_WORKER_EVENT:${JSON.stringify(report)}\n`);

        if (summary.status === "aborted") {
          throw new PermanentJobError(
            summary.abortReason?.message ?? "benchmark analysis aborted",
          );
        }
      },
    },
  });

  const idleStarted = Date.now();
  while (processedCount < maxJobs) {
    const claimed = await worker.runOnce();
    if (claimed) {
      processedCount += 1;
    } else {
      if (Date.now() - idleStarted > idleTimeoutMs && processedCount === 0) {
        break;
      }
      if (Date.now() - idleStarted > idleTimeoutMs) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  }

  await closePool();
}

void main().catch(async (error: unknown) => {
  console.error("[bench-worker] error:", error);
  await closePool().catch(() => {});
  process.exitCode = 1;
});
