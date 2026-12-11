import { shutdownTelemetry } from "./telemetry.ts";

import {
  closePool,
  configurePool,
  getPool,
  getWorkerDatabaseUrl,
} from "@fluxora/db";

import { loadRootEnv } from "./env.ts";
import { createDefaultJobHandlers } from "./handlers.ts";
import { createWorkerShutdownHandler } from "./shutdown.ts";
import { JobWorker } from "./worker.ts";

loadRootEnv();

const workerDatabaseUrl = getWorkerDatabaseUrl();
configurePool(workerDatabaseUrl);

const workerId =
  process.env.FLUXORA_WORKER_ID?.trim() ||
  `fluxora-worker-${process.pid}`;

const worker = new JobWorker({
  workerId,
  handlers: createDefaultJobHandlers(),
  databaseUrl: workerDatabaseUrl,
});

await getPool().query("SELECT 1");

const shutdown = new AbortController();

const workerRunPromise = worker.run(shutdown.signal).catch((error: unknown) => {
  console.error("[worker] stopped:", error);
  process.exitCode = 1;
});

const stop = createWorkerShutdownHandler({
  abortController: shutdown,
  workerRunPromise,
  closePool,
  shutdownTelemetry,
  onExit: (exitCode) => {
    process.exit(exitCode);
  },
});

process.on("SIGINT", () => {
  void stop();
});
process.on("SIGTERM", () => {
  void stop();
});
