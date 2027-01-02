import {
  recordJobQueueDepth,
  recordJobQueueMonitorError,
  recordJobQueueOldestPendingAge,
} from "@fluxora/observability/signals";
import type pg from "pg";

import { getPool } from "./pool.ts";

export interface JobQueueMetricRow {
  readonly jobType: string;
  readonly status: string;
  readonly jobCount: number;
  readonly oldestPendingAgeSeconds: number;
}

interface RawJobQueueMetricRow {
  readonly job_type?: string | null;
  readonly status?: string | null;
  readonly job_count?: number | string | null;
  readonly oldest_pending_age_seconds?: number | string | null;
}

export const DEFAULT_JOB_QUEUE_MONITOR_INTERVAL_MS = 30_000;
export const DEFAULT_JOB_QUEUE_MONITOR_TIMEOUT_MS = 2_000;

export async function getJobQueueMetrics(
  pool?: pg.Pool,
): Promise<JobQueueMetricRow[]> {
  const targetPool = pool ?? getPool();
  const result = await targetPool.query<RawJobQueueMetricRow>(
    "SELECT job_type, status, job_count, oldest_pending_age_seconds FROM public.fluxora_get_job_queue_metrics()",
  );

  return (result.rows ?? []).map((row) => ({
    jobType: typeof row.job_type === "string" && row.job_type.trim().length > 0
      ? row.job_type.trim()
      : "unknown",
    status: typeof row.status === "string" && row.status.trim().length > 0
      ? row.status.trim()
      : "unknown",
    jobCount: Math.max(0, Number(row.job_count ?? 0) || 0),
    oldestPendingAgeSeconds: Math.max(
      0,
      Number(row.oldest_pending_age_seconds ?? 0) || 0,
    ),
  }));
}

export interface JobQueueMonitorOptions {
  readonly intervalMs?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly queryFn?: (() => Promise<JobQueueMetricRow[]>) | undefined;
  readonly runImmediately?: boolean | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

export interface JobQueueMonitorHandle {
  readonly stop: () => Promise<void>;
  readonly isRunning: () => boolean;
}

let activeJobQueueMonitor: JobQueueMonitorHandle | undefined;

async function runBoundedQueueQuery(
  queryFn: () => Promise<JobQueueMetricRow[]>,
  timeoutMs: number,
): Promise<JobQueueMetricRow[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      queryFn(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`JobQueueMonitorTimeout(${timeoutMs}ms)`));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function startJobQueueMonitor(
  options: JobQueueMonitorOptions = {},
): JobQueueMonitorHandle {
  if (activeJobQueueMonitor !== undefined) {
    return activeJobQueueMonitor;
  }

  const intervalMs =
    options.intervalMs !== undefined &&
    Number.isInteger(options.intervalMs) &&
    options.intervalMs > 0
      ? options.intervalMs
      : DEFAULT_JOB_QUEUE_MONITOR_INTERVAL_MS;
  const timeoutMs =
    options.timeoutMs !== undefined &&
    Number.isInteger(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_JOB_QUEUE_MONITOR_TIMEOUT_MS;
  const queryFn = options.queryFn ?? (() => getJobQueueMetrics());

  let stopped = false;
  let inFlight: Promise<void> | null = null;

  const tick = (): void => {
    if (stopped || inFlight !== null) {
      return;
    }
    inFlight = (async () => {
      try {
        const rows = await runBoundedQueueQuery(queryFn, timeoutMs);
        for (const row of rows) {
          recordJobQueueDepth(row.jobCount, {
            jobType: row.jobType,
            status: row.status,
          });
          if (row.status === "pending") {
            recordJobQueueOldestPendingAge(row.oldestPendingAgeSeconds, {
              jobType: row.jobType,
            });
          }
        }
      } catch (error) {
        const errorType =
          error instanceof Error && error.name.trim().length > 0
            ? error.name.trim()
            : "UnknownError";
        recordJobQueueMonitorError(errorType);
        options.onError?.(error);
      } finally {
        inFlight = null;
      }
    })();
  };

  const timer = setInterval(tick, intervalMs);
  timer.unref?.();

  if (options.runImmediately !== false) {
    tick();
  }

  const handle: JobQueueMonitorHandle = {
    isRunning: () => !stopped,
    stop: async () => {
      if (stopped) {
        return;
      }
      stopped = true;
      clearInterval(timer);
      if (activeJobQueueMonitor === handle) {
        activeJobQueueMonitor = undefined;
      }
      if (inFlight !== null) {
        await inFlight.catch(() => {});
      }
    },
  };

  activeJobQueueMonitor = handle;
  return handle;
}

export async function stopJobQueueMonitor(): Promise<void> {
  if (activeJobQueueMonitor !== undefined) {
    await activeJobQueueMonitor.stop();
  }
}
