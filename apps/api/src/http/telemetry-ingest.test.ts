import assert from "node:assert/strict";
import http from "node:http";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, it } from "vitest";
import {
  TELEMETRY_INGEST_MAX_BODY_BYTES,
  TELEMETRY_INGEST_MAX_OBSERVATIONS,
  type OtlpExportMetricsServiceResponse,
  type OtlpExportTraceServiceResponse,
  type OtlpStatusErrorResponse,
  type User,
} from "@fluxora/shared-types";
import {
  TelemetrySourceInactiveError,
  TelemetrySourceNotFoundError,
  type IngestTelemetryObservationsInput,
  type IngestTelemetryObservationsResult,
} from "@fluxora/db";

import { createApiServer } from "./server.ts";
import type { TelemetryIngestHandlerDependencies } from "./telemetry-ingest.ts";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SOURCE_A = "22222222-2222-4222-8222-222222222222";
const REPO_A = "33333333-3333-4333-8333-333333333333";
const RUN_A = "44444444-4444-4444-8444-444444444444";
const NODE_A = "55555555-5555-4555-8555-555555555555";
const EVIDENCE_A = "66666666-6666-4666-8666-666666666666";

async function requestOtlp(
  server: http.Server,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | Buffer;
  } = {},
): Promise<{
  status: number;
  contentType: string | undefined;
  body: unknown;
}> {
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Server not listening");
  }

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: address.port,
        path,
        method: options.method ?? "POST",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          const contentType = res.headers["content-type"];
          try {
            resolve({
              status: res.statusCode ?? 0,
              contentType,
              body: raw.length > 0 ? JSON.parse(raw) : null,
            });
          } catch {
            resolve({
              status: res.statusCode ?? 0,
              contentType,
              body: { raw },
            });
          }
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

function createDeps(
  overrides: Partial<TelemetryIngestHandlerDependencies> = {},
): TelemetryIngestHandlerDependencies {
  const user: User = {
    id: USER_A,
    organizationId: ORG_A,
    githubUserId: 12345,
    email: "user@example.com",
    role: "admin",
    createdAt: new Date("2026-01-01T00:00:00Z"),
  };

  return {
    authenticateClerkToken: async (auth) => {
      if (auth !== "Bearer valid-token") {
        throw new Error("unauthorized");
      }
      return "clerk_user_a";
    },
    getClerkGithubIdentity: async () => ({
      ok: true,
      githubUserId: "12345",
      email: "user@example.com",
      organizationName: "Org A",
    }),
    provisionGithubUser: async () => user,
    getUserById: async () => user,
    ingestTelemetryObservations: async (
      _pool,
      input: IngestTelemetryObservationsInput,
    ): Promise<IngestTelemetryObservationsResult> => ({
      telemetrySourceId: input.telemetrySourceId,
      repositoryId: REPO_A,
      analysisRunId: RUN_A,
      observations: input.observations.map((obs, i) => ({
        id: `00000000-0000-4000-8000-00000000000${i}`,
        telemetrySourceId: input.telemetrySourceId,
        repositoryId: REPO_A,
        nodeId: NODE_A,
        metricName: obs.metricName,
        value: obs.value,
        observedAt: obs.observedAt,
        createdAt: new Date("2026-11-28T10:00:00Z"),
      })),
      correlations:
        input.observations.length > 0
          ? [
              {
                correlation: {
                  serviceName: input.observations[0]!.serviceName,
                  normalizedServiceName: "checkout-service",
                  matchType: "exact",
                  nodeId: NODE_A,
                  nodeName: "checkout-service",
                  confidence: 0.95,
                  analysisRunId: RUN_A,
                  candidateNodeIds: [NODE_A],
                  evidenceId: EVIDENCE_A,
                },
                observationCount: input.observations.length,
              },
            ]
          : [],
    }),
    pool: {} as never,
    ...overrides,
  };
}

