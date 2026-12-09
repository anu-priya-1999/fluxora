import {
  emitDbRoutingLog,
  recordDbQuery,
  recordDbQueryLatency,
  recordDbReplicaFallback,
  recordDbRoutingError,
} from "@fluxora/observability/signals";
import type pg from "pg";

import { getReadReplicaPool } from "./pool.ts";
import {
  withTenant,
  withTenantReadOnly,
  type TenantScopedCallback,
} from "./tenant.ts";

export type ReadConsistency = "primary" | "eventual";
export type QueryTarget = "primary" | "replica";

export interface QueryRoutingOptions {
  /**
   * Explicit consistency requirement for the read operation.
   * Defaults to `"primary"` (strong consistency).
   */
  readonly consistency?: ReadConsistency | undefined;
  /**
   * Whether transient replica connection/availability errors may fall back
   * once to the primary pool. Defaults to `true` for `"eventual"` reads.
   */
  readonly allowPrimaryFallback?: boolean | undefined;
  /**
   * Bounded, low-cardinality operation identifier for observability metrics.
   */
  readonly operation?: string | undefined;
  /**
   * Optional explicit replica pool override (primarily for deterministic tests).
   */
  readonly replicaPool?: pg.Pool | undefined;
  /**
   * Optional explicit replica role override (primarily for deterministic tests).
   */
  readonly replicaRole?: string | null | undefined;
  /**
   * Optional AbortSignal for caller-requested cancellation.
   */
  readonly signal?: AbortSignal | undefined;
}

export interface RoutedQueryResult<T> {
  readonly result: T;
  readonly target: QueryTarget;
  readonly fellBackToPrimary: boolean;
  readonly fallbackReason?: string;
}

const TRANSIENT_PG_CODES = new Set([
  "08000", // connection_exception
  "08001", // sqlclient_unable_to_establish_sqlconnection
  "08003", // connection_does_not_exist
  "08004", // sqlserver_rejected_establishment_of_sqlconnection
  "08006", // connection_failure
  "40001", // serialization_failure (physical hot-standby recovery conflict)
  "53300", // too_many_connections
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
]);

const TRANSIENT_SYSTEM_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "EPIPE",
  "EAI_AGAIN",
]);

function extractErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export function isTransientReplicaError(error: unknown): boolean {
  const code = extractErrorCode(error);
  if (code !== undefined) {
    if (TRANSIENT_PG_CODES.has(code) || TRANSIENT_SYSTEM_CODES.has(code)) {
      return true;
    }
  }

  if (error instanceof Error) {
    const msg = error.message;
    if (
      msg.includes("Connection terminated unexpectedly") ||
      msg.includes("timeout exceeded when trying to connect") ||
      msg.includes("Cannot use a pool after calling end on the pool")
    ) {
      return true;
    }
  }

  return false;
}

function classifyReplicaError(error: unknown): string {
  const code = extractErrorCode(error);
  if (code !== undefined && (TRANSIENT_PG_CODES.has(code) || TRANSIENT_SYSTEM_CODES.has(code))) {
    return code;
  }
  if (error instanceof Error) {
    if (error.message.includes("timeout exceeded when trying to connect")) {
      return "connect_timeout";
    }
    if (error.message.includes("Connection terminated unexpectedly")) {
      return "connection_terminated";
    }
    if (code !== undefined) {
      return code;
    }
    return error.name || "error";
  }
  return "unknown_error";
}

/**
 * Executes a tenant-scoped read transaction against either the primary pool
 * or the configured read-replica pool based on explicit consistency options.
 *
 * - `"primary"` (default): always executes on `primaryPool` via `withTenant`.
 * - `"eventual"`: executes on `replicaPool ?? getReadReplicaPool()` inside
 *   an explicit `BEGIN READ ONLY` transaction via `withTenantReadOnly`.
 *   If no replica pool is configured, executes on `primaryPool`.
 *   On transient replica connection errors or physical standby recovery conflicts
 *   (`40001` in `BEGIN READ ONLY`), falls back at most once to `primaryPool`
 *   in a fresh transaction (unless `allowPrimaryFallback === false` or `signal`
 *   is aborted). Non-transient SQL/RLS/validation errors and caller
 *   cancellations are never retried on primary.
 */
