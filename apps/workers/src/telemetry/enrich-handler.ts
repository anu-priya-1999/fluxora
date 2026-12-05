import type { Job, TelemetryEnrichJobPayload } from "@fluxora/shared-types";
import {
  enrichRuntimeGraph,
  getPool,
  type EnrichRuntimeGraphInput,
  type RuntimeEnrichmentResult,
} from "@fluxora/db";

import { markSpanError, markSpanSuccess, tracer } from "@fluxora/observability";

import type { JobHandler, JobHandlerContext } from "../handlers.ts";

type DbPool = ReturnType<typeof getPool>;

export interface TelemetryEnrichDependencies {
  readonly pool?: DbPool;
  readonly enrichRuntimeGraph?: (
    pool: DbPool,
    input: EnrichRuntimeGraphInput,
  ) => Promise<RuntimeEnrichmentResult>;
}

export function createProductionTelemetryEnrichDependencies(): TelemetryEnrichDependencies {
  return {
    enrichRuntimeGraph,
  };
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseTelemetryEnrichPayload(payload: unknown): TelemetryEnrichJobPayload {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new Error("telemetry.enrich payload must be a JSON object.");
  }
  const obj = payload as Record<string, unknown>;
  const repositoryId = obj.repositoryId;
  if (typeof repositoryId !== "string" || !UUID_REGEX.test(repositoryId)) {
    throw new Error("telemetry.enrich payload requires a valid repositoryId UUID.");
  }
  const analysisRunId = obj.analysisRunId;
  if (
    analysisRunId !== undefined &&
    (typeof analysisRunId !== "string" || !UUID_REGEX.test(analysisRunId))
  ) {
    throw new Error("telemetry.enrich payload analysisRunId must be a valid UUID.");
  }
  return {
    repositoryId,
    ...(analysisRunId !== undefined ? { analysisRunId } : {}),
  };
}

export function createTelemetryEnrichHandler(
  deps: TelemetryEnrichDependencies,
): JobHandler {
  return async (job: Job, context?: JobHandlerContext): Promise<void> => {
    return tracer.startActiveSpan("fluxora.worker.telemetry_enrich", async (span) => {
      try {
        context?.signal.throwIfAborted();
        const parsed = parseTelemetryEnrichPayload(job.payload);
        const pool = deps.pool ?? getPool();
        const runEnrich = deps.enrichRuntimeGraph ?? enrichRuntimeGraph;

        await runEnrich(pool, {
          organizationId: job.organizationId,
          repositoryId: parsed.repositoryId,
          ...(parsed.analysisRunId !== undefined
            ? { analysisRunId: parsed.analysisRunId }
            : {}),
          ...(context?.signal !== undefined ? { signal: context.signal } : {}),
        });

        markSpanSuccess(span);
      } catch (error) {
        markSpanError(span, error);
        throw error;
      }
    });
  };
}
