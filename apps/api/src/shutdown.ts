export interface ApiShutdownDependencies {
  readonly drainServer: () => Promise<void>;
  readonly closeSecretsClient?: () => Promise<void> | void;
  readonly closeRedisClient: () => Promise<void>;
  readonly closePool: () => Promise<void>;
  readonly shutdownTelemetry: () => Promise<void>;
  readonly onExit: (exitCode: number) => void;
  readonly logError?: (message: string, error: unknown) => void;
}

/**
 * Creates an idempotent signal handler that marks the API server as draining,
 * closes WebSocket clients (code 1001) and drains HTTP connections within the
 * bounded timeout, closes Redis/PostgreSQL/Secrets clients, flushes telemetry,
 * and exits cleanly.
 */
export function createApiShutdownHandler(
  deps: ApiShutdownDependencies,
): () => Promise<void> {
  const logError = deps.logError ?? ((msg, err) => console.error(msg, err));
  let stopPromise: Promise<void> | undefined;

  return () => {
    if (stopPromise !== undefined) {
      return stopPromise;
    }

    stopPromise = (async () => {
      let exitCode = typeof process.exitCode === "number" ? process.exitCode : 0;

      try {
        await deps.drainServer();
      } catch (error: unknown) {
        logError("[api] HTTP/WebSocket drain failed:", error);
        exitCode = 1;
      }

      try {
        await deps.closeSecretsClient?.();
      } catch (error: unknown) {
        logError("[api] secrets client close failed:", error);
        exitCode = 1;
      }

      try {
        await deps.closeRedisClient();
      } catch (error: unknown) {
        logError("[api] redis client close failed:", error);
        exitCode = 1;
      }

      try {
        await deps.closePool();
      } catch (error: unknown) {
        logError("[api] database pool close failed:", error);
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
