export interface WorkerShutdownDependencies {
  readonly abortController: AbortController;
  readonly workerRunPromise: Promise<void>;
  readonly closeHealthServer?: () => Promise<void> | void;
  readonly closePool: () => Promise<void>;
  readonly closeSecretsClient?: () => Promise<void> | void;
  readonly shutdownTelemetry: () => Promise<void>;
  readonly onExit: (exitCode: number) => void;
  readonly logError?: (message: string, error: unknown) => void;
}

/**
 * Creates an idempotent signal handler that aborts the worker loop, waits for
 * in-flight job settlement, drains PostgreSQL pools, flushes OpenTelemetry
 * telemetry, and exits without duplicate signal execution or unhandled promises.
 */
export function createWorkerShutdownHandler(
  deps: WorkerShutdownDependencies,
): () => Promise<void> {
  const logError = deps.logError ?? ((msg, err) => console.error(msg, err));
  let stopPromise: Promise<void> | undefined;

  return () => {
    if (stopPromise !== undefined) {
      return stopPromise;
    }

    deps.abortController.abort();

    stopPromise = (async () => {
      let exitCode = typeof process.exitCode === "number" ? process.exitCode : 0;

      try {
        await deps.workerRunPromise;
      } catch (error: unknown) {
        logError("[worker] stopped with error during shutdown:", error);
        exitCode = 1;
      }

      try {
        await deps.closeHealthServer?.();
      } catch (error: unknown) {
        logError("[worker] health server close failed:", error);
        exitCode = 1;
      }

      try {
        await deps.closeSecretsClient?.();
      } catch (error: unknown) {
        logError("[worker] secrets client close failed:", error);
        exitCode = 1;
      }

      try {
        await deps.closePool();
      } catch (error: unknown) {
        logError("[worker] database pool close failed:", error);
        exitCode = 1;
      }

      try {
        await deps.shutdownTelemetry();
      } catch (error: unknown) {
        logError("[observability] shutdown failed:", error);
        exitCode = 1;
      }

      deps.onExit(exitCode);
    })();

    return stopPromise;
  };
}
