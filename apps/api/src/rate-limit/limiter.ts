import type { ServerResponse } from "node:http";

import { rateLimitKey, type RedisClient } from "@fluxora/infrastructure";
import { recordRateLimitDecision } from "@fluxora/observability";

import {
  DEFAULT_RATE_LIMIT_CONFIG,
  type RateLimitConfig,
  type RateLimitPolicyName,
} from "./policy.ts";

export interface RateLimitDecision {
  readonly policy: RateLimitPolicyName;
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetEpochSeconds: number;
  readonly retryAfterSeconds: number;
  readonly windowSeconds: number;
}

export class RateLimitUnavailableError extends Error {
  readonly code = "rate_limiter_unavailable";

  constructor(message = "Rate limit enforcement infrastructure is unavailable.") {
    super(message);
    this.name = "RateLimitUnavailableError";
  }
}

export interface OrganizationRateLimiterOptions {
  readonly redis: RedisClient;
  readonly config?: RateLimitConfig | undefined;
  readonly nowMs?: (() => number) | undefined;
}

export class OrganizationRateLimiter {
  private readonly redis: RedisClient;
  private readonly config: RateLimitConfig;
  private readonly nowMs: () => number;

  constructor(options: OrganizationRateLimiterOptions) {
    this.redis = options.redis;
    this.config = options.config ?? DEFAULT_RATE_LIMIT_CONFIG;
    this.nowMs = options.nowMs ?? Date.now;
  }

  async check(
    organizationId: string,
    policy: RateLimitPolicyName,
  ): Promise<RateLimitDecision> {
    const rule = this.config[policy];
    const key = rateLimitKey(organizationId, policy);

    let result: { count: number; ttlSeconds: number };
    try {
      result = await this.redis.incrementWithWindow(key, rule.windowSeconds);
    } catch (error) {
      recordRateLimitDecision(policy, "error");
      throw new RateLimitUnavailableError(
        error instanceof Error
          ? `Rate limiter Redis error: ${error.message}`
          : "Rate limit enforcement infrastructure is unavailable.",
      );
    }

    const allowed = result.count <= rule.maxRequests;
    const remaining = Math.max(0, rule.maxRequests - result.count);
    const retryAfterSeconds = Math.max(1, result.ttlSeconds);
    const resetEpochSeconds =
      Math.floor(this.nowMs() / 1000) + retryAfterSeconds;

    recordRateLimitDecision(policy, allowed ? "allowed" : "rejected");

    return {
      policy,
      allowed,
      limit: rule.maxRequests,
      remaining,
      resetEpochSeconds,
      retryAfterSeconds,
      windowSeconds: rule.windowSeconds,
    };
  }

  async ping(): Promise<boolean> {
    return this.redis.ping();
  }
}

export function applyRateLimitHeaders(
  res: ServerResponse,
  decision: RateLimitDecision,
): void {
  if (typeof res.setHeader !== "function") {
    return;
  }
  res.setHeader("x-ratelimit-limit", String(decision.limit));
  res.setHeader("x-ratelimit-remaining", String(decision.remaining));
  res.setHeader("x-ratelimit-reset", String(decision.resetEpochSeconds));
  res.setHeader(
    "x-ratelimit-policy",
    `${decision.limit};w=${decision.windowSeconds}`,
  );
  if (!decision.allowed) {
    res.setHeader("retry-after", String(decision.retryAfterSeconds));
  }
}

export interface EnforceRateLimitOptions {
  readonly res: ServerResponse;
  readonly organizationId: string;
  readonly policy: RateLimitPolicyName;
  readonly limiter: OrganizationRateLimiter | undefined;
  readonly sendJson: (res: ServerResponse, statusCode: number, body: unknown) => void;
  readonly mode?: "standard" | "otlp" | undefined;
}

/**
 * Enforces per-organization rate limiting for a resolved tenant.
 * Returns `true` when the request may proceed, or `false` after writing
 * the 429 or 503 fail-closed response.
 */
export async function enforceOrganizationRateLimit(
  options: EnforceRateLimitOptions,
): Promise<boolean> {
  const { res, organizationId, policy, limiter, sendJson, mode = "standard" } =
    options;

  if (!limiter) {
    recordRateLimitDecision(policy, "error");
    if (mode === "otlp") {
      sendJson(res, 503, {
        code: 14,
        message: "Rate limit enforcement infrastructure is unavailable.",
      });
    } else {
      sendJson(res, 503, {
        error: {
          code: "rate_limiter_unavailable",
          message: "Rate limit enforcement infrastructure is unavailable.",
        },
      });
    }
    return false;
  }

  try {
    const decision = await limiter.check(organizationId, policy);
    applyRateLimitHeaders(res, decision);

    if (!decision.allowed) {
      if (mode === "otlp") {
        sendJson(res, 429, {
          code: 8,
          message: "Organization rate limit exceeded.",
        });
      } else {
        sendJson(res, 429, {
          error: {
            code: "rate_limit_exceeded",
            message: "Organization rate limit exceeded. Please retry later.",
            retry_after_seconds: decision.retryAfterSeconds,
          },
        });
      }
      return false;
    }

    return true;
  } catch (error) {
    if (error instanceof RateLimitUnavailableError) {
      if (mode === "otlp") {
        sendJson(res, 503, {
          code: 14,
          message: "Rate limit enforcement infrastructure is unavailable.",
        });
      } else {
        sendJson(res, 503, {
          error: {
            code: "rate_limiter_unavailable",
            message: "Rate limit enforcement infrastructure is unavailable.",
          },
        });
      }
      return false;
    }
    throw error;
  }
}
