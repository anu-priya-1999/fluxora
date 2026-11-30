import {
  FLUXORA_CIRCUIT_BREAKER_TRIP_COUNT_METRIC,
  FLUXORA_DEPENDENCY_SERVICE_ATTR,
  TELEMETRY_INGEST_MAX_OBSERVATIONS,
  TELEMETRY_INGEST_MAX_RESOURCES,
  type NormalizedTelemetryObservation,
  type TelemetryAggregationTemporality,
  type TelemetryIngestItemError,
  type TelemetrySpanKind,
  type TelemetrySpanStatusCode,
} from "@fluxora/shared-types";

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const TELEMETRY_INGEST_PATH_PATTERN =
  /^\/api\/v1\/telemetry\/sources\/([^/]+)\/ingest\/?$/;

const MAX_METRIC_NAME_LENGTH = 255;
const UNIX_NANO_REGEX = /^\d+$/;
// Reasonable UTC bounds: 2000-01-01 to 2100-01-01 in nanoseconds
const MIN_UNIX_NANO = 946_684_800_000_000_000n;
const MAX_UNIX_NANO = 4_102_444_800_000_000_000n;

export class TelemetryIngestValidationError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown> | undefined;

  constructor(
    message: string,
    code = "invalid_request",
    statusCode = 400,
    details?: Record<string, unknown> | undefined,
  ) {
    super(message);
    this.name = "TelemetryIngestValidationError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function matchTelemetryIngestPath(
  path: string,
): { telemetrySourceId: string } | null {
  const match = TELEMETRY_INGEST_PATH_PATTERN.exec(path);
  if (!match || !match[1]) {
    return null;
  }
  return { telemetrySourceId: match[1] };
}

export function isTelemetryIngestPath(path: string): boolean {
  return matchTelemetryIngestPath(path) !== null;
}

export function isUuid(value: string): boolean {
  return UUID_REGEX.test(value.trim());
}

export interface ParsedOtlpIngestBatch {
  readonly signalType: "trace" | "metric";
  readonly observations: readonly NormalizedTelemetryObservation[];
  readonly rejectedCount: number;
  readonly errors: readonly TelemetryIngestItemError[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractServiceName(resource: unknown): string | null {
  if (!isRecord(resource)) {
    return null;
  }
  const attributes = resource["attributes"];
  if (!Array.isArray(attributes)) {
    return null;
  }
  for (const attr of attributes) {
    if (!isRecord(attr) || attr["key"] !== "service.name") {
      continue;
    }
    const val = attr["value"];
    if (isRecord(val) && typeof val["stringValue"] === "string") {
      const trimmed = val["stringValue"].trim();
      if (trimmed.length > 0 && trimmed.length <= 255) {
        return trimmed;
      }
    }
  }
  return null;
}

function parseUnixNanoToBigInt(raw: unknown): bigint | null {
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      return null;
    }
    const bi = BigInt(raw);
    return bi >= MIN_UNIX_NANO && bi <= MAX_UNIX_NANO ? bi : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!UNIX_NANO_REGEX.test(trimmed)) {
      return null;
    }
    try {
      const bi = BigInt(trimmed);
      return bi >= MIN_UNIX_NANO && bi <= MAX_UNIX_NANO ? bi : null;
    } catch {
      return null;
    }
  }
  return null;
}

function unixNanoToDate(ns: bigint): Date {
  const ms = Number(ns / 1_000_000n);
  return new Date(ms);
}

function normalizeMetricName(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_METRIC_NAME_LENGTH) {
    return null;
  }
  return trimmed;
}

function normalizeMetricUnit(
  raw: unknown,
): { ok: true; unit?: string } | { ok: false } {
  if (raw === undefined || raw === null) {
    return { ok: true };
  }
  if (typeof raw !== "string") {
    return { ok: false };
  }
  if (raw === "") {
    return { ok: true };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64) {
    return { ok: false };
  }
  return { ok: true, unit: trimmed };
}

