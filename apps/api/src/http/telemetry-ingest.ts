import type { IncomingMessage, ServerResponse } from "node:http";
import { createGunzip } from "node:zlib";
import type pg from "pg";

import {
  enqueueJob,
  getPool,
  getUserById,
  ingestTelemetryObservations,
  provisionGithubUser,
  TelemetrySourceInactiveError,
  TelemetrySourceNotFoundError,
  TelemetryValidationError,
  UserNotFoundError,
} from "@fluxora/db";
import { markSpanError, markSpanSuccess, tracer } from "@fluxora/observability";
import {
  isCanonicalGithubId,
  TELEMETRY_ENRICH_JOB_TYPE,
  TELEMETRY_INGEST_MAX_BODY_BYTES,
  type OtlpExportMetricsServiceResponse,
  type OtlpExportTraceServiceResponse,
  type OtlpStatusErrorResponse,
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
import {
  isUuid,
  parseOtlpIngestBody,
  TelemetryIngestValidationError,
  type ParsedOtlpIngestBatch,
} from "./telemetry-ingest-request.ts";

export interface TelemetryIngestHandlerDependencies {
  authenticateClerkToken?: (authorization: string | undefined) => Promise<string>;
  getClerkGithubIdentity?: (clerkUserId: string) => Promise<ClerkGithubIdentity>;
  provisionGithubUser?: typeof provisionGithubUser;
  getUserById?: typeof getUserById;
  ingestTelemetryObservations?: typeof ingestTelemetryObservations;
  enqueueJob?: typeof enqueueJob;
  pool?: pg.Pool;
  rateLimiter?: OrganizationRateLimiter;
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("Request body is too large.");
    this.name = "PayloadTooLargeError";
  }
}

/** OTLP/HTTP gRPC status codes for google.rpc.Status error responses. */
const OTLP_STATUS_INVALID_ARGUMENT = 3;
const OTLP_STATUS_NOT_FOUND = 5;
const OTLP_STATUS_PERMISSION_DENIED = 7;
const OTLP_STATUS_RESOURCE_EXHAUSTED = 8;
const OTLP_STATUS_FAILED_PRECONDITION = 9;
const OTLP_STATUS_INTERNAL = 13;
const OTLP_STATUS_UNAUTHENTICATED = 16;

function sendOtlpError(
  sendJson: (res: ServerResponse, statusCode: number, body: unknown) => void,
  res: ServerResponse,
  httpStatus: number,
  grpcCode: number,
  message: string,
  details?: readonly Record<string, unknown>[],
): void {
  const body: OtlpStatusErrorResponse =
    details && details.length > 0
      ? { code: grpcCode, message, details }
      : { code: grpcCode, message };
  sendJson(res, httpStatus, body);
}

