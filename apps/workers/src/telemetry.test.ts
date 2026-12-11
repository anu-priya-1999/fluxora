import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  loadRootEnvSpy,
  loadObservabilityConfigSpy,
  createOpenTelemetrySdkSpy,
  shutdownOpenTelemetrySdkSpy,
  sdkStartSpy,
  mockSdk,
} = vi.hoisted(() => {
  const sdkStartSpy = vi.fn();
  const mockSdk = {
    start: sdkStartSpy,
    shutdown: vi.fn(async () => undefined),
  };

  return {
    loadRootEnvSpy: vi.fn(),
    loadObservabilityConfigSpy: vi.fn((defaultServiceName: string) => ({
      serviceName: defaultServiceName,
      serviceVersion: "0.0.0",
      environment: "test",
      tracesEndpoint: "http://localhost:4318/v1/traces",
      metricsEndpoint: "http://localhost:4318/v1/metrics",
      logsEndpoint: "http://localhost:4318/v1/logs",
      metricExportIntervalMs: 10_000,
    })),
    createOpenTelemetrySdkSpy: vi.fn(() => mockSdk),
    shutdownOpenTelemetrySdkSpy: vi.fn(async () => undefined),
    sdkStartSpy,
    mockSdk,
  };
});

vi.mock("./env.ts", () => ({
  loadRootEnv: loadRootEnvSpy,
}));

vi.mock("@fluxora/observability", () => ({
  loadObservabilityConfig: loadObservabilityConfigSpy,
  createOpenTelemetrySdk: createOpenTelemetrySdkSpy,
  shutdownOpenTelemetrySdk: shutdownOpenTelemetrySdkSpy,
}));

import { createWorkerShutdownHandler } from "./shutdown.ts";
import { shutdownTelemetry, startWorkerTelemetry } from "./telemetry.ts";

describe("worker telemetry bootstrap and shutdown", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    loadRootEnvSpy.mockClear();
    loadObservabilityConfigSpy.mockClear();
    createOpenTelemetrySdkSpy.mockClear();
    shutdownOpenTelemetrySdkSpy.mockClear();
    sdkStartSpy.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads root env, creates the shared OTel SDK for @fluxora/workers, starts it, and shuts down idempotently", async () => {
    const controller = startWorkerTelemetry("@fluxora/workers");

    expect(loadRootEnvSpy).toHaveBeenCalledTimes(1);
    expect(loadObservabilityConfigSpy).toHaveBeenCalledWith("@fluxora/workers");
    expect(createOpenTelemetrySdkSpy).toHaveBeenCalledWith(controller.config);
    expect(sdkStartSpy).toHaveBeenCalledTimes(1);

    await controller.shutdown();
    await controller.shutdown();

    expect(shutdownOpenTelemetrySdkSpy).toHaveBeenCalledTimes(1);
    expect(shutdownOpenTelemetrySdkSpy).toHaveBeenCalledWith(mockSdk);
  });

  it("exposes singleton shutdownTelemetry for worker process termination", async () => {
    await shutdownTelemetry();
    await shutdownTelemetry();

    expect(shutdownOpenTelemetrySdkSpy).toHaveBeenCalledTimes(1);
    expect(shutdownOpenTelemetrySdkSpy).toHaveBeenCalledWith(mockSdk);
  });

  it("aborts worker, waits for in-flight run, closes pool, flushes telemetry, and ignores duplicate signals", async () => {
    const events: string[] = [];
    const abortController = new AbortController();
    let resolveWorker!: () => void;
    const workerRunPromise = new Promise<void>((resolve) => {
      resolveWorker = () => {
        events.push("worker:settled");
        resolve();
      };
    });
    const exitCodes: number[] = [];

    const stop = createWorkerShutdownHandler({
      abortController,
      workerRunPromise,
      closePool: async () => {
        events.push("pool:closed");
      },
      shutdownTelemetry: async () => {
        events.push("telemetry:shutdown");
      },
      onExit: (code) => {
        events.push(`exit:${code}`);
        exitCodes.push(code);
      },
    });

    const firstCall = stop();
    const secondCall = stop();

    expect(abortController.signal.aborted).toBe(true);
    expect(events).toEqual([]);

    resolveWorker();
    await Promise.all([firstCall, secondCall]);

    expect(events).toEqual([
      "worker:settled",
      "pool:closed",
      "telemetry:shutdown",
      "exit:0",
    ]);
    expect(exitCodes).toEqual([0]);
  });

  it("exits with code 1 without unhandled rejection when telemetry shutdown fails", async () => {
    const logError = vi.fn();
    const exitCodes: number[] = [];

    const stop = createWorkerShutdownHandler({
      abortController: new AbortController(),
      workerRunPromise: Promise.resolve(),
      closePool: async () => undefined,
      shutdownTelemetry: async () => {
        throw new Error("collector unreachable");
      },
      onExit: (code) => {
        exitCodes.push(code);
      },
      logError,
    });

    await stop();

    expect(logError).toHaveBeenCalledWith(
      "[observability] shutdown failed:",
      expect.any(Error),
    );
    expect(exitCodes).toEqual([1]);
  });
});