function extractDependencyServiceAttribute(
  dp: Record<string, unknown>,
):
  | { ok: true; dependencyServiceName?: string }
  | { ok: false; code: string; message: string } {
  const attributes = dp["attributes"];
  if (attributes === undefined || attributes === null) {
    return { ok: true };
  }
  if (!Array.isArray(attributes)) {
    return {
      ok: false,
      code: "invalid_data_point_attributes",
      message: "Metric data point 'attributes' must be an array.",
    };
  }

  let seenValue: string | undefined;
  for (const attr of attributes) {
    if (!isRecord(attr) || attr["key"] !== FLUXORA_DEPENDENCY_SERVICE_ATTR) {
      continue;
    }
    const val = attr["value"];
    if (!isRecord(val) || typeof val["stringValue"] !== "string") {
      return {
        ok: false,
        code: "invalid_dependency_service_attribute",
        message: `'${FLUXORA_DEPENDENCY_SERVICE_ATTR}' must be a non-empty stringValue up to 255 characters.`,
      };
    }
    const trimmed = val["stringValue"].trim();
    if (trimmed.length === 0 || trimmed.length > 255) {
      return {
        ok: false,
        code: "invalid_dependency_service_attribute",
        message: `'${FLUXORA_DEPENDENCY_SERVICE_ATTR}' must be a non-empty stringValue up to 255 characters.`,
      };
    }
    if (seenValue !== undefined && seenValue !== trimmed) {
      return {
        ok: false,
        code: "conflicting_dependency_service_attribute",
        message: `Metric data point contains conflicting '${FLUXORA_DEPENDENCY_SERVICE_ATTR}' attributes.`,
      };
    }
    seenValue = trimmed;
  }

  return seenValue !== undefined
    ? { ok: true, dependencyServiceName: seenValue }
    : { ok: true };
}

function extractNumericDataPointValue(dp: Record<string, unknown>): string | null {
  const rawDouble = dp["asDouble"];
  if (rawDouble !== undefined) {
    if (typeof rawDouble !== "number" || !Number.isFinite(rawDouble)) {
      return null;
    }
    return String(rawDouble);
  }
  const rawInt = dp["asInt"];
  if (rawInt !== undefined) {
    if (typeof rawInt === "number") {
      if (!Number.isFinite(rawInt) || !Number.isInteger(rawInt)) {
        return null;
      }
      return String(rawInt);
    }
    if (typeof rawInt === "string") {
      const trimmed = rawInt.trim();
      if (!/^[+-]?\d+$/.test(trimmed)) {
        return null;
      }
      return trimmed;
    }
    return null;
  }
  return null;
}

function parseAggregationTemporality(
  raw: unknown,
): TelemetryAggregationTemporality | null {
  if (raw === 1 || raw === "AGGREGATION_TEMPORALITY_DELTA") {
    return "delta";
  }
  if (raw === 2 || raw === "AGGREGATION_TEMPORALITY_CUMULATIVE") {
    return "cumulative";
  }
  return null;
}

function parseOptionalSpanIdentifier(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    return undefined;
  }
  return trimmed;
}

function parseSpanKind(raw: unknown): TelemetrySpanKind {
  switch (raw) {
    case 1:
    case "SPAN_KIND_INTERNAL":
      return "internal";
    case 2:
    case "SPAN_KIND_SERVER":
      return "server";
    case 3:
    case "SPAN_KIND_CLIENT":
      return "client";
    case 4:
    case "SPAN_KIND_PRODUCER":
      return "producer";
    case 5:
    case "SPAN_KIND_CONSUMER":
      return "consumer";
    default:
      return "unspecified";
  }
}

function parseSpanStatusCode(raw: unknown): TelemetrySpanStatusCode {
  if (raw === 1 || raw === "STATUS_CODE_OK") {
    return "ok";
  }
  if (raw === 2 || raw === "STATUS_CODE_ERROR") {
    return "error";
  }
  return "unset";
}

