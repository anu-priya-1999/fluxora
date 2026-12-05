import { isMainThread, parentPort, workerData } from "node:worker_threads";

import {
  closePool,
  configurePool,
  JobLeaseLostError,
  renewJobLease,
} from "@fluxora/db";

export interface LeaseHeartbeatWorkerData {
  readonly jobId: string;
  readonly workerId: string;
  readonly leaseSeconds: number;
  readonly intervalMs: number;
  readonly databaseUrl: string;
  readonly databaseRole?: string;
}

export type LeaseHeartbeatMessage =
  | {
      readonly type: "renewed";
      readonly leaseExpiresAt: string | null;
    }
  | {
      readonly type: "lease_lost";
      readonly message: string;
    }
  | {
      readonly type: "renewal_error";
      readonly message: string;
    };

export interface LeaseHeartbeatControllerDeps {
  readonly renewJobLease: (
    jobId: string,
    workerId: string,
    leaseSeconds: number,
  ) => Promise<{ readonly leaseExpiresAt: Date | null }>;
  readonly closePool: () => Promise<void>;
  readonly postMessage: (message: LeaseHeartbeatMessage) => void;
  readonly closePort: () => void;
  readonly setIntervalFn?: typeof setInterval;
  readonly clearIntervalFn?: typeof clearInterval;
}

export interface LeaseHeartbeatController {
  readonly start: () => void;
  readonly tick: () => Promise<void>;
  readonly shutdown: () => Promise<void>;
  readonly isStopped: () => boolean;
}

export function createLeaseHeartbeatController(
  data: Pick<
    LeaseHeartbeatWorkerData,
    "jobId" | "workerId" | "leaseSeconds" | "intervalMs"
  >,
  deps: LeaseHeartbeatControllerDeps,
): LeaseHeartbeatController {
  const setIntervalFn = deps.setIntervalFn ?? setInterval;
  const clearIntervalFn = deps.clearIntervalFn ?? clearInterval;

  let stopped = false;
  let inFlightPromise: Promise<void> | null = null;
  let shutdownPromise: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  function stopTimer(): void {
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
  }

  function shutdown(): Promise<void> {
    stopped = true;
    stopTimer();

    if (shutdownPromise !== null) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      if (inFlightPromise !== null) {
        await inFlightPromise.catch(() => {});
      }
      await deps.closePool().catch(() => {});
      deps.closePort();
    })();

    return shutdownPromise;
  }

  async function tick(): Promise<void> {
    if (stopped || inFlightPromise !== null) {
      return;
    }

    let lostLease = false;

    const currentRun = (async () => {
      try {
        const updated = await deps.renewJobLease(
          data.jobId,
          data.workerId,
          data.leaseSeconds,
        );
        if (!stopped) {
          deps.postMessage({
            type: "renewed",
            leaseExpiresAt: updated.leaseExpiresAt?.toISOString() ?? null,
          });
        }
      } catch (error: unknown) {
        if (stopped) {
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        const isLeaseLost =
          error instanceof JobLeaseLostError ||
          (error instanceof Error && error.name === "JobLeaseLostError");

        if (isLeaseLost) {
          stopped = true;
          stopTimer();
          lostLease = true;
          deps.postMessage({ type: "lease_lost", message });
        } else {
          deps.postMessage({ type: "renewal_error", message });
        }
      } finally {
        inFlightPromise = null;
      }
    })();

    inFlightPromise = currentRun;
    await currentRun;

    if (lostLease) {
      // Trigger shutdown after currentRun has settled and cleared inFlightPromise,
      // preventing shutdown() from awaiting its own in-flight renewal promise.
      await shutdown();
    }
  }

  function start(): void {
    if (stopped || timer !== null) {
      return;
    }
    timer = setIntervalFn(() => {
      void tick();
    }, data.intervalMs);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as NodeJS.Timeout).unref();
    }
  }

  return {
    start,
    tick,
    shutdown,
    isStopped: () => stopped,
  };
}

if (!isMainThread && parentPort !== null) {
  const port = parentPort;
  const data = workerData as LeaseHeartbeatWorkerData;

  if (
    typeof data.databaseUrl !== "string" ||
    data.databaseUrl.trim().length === 0
  ) {
    throw new Error(
      "Lease heartbeat worker requires an explicit worker databaseUrl.",
    );
  }

  if (data.databaseRole !== undefined) {
    process.env.FLUXORA_DATABASE_ROLE = data.databaseRole;
  }
  configurePool(data.databaseUrl);

  const controller = createLeaseHeartbeatController(data, {
    renewJobLease,
    closePool,
    postMessage: (msg) => {
      port.postMessage(msg);
    },
    closePort: () => {
      port.close();
    },
  });

  port.on("message", (msg: unknown) => {
    if (msg === "stop") {
      void controller.shutdown();
    }
  });

  controller.start();
}
