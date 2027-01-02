import { shutdownTelemetry } from "./telemetry.ts";
import {
  closePool,
  getPool,
  hasReadReplicaPool,
  startJobQueueMonitor,
  startReadReplicaHealthMonitor,
} from "@fluxora/db";
import { bootstrapSecretsClient } from "@fluxora/infrastructure";
import { configureClerkSecretKey } from "./auth/clerk.ts";
import { loadAuthConfigFromSecrets } from "./config.ts";
import { loadRootEnv } from "./env.ts";
import {
  loadGithubAppConfigFromSecrets,
  loadGithubWebhookSecretFromSecrets,
} from "./github/config.ts";
import {
  createApiServer,
  DEFAULT_API_DRAIN_TIMEOUT_MS,
  drainApiServer,
} from "./http/server.ts";
import { closeApiRedisClient, getApiRateLimiter } from "./rate-limit/redis.ts";
import { establishApiServiceIdentity } from "./runtime-identity.ts";
import { createApiShutdownHandler } from "./shutdown.ts";

loadRootEnv();
establishApiServiceIdentity();

const secretsClient = bootstrapSecretsClient();
const config = await loadAuthConfigFromSecrets(secretsClient);
if (config.clerkSecretKey) {
  configureClerkSecretKey(config.clerkSecretKey);
}
const githubAppConfig = await loadGithubAppConfigFromSecrets({ secretsClient });
const githubWebhookSecret =
  githubAppConfig?.webhookSecret ??
  (await loadGithubWebhookSecretFromSecrets({ secretsClient }));
const rateLimiter = getApiRateLimiter();
const server = createApiServer({
  rateLimiter,
  githubAppConfig,
  ...(githubWebhookSecret !== undefined
    ? { githubWebhookDeps: { getWebhookSecret: () => githubWebhookSecret } }
    : {}),
});

await getPool().query("SELECT 1");

const jobQueueMonitor = startJobQueueMonitor();
const replicaHealthMonitor = hasReadReplicaPool()
  ? startReadReplicaHealthMonitor()
  : undefined;

server.listen(config.port, "0.0.0.0", () => {
  console.log(`Fluxora API listening on port ${config.port}`);
});

const shutdown = createApiShutdownHandler({
  drainServer: async () => {
    await Promise.all([
      jobQueueMonitor.stop(),
      replicaHealthMonitor?.stop() ?? Promise.resolve(),
    ]);
    await drainApiServer(server, {
      drainTimeoutMs: DEFAULT_API_DRAIN_TIMEOUT_MS,
    });
  },
  closeSecretsClient: () => secretsClient.close?.(),
  closeRedisClient: closeApiRedisClient,
  closePool,
  shutdownTelemetry,
  onExit: (exitCode) => {
    process.exit(exitCode);
  },
});

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
