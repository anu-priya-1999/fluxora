import { Worker } from "node:worker_threads";

import {
  getTracer,
  markSpanError,
  markSpanSuccess,
  recordWorkerJobOutcome,
  recordWorkerLeaseLost,
} from "@fluxora/observability";

import {
  claimNextJob,
  completeJob,
  DEFAULT_LEASE_SECONDS,
  failJob,
  getConfiguredPoolUrl,
  getWorkerDatabaseUrl,
  getWorkerPoolDatabaseUrl,
  JobLeaseLostError,
  localDatabaseRole,
  MAX_LEASE_SECONDS,
  renewJobLease,
  retryFailedJob,
  validateLeaseSeconds,
} from "@fluxora/db";
import type { Job } from "@fluxora/shared-types";

import { isRetryableJobError, PermanentJobError } from "./errors.ts";
import type { JobHandlerRegistry } from "./handlers.ts";
import type { LeaseHeartbeatWorkerData } from "./lease-heartbeat-worker.ts";
import { getAllowedJobTypesForPool, type WorkerPool } from "./pools.ts";

export interface WorkerJobStore {
  claimNextJob: typeof claimNextJob;
  completeJob: typeof completeJob;
  failJob: typeof failJob;
  retryFailedJob: typeof retryFailedJob;
  renewJobLease?: typeof renewJobLease;
}

export interface WorkerOptions {
  workerId: string;
  handlers: JobHandlerRegistry;
  workerPool?: WorkerPool;
  allowedJobTypes?: readonly string[];
  pollIntervalMs?: number;
  retryDelaySeconds?: number;
  leaseSeconds?: number;
  leaseRenewalIntervalMs?: number;
  heartbeatStartupTimeoutMs?: number;
  waitForHeartbeatReady?: boolean;
  useThreadedLeaseRenewal?: boolean;
  onLeaseLost?: (job: Job, error: Error) => void;
  onLeaseRenewalError?: (job: Job, error: Error) => void;
  heartbeatThreadFactory?: (workerData: LeaseHeartbeatWorkerData) => Worker;
  jobStore?: WorkerJobStore;
  databaseUrl?: string;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

export { DEFAULT_LEASE_SECONDS, MAX_LEASE_SECONDS };
export const MAX_RETRY_DELAY_SECONDS = 300;
export const DEFAULT_HEARTBEAT_STARTUP_TIMEOUT_MS = 10_000;

export class HeartbeatUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HeartbeatUnavailableError";
  }
}

export function computeRetryDelay(
  baseDelaySeconds: number,
  attemptCount: number,
  maxDelaySeconds = MAX_RETRY_DELAY_SECONDS,
): number {
  const exponent = Math.max(0, attemptCount - 1);
  const factor = Math.pow(2, exponent);
  const calculated = Math.floor(baseDelaySeconds * factor);
  return Math.min(calculated, maxDelaySeconds);
}

interface LeaseHeartbeatHandle {
  waitUntilReady?: () => Promise<void>;
  stop: () => Promise<void>;
  isLeaseLost: () => boolean;
  getLeaseLostError: () => JobLeaseLostError | null;
  isHeartbeatUnavailable: () => boolean;
  getHeartbeatUnavailableError: () => HeartbeatUnavailableError | null;
  signal: AbortSignal;
}

const tracer = getTracer("@fluxora/workers");

export class JobWorker {
  private readonly workerId: string;
  private readonly handlers: JobHandlerRegistry;
  private readonly workerPool: WorkerPool | undefined;
  private readonly allowedJobTypes: readonly string[] | undefined;
  private readonly pollIntervalMs: number;
  private readonly retryDelaySeconds: number;
  private readonly leaseSeconds: number;
  private readonly leaseRenewalIntervalMs: number;
  private readonly heartbeatStartupTimeoutMs: number;
  private readonly waitForHeartbeatReady: boolean;
  private readonly useThreadedLeaseRenewal: boolean;
  private readonly onLeaseLost: ((job: Job, error: Error) => void) | undefined;
  private readonly onLeaseRenewalError:
    | ((job: Job, error: Error) => void)
    | undefined;
  private readonly heartbeatThreadFactory:
    | ((workerData: LeaseHeartbeatWorkerData) => Worker)
    | undefined;
  private readonly jobStore: WorkerJobStore;
  private readonly databaseUrl: string | undefined;

