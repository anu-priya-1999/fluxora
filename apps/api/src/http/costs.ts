import type { IncomingMessage, ServerResponse } from "node:http";
import type pg from "pg";

import {
  CostQueryValidationError,
  getOrganizationCostSummary,
  getPool,
  getUserById,
  provisionGithubUser,
  UserNotFoundError,
} from "@fluxora/db";
import {
  COST_DASHBOARD_PATH,
  isCanonicalGithubId,
  type User,
} from "@fluxora/shared-types";

import {
  authenticateClerkToken,
  getClerkGithubIdentity,
  type ClerkGithubIdentity,
} from "../auth/clerk.ts";
import { ADMIN_ROLES, hasAllowedRole } from "../auth/rbac.ts";
import { redactForLog } from "../github/redact.ts";
import {
  enforceOrganizationRateLimit,
  type OrganizationRateLimiter,
} from "../rate-limit/limiter.ts";
import { getApiRateLimiter } from "../rate-limit/redis.ts";

const DEFAULT_COST_PERIOD_DAYS = 30;
const MAX_COST_PERIOD_DAYS = 366;

export function isCostDashboardPath(path: string): boolean {
  return path === COST_DASHBOARD_PATH;
}

export interface CostDashboardHandlerDependencies {
  authenticateClerkToken?: (authorization: string | undefined) => Promise<string>;
  getClerkGithubIdentity?: (clerkUserId: string) => Promise<ClerkGithubIdentity>;
  provisionGithubUser?: typeof provisionGithubUser;
  getUserById?: typeof getUserById;
  getOrganizationCostSummary?: typeof getOrganizationCostSummary;
  pool?: pg.Pool;
  rateLimiter?: OrganizationRateLimiter;
  now?: (() => Date) | undefined;
}

export class CostPeriodValidationError extends Error {
  readonly code = "invalid_request";

  constructor(message: string) {
    super(message);
    this.name = "CostPeriodValidationError";
  }
}

