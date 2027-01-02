import { afterEach, describe, expect, it, vi } from "vitest";

import {
  resolveWorkerHealthPort,
  startWorkerHealthServer,
  type WorkerHealthServerHandle,
} from "./health.ts";
import { createWorkerShutdownHandler } from "./shutdown.ts";

describe("Worker health probing & shutdown (Step 85)", () => {
  const handles: WorkerHealthServerHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const handle = handles.pop();
      if (handle) {
        await handle.close();
      }
    }
  });

  it("validates WORKER_HEALTH_PORT and fails closed on invalid values", () => {
    expect(resolveWorkerHealthPort({})).toBeUndefined();
    expect(resolveWorkerHealthPort({ WORKER_HEALTH_PORT: "8081" })).toBe(8081);
    expect(() =>
      resolveWorkerHealthPort({ WORKER_HEALTH_PORT: "abc" }),
    ).toThrow("WORKER_HEALTH_PORT must be an integer.");
    expect(() =>
      resolveWorkerHealthPort({ WORKER_HEALTH_PORT: "70000" }),
    ).toThrow("WORKER_HEALTH_PORT must be between 1 and 65535.");
  });

  it("serves /livez (200) and /readyz (200 -> 503 on DB error or drain) without leaking secrets", async () => {
    let draining = false;
    let dbFails = false;

    const handle = await startWorkerHealthServer({
      port: 0,
      workerId: "fluxora-worker-ingest-1",
      workerPool: "ingest",
      isDraining: () => draining,
      checkDb: async () => {
        if (dbFails) {
          throw new Error(
            "connect ECONNREFUSED postgres://fluxora_worker_ingest:workerpass@db:5432/fluxora",
          );
        }
      },
    });
    handles.push(handle);

    const liveRes = await fetch(`http://127.0.0.1:${handle.port}/livez`);
    expect(liveRes.status).toBe(200);
    expect(await liveRes.json()).toEqual({
      status: "ok",
      service: "fluxora-worker",
      workerPool: "ingest",
      workerId: "fluxora-worker-ingest-1",
    });

    const readyOk = await fetch(`http://127.0.0.1:${handle.port}/readyz`);
    expect(readyOk.status).toBe(200);

    // DB failure flips /readyz to 503 without leaking credentials while /livez stays 200
    dbFails = true;
    const readyFail = await fetch(`http://127.0.0.1:${handle.port}/readyz`);
    expect(readyFail.status).toBe(503);
    const failText = await readyFail.text();
    expect(failText).not.toContain("workerpass");
    expect(failText).not.toContain("postgres://");
    expect((await fetch(`http://127.0.0.1:${handle.port}/livez`)).status).toBe(
      200,
    );

    // Draining flips /readyz to 503 draining while /livez stays 200
    dbFails = false;
    draining = true;
    const readyDraining = await fetch(`http://127.0.0.1:${handle.port}/readyz`);
    expect(readyDraining.status).toBe(503);
    expect((await readyDraining.json()) as Record<string, unknown>).toMatchObject({
      status: "draining",
    });
    expect((await fetch(`http://127.0.0.1:${handle.port}/livez`)).status).toBe(
      200,
    );
  });

  it("closes health server during idempotent worker shutdown", async () => {
    const abortController = new AbortController();
    const closeHealthServer = vi.fn(async () => {});
    const closePool = vi.fn(async () => {});
    const shutdownTelemetry = vi.fn(async () => {});
    const onExit = vi.fn();

    const stop = createWorkerShutdownHandler({
      abortController,
      workerRunPromise: Promise.resolve(),
      closeHealthServer,
      closePool,
      shutdownTelemetry,
      onExit,
    });

    await Promise.all([stop(), stop()]);

    expect(abortController.signal.aborted).toBe(true);
    expect(closeHealthServer).toHaveBeenCalledTimes(1);
    expect(closePool).toHaveBeenCalledTimes(1);
    expect(shutdownTelemetry).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith(0);
  });
});