  constructor(options: WorkerOptions) {
    if (options.workerId.trim().length === 0) {
      throw new Error("workerId must not be empty");
    }

    if (
      options.pollIntervalMs !== undefined &&
      (!Number.isInteger(options.pollIntervalMs) || options.pollIntervalMs <= 0)
    ) {
      throw new Error("pollIntervalMs must be a positive integer");
    }

    if (
      options.retryDelaySeconds !== undefined &&
      (!Number.isInteger(options.retryDelaySeconds) ||
        options.retryDelaySeconds < 0)
    ) {
      throw new Error("retryDelaySeconds must be a non-negative integer");
    }

    if (options.leaseSeconds !== undefined) {
      validateLeaseSeconds(options.leaseSeconds);
    }

    if (
      options.leaseRenewalIntervalMs !== undefined &&
      (!Number.isInteger(options.leaseRenewalIntervalMs) ||
        options.leaseRenewalIntervalMs <= 0)
    ) {
      throw new Error("leaseRenewalIntervalMs must be a positive integer");
    }

    if (
      options.heartbeatStartupTimeoutMs !== undefined &&
      (!Number.isInteger(options.heartbeatStartupTimeoutMs) ||
        options.heartbeatStartupTimeoutMs <= 0)
    ) {
      throw new Error("heartbeatStartupTimeoutMs must be a positive integer");
    }

    this.workerId = options.workerId.trim();
    this.handlers = options.handlers;
    this.workerPool = options.workerPool;
    this.allowedJobTypes =
      options.allowedJobTypes ??
      (options.workerPool !== undefined
        ? getAllowedJobTypesForPool(options.workerPool)
        : undefined);
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
    this.retryDelaySeconds = options.retryDelaySeconds ?? 5;
    this.leaseSeconds = options.leaseSeconds ?? DEFAULT_LEASE_SECONDS;
    this.leaseRenewalIntervalMs =
      options.leaseRenewalIntervalMs ??
      Math.max(250, Math.floor((this.leaseSeconds * 1000) / 3));
    this.heartbeatStartupTimeoutMs =
      options.heartbeatStartupTimeoutMs ?? DEFAULT_HEARTBEAT_STARTUP_TIMEOUT_MS;
    this.waitForHeartbeatReady =
      options.waitForHeartbeatReady ??
      options.heartbeatThreadFactory === undefined;
    this.useThreadedLeaseRenewal =
      options.useThreadedLeaseRenewal ??
      (options.jobStore === undefined ||
        options.heartbeatThreadFactory !== undefined);
    this.onLeaseLost = options.onLeaseLost;
    this.onLeaseRenewalError = options.onLeaseRenewalError;
    this.heartbeatThreadFactory = options.heartbeatThreadFactory;
    this.jobStore = options.jobStore ?? {
      claimNextJob,
      completeJob,
      failJob,
      retryFailedJob,
      renewJobLease,
    };
    this.databaseUrl =
      options.databaseUrl !== undefined && options.databaseUrl.trim().length > 0
        ? this.assertNotMigratorUrl(options.databaseUrl.trim())
        : undefined;
  }

  async runOnce(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted === true) {
      return false;
    }

    const job = await this.jobStore.claimNextJob(
      this.workerId,
      this.leaseSeconds,
      undefined,
      this.allowedJobTypes,
    );

    if (job === null) {
      return false;
    }

    await this.executeJob(job, signal);

