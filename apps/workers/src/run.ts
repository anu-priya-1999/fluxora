import { shutdownTelemetry } from "./telemetry.ts";

import {
  closePool,
  configurePool,
  getPool,
  getWorkerPoolDatabaseUrl,
  hasReadReplicaPool,
  startReadReplicaHealthMonitor,
  verifyWorkerDatabaseIdentity,
} from "@fluxora/db";
import { bootstrapSecretsClient } from "@fluxora/infrastructure";

import { loadRootEnv } from "./env.ts";
import { loadGithubAppConfigFromSecrets } from "./github/config.ts";
import { createDefaultJobHandlers } from "./handlers.ts";
import {
  resolveWorkerHealthPort,
  startWorkerHealthServer,
} from "./health.ts";
import { establishWorkerServiceIdentity, loadWorkerPool } from "./pools.ts";
import { createWorkerShutdownHandler } from "./shutdown.ts";
import { JobWorker } from "./worker.ts";

loadRootEnv();

const workerPool = loadWorkerPool();
if (process.env.FLUXORA_DATABASE_ROLE?.trim()) {
  throw new Error(
    `Security violation: FLUXORA_DATABASE_ROLE cannot be set for worker pool "${workerPool}".`,
  );
}
establishWorkerServiceIdentity(workerPool);

const workerDatabaseUrl = getWorkerPoolDatabaseUrl(workerPool);
configurePool(workerDatabaseUrl);

const workerId =
  process.env.FLUXORA_WORKER_ID?.trim() ||
  `fluxora-worker-${workerPool}-${process.pid}`;

const secretsClient =
  workerPool === "ingest" || workerPool === "ai"
    ? bootstrapSecretsClient()
    : undefined;

const githubAppConfig =
  workerPool === "ingest" && secretsClient !== undefined
    ? await loadGithubAppConfigFromSecrets({ secretsClient })
    : undefined;

const worker = new JobWorker({
  workerId,
  workerPool,
  handlers: createDefaultJobHandlers({
    pool: workerPool,
    ...(secretsClient !== undefined ? { secretsClient } : {}),
    ...(githubAppConfig !== undefined ? { githubAppConfig } : {}),
  }),
  databaseUrl: workerDatabaseUrl,
});

await verifyWorkerDatabaseIdentity(getPool(), workerPool);

const replicaHealthMonitor = hasReadReplicaPool()
  ? startReadReplicaHealthMonitor()
  : undefined;

const shutdown = new AbortController();

const healthPort = resolveWorkerHealthPort();
const healthServer =
  healthPort !== undefined
    ? await startWorkerHealthServer({
        port: healthPort,
        host: process.env.WORKER_HEALTH_HOST?.trim() || "127.0.0.1",
        workerId,
        workerPool,
        isDraining: () => shutdown.signal.aborted,
        checkDb: async () => {
          await getPool().query("SELECT 1");
        },
      })
    : undefined;

const workerRunPromise = worker.run(shutdown.signal).catch((error: unknown) => {
  console.error("[worker] stopped:", error);
  process.exitCode = 1;
});

const stop = createWorkerShutdownHandler({
  abortController: shutdown,
  workerRunPromise,
  ...(healthServer !== undefined
    ? { closeHealthServer: () => healthServer.close() }
    : {}),
  closePool: async () => {
    await replicaHealthMonitor?.stop();
    await closePool();
  },
  ...(secretsClient !== undefined
    ? { closeSecretsClient: () => secretsClient.close() }
    : {}),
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