export async function withRoutedTenantRead<T>(
  primaryPool: pg.Pool,
  organizationId: string,
  fn: TenantScopedCallback<T>,
  options?: QueryRoutingOptions,
): Promise<RoutedQueryResult<T>> {
  options?.signal?.throwIfAborted();

  const consistency: ReadConsistency = options?.consistency ?? "primary";
  const operation = options?.operation ?? "db.read";
  const allowPrimaryFallback = options?.allowPrimaryFallback ?? true;

  if (consistency === "primary") {
    const startedAt = performance.now();
    try {
      const result = await withTenant(primaryPool, organizationId, fn, {
        signal: options?.signal,
      });
      const latencyMs = Math.max(0, performance.now() - startedAt);
      recordDbQuery({ target: "primary", consistency: "primary", operation });
      recordDbQueryLatency(latencyMs, {
        target: "primary",
        consistency: "primary",
        operation,
      });
      return {
        result,
        target: "primary",
        fellBackToPrimary: false,
      };
    } catch (error) {
      recordDbRoutingError({
        target: "primary",
        error_type: classifyReplicaError(error),
        operation,
      });
      throw error;
    }
  }

  const replicaPool = options?.replicaPool ?? getReadReplicaPool();
  if (replicaPool === undefined) {
    const startedAt = performance.now();
    try {
      const result = await withTenant(primaryPool, organizationId, fn, {
        signal: options?.signal,
      });
      const latencyMs = Math.max(0, performance.now() - startedAt);
      recordDbQuery({
        target: "primary",
        consistency: "eventual",
        operation,
        reason: "replica_unconfigured",
      });
      recordDbQueryLatency(latencyMs, {
        target: "primary",
        consistency: "eventual",
        operation,
      });
      return {
        result,
        target: "primary",
        fellBackToPrimary: false,
      };
    } catch (error) {
      recordDbRoutingError({
        target: "primary",
        error_type: classifyReplicaError(error),
        operation,
      });
      throw error;
    }
  }

  const replicaStartedAt = performance.now();
  try {
    const result = await withTenantReadOnly(
      replicaPool,
      organizationId,
      fn,
      {
        ...(options?.replicaRole !== undefined
          ? { role: options.replicaRole }
          : {}),
        ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      },
    );
    const latencyMs = Math.max(0, performance.now() - replicaStartedAt);
    recordDbQuery({
      target: "replica",
      consistency: "eventual",
      operation,
    });
    recordDbQueryLatency(latencyMs, {
      target: "replica",
      consistency: "eventual",
      operation,
    });
    return {
      result,
      target: "replica",
      fellBackToPrimary: false,
    };
  } catch (error) {
    const reason = classifyReplicaError(error);
    if (
      options?.signal?.aborted ||
      !isTransientReplicaError(error) ||
      !allowPrimaryFallback
    ) {
      recordDbRoutingError({
        target: "replica",
        error_type: options?.signal?.aborted ? "aborted" : reason,
        operation,
      });
      throw error;
    }

    recordDbReplicaFallback({ reason, operation });
    emitDbRoutingLog(
      "Read-replica transient failure; falling back once to primary.",
      "warn",
      { operation, reason },
    );

    const fallbackStartedAt = performance.now();
    try {
      const result = await withTenant(primaryPool, organizationId, fn, {
        signal: options?.signal,
      });
      const latencyMs = Math.max(0, performance.now() - fallbackStartedAt);
      recordDbQuery({
        target: "primary",
        consistency: "eventual",
        operation,
        reason: "replica_fallback",
      });
      recordDbQueryLatency(latencyMs, {
        target: "primary",
        consistency: "eventual",
        operation,
      });
      return {
        result,
        target: "primary",
        fellBackToPrimary: true,
        fallbackReason: reason,
      };
    } catch (fallbackError) {
      recordDbRoutingError({
        target: "primary",
        error_type: classifyReplicaError(fallbackError),
        operation,
      });
      throw fallbackError;
    }
  }
}
