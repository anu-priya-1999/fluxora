export type RateLimitPolicyName =
  | "chat_query"
  | "repository_connect"
  | "impact_analysis"
  | "simulation_run"
  | "telemetry_ingest"
  | "graph_query"
  | "cost_read";

export interface RateLimitRule {
  readonly maxRequests: number;
  readonly windowSeconds: number;
}

export type RateLimitConfig = Readonly<Record<RateLimitPolicyName, RateLimitRule>>;

/**
 * Conservative default per-organization rate limits for expensive API routes.
 * All policies use a 60-second fixed window unless overridden by environment config.
 */
export const DEFAULT_RATE_LIMIT_CONFIG: RateLimitConfig = Object.freeze({
  chat_query: { maxRequests: 20, windowSeconds: 60 },
  repository_connect: { maxRequests: 10, windowSeconds: 60 },
  impact_analysis: { maxRequests: 20, windowSeconds: 60 },
  simulation_run: { maxRequests: 30, windowSeconds: 60 },
  telemetry_ingest: { maxRequests: 120, windowSeconds: 60 },
  graph_query: { maxRequests: 120, windowSeconds: 60 },
  cost_read: { maxRequests: 60, windowSeconds: 60 },
});

const POLICY_NAMES: readonly RateLimitPolicyName[] = [
  "chat_query",
  "repository_connect",
  "impact_analysis",
  "simulation_run",
  "telemetry_ingest",
  "graph_query",
  "cost_read",
];

function parsePositiveIntEnv(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
): number {
  const raw = env[key];
  if (raw === undefined || raw.trim().length === 0) {
    return fallback;
  }

  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${key} must be a positive integer`);
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${key} must be a positive integer`);
  }

  return parsed;
}

export function loadRateLimitConfig(
  env: NodeJS.ProcessEnv = process.env,
): RateLimitConfig {
  const entries: Partial<Record<RateLimitPolicyName, RateLimitRule>> = {};

  for (const policy of POLICY_NAMES) {
    const defaults = DEFAULT_RATE_LIMIT_CONFIG[policy];
    const upper = policy.toUpperCase();
    entries[policy] = {
      maxRequests: parsePositiveIntEnv(
        env,
        `FLUXORA_RATE_LIMIT_${upper}_MAX`,
        defaults.maxRequests,
      ),
      windowSeconds: parsePositiveIntEnv(
        env,
        `FLUXORA_RATE_LIMIT_${upper}_WINDOW_SECONDS`,
        defaults.windowSeconds,
      ),
    };
  }

  return Object.freeze(entries as Record<RateLimitPolicyName, RateLimitRule>);
}
