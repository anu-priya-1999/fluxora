export interface RedisSetOptions {
  ttlSeconds?: number;
}

export interface RedisRateLimitIncrementResult {
  readonly count: number;
  readonly ttlSeconds: number;
}

export interface RedisClient {
  get(key: string): Promise<string | null>;

  set(
    key: string,
    value: string,
    options?: RedisSetOptions,
  ): Promise<void>;

  delete(key: string): Promise<boolean>;

  setIfAbsent(
    key: string,
    value: string,
    options?: RedisSetOptions,
  ): Promise<boolean>;

  increment(key: string): Promise<number>;

  /**
   * Atomically increments a counter key and ensures a fixed-window TTL is set
   * on creation without an INCR/EXPIRE race.
   */
  incrementWithWindow(
    key: string,
    windowSeconds: number,
  ): Promise<RedisRateLimitIncrementResult>;

  expire(key: string, ttlSeconds: number): Promise<boolean>;

  ping(): Promise<boolean>;

  close(): Promise<void>;
}