export async function handleTelemetryIngest(
  req: IncomingMessage,
  res: ServerResponse,
  telemetrySourceId: string,
  sendJson: (res: ServerResponse, statusCode: number, body: unknown) => void,
  deps?: TelemetryIngestHandlerDependencies,
): Promise<void> {
  return tracer.startActiveSpan("fluxora.telemetry.ingest", async (span) => {
    try {
      const contentType = headerValue(req.headers["content-type"]);
      const normalizedContentType = contentType?.split(";")[0]?.trim().toLowerCase();
      if (normalizedContentType !== "application/json") {
        sendOtlpError(
          sendJson,
          res,
          415,
          OTLP_STATUS_INVALID_ARGUMENT,
          "Content-Type must be application/json (OTLP/HTTP JSON).",
        );
        markSpanSuccess(span);
        return;
      }

      const verifyClerk = deps?.authenticateClerkToken ?? authenticateClerkToken;
      const getIdentity = deps?.getClerkGithubIdentity ?? getClerkGithubIdentity;
      const provision = deps?.provisionGithubUser ?? provisionGithubUser;
      const getUser = deps?.getUserById ?? getUserById;
      const pool = deps?.pool ?? getPool();
      const ingest = deps?.ingestTelemetryObservations ?? ingestTelemetryObservations;

      let clerkUserId: string;
      try {
        clerkUserId = await verifyClerk(headerValue(req.headers.authorization));
      } catch {
        sendOtlpError(
          sendJson,
          res,
          401,
          OTLP_STATUS_UNAUTHENTICATED,
          "Authentication required.",
        );
        markSpanSuccess(span);
        return;
      }

      const identity = await getIdentity(clerkUserId);
      if (!identity.ok) {
        sendOtlpError(
          sendJson,
          res,
          403,
          OTLP_STATUS_PERMISSION_DENIED,
          identity.message,
        );
        markSpanSuccess(span);
        return;
      }

      const numericGithubId = Number(identity.githubUserId);
      if (
        !isCanonicalGithubId(identity.githubUserId) ||
        !Number.isSafeInteger(numericGithubId)
      ) {
        sendOtlpError(
          sendJson,
          res,
          403,
          OTLP_STATUS_PERMISSION_DENIED,
          "A connected GitHub account is required.",
        );
        markSpanSuccess(span);
        return;
      }

      if (!isUuid(telemetrySourceId)) {
        sendOtlpError(
          sendJson,
          res,
          400,
          OTLP_STATUS_INVALID_ARGUMENT,
          "telemetry_source_id must be a valid UUID.",
        );
        markSpanSuccess(span);
        return;
      }

      let body: unknown;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        if (error instanceof TelemetryIngestValidationError) {
          sendOtlpError(
            sendJson,
            res,
            error.statusCode,
            error.statusCode === 413
              ? OTLP_STATUS_RESOURCE_EXHAUSTED
              : OTLP_STATUS_INVALID_ARGUMENT,
            error.message,
          );
          markSpanSuccess(span);
          return;
        }
        if (error instanceof PayloadTooLargeError) {
          sendOtlpError(
            sendJson,
            res,
            413,
            OTLP_STATUS_RESOURCE_EXHAUSTED,
            "Request body exceeds maximum allowed size.",
          );
          markSpanSuccess(span);
          return;
        }
        sendOtlpError(
          sendJson,
          res,
          400,
          OTLP_STATUS_INVALID_ARGUMENT,
          error instanceof Error ? error.message : "Request body must be JSON.",
        );
        markSpanSuccess(span);
        return;
      }

      let parsed: ParsedOtlpIngestBatch;
      try {
        parsed = parseOtlpIngestBody(body);
      } catch (error) {
        if (error instanceof TelemetryIngestValidationError) {
          sendOtlpError(
            sendJson,
            res,
            error.statusCode,
            error.statusCode === 413
              ? OTLP_STATUS_RESOURCE_EXHAUSTED
              : OTLP_STATUS_INVALID_ARGUMENT,
            error.message,
            error.details ? [error.details] : undefined,
          );
          markSpanSuccess(span);
          return;
        }
        throw error;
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
          sendOtlpError(
            sendJson,
            res,
            403,
            OTLP_STATUS_PERMISSION_DENIED,
            "Only organization owners or admins can ingest telemetry.",
          );
          markSpanSuccess(span);
          return;
        }
      } catch (error) {
        if (error instanceof UserNotFoundError) {
          sendOtlpError(
            sendJson,
            res,
            403,
            OTLP_STATUS_PERMISSION_DENIED,
            "The account could not be loaded for this organization.",
          );
          markSpanSuccess(span);
          return;
        }
        logUnexpectedError(error);
        sendOtlpError(
          sendJson,
          res,
          500,
          OTLP_STATUS_INTERNAL,
          "Internal server error.",
        );
        markSpanError(span, error);
        return;
      }

      const allowed = await enforceOrganizationRateLimit({
        res,
        organizationId: user.organizationId,
        policy: "telemetry_ingest",
        limiter: deps?.rateLimiter ?? getApiRateLimiter(),
        sendJson,
        mode: "otlp",
      });
      if (!allowed) {
        markSpanSuccess(span);
        return;
      }

      try {
        const ingestResult = await ingest(pool, {
          organizationId: user.organizationId,
          telemetrySourceId: telemetrySourceId.trim(),
          observations: parsed.observations,
          enqueueEnrichment: !deps?.enqueueJob,
        });

        if (
          deps?.enqueueJob &&
          parsed.signalType === "trace" &&
          ingestResult &&
          ingestResult.analysisRunId !== null &&
          ingestResult.observations.length > 0 &&
          !ingestResult.enrichmentJob
        ) {
          const latestObs = ingestResult.observations[ingestResult.observations.length - 1]!;
          await deps.enqueueJob(
            {
              organizationId: user.organizationId,
              type: TELEMETRY_ENRICH_JOB_TYPE,
              payload: {
                repositoryId: ingestResult.repositoryId,
                analysisRunId: ingestResult.analysisRunId,
              },
              idempotencyKey: `telemetry.enrich:${ingestResult.repositoryId}:${ingestResult.analysisRunId}:${latestObs.id}`,
            },
            pool,
          );
        }

        const errorMessage =
          parsed.errors.length > 0
            ? parsed.errors
                .slice(0, 3)
                .map((e) => `${e.code}: ${e.message}`)
                .join("; ")
            : undefined;

        if (parsed.signalType === "trace") {
          const response: OtlpExportTraceServiceResponse =
            parsed.rejectedCount > 0
              ? {
                  partialSuccess: {
                    rejectedSpans: parsed.rejectedCount,
                    ...(errorMessage ? { errorMessage } : {}),
                  },
                }
              : {};
          sendJson(res, 200, response);
        } else {
          const response: OtlpExportMetricsServiceResponse =
            parsed.rejectedCount > 0
              ? {
                  partialSuccess: {
                    rejectedDataPoints: parsed.rejectedCount,
                    ...(errorMessage ? { errorMessage } : {}),
                  },
                }
              : {};
          sendJson(res, 200, response);
        }

        markSpanSuccess(span);
      } catch (error) {
        if (error instanceof TelemetrySourceNotFoundError) {
          sendOtlpError(sendJson, res, 404, OTLP_STATUS_NOT_FOUND, error.message);
          markSpanSuccess(span);
          return;
        }
        if (error instanceof TelemetrySourceInactiveError) {
          sendOtlpError(
            sendJson,
            res,
            409,
            OTLP_STATUS_FAILED_PRECONDITION,
            error.message,
          );
          markSpanSuccess(span);
          return;
        }
        if (error instanceof TelemetryValidationError) {
          sendOtlpError(
            sendJson,
            res,
            400,
            OTLP_STATUS_INVALID_ARGUMENT,
            error.message,
          );
          markSpanSuccess(span);
          return;
        }

        logUnexpectedError(error);
        sendOtlpError(
          sendJson,
          res,
          500,
          OTLP_STATUS_INTERNAL,
          "Internal server error.",
        );
        markSpanError(span, error);
      }
    } finally {
      span.end();
    }
  });
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const rawEncoding = headerValue(req.headers["content-encoding"]);
  const encoding = rawEncoding ? rawEncoding.trim().toLowerCase() : "identity";

  if (encoding !== "identity" && encoding !== "gzip") {
    throw new TelemetryIngestValidationError(
      `Unsupported Content-Encoding '${rawEncoding}'. Supported encodings: gzip, identity.`,
      "unsupported_content_encoding",
      415,
    );
  }

  const rawBuffer =
    encoding === "gzip"
      ? await readGzipBodyBounded(req, TELEMETRY_INGEST_MAX_BODY_BYTES)
      : await readRawBodyBounded(req, TELEMETRY_INGEST_MAX_BODY_BYTES);

  if (rawBuffer.length === 0) {
    throw new TelemetryIngestValidationError(
      "Request body must not be empty.",
      "invalid_request",
      400,
    );
  }

  try {
    return JSON.parse(rawBuffer.toString("utf8")) as unknown;
  } catch {
    throw new TelemetryIngestValidationError(
      "Request body must be valid JSON.",
      "invalid_json",
      400,
    );
  }
}