function countSpansInResourceSpans(rs: Record<string, unknown>): number {
  const scopeSpans = rs["scopeSpans"];
  if (!Array.isArray(scopeSpans)) {
    return 1;
  }
  let count = 0;
  for (const ss of scopeSpans) {
    if (isRecord(ss) && Array.isArray(ss["spans"])) {
      count += ss["spans"].length;
    } else {
      count += 1;
    }
  }
  return Math.max(1, count);
}

function countDataPointsInMetric(metric: Record<string, unknown>): number {
  for (const key of [
    "gauge",
    "sum",
    "histogram",
    "exponentialHistogram",
    "summary",
  ]) {
    const container = metric[key];
    if (isRecord(container) && Array.isArray(container["dataPoints"])) {
      return Math.max(1, container["dataPoints"].length);
    }
  }
  return 1;
}

function countDataPointsInResourceMetrics(rm: Record<string, unknown>): number {
  const scopeMetrics = rm["scopeMetrics"];
  if (!Array.isArray(scopeMetrics)) {
    return 1;
  }
  let count = 0;
  for (const sm of scopeMetrics) {
    if (isRecord(sm) && Array.isArray(sm["metrics"])) {
      for (const metric of sm["metrics"]) {
        count += isRecord(metric) ? countDataPointsInMetric(metric) : 1;
      }
    } else {
      count += 1;
    }
  }
  return Math.max(1, count);
}

/**
 * Validates and normalizes a signal-specific OTLP/HTTP JSON payload
 * (`ExportTraceServiceRequest` via `resourceSpans` OR `ExportMetricsServiceRequest` via `resourceMetrics`).
 * Rejects malformed or combined-signal envelopes, enforces bounded resource/observation counts,
 * and applies an explicit partial-batch policy for individual invalid spans or metric data points.
 */
