import {
  InMemoryRedisAdapter,
  RedisAdapter,
  type RedisClient,
} from "@fluxora/infrastructure";

import { OrganizationRateLimiter } from "./limiter.ts";
import { loadRateLimitConfig } from "./policy.ts";

let sharedRedisClient: RedisClient | null = null;
let sharedRateLimiter: OrganizationRateLimiter | null = null;

export function createApiRedisClient(
  env: NodeJS.ProcessEnv = process.env,
): RedisClient {
  const redisUrl = env.REDIS_URL?.trim();
  if (redisUrl && redisUrl.length > 0) {
    return new RedisAdapter({ url: redisUrl });
  }

  if (env.NODE_ENV === "production") {
    throw new Error(
      "REDIS_URL is required in production for shared per-organization rate limiting.",
    );
  }

  return new InMemoryRedisAdapter();
}

export function getApiRateLimiter(
  env: NodeJS.ProcessEnv = process.env,
): OrganizationRateLimiter {
  if (sharedRateLimiter === null) {
    sharedRedisClient ??= createApiRedisClient(env);
    sharedRateLimiter = new OrganizationRateLimiter({
      redis: sharedRedisClient,
      config: loadRateLimitConfig(env),
    });
  }
  return sharedRateLimiter;
}

export async function closeApiRedisClient(): Promise<void> {
  const client = sharedRedisClient;
  sharedRedisClient = null;
  sharedRateLimiter = null;
  if (client !== null) {
    await client.close();
  }
}
