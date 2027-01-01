import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { loadObservabilityConfig } from "./config.ts";

describe("loadObservabilityConfig", () => {
  it("allows default http://localhost:4318 sidecar in production", () => {
    const config = loadObservabilityConfig("@fluxora/api", {
      NODE_ENV: "production",
    });

    assert.equal(config.tracesEndpoint, "http://localhost:4318/v1/traces");
    assert.equal(config.metricsEndpoint, "http://localhost:4318/v1/metrics");
    assert.equal(config.logsEndpoint, "http://localhost:4318/v1/logs");
  });

  it("allows explicit loopback sidecar HTTP endpoints in production", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      const config = loadObservabilityConfig("@fluxora/workers", {
        NODE_ENV: "production",
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://${host}:4318`,
      });
      assert.equal(config.tracesEndpoint, `http://${host}:4318/v1/traces`);
    }
  });

  it("allows remote HTTPS OTLP endpoints in production", () => {
    const config = loadObservabilityConfig("@fluxora/api", {
      NODE_ENV: "production",
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://otel.fluxora.internal:4318",
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT:
        "https://logs.otel.fluxora.internal/v1/logs",
    });

    assert.equal(
      config.tracesEndpoint,
      "https://otel.fluxora.internal:4318/v1/traces",
    );
    assert.equal(
      config.metricsEndpoint,
      "https://otel.fluxora.internal:4318/v1/metrics",
    );
    assert.equal(
      config.logsEndpoint,
      "https://logs.otel.fluxora.internal/v1/logs",
    );
  });

  it("rejects remote HTTP OTLP base and signal endpoints in production", () => {
    assert.throws(
      () =>
        loadObservabilityConfig("@fluxora/api", {
          NODE_ENV: "production",
          OTEL_EXPORTER_OTLP_ENDPOINT: "http://otel.fluxora.internal:4318",
        }),
      /must use https:\/\/ for remote endpoints in NODE_ENV=production/,
    );

    assert.throws(
      () =>
        loadObservabilityConfig("@fluxora/api", {
          NODE_ENV: "production",
          OTEL_EXPORTER_OTLP_TRACES_ENDPOINT:
            "http://10.0.1.50:4318/v1/traces",
        }),
      /OTEL_EXPORTER_OTLP_TRACES_ENDPOINT must use https:\/\//,
    );

    assert.throws(
      () =>
        loadObservabilityConfig("@fluxora/workers", {
          NODE_ENV: "production",
          OTEL_EXPORTER_OTLP_METRICS_ENDPOINT:
            "http://collector.example.com/v1/metrics",
        }),
      /OTEL_EXPORTER_OTLP_METRICS_ENDPOINT must use https:\/\//,
    );

    assert.throws(
      () =>
        loadObservabilityConfig("@fluxora/workers", {
          NODE_ENV: "production",
          OTEL_EXPORTER_OTLP_LOGS_ENDPOINT:
            "http://collector.example.com/v1/logs",
        }),
      /OTEL_EXPORTER_OTLP_LOGS_ENDPOINT must use https:\/\//,
    );
  });

  it("rejects embedded credentials, invalid URLs, and non-HTTP schemes", () => {
    assert.throws(
      () =>
        loadObservabilityConfig("@fluxora/api", {
          NODE_ENV: "production",
          OTEL_EXPORTER_OTLP_ENDPOINT: "https://user:pass@otel.example.com",
        }),
      /must not include credentials/,
    );

    assert.throws(
      () =>
        loadObservabilityConfig("@fluxora/api", {
          NODE_ENV: "production",
          OTEL_EXPORTER_OTLP_ENDPOINT: "ftp://otel.example.com",
        }),
      /must use https:\/\/ or http:\/\//,
    );

    assert.throws(
      () =>
        loadObservabilityConfig("@fluxora/api", {
          NODE_ENV: "development",
          OTEL_EXPORTER_OTLP_ENDPOINT: "not-a-url",
        }),
      /is not a valid URL/,
    );
  });

  it("rejects NODE_TLS_REJECT_UNAUTHORIZED=0 in production", () => {
    assert.throws(
      () =>
        loadObservabilityConfig("@fluxora/api", {
          NODE_ENV: "production",
          NODE_TLS_REJECT_UNAUTHORIZED: "0",
        }),
      /NODE_TLS_REJECT_UNAUTHORIZED=0 is prohibited in NODE_ENV=production/,
    );
  });

  it("allows remote HTTP OTLP endpoints outside production", () => {
    const config = loadObservabilityConfig("@fluxora/api", {
      NODE_ENV: "development",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://otel.local:4318",
    });

    assert.equal(config.tracesEndpoint, "http://otel.local:4318/v1/traces");
  });
});
