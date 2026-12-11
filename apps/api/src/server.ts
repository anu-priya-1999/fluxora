import { shutdownTelemetry } from "./telemetry.ts";
import { closePool, getPool } from "@fluxora/db";
import { loadAuthConfig } from "./config.ts";
import { loadRootEnv } from "./env.ts";
import { createApiServer } from "./http/server.ts";
import { closeApiRedisClient, getApiRateLimiter } from "./rate-limit/redis.ts";

loadRootEnv();

const config = loadAuthConfig();
const rateLimiter = getApiRateLimiter();
const server = createApiServer({ rateLimiter });

await getPool().query("SELECT 1");

server.listen(config.port, "0.0.0.0", () => {
  console.log(`Fluxora API listening on port ${config.port}`);
});

function shutdown(): void {
  server.close(() => {
    void closeApiRedisClient()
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
