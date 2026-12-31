import { shutdownTelemetry } from "./telemetry.ts";
import { closePool, getPool } from "@fluxora/db";
import { bootstrapSecretsClient } from "@fluxora/infrastructure";
import { configureClerkSecretKey } from "./auth/clerk.ts";
import { loadAuthConfigFromSecrets } from "./config.ts";
import { loadRootEnv } from "./env.ts";
import {
  loadGithubAppConfigFromSecrets,
  loadGithubWebhookSecretFromSecrets,
} from "./github/config.ts";
import { createApiServer } from "./http/server.ts";
import { closeApiRedisClient, getApiRateLimiter } from "./rate-limit/redis.ts";
import { establishApiServiceIdentity } from "./runtime-identity.ts";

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

server.listen(config.port, "0.0.0.0", () => {
  console.log(`Fluxora API listening on port ${config.port}`);
});

function shutdown(): void {
  server.close(() => {
    void Promise.resolve(secretsClient.close?.())
      .then(() => closeApiRedisClient())
      .then(() => closePool())
      .then(() => shutdownTelemetry())
      .catch((error: unknown) => {
        console.error("[observability] shutdown failed:", error);
      })
      .finally(() => {
        process.exit(0);
      });
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
