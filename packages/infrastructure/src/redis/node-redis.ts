import { createClient, type RedisClientType } from "redis";

import type {
  RedisClient,
  RedisRateLimitIncrementResult,
  RedisSetOptions,
} from "./client.ts";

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

export interface RedisAdapterOptions {
  url: string;
}

export class RedisAdapter implements RedisClient {
  private readonly client: RedisClientType;

  constructor(options: RedisAdapterOptions) {
    if (!options.url.trim()) {
      throw new Error("Redis URL is required");
    }

    this.client = createClient({
      url: options.url,
    });

    this.client.on("error", (error) => {
      console.error("[redis] client error", error);
    });
  }

  private async ensureConnected(): Promise<void> {
    if (!this.client.isOpen) {
      await this.client.connect();
    }
  }

  async get(key: string): Promise<string | null> {
    await this.ensureConnected();
    return this.client.get(key);
  }

  async set(
    key: string,
    value: string,
    options?: RedisSetOptions,
  ): Promise<void> {
    await this.ensureConnected();

    await this.client.set(key, value, {
      ...(options?.ttlSeconds !== undefined ? { EX: options.ttlSeconds } : {}),
    });
  }

  async delete(key: string): Promise<boolean> {
    await this.ensureConnected();
    const result = await this.client.del(key);
    return result > 0;
  }

  async setIfAbsent(
    key: string,
    value: string,
    options?: RedisSetOptions,
  ): Promise<boolean> {
    await this.ensureConnected();

    const result = await this.client.set(key, value, {
      NX: true,
      ...(options?.ttlSeconds !== undefined ? { EX: options.ttlSeconds } : {}),
    });

    return result === "OK";
  }

  async increment(key: string): Promise<number> {
    await this.ensureConnected();
    return this.client.incr(key);
  }

  async incrementWithWindow(
    key: string,
    windowSeconds: number,
  ): Promise<RedisRateLimitIncrementResult> {
    if (!Number.isInteger(windowSeconds) || windowSeconds <= 0) {
      throw new Error("windowSeconds must be a positive integer");
    }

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
  }

  async expire(key: string, ttlSeconds: number): Promise<boolean> {
    await this.ensureConnected();

    const result = await this.client.expire(key, ttlSeconds);
    return result > 0;
  }

  async ping(): Promise<boolean> {
    await this.ensureConnected();
    const result = await this.client.ping();
    return result === "PONG";
  }

  async close(): Promise<void> {
    if (this.client.isOpen) {
      await this.client.close();
    }
  }
}