export function parseOtlpIngestBody(body: unknown): ParsedOtlpIngestBatch {
  if (!isRecord(body)) {
    throw new TelemetryIngestValidationError(
      "Request body must be a JSON object.",
      "invalid_request",
      400,
    );
  }

  if ("organization_id" in body || "organizationId" in body) {
    throw new TelemetryIngestValidationError(
      "Tenant organization cannot be specified in the request body.",
      "invalid_request",
      400,
    );
  }

  const rawResourceSpans = body["resourceSpans"];
  const rawResourceMetrics = body["resourceMetrics"];

  if (rawResourceSpans === undefined && rawResourceMetrics === undefined) {
    throw new TelemetryIngestValidationError(
      "OTLP payload must contain 'resourceSpans' or 'resourceMetrics'.",
      "invalid_otlp_payload",
      400,
    );
  }

  if (rawResourceSpans !== undefined && rawResourceMetrics !== undefined) {
    throw new TelemetryIngestValidationError(
      "OTLP request must contain either 'resourceSpans' or 'resourceMetrics', not both.",
      "invalid_otlp_payload",
      400,
    );
  }

  if (rawResourceSpans !== undefined && !Array.isArray(rawResourceSpans)) {
    throw new TelemetryIngestValidationError(
      "'resourceSpans' must be an array.",
      "invalid_otlp_payload",
      400,
    );
  }
  if (rawResourceMetrics !== undefined && !Array.isArray(rawResourceMetrics)) {
    throw new TelemetryIngestValidationError(
      "'resourceMetrics' must be an array.",
      "invalid_otlp_payload",
      400,
    );
  }

  const signalType: "trace" | "metric" =
    rawResourceSpans !== undefined ? "trace" : "metric";
  const resourceSpans = rawResourceSpans ?? [];
  const resourceMetrics = rawResourceMetrics ?? [];

  if (resourceSpans.length + resourceMetrics.length > TELEMETRY_INGEST_MAX_RESOURCES) {
    throw new TelemetryIngestValidationError(
      `Batch exceeds maximum of ${TELEMETRY_INGEST_MAX_RESOURCES} resource groups.`,
      "batch_too_large",
      413,
    );
  }

  const observations: NormalizedTelemetryObservation[] = [];
  const errors: TelemetryIngestItemError[] = [];
  let rejectedCount = 0;

  const pushObservation = (obs: NormalizedTelemetryObservation) => {
    if (observations.length >= TELEMETRY_INGEST_MAX_OBSERVATIONS) {
      throw new TelemetryIngestValidationError(
        `Batch exceeds maximum of ${TELEMETRY_INGEST_MAX_OBSERVATIONS} observations.`,
        "batch_too_large",
        413,
      );
    }
    observations.push(obs);
  };

  // 1. Parse resourceSpans (ExportTraceServiceRequest)
  for (let rIdx = 0; rIdx < resourceSpans.length; rIdx++) {
    const rs = resourceSpans[rIdx];
    if (!isRecord(rs)) {
      rejectedCount += 1;
      errors.push({
        signalType: "trace",
        resourceIndex: rIdx,
        itemIndex: 0,
        code: "invalid_resource",
        message: "resourceSpans entry must be an object.",
      });
      continue;
    }

    const serviceName = extractServiceName(rs["resource"]);
    if (!serviceName) {
      rejectedCount += countSpansInResourceSpans(rs);
      errors.push({
        signalType: "trace",
        resourceIndex: rIdx,
        itemIndex: 0,
        code: "missing_service_name",
        message: "Resource is missing a valid non-empty 'service.name' attribute.",
      });
      continue;
    }

    const scopeSpans = rs["scopeSpans"];
    if (!Array.isArray(scopeSpans)) {
      rejectedCount += 1;
      errors.push({
        signalType: "trace",
        resourceIndex: rIdx,
        itemIndex: 0,
        code: "invalid_scope_spans",
        message: "resourceSpans entry must contain a 'scopeSpans' array.",
      });
      continue;
    }

    let spanIndex = 0;
    for (const ss of scopeSpans) {
      if (!isRecord(ss) || !Array.isArray(ss["spans"])) {
        rejectedCount += 1;
        errors.push({
          signalType: "trace",
          resourceIndex: rIdx,
          itemIndex: spanIndex++,
          code: "invalid_scope_spans",
          message: "scopeSpans entry must contain a 'spans' array.",
        });
        continue;
      }

      for (const span of ss["spans"]) {
        const currentIdx = spanIndex++;
        if (!isRecord(span)) {
          rejectedCount += 1;
          errors.push({
            signalType: "trace",
            resourceIndex: rIdx,
            itemIndex: currentIdx,
            code: "invalid_span",
            message: "Span entry must be an object.",
          });
          continue;
        }

        const startNano = parseUnixNanoToBigInt(span["startTimeUnixNano"]);
        const endNano = parseUnixNanoToBigInt(span["endTimeUnixNano"]);
        if (startNano === null || endNano === null || endNano < startNano) {
          rejectedCount += 1;
          errors.push({
            signalType: "trace",
            resourceIndex: rIdx,
            itemIndex: currentIdx,
            code: "invalid_timestamp",
            message: "Span has missing or invalid startTimeUnixNano/endTimeUnixNano.",
          });
          continue;
        }

        const durationMs = Number(endNano - startNano) / 1_000_000;
        if (!Number.isFinite(durationMs) || durationMs < 0) {
          rejectedCount += 1;
          errors.push({
            signalType: "trace",
            resourceIndex: rIdx,
            itemIndex: currentIdx,
            code: "invalid_duration",
            message: "Span duration is not finite.",
          });
          continue;
        }

        const startTime = unixNanoToDate(startNano);
        const endTime = unixNanoToDate(endNano);
        const observedAt = endTime;
        const traceId = parseOptionalSpanIdentifier(span["traceId"]);
        const spanId = parseOptionalSpanIdentifier(span["spanId"]);
        const parentSpanId = parseOptionalSpanIdentifier(span["parentSpanId"]);
        const spanKind = parseSpanKind(span["kind"]);
        const status = isRecord(span["status"]) ? span["status"] : undefined;
        const spanStatusCode = parseSpanStatusCode(status?.["code"]);
        const rawStatusMessage =
          typeof status?.["message"] === "string" ? status["message"].trim() : "";
        const spanStatusMessage =
          rawStatusMessage.length > 0 ? rawStatusMessage : undefined;
        const isError = spanStatusCode === "error";

        const traceMeta = {
          ...(traceId !== undefined ? { traceId } : {}),
          ...(spanId !== undefined ? { spanId } : {}),
          ...(parentSpanId !== undefined ? { parentSpanId } : {}),
          spanKind,
          spanStatusCode,
          ...(spanStatusMessage !== undefined ? { spanStatusMessage } : {}),
          startTime,
          endTime,
        };

        pushObservation({
          serviceName,
          metricName: "trace.span.duration_ms",
          value: String(durationMs),
          observedAt,
          signalType: "trace",
          ...traceMeta,
        });

        pushObservation({
          serviceName,
          metricName: "trace.span.error",
          value: isError ? "1" : "0",
          observedAt,
          signalType: "trace",
          ...traceMeta,
        });
      }
    }
  }

  // 2. Parse resourceMetrics (ExportMetricsServiceRequest)
  for (let rIdx = 0; rIdx < resourceMetrics.length; rIdx++) {
    const rm = resourceMetrics[rIdx];
    if (!isRecord(rm)) {
      rejectedCount += 1;
      errors.push({
        signalType: "metric",
        resourceIndex: rIdx,
        itemIndex: 0,
        code: "invalid_resource",
        message: "resourceMetrics entry must be an object.",
      });
      continue;
    }

    const serviceName = extractServiceName(rm["resource"]);
    if (!serviceName) {
      rejectedCount += countDataPointsInResourceMetrics(rm);
      errors.push({
        signalType: "metric",
        resourceIndex: rIdx,
        itemIndex: 0,
        code: "missing_service_name",
        message: "Resource is missing a valid non-empty 'service.name' attribute.",
      });
      continue;
    }

    const scopeMetrics = rm["scopeMetrics"];
    if (!Array.isArray(scopeMetrics)) {
      rejectedCount += 1;
      errors.push({
        signalType: "metric",
        resourceIndex: rIdx,
        itemIndex: 0,
        code: "invalid_scope_metrics",
        message: "resourceMetrics entry must contain a 'scopeMetrics' array.",
      });
      continue;
    }

    let metricIndex = 0;
    for (const sm of scopeMetrics) {
      if (!isRecord(sm) || !Array.isArray(sm["metrics"])) {
        rejectedCount += 1;
        errors.push({
          signalType: "metric",
          resourceIndex: rIdx,
          itemIndex: metricIndex++,
          code: "invalid_scope_metrics",
          message: "scopeMetrics entry must contain a 'metrics' array.",
        });
        continue;
      }

      for (const metric of sm["metrics"]) {
        const currentIdx = metricIndex++;
        if (!isRecord(metric)) {
          rejectedCount += 1;
          errors.push({
            signalType: "metric",
            resourceIndex: rIdx,
            itemIndex: currentIdx,
            code: "invalid_metric",
            message: "Metric entry must be an object.",
          });
          continue;
        }

        const metricName = normalizeMetricName(metric["name"]);
        if (!metricName) {
          rejectedCount += countDataPointsInMetric(metric);
          errors.push({
            signalType: "metric",
            resourceIndex: rIdx,
            itemIndex: currentIdx,
            code: "invalid_metric_name",
            message: "Metric name must be a non-empty string up to 255 characters.",
          });
          continue;
        }

        const unitResult = normalizeMetricUnit(metric["unit"]);
        if (!unitResult.ok) {
          rejectedCount += countDataPointsInMetric(metric);
          errors.push({
            signalType: "metric",
            resourceIndex: rIdx,
            itemIndex: currentIdx,
            code: "invalid_metric_unit",
            message: "Metric unit must be a non-empty string up to 64 characters.",
          });
          continue;
        }
        const metricUnit = unitResult.unit;

        const gauge = isRecord(metric["gauge"]) ? metric["gauge"] : undefined;
        const sum = isRecord(metric["sum"]) ? metric["sum"] : undefined;

        if (gauge && Array.isArray(gauge["dataPoints"])) {
          for (const dp of gauge["dataPoints"]) {
            if (!isRecord(dp)) {
              rejectedCount += 1;
              errors.push({
                signalType: "metric",
                resourceIndex: rIdx,
                itemIndex: currentIdx,
                code: "invalid_data_point",
                message: "Metric data point must be an object.",
              });
              continue;
            }
            const depAttr = extractDependencyServiceAttribute(dp);
            if (!depAttr.ok) {
              rejectedCount += 1;
              errors.push({
                signalType: "metric",
                resourceIndex: rIdx,
                itemIndex: currentIdx,
                code: depAttr.code,
                message: depAttr.message,
              });
              continue;
            }
            const timeNano =
              parseUnixNanoToBigInt(dp["timeUnixNano"]) ??
              parseUnixNanoToBigInt(dp["startTimeUnixNano"]);
            if (timeNano === null) {
              rejectedCount += 1;
              errors.push({
                signalType: "metric",
                resourceIndex: rIdx,
                itemIndex: currentIdx,
                code: "invalid_timestamp",
                message: "Metric data point has missing or invalid timeUnixNano.",
              });
              continue;
            }
            const value = extractNumericDataPointValue(dp);
            if (value === null) {
              rejectedCount += 1;
              errors.push({
                signalType: "metric",
                resourceIndex: rIdx,
                itemIndex: currentIdx,
                code: "invalid_metric_value",
                message: "Metric data point must have a finite numeric asDouble or asInt.",
              });
              continue;
            }
            pushObservation({
              serviceName,
              ...(depAttr.dependencyServiceName !== undefined
                ? { dependencyServiceName: depAttr.dependencyServiceName }
                : {}),
              metricName,
              ...(metricUnit !== undefined ? { metricUnit } : {}),
              value,
              observedAt: unixNanoToDate(timeNano),
              signalType: "metric",
              metricKind: "gauge",
            });
          }
          continue;
        }

        if (sum && Array.isArray(sum["dataPoints"])) {
          const temporality = parseAggregationTemporality(
            sum["aggregationTemporality"],
          );
          if (temporality === null) {
            rejectedCount += Math.max(1, sum["dataPoints"].length);
            errors.push({
              signalType: "metric",
              resourceIndex: rIdx,
              itemIndex: currentIdx,
              code: "unsupported_aggregation_temporality",
              message:
                "Sum metric must specify DELTA or CUMULATIVE aggregationTemporality.",
            });
            continue;
          }

          const rawMonotonic = sum["isMonotonic"];
          if (rawMonotonic !== undefined && typeof rawMonotonic !== "boolean") {
            rejectedCount += Math.max(1, sum["dataPoints"].length);
            errors.push({
              signalType: "metric",
              resourceIndex: rIdx,
              itemIndex: currentIdx,
              code: "invalid_metric_monotonicity",
              message: "Sum metric 'isMonotonic' must be a boolean.",
            });
            continue;
          }
          const isMonotonic = rawMonotonic ?? false;

          for (const dp of sum["dataPoints"]) {
            if (!isRecord(dp)) {
              rejectedCount += 1;
              errors.push({
                signalType: "metric",
                resourceIndex: rIdx,
                itemIndex: currentIdx,
                code: "invalid_data_point",
                message: "Metric data point must be an object.",
              });
              continue;
            }
            const depAttr = extractDependencyServiceAttribute(dp);
            if (!depAttr.ok) {
              rejectedCount += 1;
              errors.push({
                signalType: "metric",
                resourceIndex: rIdx,
                itemIndex: currentIdx,
                code: depAttr.code,
                message: depAttr.message,
              });
              continue;
            }
            const rawStart = dp["startTimeUnixNano"];
            const startNano =
              rawStart !== undefined && rawStart !== null
                ? parseUnixNanoToBigInt(rawStart)
                : null;
            if (rawStart !== undefined && rawStart !== null && startNano === null) {
              rejectedCount += 1;
              errors.push({
                signalType: "metric",
                resourceIndex: rIdx,
                itemIndex: currentIdx,
                code: "invalid_timestamp",
                message: "Metric data point has invalid startTimeUnixNano.",
              });
              continue;
            }
            const endNano = parseUnixNanoToBigInt(dp["timeUnixNano"]);
            // For fluxora.circuit_breaker.trip_count sum data points, both
            // startTimeUnixNano and timeUnixNano are required; no fallback is
            // permitted so that interval boundaries are always deterministic.
            if (metricName === FLUXORA_CIRCUIT_BREAKER_TRIP_COUNT_METRIC) {
              if (startNano === null) {
                rejectedCount += 1;
                errors.push({
                  signalType: "metric",
                  resourceIndex: rIdx,
                  itemIndex: currentIdx,
                  code: "invalid_timestamp",
                  message:
                    "fluxora.circuit_breaker.trip_count data point requires startTimeUnixNano.",
                });
                continue;
              }
              if (endNano === null) {
                rejectedCount += 1;
                errors.push({
                  signalType: "metric",
                  resourceIndex: rIdx,
                  itemIndex: currentIdx,
                  code: "invalid_timestamp",
                  message:
                    "fluxora.circuit_breaker.trip_count data point requires timeUnixNano.",
                });
                continue;
              }
              if (endNano < startNano) {
                rejectedCount += 1;
                errors.push({
                  signalType: "metric",
                  resourceIndex: rIdx,
                  itemIndex: currentIdx,
                  code: "invalid_timestamp",
                  message:
                    "fluxora.circuit_breaker.trip_count data point timeUnixNano must be >= startTimeUnixNano.",
                });
                continue;
              }
            } else {
              const timeNano = endNano ?? startNano;
              if (timeNano === null) {
                rejectedCount += 1;
                errors.push({
                  signalType: "metric",
                  resourceIndex: rIdx,
                  itemIndex: currentIdx,
                  code: "invalid_timestamp",
                  message: "Metric data point has missing or invalid timeUnixNano.",
                });
                continue;
              }
              if (startNano !== null && endNano !== null && endNano < startNano) {
                rejectedCount += 1;
                errors.push({
                  signalType: "metric",
                  resourceIndex: rIdx,
                  itemIndex: currentIdx,
                  code: "invalid_timestamp",
                  message: "Metric data point timeUnixNano must be >= startTimeUnixNano.",
                });
                continue;
              }
            }
            // For trip_count we have already verified both are non-null above.
            // For other metrics, timeNano = endNano ?? startNano (at least one present).
            const timeNano = endNano ?? startNano ?? 0n;
            const value = extractNumericDataPointValue(dp);
            if (value === null) {
              rejectedCount += 1;
              errors.push({
                signalType: "metric",
                resourceIndex: rIdx,
                itemIndex: currentIdx,
                code: "invalid_metric_value",
                message: "Metric data point must have a finite numeric asDouble or asInt.",
              });
              continue;
            }
            pushObservation({
              serviceName,
              ...(depAttr.dependencyServiceName !== undefined
                ? { dependencyServiceName: depAttr.dependencyServiceName }
                : {}),
              metricName,
              ...(metricUnit !== undefined ? { metricUnit } : {}),
              value,
              observedAt: unixNanoToDate(timeNano),
              signalType: "metric",
              metricKind: "sum",
              aggregationTemporality: temporality,
              isMonotonic,
              ...(startNano !== null ? { startTime: unixNanoToDate(startNano) } : {}),
              ...(endNano !== null ? { endTime: unixNanoToDate(endNano) } : {}),
            });
          }
          continue;
        }

        rejectedCount += countDataPointsInMetric(metric);
        errors.push({
          signalType: "metric",
          resourceIndex: rIdx,
          itemIndex: currentIdx,
          code: "unsupported_metric_type",
          message:
            "Unsupported metric representation; only 'gauge' and 'sum' (delta/cumulative) are supported.",
        });
      }
    }
  }

  if (observations.length === 0 && rejectedCount > 0) {
    throw new TelemetryIngestValidationError(
      "All telemetry records in the batch were invalid.",
      "invalid_telemetry_batch",
      400,
      { errors },
    );
  }

  return { signalType, observations, rejectedCount, errors };
}
