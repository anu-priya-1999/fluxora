import { readFileSync } from "node:fs";
import { createClient, type RedisClientType } from "redis";
import {
  recordRedisOperation,
  type RedisOperationName,
} from "@fluxora/observability/signals";

import type {
  RedisClient,
  RedisRateLimitIncrementResult,
  RedisSetOptions,
} from "./client.ts";

function classifyRedisError(error: unknown): string {
  if (error && typeof error === "object") {
    const candidate = error as { code?: unknown; name?: unknown };
    if (typeof candidate.code === "string" && candidate.code.trim().length > 0) {
      return candidate.code.trim();
    }
    if (typeof candidate.name === "string" && candidate.name.trim().length > 0) {
      return candidate.name.trim();
    }
  }
  return "UnknownError";
}

const RATE_LIMIT_INCREMENT_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
end
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
  ttl = tonumber(ARGV[1])
end
return {current, ttl}
`;

export class RedisTlsConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RedisTlsConfigurationError";
  }
}

export interface RedisAdapterOptions {
  url: string;
  ca?: string | Buffer | Array<string | Buffer> | undefined;
  requireTls?: boolean | undefined;
}

function loadRedisCaFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const inlineCa = env.REDIS_TLS_CA;
  if (inlineCa !== undefined) {
    const normalized = inlineCa.replace(/\\n/g, "\n").trim();
    if (normalized.length === 0 || !normalized.includes("BEGIN CERTIFICATE")) {
      throw new RedisTlsConfigurationError(
        "REDIS_TLS_CA must contain a valid PEM certificate.",
      );
    }
    return normalized;
  }

  const caPath = env.REDIS_TLS_CA_PATH?.trim();
  if (caPath !== undefined && caPath.length > 0) {
    let pem: string;
    try {
      pem = readFileSync(caPath, "utf8").trim();
    } catch {
      throw new RedisTlsConfigurationError(
        "Configured Redis TLS CA certificate file could not be read.",
      );
    }
    if (pem.length === 0 || !pem.includes("BEGIN CERTIFICATE")) {
      throw new RedisTlsConfigurationError(
        "Configured Redis TLS CA certificate file does not contain a valid PEM certificate.",
      );
    }
    return pem;
  }

  return undefined;
}

export function validateRedisConnectionUrl(
  rawUrl: string,
  options?: {
    requireTls?: boolean | undefined;
    env?: NodeJS.ProcessEnv | undefined;
  },
): { url: string; useTls: boolean } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new RedisTlsConfigurationError("Redis URL is required.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new RedisTlsConfigurationError("Redis URL is not a valid URL.");
  }

  if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
    throw new RedisTlsConfigurationError(
      "Redis URL must use redis:// or rediss:// protocol.",
    );
  }

  if (!parsed.hostname) {
    throw new RedisTlsConfigurationError("Redis URL must include a hostname.");
  }

  const rejectUnauthorizedParam = parsed.searchParams
    .get("rejectUnauthorized")
    ?.trim()
    .toLowerCase();
  if (rejectUnauthorizedParam === "false" || rejectUnauthorizedParam === "0") {
    throw new RedisTlsConfigurationError(
      "Redis TLS certificate verification cannot be disabled.",
    );
  }

  const env = options?.env ?? process.env;
  const isProduction = env.NODE_ENV?.trim().toLowerCase() === "production";
  if (isProduction && env.NODE_TLS_REJECT_UNAUTHORIZED?.trim() === "0") {
    throw new RedisTlsConfigurationError(
      "NODE_TLS_REJECT_UNAUTHORIZED=0 is prohibited in NODE_ENV=production.",
    );
  }
  const requireTls = isProduction || options?.requireTls === true;
  const useTls = parsed.protocol === "rediss:";

  if (requireTls && !useTls) {
    throw new RedisTlsConfigurationError(
      "Redis TLS (rediss://) is required in production.",
    );
  }

  return { url: trimmed, useTls };
}

export class RedisAdapter implements RedisClient {
  private readonly client: RedisClientType;

  constructor(options: RedisAdapterOptions) {
    const validated = validateRedisConnectionUrl(options.url, {
      requireTls: options.requireTls,
    });
    const ca = options.ca ?? (validated.useTls ? loadRedisCaFromEnv() : undefined);

    this.client = createClient({
      url: validated.url,
      ...(validated.useTls
        ? {
            socket: {
              tls: true,
              rejectUnauthorized: true,
              ...(ca !== undefined ? { ca } : {}),
            },
          }
        : {}),
    });

    this.client.on("error", (error: unknown) => {
      const errorName =
        error instanceof Error && error.name.trim().length > 0
          ? error.name.trim()
          : "UnknownError";
      const rawCode =
        typeof error === "object" && error !== null
          ? (error as { code?: unknown }).code
          : undefined;
      const errorCode =
        typeof rawCode === "string" && rawCode.trim().length > 0
          ? rawCode.trim()
          : "unknown";
      console.error("[redis] client error", { errorName, errorCode });
    });
  }

  private async ensureConnected(): Promise<void> {
    if (!this.client.isOpen) {
      await this.client.connect();
    }
  }

  private async executeMeasured<T>(
    operation: RedisOperationName,
    fn: () => Promise<T>,
  ): Promise<T> {
    const startedAt = performance.now();
    try {
      const result = await fn();
      recordRedisOperation(operation, "success", performance.now() - startedAt);
      return result;
    } catch (error) {
      recordRedisOperation(
        operation,
        "error",
        performance.now() - startedAt,
        classifyRedisError(error),
      );
      throw error;
    }
  }

  async get(key: string): Promise<string | null> {
    return this.executeMeasured("get", async () => {
      await this.ensureConnected();
      return this.client.get(key);
    });
  }

  async set(
    key: string,
    value: string,
    options?: RedisSetOptions,
  ): Promise<void> {
    await this.executeMeasured("set", async () => {
      await this.ensureConnected();

      await this.client.set(key, value, {
        ...(options?.ttlSeconds !== undefined
          ? { EX: options.ttlSeconds }
          : {}),
      });
    });
  }

  async delete(key: string): Promise<boolean> {
    return this.executeMeasured("delete", async () => {
      await this.ensureConnected();
      const result = await this.client.del(key);
      return result > 0;
    });
  }

  async setIfAbsent(
    key: string,
    value: string,
    options?: RedisSetOptions,
  ): Promise<boolean> {
    return this.executeMeasured("set_if_absent", async () => {
      await this.ensureConnected();

      const result = await this.client.set(key, value, {
        NX: true,
        ...(options?.ttlSeconds !== undefined
          ? { EX: options.ttlSeconds }
          : {}),
      });

      return result === "OK";
    });
  }

  async increment(key: string): Promise<number> {
    return this.executeMeasured("increment", async () => {
      await this.ensureConnected();
      return this.client.incr(key);
    });
  }

  async incrementWithWindow(
    key: string,
    windowSeconds: number,
  ): Promise<RedisRateLimitIncrementResult> {
    if (!Number.isInteger(windowSeconds) || windowSeconds <= 0) {
      throw new Error("windowSeconds must be a positive integer");
    }

    return this.executeMeasured("increment_with_window", async () => {
      await this.ensureConnected();
      const raw = await this.client.eval(RATE_LIMIT_INCREMENT_LUA, {
        keys: [key],
        arguments: [String(windowSeconds)],
      });

      if (!Array.isArray(raw) || raw.length < 2) {
        throw new Error("Unexpected Redis rate-limit script response");
      }

      const count = Number(raw[0]);
      const ttlSeconds = Math.max(1, Number(raw[1]));
      if (!Number.isFinite(count) || !Number.isFinite(ttlSeconds)) {
        throw new Error("Invalid numeric Redis rate-limit script response");
      }

      return {
        count,
        ttlSeconds,
      };
    });
  }

  async expire(key: string, ttlSeconds: number): Promise<boolean> {
    return this.executeMeasured("expire", async () => {
      await this.ensureConnected();

      const result = await this.client.expire(key, ttlSeconds);
      return result > 0;
    });
  }

  async ping(): Promise<boolean> {
    return this.executeMeasured("ping", async () => {
      await this.ensureConnected();
      const result = await this.client.ping();
      return result === "PONG";
    });
  }

  async close(): Promise<void> {
    if (this.client.isOpen) {
      await this.client.close();
    }
  }
}
