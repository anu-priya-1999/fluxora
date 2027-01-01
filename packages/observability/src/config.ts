export interface ObservabilityConfig {
  serviceName: string;
  serviceVersion: string;
  environment: string;
  tracesEndpoint: string;
  metricsEndpoint: string;
  logsEndpoint: string;
  metricExportIntervalMs: number;
}

function readPositiveInteger(
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);

  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function buildSignalEndpoint(
  baseEndpoint: string,
  signal: "traces" | "metrics" | "logs",
): string {
  const normalized = baseEndpoint.replace(/\/+$/, "");

  if (normalized.endsWith(`/v1/${signal}`)) {
    return normalized;
  }

  return `${normalized}/v1/${signal}`;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function validateOtlpEndpoint(
  endpoint: string,
  envVarName: string,
  isProduction: boolean,
): string {
  const trimmed = endpoint.trim();
  if (trimmed.length === 0) {
    throw new Error(`${envVarName} must not be empty.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${envVarName} is not a valid URL.`);
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new Error(`${envVarName} must not include credentials.`);
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`${envVarName} must use https:// or http://.`);
  }

  if (isProduction && parsed.protocol === "http:") {
    const hostname = parsed.hostname.toLowerCase();
    if (!LOOPBACK_HOSTS.has(hostname)) {
      throw new Error(
        `${envVarName} must use https:// for remote endpoints in NODE_ENV=production (http:// is permitted only for localhost sidecars).`,
      );
    }
  }

  return trimmed;
}

export function loadObservabilityConfig(
  defaultServiceName: string,
  env: NodeJS.ProcessEnv = process.env,
): ObservabilityConfig {
  const environment = env.NODE_ENV ?? "development";
  const isProduction = environment.trim().toLowerCase() === "production";

  if (isProduction && env.NODE_TLS_REJECT_UNAUTHORIZED?.trim() === "0") {
    throw new Error(
      "NODE_TLS_REJECT_UNAUTHORIZED=0 is prohibited in NODE_ENV=production.",
    );
  }

  const baseEndpoint =
    env.OTEL_EXPORTER_OTLP_ENDPOINT ?? "http://localhost:4318";

  const tracesEndpoint = validateOtlpEndpoint(
    env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ??
      buildSignalEndpoint(baseEndpoint, "traces"),
    env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT !== undefined
      ? "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"
      : "OTEL_EXPORTER_OTLP_ENDPOINT",
    isProduction,
  );

  const metricsEndpoint = validateOtlpEndpoint(
    env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT ??
      buildSignalEndpoint(baseEndpoint, "metrics"),
    env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT !== undefined
      ? "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT"
      : "OTEL_EXPORTER_OTLP_ENDPOINT",
    isProduction,
  );

  const logsEndpoint = validateOtlpEndpoint(
    env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT ??
      buildSignalEndpoint(baseEndpoint, "logs"),
    env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT !== undefined
      ? "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"
      : "OTEL_EXPORTER_OTLP_ENDPOINT",
    isProduction,
  );

  return {
    serviceName: env.OTEL_SERVICE_NAME ?? defaultServiceName,
    serviceVersion: env.FLUXORA_SERVICE_VERSION ?? "0.0.0",
    environment,

    tracesEndpoint,
    metricsEndpoint,
    logsEndpoint,

    metricExportIntervalMs: readPositiveInteger(
      env.OTEL_METRIC_EXPORT_INTERVAL_MS,
      10_000,
    ),
  };
}