async function readRawBodyBounded(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      throw new PayloadTooLargeError();
    }
    chunks.push(buffer);
  }

  return Buffer.concat(chunks);
}

function readGzipBodyBounded(
  req: IncomingMessage,
  maxBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let compressedSize = 0;
    let decompressedSize = 0;
    let settled = false;

    const gunzip = createGunzip({ maxOutputLength: maxBytes });

    const fail = (err: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      req.unpipe(gunzip);
      gunzip.destroy();
      req.destroy();
      reject(err);
    };

    req.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      compressedSize += buf.length;
      if (compressedSize > maxBytes) {
        fail(new PayloadTooLargeError());
      }
    });

    req.on("error", (err) => {
      fail(
        new TelemetryIngestValidationError(
          `Request stream error: ${err.message}`,
          "invalid_request",
          400,
        ),
      );
    });

    gunzip.on("data", (chunk: Buffer) => {
      decompressedSize += chunk.length;
      if (decompressedSize > maxBytes) {
        fail(new PayloadTooLargeError());
        return;
      }
      chunks.push(chunk);
    });

    gunzip.on("error", (err: NodeJS.ErrnoException) => {
      if (
        err.code === "ERR_BUFFER_TOO_LARGE" ||
        err.message.includes("maxOutputLength")
      ) {
        fail(new PayloadTooLargeError());
        return;
      }
      fail(
        new TelemetryIngestValidationError(
          "Invalid gzip-compressed request body.",
          "invalid_gzip",
          400,
        ),
      );
    });

    gunzip.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(Buffer.concat(chunks));
    });

    req.pipe(gunzip);
  });
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

function logUnexpectedError(error: unknown): void {
  if (!(error instanceof Error)) {
    console.error("telemetry ingest error");
    return;
  }
  const message = redactForLog(error.message);
  console.error(message.length === 0 ? error.name : message);
}