describe("Step 68: POST /api/v1/telemetry/sources/:id/ingest (OTLP/HTTP JSON)", () => {
  let server: http.Server;
  let capturedInputs: IngestTelemetryObservationsInput[] = [];

  beforeAll(async () => {
    const deps = createDeps({
      ingestTelemetryObservations: async (pool, input) => {
        capturedInputs.push(input);
        return createDeps().ingestTelemetryObservations!(pool, input);
      },
    });
    server = createApiServer({
      wsOptions: { autoStartListener: false },
      telemetryIngestDeps: deps,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  it("accepts a standard OTLP ExportTraceServiceRequest and returns ExportTraceServiceResponse", async () => {
    capturedInputs = [];
    const tracePayload = {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "checkout-service" } },
            ],
          },
          scopeSpans: [
            {
              scope: { name: "fluxora.test", version: "1.0.0" },
              spans: [
                {
                  traceId: "5b8aa5a2d2c872e8321cf37308d69df2",
                  spanId: "051581bf3cb55c13",
                  parentSpanId: "0011223344556677",
                  name: "POST /checkout",
                  kind: 2,
                  startTimeUnixNano: "1732788000000000000",
                  endTimeUnixNano: "1732788000025000000",
                  status: { code: 2, message: "gateway error" },
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
      },
      body: JSON.stringify(tracePayload),
    });

    assert.equal(res.status, 200);
    assert.ok(res.contentType?.startsWith("application/json"));
    assert.deepEqual(res.body as OtlpExportTraceServiceResponse, {});
    assert.equal(capturedInputs.length, 1);
    assert.equal(capturedInputs[0]?.observations.length, 2);
    const durObs = capturedInputs[0]?.observations[0];
    const errObs = capturedInputs[0]?.observations[1];
    assert.equal(durObs?.metricName, "trace.span.duration_ms");
    assert.equal(durObs?.value, "25");
    assert.equal(durObs?.traceId, "5b8aa5a2d2c872e8321cf37308d69df2");
    assert.equal(durObs?.spanId, "051581bf3cb55c13");
    assert.equal(durObs?.parentSpanId, "0011223344556677");
    assert.equal(durObs?.spanKind, "server");
    assert.equal(durObs?.spanStatusCode, "error");
    assert.equal(durObs?.spanStatusMessage, "gateway error");
    assert.equal(durObs?.startTime?.getTime(), 1732788000000);
    assert.equal(durObs?.endTime?.getTime(), 1732788000025);
    assert.equal(errObs?.metricName, "trace.span.error");
    assert.equal(errObs?.value, "1");
    assert.equal(errObs?.traceId, "5b8aa5a2d2c872e8321cf37308d69df2");
    assert.equal(errObs?.spanId, "051581bf3cb55c13");
    assert.equal(errObs?.parentSpanId, "0011223344556677");
  });

  it("accepts a standard OTLP ExportMetricsServiceRequest (gauge & sum) and returns ExportMetricsServiceResponse", async () => {
    capturedInputs = [];
    const metricsPayload = {
      resourceMetrics: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "checkout-service" } },
            ],
          },
          scopeMetrics: [
            {
              scope: { name: "fluxora.test", version: "1.0.0" },
              metrics: [
                {
                  name: "http.server.requests",
                  sum: {
                    aggregationTemporality: 2, // CUMULATIVE
                    isMonotonic: true,
                    dataPoints: [
                      {
                        startTimeUnixNano: "1732787940000000000",
                        timeUnixNano: "1732788000000000000",
                        asInt: "42",
                      },
                    ],
                  },
                },
                {
                  name: "process.cpu.utilization",
                  gauge: {
                    dataPoints: [
                      {
                        timeUnixNano: "1732788000000000000",
                        asDouble: 0.65,
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
      },
      body: JSON.stringify(metricsPayload),
    });

    assert.equal(res.status, 200);
    assert.ok(res.contentType?.startsWith("application/json"));
    assert.deepEqual(res.body as OtlpExportMetricsServiceResponse, {});
    assert.equal(capturedInputs[0]?.observations.length, 2);
    assert.equal(capturedInputs[0]?.observations[0]?.metricName, "http.server.requests");
    assert.equal(capturedInputs[0]?.observations[0]?.metricKind, "sum");
    assert.equal(capturedInputs[0]?.observations[0]?.aggregationTemporality, "cumulative");
    assert.equal(capturedInputs[0]?.observations[0]?.isMonotonic, true);
    assert.equal(capturedInputs[0]?.observations[1]?.metricName, "process.cpu.utilization");
    assert.equal(capturedInputs[0]?.observations[1]?.metricKind, "gauge");
  });

  it("rejects combined resourceSpans and resourceMetrics in a single request", async () => {
    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ resourceSpans: [], resourceMetrics: [] }),
    });

    assert.equal(res.status, 400);
    const err = res.body as OtlpStatusErrorResponse;
    assert.equal(err.code, 3);
    assert.match(err.message, /not both/i);
  });

  it("returns OTLP partialSuccess.rejectedSpans for partial trace batches", async () => {
    const payload = {
      resourceSpans: [
        {
          resource: { attributes: [] }, // missing service.name with 2 spans -> 2 rejected
          scopeSpans: [
            {
              spans: [
                {
                  startTimeUnixNano: "1732788000000000000",
                  endTimeUnixNano: "1732788000010000000",
                },
                {
                  startTimeUnixNano: "1732788000000000000",
                  endTimeUnixNano: "1732788000020000000",
                },
              ],
            },
          ],
        },
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "checkout-service" } },
            ],
          },
          scopeSpans: [
            {
              spans: [
                {
                  startTimeUnixNano: "bad",
                  endTimeUnixNano: "1732788000010000000",
                }, // 1 rejected
                {
                  startTimeUnixNano: "1732788000000000000",
                  endTimeUnixNano: "1732788000015000000",
                }, // 1 accepted
              ],
            },
          ],
        },
      ],
    };

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 200);
    const body = res.body as OtlpExportTraceServiceResponse;
    assert.equal(body.partialSuccess?.rejectedSpans, 3);
    assert.ok(body.partialSuccess?.errorMessage);
  });

  it("returns OTLP partialSuccess.rejectedDataPoints for partial metric batches and rejects histograms", async () => {
    capturedInputs = [];
    const payload = {
      resourceMetrics: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "checkout-service" } },
            ],
          },
          scopeMetrics: [
            {
              metrics: [
                {
                  name: "http.server.duration",
                  histogram: {
                    aggregationTemporality: 2,
                    dataPoints: [
                      {
                        timeUnixNano: "1732788000000000000",
                        count: "5",
                        sum: 120.5,
                        bucketCounts: ["1", "2", "2"],
                        explicitBounds: [10, 50],
                      },
                    ],
                  },
                },
                {
                  name: "sum.missing.temporality",
                  sum: {
                    aggregationTemporality: 0, // UNSPECIFIED -> rejected
                    isMonotonic: true,
                    dataPoints: [
                      { timeUnixNano: "1732788000000000000", asInt: "1" },
                    ],
                  },
                },
                {
                  name: "cpu.usage",
                  gauge: {
                    dataPoints: [
                      { timeUnixNano: "invalid-nano", asDouble: 0.5 }, // 1 rejected
                      { timeUnixNano: "1732788000000000000", asDouble: 0.75 }, // 1 accepted
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 200);
    const body = res.body as OtlpExportMetricsServiceResponse;
    assert.equal(body.partialSuccess?.rejectedDataPoints, 3);
    assert.equal(capturedInputs[0]?.observations.length, 1);
    assert.equal(capturedInputs[0]?.observations[0]?.metricName, "cpu.usage");
  });

  it("rejects histogram-only batches with 400 OTLP Status rather than silently storing sum", async () => {
    const payload = {
      resourceMetrics: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "checkout-service" } },
            ],
          },
          scopeMetrics: [
            {
              metrics: [
                {
                  name: "http.server.duration",
                  histogram: {
                    aggregationTemporality: 2,
                    dataPoints: [
                      {
                        timeUnixNano: "1732788000000000000",
                        count: "2",
                        sum: 40,
                        bucketCounts: ["1", "1"],
                        explicitBounds: [25],
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 400);
    assert.equal((res.body as OtlpStatusErrorResponse).code, 3);
  });

  it("supports gzip-compressed OTLP requests and rejects decompression bombs and unsupported encodings", async () => {
    const validTrace = {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "checkout-service" } },
            ],
          },
          scopeSpans: [
            {
              spans: [
                {
                  startTimeUnixNano: "1732788000000000000",
                  endTimeUnixNano: "1732788000010000000",
                },
              ],
            },
          ],
        },
      ],
    };

    const gzRes = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
        "content-encoding": "gzip",
      },
      body: gzipSync(Buffer.from(JSON.stringify(validTrace), "utf8")),
    });
    assert.equal(gzRes.status, 200);
    assert.deepEqual(gzRes.body, {});

    // Unsupported Content-Encoding
    const brRes = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
        "content-encoding": "br",
      },
      body: JSON.stringify(validTrace),
    });
    assert.equal(brRes.status, 415);
    assert.equal((brRes.body as OtlpStatusErrorResponse).code, 3);

    // Corrupt gzip payload
    const badGzRes = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
        "content-encoding": "gzip",
      },
      body: Buffer.from("not-valid-gzip-bytes"),
    });
    assert.equal(badGzRes.status, 400);
    assert.equal((badGzRes.body as OtlpStatusErrorResponse).code, 3);

    // Decompression bomb: small compressed payload expanding past TELEMETRY_INGEST_MAX_BODY_BYTES
    const oversizedUncompressed = Buffer.alloc(TELEMETRY_INGEST_MAX_BODY_BYTES + 4096, "a");
    const bombCompressed = gzipSync(oversizedUncompressed);
    assert.ok(bombCompressed.length < TELEMETRY_INGEST_MAX_BODY_BYTES);
    const bombRes = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
        "content-encoding": "gzip",
      },
      body: bombCompressed,
    });
    assert.equal(bombRes.status, 413);
    assert.equal((bombRes.body as OtlpStatusErrorResponse).code, 8);
  });

  it("handles duplicate OTLP deliveries with at-least-once forwarding", async () => {
    capturedInputs = [];
    const payload = {
      resourceMetrics: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "checkout-service" } },
            ],
          },
          scopeMetrics: [
            {
              metrics: [
                {
                  name: "http.server.requests",
                  sum: {
                    aggregationTemporality: "AGGREGATION_TEMPORALITY_DELTA",
                    isMonotonic: true,
                    dataPoints: [
                      { timeUnixNano: "1732788000000000000", asInt: "1" },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const r1 = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    const r2 = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.deepEqual(r1.body, {});
    assert.deepEqual(r2.body, {});
    assert.equal(capturedInputs.length, 2);
  });

  it("rejects unsupported content types, unauthenticated requests, malformed payloads, and oversized batches", async () => {
    const unsupported = await requestOtlp(
      server,
      `/api/v1/telemetry/sources/${SOURCE_A}/ingest`,
      {
        headers: {
          authorization: "Bearer valid-token",
          "content-type": "application/x-protobuf",
        },
        body: "binary",
      },
    );
    assert.equal(unsupported.status, 415);
    assert.equal((unsupported.body as OtlpStatusErrorResponse).code, 3);

    const unauth = await requestOtlp(
      server,
      `/api/v1/telemetry/sources/${SOURCE_A}/ingest`,
      {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ resourceSpans: [] }),
      },
    );
    assert.equal(unauth.status, 401);
    assert.equal((unauth.body as OtlpStatusErrorResponse).code, 16);

    const malformed = await requestOtlp(
      server,
      `/api/v1/telemetry/sources/${SOURCE_A}/ingest`,
      {
        headers: {
          authorization: "Bearer valid-token",
          "content-type": "application/json",
        },
        body: "{bad-json",
      },
    );
    assert.equal(malformed.status, 400);
    assert.equal((malformed.body as OtlpStatusErrorResponse).code, 3);

    const clientOrg = await requestOtlp(
      server,
      `/api/v1/telemetry/sources/${SOURCE_A}/ingest`,
      {
        headers: {
          authorization: "Bearer valid-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ organization_id: ORG_A, resourceSpans: [] }),
      },
    );
    assert.equal(clientOrg.status, 400);
    assert.equal((clientOrg.body as OtlpStatusErrorResponse).code, 3);

    const oversizedDataPoints = Array.from(
      { length: TELEMETRY_INGEST_MAX_OBSERVATIONS + 1 },
      () => ({ timeUnixNano: "1732788000000000000", asDouble: 1 }),
    );
    const oversized = await requestOtlp(
      server,
      `/api/v1/telemetry/sources/${SOURCE_A}/ingest`,
      {
        headers: {
          authorization: "Bearer valid-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          resourceMetrics: [
            {
              resource: {
                attributes: [{ key: "service.name", value: { stringValue: "svc" } }],
              },
              scopeMetrics: [
                { metrics: [{ name: "m", gauge: { dataPoints: oversizedDataPoints } }] },
              ],
            },
          ],
        }),
      },
    );
    assert.equal(oversized.status, 413);
    assert.equal((oversized.body as OtlpStatusErrorResponse).code, 8);
  });

  it("maps TelemetrySourceNotFoundError to 404, TelemetrySourceInactiveError to 409, and DB failures to 500", async () => {
    const notFoundServer = createApiServer({
      wsOptions: { autoStartListener: false },
      telemetryIngestDeps: createDeps({
        ingestTelemetryObservations: async () => {
          throw new TelemetrySourceNotFoundError();
        },
      }),
    });
    await new Promise<void>((resolve) => notFoundServer.listen(0, "127.0.0.1", resolve));
    const r404 = await requestOtlp(
      notFoundServer,
      `/api/v1/telemetry/sources/${SOURCE_A}/ingest`,
      {
        headers: {
          authorization: "Bearer valid-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ resourceSpans: [] }),
      },
    );
    assert.equal(r404.status, 404);
    assert.equal((r404.body as OtlpStatusErrorResponse).code, 5);
    await new Promise<void>((resolve) => notFoundServer.close(() => resolve()));

    const inactiveServer = createApiServer({
      wsOptions: { autoStartListener: false },
      telemetryIngestDeps: createDeps({
        ingestTelemetryObservations: async () => {
          throw new TelemetrySourceInactiveError("disabled");
        },
      }),
    });
    await new Promise<void>((resolve) => inactiveServer.listen(0, "127.0.0.1", resolve));
    const r409 = await requestOtlp(
      inactiveServer,
      `/api/v1/telemetry/sources/${SOURCE_A}/ingest`,
      {
        headers: {
          authorization: "Bearer valid-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ resourceSpans: [] }),
      },
    );
    assert.equal(r409.status, 409);
    assert.equal((r409.body as OtlpStatusErrorResponse).code, 9);
    await new Promise<void>((resolve) => inactiveServer.close(() => resolve()));

    const dbFailServer = createApiServer({
      wsOptions: { autoStartListener: false },
      telemetryIngestDeps: createDeps({
        ingestTelemetryObservations: async () => {
          throw new Error("connection terminated");
        },
      }),
    });
    await new Promise<void>((resolve) => dbFailServer.listen(0, "127.0.0.1", resolve));
    const r500 = await requestOtlp(
      dbFailServer,
      `/api/v1/telemetry/sources/${SOURCE_A}/ingest`,
      {
        headers: {
          authorization: "Bearer valid-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ resourceSpans: [] }),
      },
    );
    assert.equal(r500.status, 500);
    assert.equal((r500.body as OtlpStatusErrorResponse).code, 13);
    await new Promise<void>((resolve) => dbFailServer.close(() => resolve()));
  });

  it("parses fluxora.circuit_breaker.trip_count with dependencyServiceName, metricUnit, and delta interval (Step 71)", async () => {
    capturedInputs = [];
    const payload = {
      resourceMetrics: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "api-gateway" } },
            ],
          },
          scopeMetrics: [
            {
              metrics: [
                {
                  name: "fluxora.circuit_breaker.trip_count",
                  unit: "1",
                  sum: {
                    aggregationTemporality: 1, // DELTA
                    isMonotonic: true,
                    dataPoints: [
                      {
                        startTimeUnixNano: "1732787940000000000",
                        timeUnixNano: "1732788000000000000",
                        asInt: "3",
                        attributes: [
                          {
                            key: "fluxora.dependency.service",
                            value: { stringValue: "payments-api" },
                          },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 200);
    assert.equal(capturedInputs[0]?.observations.length, 1);
    const obs = capturedInputs[0]!.observations[0]!;
    assert.equal(obs.serviceName, "api-gateway");
    assert.equal(obs.dependencyServiceName, "payments-api");
    assert.equal(obs.metricName, "fluxora.circuit_breaker.trip_count");
    assert.equal(obs.metricUnit, "1");
    assert.equal(obs.value, "3");
    assert.equal(obs.signalType, "metric");
    assert.equal(obs.metricKind, "sum");
    assert.equal(obs.aggregationTemporality, "delta");
    assert.equal(obs.isMonotonic, true);
    assert.ok(obs.startTime instanceof Date);
    assert.ok(obs.endTime instanceof Date);
    assert.equal(obs.endTime!.getTime() - obs.startTime!.getTime(), 60_000);
  });

  it("rejects malformed or conflicting fluxora.dependency.service attributes and invalid intervals (Step 71)", async () => {
    capturedInputs = [];
    const payload = {
      resourceMetrics: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "api-gateway" } },
            ],
          },
          scopeMetrics: [
            {
              metrics: [
                {
                  name: "fluxora.circuit_breaker.trip_count",
                  unit: "1",
                  sum: {
                    aggregationTemporality: 1,
                    isMonotonic: true,
                    dataPoints: [
                      // 1. malformed dependency attribute (intValue instead of stringValue)
                      {
                        startTimeUnixNano: "1732787940000000000",
                        timeUnixNano: "1732788000000000000",
                        asInt: "1",
                        attributes: [
                          {
                            key: "fluxora.dependency.service",
                            value: { intValue: "123" },
                          },
                        ],
                      },
                      // 2. duplicate conflicting dependency attributes
                      {
                        startTimeUnixNano: "1732787940000000000",
                        timeUnixNano: "1732788000000000000",
                        asInt: "1",
                        attributes: [
                          {
                            key: "fluxora.dependency.service",
                            value: { stringValue: "payments-api" },
                          },
                          {
                            key: "fluxora.dependency.service",
                            value: { stringValue: "billing-api" },
                          },
                        ],
                      },
                      // 3. endTime < startTime
                      {
                        startTimeUnixNano: "1732788060000000000",
                        timeUnixNano: "1732788000000000000",
                        asInt: "1",
                        attributes: [
                          {
                            key: "fluxora.dependency.service",
                            value: { stringValue: "payments-api" },
                          },
                        ],
                      },
                      // 4. valid data point so batch partially succeeds
                      {
                        startTimeUnixNano: "1732787940000000000",
                        timeUnixNano: "1732788000000000000",
                        asInt: "2",
                        attributes: [
                          {
                            key: "fluxora.dependency.service",
                            value: { stringValue: "payments-api" },
                          },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: {
        authorization: "Bearer valid-token",
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 200);
    const body = res.body as OtlpExportMetricsServiceResponse;
    assert.equal(body.partialSuccess?.rejectedDataPoints, 3);
    assert.equal(capturedInputs[0]?.observations.length, 1);
    assert.equal(capturedInputs[0]?.observations[0]?.value, "2");
  });

  // ---------------------------------------------------------------------------
  // Step 71 — interval validation tests for fluxora.circuit_breaker.trip_count
  // ---------------------------------------------------------------------------

  function makeTripCountPayload(dataPoints: unknown[]) {
    return {
      resourceMetrics: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "api-gateway" } },
            ],
          },
          scopeMetrics: [
            {
              metrics: [
                {
                  name: "fluxora.circuit_breaker.trip_count",
                  unit: "1",
                  sum: {
                    aggregationTemporality: 1, // DELTA
                    isMonotonic: true,
                    dataPoints,
                  },
                },
              ],
            },
          ],
        },
      ],
    };
  }

  const VALID_DEP_ATTR = [
    { key: "fluxora.dependency.service", value: { stringValue: "payments-api" } },
  ];
  const START_NANO = "1732787940000000000";
  const END_NANO = "1732788000000000000";
  const REVERSED_END_NANO = "1732787800000000000"; // before START_NANO
  const INVALID_NANO = "not-a-number";

  it("Step 71 interval: rejects trip_count data point with missing startTimeUnixNano", async () => {
    capturedInputs = [];
    const payload = makeTripCountPayload([
      {
        // no startTimeUnixNano
        timeUnixNano: END_NANO,
        asInt: "1",
        attributes: VALID_DEP_ATTR,
      },
    ]);

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: { authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    // All rejected → 400 (all-invalid batch)
    assert.equal(res.status, 400);
    assert.equal(capturedInputs.length, 0, "no observations accepted");
  });

  it("Step 71 interval: rejects trip_count data point with missing timeUnixNano", async () => {
    capturedInputs = [];
    const payload = makeTripCountPayload([
      {
        startTimeUnixNano: START_NANO,
        // no timeUnixNano
        asInt: "1",
        attributes: VALID_DEP_ATTR,
      },
    ]);

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: { authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 400);
    assert.equal(capturedInputs.length, 0, "no observations accepted");
  });

  it("Step 71 interval: rejects trip_count data point with malformed startTimeUnixNano", async () => {
    capturedInputs = [];
    const payload = makeTripCountPayload([
      {
        startTimeUnixNano: INVALID_NANO,
        timeUnixNano: END_NANO,
        asInt: "1",
        attributes: VALID_DEP_ATTR,
      },
    ]);

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: { authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 400);
    assert.equal(capturedInputs.length, 0, "no observations accepted");
  });

  it("Step 71 interval: rejects trip_count data point with malformed timeUnixNano", async () => {
    capturedInputs = [];
    const payload = makeTripCountPayload([
      {
        startTimeUnixNano: START_NANO,
        timeUnixNano: INVALID_NANO,
        asInt: "1",
        attributes: VALID_DEP_ATTR,
      },
    ]);

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: { authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 400);
    assert.equal(capturedInputs.length, 0, "no observations accepted");
  });

  it("Step 71 interval: rejects trip_count data point with reversed interval (end < start)", async () => {
    capturedInputs = [];
    const payload = makeTripCountPayload([
      {
        startTimeUnixNano: START_NANO,
        timeUnixNano: REVERSED_END_NANO,
        asInt: "1",
        attributes: VALID_DEP_ATTR,
      },
    ]);

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: { authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 400);
    assert.equal(capturedInputs.length, 0, "no observations accepted");
  });

  it("Step 71 interval: accepts valid trip_count data point with both timestamps present and end >= start", async () => {
    capturedInputs = [];
    const payload = makeTripCountPayload([
      {
        startTimeUnixNano: START_NANO,
        timeUnixNano: END_NANO,
        asInt: "5",
        attributes: VALID_DEP_ATTR,
      },
    ]);

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: { authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 200);
    assert.equal(capturedInputs[0]?.observations.length, 1);
    const obs = capturedInputs[0]!.observations[0]!;
    assert.equal(obs.metricName, "fluxora.circuit_breaker.trip_count");
    assert.equal(obs.value, "5");
    assert.ok(obs.startTime instanceof Date);
    assert.ok(obs.endTime instanceof Date);
    assert.equal(obs.endTime!.getTime() - obs.startTime!.getTime(), 60_000);
  });

  it("Step 71 interval: partial batch — invalid trip_count dp rejected, valid dp accepted", async () => {
    capturedInputs = [];
    const payload = makeTripCountPayload([
      // rejected: missing startTimeUnixNano
      {
        timeUnixNano: END_NANO,
        asInt: "2",
        attributes: VALID_DEP_ATTR,
      },
      // accepted: valid interval
      {
        startTimeUnixNano: START_NANO,
        timeUnixNano: END_NANO,
        asInt: "7",
        attributes: VALID_DEP_ATTR,
      },
    ]);

    const res = await requestOtlp(server, `/api/v1/telemetry/sources/${SOURCE_A}/ingest`, {
      headers: { authorization: "Bearer valid-token", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    assert.equal(res.status, 200);
    const body = res.body as OtlpExportMetricsServiceResponse;
    assert.equal(body.partialSuccess?.rejectedDataPoints, 1);
    assert.equal(capturedInputs[0]?.observations.length, 1);
    assert.equal(capturedInputs[0]!.observations[0]!.value, "7");
  });
});