    return true;
  }

  async run(signal?: AbortSignal): Promise<void> {
    while (signal?.aborted !== true) {
      try {
        const processed = await this.runOnce(signal);

        if (!processed) {
          await sleep(this.pollIntervalMs);
        }
      } catch (error) {
        console.error(
          `[worker:${this.workerId}] queue error:`,
          getErrorMessage(error),
        );

        await sleep(this.pollIntervalMs);
      }
    }
  }

  private assertNotMigratorUrl(databaseUrl: string): string {
    const migratorUrl = process.env.MIGRATOR_DATABASE_URL?.trim();
    if (
      migratorUrl &&
      migratorUrl.length > 0 &&
      databaseUrl.trim() === migratorUrl
    ) {
      throw new Error(
        "Security violation: Refusing to pass MIGRATOR_DATABASE_URL to JobWorker or lease heartbeat thread.",
      );
    }
    return databaseUrl;
  }

  private resolveHeartbeatDatabaseUrl(): string {
    if (this.databaseUrl !== undefined) {
      return this.assertNotMigratorUrl(this.databaseUrl);
    }

    const configuredPoolUrl = getConfiguredPoolUrl();
    if (configuredPoolUrl !== undefined) {
      return this.assertNotMigratorUrl(configuredPoolUrl);
    }

    if (this.workerPool !== undefined) {
      return this.assertNotMigratorUrl(
        getWorkerPoolDatabaseUrl(this.workerPool),
      );
    }

    const allowFallback =
      process.env.NODE_ENV === "test" ||
      (process.env.NODE_ENV !== "production" && localDatabaseRole() !== null);

    return this.assertNotMigratorUrl(
      getWorkerDatabaseUrl({
        allowDatabaseUrlFallback: allowFallback,
      }),
    );
  }

  private startLeaseHeartbeat(
    job: Job,
    parentSignal?: AbortSignal,
  ): LeaseHeartbeatHandle {
    if (this.useThreadedLeaseRenewal) {
      if (this.heartbeatThreadFactory !== undefined) {
        let databaseUrl = "";
        try {
          databaseUrl = this.resolveHeartbeatDatabaseUrl();
        } catch {
          databaseUrl = "";
        }
        return this.startThreadedHeartbeat(job, databaseUrl, parentSignal);
      }

      const databaseUrl = this.resolveHeartbeatDatabaseUrl();
      return this.startThreadedHeartbeat(job, databaseUrl, parentSignal);
    }

    return this.startInProcessHeartbeat(job);
  }

  private startThreadedHeartbeat(
    job: Job,
    databaseUrl: string,
    parentSignal?: AbortSignal,
  ): LeaseHeartbeatHandle {
    const workerData: LeaseHeartbeatWorkerData = {
      jobId: job.id,
      workerId: this.workerId,
      leaseSeconds: this.leaseSeconds,
      intervalMs: this.leaseRenewalIntervalMs,
      databaseUrl,
      ...(this.workerPool === undefined &&
      process.env.NODE_ENV !== "production" &&
      process.env.FLUXORA_DATABASE_ROLE !== undefined
        ? { databaseRole: process.env.FLUXORA_DATABASE_ROLE }
        : {}),
    };

    const thread =
      this.heartbeatThreadFactory !== undefined
        ? this.heartbeatThreadFactory(workerData)
        : new Worker(new URL("./lease-heartbeat-worker.ts", import.meta.url), {
            execArgv: ["--experimental-strip-types"],
            workerData,
          });
    thread.unref();

    const abortController = new AbortController();
    let stopRequested = false;
    let stopPromise: Promise<void> | null = null;
    let exited = false;
    let isReady = !this.waitForHeartbeatReady;
    let startupTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
    let leaseLostError: JobLeaseLostError | null = null;
    let heartbeatUnavailableError: HeartbeatUnavailableError | null = null;

    let resolveReady!: () => void;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });

    const cleanupStartupGuards = (): void => {
      if (startupTimeoutTimer !== null) {
        clearTimeout(startupTimeoutTimer);
        startupTimeoutTimer = null;
      }
      if (parentSignal !== undefined) {
        parentSignal.removeEventListener("abort", onParentAbort);
      }
    };

    const settleReady = (): void => {
      cleanupStartupGuards();
      resolveReady();
    };

    const recordLeaseLost = (message: string): void => {
      if (leaseLostError !== null) {
        return;
      }
      const err = new JobLeaseLostError(message);
      leaseLostError = err;
      abortController.abort(err);
      recordWorkerLeaseLost({
        jobType: job.type,
        workerPool: this.workerPool ?? "default",
      });
      console.error(
        `[worker:${this.workerId}] lease lost for job ${job.id}:`,
        err.message,
      );
      this.onLeaseLost?.(job, err);
    };

    const recordHeartbeatUnavailable = (message: string): void => {
      if (
        stopRequested ||
        leaseLostError !== null ||
        heartbeatUnavailableError !== null
      ) {
        return;
      }
      const err = new HeartbeatUnavailableError(message);
      heartbeatUnavailableError = err;
      abortController.abort(err);
      console.error(
        `[worker:${this.workerId}] lease heartbeat unavailable for job ${job.id}:`,
        err.message,
      );
      this.onLeaseRenewalError?.(job, err);
    };

    const onParentAbort = (): void => {
      if (isReady || stopRequested || exited) {
        return;
      }
      recordHeartbeatUnavailable(
        "Lease heartbeat startup aborted by worker shutdown",
      );
      settleReady();
    };

    const onMessage = (msg: unknown): void => {
      if (typeof msg !== "object" || msg === null) {
        if (!isReady) {
          recordHeartbeatUnavailable(
            "Lease heartbeat thread sent an invalid readiness message",
          );
          settleReady();
        }
        return;
      }
      const event = msg as { type?: string; message?: string };
      if (event.type === "ready") {
        isReady = true;
        settleReady();
      } else if (event.type === "lease_lost") {
        settleReady();
        recordLeaseLost(event.message ?? "Job lease lost during renewal");
      } else if (event.type === "renewal_error") {
        if (!isReady) {
          recordHeartbeatUnavailable(
            event.message ??
              "Lease heartbeat thread reported renewal error before ready",
          );
          settleReady();
          return;
        }
        if (!stopRequested) {
          const err = new Error(event.message ?? "Job lease renewal error");
          console.error(
            `[worker:${this.workerId}] lease renewal error for job ${job.id}:`,
            err.message,
          );
          this.onLeaseRenewalError?.(job, err);
        }
      } else if (event.type === "renewed") {
        if (!isReady) {
          recordHeartbeatUnavailable(
            "Lease heartbeat thread sent unexpected renewed message before ready",
          );
          settleReady();
        }
      } else if (!isReady) {
        recordHeartbeatUnavailable(
          `Lease heartbeat thread sent unknown readiness message type "${String(event.type)}"`,
        );
        settleReady();
      }
    };

    const onError = (err: Error): void => {
      thread.off("message", onMessage);
      thread.off("error", onError);
      recordHeartbeatUnavailable(
        `Lease heartbeat thread error: ${err.message}`,
      );
      settleReady();
    };

    let resolveExit!: () => void;
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });

    const onExit = (code: number): void => {
      exited = true;
      thread.off("message", onMessage);
      thread.off("error", onError);
      recordHeartbeatUnavailable(
        `Lease heartbeat thread exited unexpectedly (code=${code})`,
      );
      settleReady();
      resolveExit();
    };

    thread.on("message", onMessage);
    thread.on("error", onError);
    thread.once("exit", onExit);

    if (this.waitForHeartbeatReady) {
      if (parentSignal?.aborted === true) {
        onParentAbort();
      } else {
        parentSignal?.addEventListener("abort", onParentAbort, { once: true });
        startupTimeoutTimer = setTimeout(() => {
          if (isReady || stopRequested || exited) {
            return;
          }
          recordHeartbeatUnavailable(
            `Lease heartbeat thread failed to become ready within ${this.heartbeatStartupTimeoutMs}ms`,
          );
          settleReady();
        }, this.heartbeatStartupTimeoutMs);
        startupTimeoutTimer.unref();
      }
    }

    return {
      ...(this.waitForHeartbeatReady
        ? { waitUntilReady: () => readyPromise }
        : {}),
      signal: abortController.signal,
      isLeaseLost: () => leaseLostError !== null,
      getLeaseLostError: () => leaseLostError,
      isHeartbeatUnavailable: () => heartbeatUnavailableError !== null,
      getHeartbeatUnavailableError: () => heartbeatUnavailableError,
      stop: async () => {
        stopRequested = true;
        cleanupStartupGuards();
        if (stopPromise !== null) {
          return stopPromise;
        }
        stopPromise = (async () => {
          if (!exited) {
            if (!isReady) {
              await thread.terminate().catch(() => {});
              await exitPromise;
            } else {
              try {
                thread.postMessage("stop");
              } catch {
                // Thread may have already exited
              }
              let stopTimeoutId: ReturnType<typeof setTimeout> | undefined;
              const timedOut = await Promise.race([
                exitPromise.then(() => false),
                new Promise<boolean>((resolve) => {
                  stopTimeoutId = setTimeout(() => resolve(true), 2_000);
                  stopTimeoutId.unref();
                }),
              ]).finally(() => {
                if (stopTimeoutId !== undefined) {
                  clearTimeout(stopTimeoutId);
                }
              });
              if (timedOut && !exited) {
                await thread.terminate().catch(() => {});
                await exitPromise;
              }
            }
          }
          thread.off("message", onMessage);
          thread.off("error", onError);
          thread.off("exit", onExit);
        })();
        return stopPromise;
      },
    };
  }

  private startInProcessHeartbeat(job: Job): LeaseHeartbeatHandle {
    const abortController = new AbortController();
    let leaseLostError: JobLeaseLostError | null = null;
    const renewFn = this.jobStore.renewJobLease;
    if (renewFn === undefined) {
      return {
        signal: abortController.signal,
        isLeaseLost: () => false,
        getLeaseLostError: () => null,
        isHeartbeatUnavailable: () => false,
        getHeartbeatUnavailableError: () => null,
        stop: async () => {},
      };
    }

    let stopped = false;
    let inFlight: Promise<void> | null = null;

    const timer = setInterval(() => {
      if (stopped || inFlight !== null) {
        return;
      }
      inFlight = (async () => {
        try {
          await renewFn(job.id, this.workerId, this.leaseSeconds);
        } catch (error: unknown) {
          const err =
            error instanceof Error ? error : new Error(getErrorMessage(error));

          const isLeaseLost =
            err instanceof JobLeaseLostError ||
            err.name === "JobLeaseLostError";

          if (isLeaseLost) {
            stopped = true;
            clearInterval(timer);

            const lostErr =
              err instanceof JobLeaseLostError
                ? err
                : new JobLeaseLostError(err.message);

            leaseLostError = lostErr;
            abortController.abort(lostErr);
            recordWorkerLeaseLost({
              jobType: job.type,
              workerPool: this.workerPool ?? "default",
            });

            console.error(
              `[worker:${this.workerId}] lease lost for job ${job.id}:`,
              lostErr.message,
            );

            this.onLeaseLost?.(job, lostErr);
          } else {
            // Ignore transient renewal errors only after shutdown begins.
            if (stopped) {
              return;
            }

            console.error(
              `[worker:${this.workerId}] lease renewal error for job ${job.id}:`,
              err.message,
            );

            this.onLeaseRenewalError?.(job, err);
          }
        } finally {
          inFlight = null;
        }
      })();
    }, this.leaseRenewalIntervalMs);
    timer.unref();

    return {
      signal: abortController.signal,
      isLeaseLost: () => leaseLostError !== null,
      getLeaseLostError: () => leaseLostError,
      isHeartbeatUnavailable: () => false,
      getHeartbeatUnavailableError: () => null,
      stop: async () => {
        stopped = true;
        clearInterval(timer);
        if (inFlight !== null) {
          await inFlight.catch(() => {});
        }
      },
    };
  }

  private async executeJob(
    job: Job,
    parentSignal?: AbortSignal,
  ): Promise<void> {
    const startedAt = performance.now();
    const workerPoolLabel = this.workerPool ?? "default";
    const span = tracer.startSpan("fluxora.worker.job.process", {
      attributes: {
        "fluxora.worker.id": this.workerId,
        "fluxora.job.id": job.id,
        "fluxora.job.type": job.type,
        "fluxora.job.organization_id": job.organizationId,
        "fluxora.job.attempt": job.attemptCount,
      },
    });

    try {
      if (
        this.allowedJobTypes !== undefined &&
        !this.allowedJobTypes.includes(job.type)
      ) {
        const error = new PermanentJobError(
          `Worker pool${this.workerPool ? ` "${this.workerPool}"` : ""} is not authorized to execute job type "${job.type}"`,
        );
        markSpanError(span, error);
        const outcome = await this.handleFailure(job, error);
        recordWorkerJobOutcome(performance.now() - startedAt, {
          jobType: job.type,
          workerPool: workerPoolLabel,
          outcome,
        });
        return;
      }

      const handler = this.handlers[job.type];

      if (handler === undefined) {
        const error = new Error(
          `No handler registered for job type "${job.type}"`,
        );

        markSpanError(span, error);

        const outcome = await this.handleFailure(job, error);
        recordWorkerJobOutcome(performance.now() - startedAt, {
          jobType: job.type,
          workerPool: workerPoolLabel,
          outcome,
        });

        return;
      }

      const heartbeat = this.startLeaseHeartbeat(job, parentSignal);
      try {
        if (heartbeat.waitUntilReady !== undefined) {
          await heartbeat.waitUntilReady();
        }
        if (heartbeat.isHeartbeatUnavailable()) {
          throw (
            heartbeat.getHeartbeatUnavailableError() ??
            new HeartbeatUnavailableError(
              "Lease heartbeat failed to start before execution",
            )
          );
        }
        if (heartbeat.isLeaseLost()) {
          throw (
            heartbeat.getLeaseLostError() ??
            new JobLeaseLostError("Job lease lost before execution")
          );
        }
        await handler(job, { signal: heartbeat.signal });
      } catch (error) {
        await heartbeat.stop();
        markSpanError(span, error);

        if (heartbeat.isLeaseLost()) {
          const lostErr =
            heartbeat.getLeaseLostError() ??
            new JobLeaseLostError("Job lease lost during execution");
          console.error(
            `[worker:${this.workerId}] lease lost for job ${job.id} during execution; skipping failure update: ${lostErr.message}`,
          );
          recordWorkerJobOutcome(performance.now() - startedAt, {
            jobType: job.type,
            workerPool: workerPoolLabel,
            outcome: "lease_lost",
          });
          return;
        }

        if (heartbeat.isHeartbeatUnavailable()) {
          const unavailableErr =
            heartbeat.getHeartbeatUnavailableError() ??
            new HeartbeatUnavailableError(
              "Lease heartbeat became unavailable during execution",
            );
          console.error(
            `[worker:${this.workerId}] lease heartbeat unavailable for job ${job.id} during execution; retrying: ${unavailableErr.message}`,
          );
          await this.handleFailure(job, unavailableErr);
          recordWorkerJobOutcome(performance.now() - startedAt, {
            jobType: job.type,
            workerPool: workerPoolLabel,
            outcome: "heartbeat_unavailable",
          });
          return;
        }

        const outcome = await this.handleFailure(job, error);
        recordWorkerJobOutcome(performance.now() - startedAt, {
          jobType: job.type,
          workerPool: workerPoolLabel,
          outcome,
        });

        return;
      }
      await heartbeat.stop();

      if (heartbeat.isLeaseLost()) {
        const lostErr =
          heartbeat.getLeaseLostError() ??
          new JobLeaseLostError("Job lease lost during execution");
        markSpanError(span, lostErr);
        console.error(
          `[worker:${this.workerId}] skipping completion for job ${job.id}: ${lostErr.message}`,
        );
        recordWorkerJobOutcome(performance.now() - startedAt, {
          jobType: job.type,
          workerPool: workerPoolLabel,
          outcome: "lease_lost",
        });
        return;
      }

      if (heartbeat.isHeartbeatUnavailable()) {
        const unavailableErr =
          heartbeat.getHeartbeatUnavailableError() ??
          new HeartbeatUnavailableError(
            "Lease heartbeat became unavailable during execution",
          );
        markSpanError(span, unavailableErr);
        console.error(
          `[worker:${this.workerId}] skipping completion for job ${job.id}: ${unavailableErr.message}`,
        );
        await this.handleFailure(job, unavailableErr);
        recordWorkerJobOutcome(performance.now() - startedAt, {
          jobType: job.type,
          workerPool: workerPoolLabel,
          outcome: "heartbeat_unavailable",
        });
        return;
      }

      try {
        await this.jobStore.completeJob(job.id, this.workerId);
      } catch (error) {
        markSpanError(span, error);

        console.error(
          `[worker:${this.workerId}] completion failed for job ${job.id}:`,
          getErrorMessage(error),
        );
        recordWorkerJobOutcome(performance.now() - startedAt, {
          jobType: job.type,
          workerPool: workerPoolLabel,
          outcome: "completion_error",
        });

        return;
      }

      markSpanSuccess(span);
      recordWorkerJobOutcome(performance.now() - startedAt, {
        jobType: job.type,
        workerPool: workerPoolLabel,
        outcome: "completed",
      });
    } finally {
      span.end();
    }
  }

  private async handleFailure(
    job: Job,
    error: unknown,
  ): Promise<"retried" | "failed"> {
    const errorMessage = getErrorMessage(error);
    if (isRetryableJobError(error)) {
      const delaySeconds = computeRetryDelay(
        this.retryDelaySeconds,
        job.attemptCount,
      );
      await this.jobStore.retryFailedJob(
        job.id,
        this.workerId,
        delaySeconds,
        errorMessage,
      );
      return "retried";
    } else {
      await this.jobStore.failJob(job.id, this.workerId, errorMessage);
      return "failed";
    }
  }
}