export function parseCostPeriodQuery(
  url: URL,
  now: Date = new Date(),
): { from: Date; to: Date } {
  const toRaw = url.searchParams.get("to");
  const fromRaw = url.searchParams.get("from");
  const daysRaw = url.searchParams.get("days");

  let to = now;
  if (toRaw !== null && toRaw.trim().length > 0) {
    const parsedTo = new Date(toRaw.trim());
    if (Number.isNaN(parsedTo.getTime())) {
      throw new CostPeriodValidationError("Query parameter 'to' must be a valid ISO date.");
    }
    to = parsedTo;
  }

  let from: Date;
  if (fromRaw !== null && fromRaw.trim().length > 0) {
    const parsedFrom = new Date(fromRaw.trim());
    if (Number.isNaN(parsedFrom.getTime())) {
      throw new CostPeriodValidationError("Query parameter 'from' must be a valid ISO date.");
    }
    from = parsedFrom;
  } else {
    let days = DEFAULT_COST_PERIOD_DAYS;
    if (daysRaw !== null && daysRaw.trim().length > 0) {
      if (!/^\d+$/.test(daysRaw.trim())) {
        throw new CostPeriodValidationError("Query parameter 'days' must be a positive integer.");
      }
      days = Number(daysRaw.trim());
      if (!Number.isSafeInteger(days) || days < 1 || days > MAX_COST_PERIOD_DAYS) {
        throw new CostPeriodValidationError(
          `Query parameter 'days' must be between 1 and ${MAX_COST_PERIOD_DAYS}.`,
        );
      }
    }
    from = new Date(to.getTime() - days * 86_400_000);
  }

  if (from.getTime() >= to.getTime()) {
    throw new CostPeriodValidationError("'from' must be strictly earlier than 'to'.");
  }

  const diffDays = (to.getTime() - from.getTime()) / 86_400_000;
  if (diffDays > MAX_COST_PERIOD_DAYS) {
    throw new CostPeriodValidationError(
      `Date range cannot exceed ${MAX_COST_PERIOD_DAYS} days.`,
    );
  }

  return { from, to };
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

function logUnexpectedCostError(error: unknown): void {
  if (!(error instanceof Error)) {
    console.error("unexpected cost dashboard error");
    return;
  }
  console.error(redactForLog(error.message));
}

export async function handleGetOrganizationCosts(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  sendJson: (res: ServerResponse, statusCode: number, body: unknown) => void,
  deps?: CostDashboardHandlerDependencies,
): Promise<void> {
  const verifyClerk = deps?.authenticateClerkToken ?? authenticateClerkToken;
  const getIdentity = deps?.getClerkGithubIdentity ?? getClerkGithubIdentity;
  const provision = deps?.provisionGithubUser ?? provisionGithubUser;
  const getUser = deps?.getUserById ?? getUserById;
  const fetchCosts = deps?.getOrganizationCostSummary ?? getOrganizationCostSummary;
  const pool = deps?.pool ?? getPool();

  let clerkUserId: string;
  try {
    clerkUserId = await verifyClerk(headerValue(req.headers.authorization));
  } catch {
    sendJson(res, 401, {
      error: {
        code: "invalid_session",
        message: "Authentication required.",
      },
    });
    return;
  }

  const identity = await getIdentity(clerkUserId);
  if (!identity.ok) {
    sendJson(res, 403, {
      error: {
        code: identity.code,
        message: identity.message,
      },
    });
    return;
  }

  const numericGithubId = Number(identity.githubUserId);
  if (
    !isCanonicalGithubId(identity.githubUserId) ||
    !Number.isSafeInteger(numericGithubId)
  ) {
    sendJson(res, 403, {
      error: {
        code: "github_account_required",
        message: "A connected GitHub account is required.",
      },
    });
    return;
  }

  let user: User;
  try {
    const provisioned = await provision(pool, {
      githubUserId: numericGithubId,
      email: identity.email,
      organizationName: identity.organizationName,
    });
    user = await getUser(pool, provisioned.organizationId, provisioned.id);
    if (!hasAllowedRole(user.role, ADMIN_ROLES)) {
      sendJson(res, 403, {
        error: {
          code: "insufficient_role",
          message: "Only organization owners or admins can view organization cost details.",
        },
      });
      return;
    }
  } catch (error) {
    if (error instanceof UserNotFoundError) {
      sendJson(res, 403, {
        error: {
          code: "tenant_session_rejected",
          message: "The account could not be loaded for this organization.",
        },
      });
      return;
    }
    logUnexpectedCostError(error);
    sendJson(res, 500, {
      error: {
        code: "internal_error",
        message: "Internal server error.",
      },
    });
    return;
  }

  const allowed = await enforceOrganizationRateLimit({
    res,
    organizationId: user.organizationId,
    policy: "cost_read",
    limiter: deps?.rateLimiter ?? getApiRateLimiter(),
    sendJson,
  });
  if (!allowed) {
    return;
  }

  let period: { from: Date; to: Date };
  try {
    const now = deps?.now ? deps.now() : new Date();
    period = parseCostPeriodQuery(url, now);
  } catch (error) {
    if (error instanceof CostPeriodValidationError) {
      sendJson(res, 400, {
        error: {
          code: error.code,
          message: error.message,
        },
      });
      return;
    }
    throw error;
  }

  try {
    const summary = await fetchCosts(pool, {
      organizationId: user.organizationId,
      from: period.from,
      to: period.to,
    });
    sendJson(res, 200, summary);
  } catch (error) {
    if (error instanceof CostQueryValidationError) {
      sendJson(res, 400, {
        error: {
          code: error.code,
          message: error.message,
        },
      });
      return;
    }
    logUnexpectedCostError(error);
    sendJson(res, 500, {
      error: {
        code: "internal_error",
        message: "Internal server error.",
      },
    });
  }
}
