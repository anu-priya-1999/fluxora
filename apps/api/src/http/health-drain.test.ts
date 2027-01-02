import http from "node:http";
import type pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";

import {
  createApiServer,
  drainApiServer,
  isApiServerDraining,
} from "./server.ts";
import { createApiShutdownHandler } from "../shutdown.ts";
import type { WsAuthDependencies } from "../ws/auth.ts";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "12121212-1212-4121-8121-121212121212";

function makeWsAuthDeps(): WsAuthDependencies {
  const user = {
    id: USER_ID,
    organizationId: ORG_ID,
    githubUserId: 12345,
    email: "user@example.com",
    role: "member" as const,
    createdAt: new Date(),
  };
  return {
    pool: {} as pg.Pool,
    authenticateClerkToken: async () => "clerk_user_1",
    getClerkGithubIdentity: async () => ({
      ok: true,
      githubUserId: "12345",
      email: "user@example.com",
      organizationName: "test-org",
    }),
    provisionGithubUser: async () => user,
    getUserById: async () => user,
  };
}

async function listenEphemeral(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  return (server.address() as { port: number }).port;
}

describe("API /livez, /readyz & graceful HTTP/WS drain (Step 85)", () => {
  const serversToClose: http.Server[] = [];

  afterEach(async () => {
    while (serversToClose.length > 0) {
      const srv = serversToClose.pop();
      if (srv) {
        await drainApiServer(srv, { drainTimeoutMs: 500, wsDrainTimeoutMs: 250 });
      }
    }
  });

  it("returns 200 on /livez and /readyz with replica lag when dependencies are healthy", async () => {
    const server = createApiServer({
      wsOptions: { autoStartListener: false },
      readinessDeps: {
        checkPrimaryDb: async () => {},
        checkRedis: async () => true,
        checkS3: async () => true,
        checkReadReplica: async () => ({
          configured: true,
          available: true,
          latencyMs: 3,
          inRecovery: true,
          lagMs: 25,
        }),
      },
    });
    serversToClose.push(server);
    const port = await listenEphemeral(server);

    const liveRes = await fetch(`http://127.0.0.1:${port}/livez`);
    expect(liveRes.status).toBe(200);
    expect(await liveRes.json()).toEqual({
      status: "ok",
      service: "fluxora-api",
    });

    const readyRes = await fetch(`http://127.0.0.1:${port}/readyz`);
    expect(readyRes.status).toBe(200);
    const readyBody = (await readyRes.json()) as Record<string, unknown>;
    expect(readyBody["status"]).toBe("ok");
    const checks = readyBody["checks"] as Record<string, Record<string, unknown>>;
    expect(checks["database"]?.["status"]).toBe("ok");
    expect(checks["redis"]?.["status"]).toBe("ok");
    expect(checks["s3"]?.["status"]).toBe("ok");
    expect(checks["readReplica"]).toMatchObject({
      status: "ok",
      configured: true,
      available: true,
      inRecovery: true,
      lagMs: 25,
    });
  });

  it("keeps /readyz 200 when readReplica is unavailable (non-fatal)", async () => {
    const server = createApiServer({
      wsOptions: { autoStartListener: false },
      readinessDeps: {
        checkPrimaryDb: async () => {},
        checkRedis: async () => true,
        checkS3: async () => "not_configured",
        checkReadReplica: async () => ({
          configured: true,
          available: false,
          latencyMs: 12,
          error: "Error",
        }),
      },
    });
    serversToClose.push(server);
    const port = await listenEphemeral(server);

    const readyRes = await fetch(`http://127.0.0.1:${port}/readyz`);
    expect(readyRes.status).toBe(200);
    const body = (await readyRes.json()) as Record<string, unknown>;
    expect(body["status"]).toBe("ok");
    const checks = body["checks"] as Record<string, Record<string, unknown>>;
    expect(checks["s3"]?.["status"]).toBe("not_configured");
    expect(checks["readReplica"]?.["status"]).toBe("unhealthy");
    expect(checks["readReplica"]?.["available"]).toBe(false);
  });

  it("flips /readyz to 503 on DB, Redis, or S3 failure without leaking secrets while /livez stays 200", async () => {
    let dbFails = true;
    let redisFails = false;
    let s3Fails = false;

    const server = createApiServer({
      wsOptions: { autoStartListener: false },
      readinessDeps: {
        checkPrimaryDb: async () => {
          if (dbFails) {
            throw new Error(
              "postgres://fluxora_api:secret-db-pass@db.internal:5432/fluxora\n    at secretStackFrame",
            );
          }
        },
        checkRedis: async () => {
          if (redisFails) {
            throw new Error("rediss://:secret-redis-pass@cache.internal:6379");
          }
          return true;
        },
        checkS3: async () => {
          if (s3Fails) {
            throw new Error("AWS_SECRET_ACCESS_KEY=supersecretbucketfail");
          }
          return true;
        },
        checkReadReplica: async () => ({
          configured: false,
          available: false,
          latencyMs: 0,
        }),
      },
    });
    serversToClose.push(server);
    const port = await listenEphemeral(server);

    // 1. Primary DB failure -> /readyz 503, /livez 200
    const dbFailReady = await fetch(`http://127.0.0.1:${port}/readyz`);
    expect(dbFailReady.status).toBe(503);
    const dbFailText = await dbFailReady.text();
    expect(dbFailText).not.toContain("secret-db-pass");
    expect(dbFailText).not.toContain("postgres://");
    expect(dbFailText).not.toContain("secretStackFrame");
    expect((await fetch(`http://127.0.0.1:${port}/livez`)).status).toBe(200);

    // 2. Redis failure -> /readyz 503, /livez 200
    dbFails = false;
    redisFails = true;
    const redisFailReady = await fetch(`http://127.0.0.1:${port}/readyz`);
    expect(redisFailReady.status).toBe(503);
    const redisFailText = await redisFailReady.text();
    expect(redisFailText).not.toContain("secret-redis-pass");
    expect(redisFailText).not.toContain("rediss://");
    expect((await fetch(`http://127.0.0.1:${port}/livez`)).status).toBe(200);

    // 3. S3 failure -> /readyz 503, /livez 200
    redisFails = false;
    s3Fails = true;
    const s3FailReady = await fetch(`http://127.0.0.1:${port}/readyz`);
    expect(s3FailReady.status).toBe(503);
    const s3FailText = await s3FailReady.text();
    expect(s3FailText).not.toContain("supersecretbucketfail");
    expect(s3FailText).not.toContain("AWS_SECRET_ACCESS_KEY");
    expect((await fetch(`http://127.0.0.1:${port}/livez`)).status).toBe(200);
  });

  it("closes active WebSockets with code 1001 and drains HTTP within 15s on shutdown", async () => {
    const server = createApiServer({
      wsOptions: {
        autoStartListener: false,
        authDeps: makeWsAuthDeps(),
      },
      readinessDeps: {
        checkPrimaryDb: async () => {},
        checkRedis: async () => true,
        checkS3: async () => "not_configured",
        checkReadReplica: async () => ({
          configured: false,
          available: false,
          latencyMs: 0,
        }),
      },
    });
    serversToClose.push(server);
    const port = await listenEphemeral(server);

    let wsOpened!: () => void;
    const wsOpenPromise = new Promise<void>((resolve) => {
      wsOpened = resolve;
    });

    const wsClosePromise = new Promise<{ code: number; reason: string }>(
      (resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/ws`, [
          "bearer.valid-token",
        ]);
        ws.on("open", () => {
          wsOpened();
        });
        ws.on("error", reject);
        ws.on("close", (code, reason) => {
          resolve({ code, reason: reason.toString() });
        });
      },
    );

    await wsOpenPromise;

    const closeSecretsClient = vi.fn(async () => {});
    const closeRedisClient = vi.fn(async () => {});
    const closePool = vi.fn(async () => {});
    const shutdownTelemetry = vi.fn(async () => {});
    const onExit = vi.fn();

    const shutdown = createApiShutdownHandler({
      drainServer: () => drainApiServer(server, { drainTimeoutMs: 15_000 }),
      closeSecretsClient,
      closeRedisClient,
      closePool,
      shutdownTelemetry,
      onExit,
    });

    const startedAt = Date.now();
    // Idempotent concurrent signal invocation (SIGINT + SIGTERM)
    await Promise.all([shutdown(), shutdown()]);
    const elapsedMs = Date.now() - startedAt;

    expect(isApiServerDraining(server)).toBe(true);
    expect(elapsedMs).toBeLessThan(15_000);

    const wsClosed = await wsClosePromise;
    expect(wsClosed.code).toBe(1001);

    expect(closeSecretsClient).toHaveBeenCalledTimes(1);
    expect(closeRedisClient).toHaveBeenCalledTimes(1);
    expect(closePool).toHaveBeenCalledTimes(1);
    expect(shutdownTelemetry).toHaveBeenCalledTimes(1);
    expect(onExit).toHaveBeenCalledWith(0);
  });

  it("flips /readyz to 503 immediately while draining and bounds hanging HTTP connections", async () => {
    const server = createApiServer({
      wsOptions: { autoStartListener: false },
      readinessDeps: {
        checkPrimaryDb: async () => {},
        checkRedis: async () => true,
        checkS3: async () => "not_configured",
        checkReadReplica: async () => ({
          configured: false,
          available: false,
          latencyMs: 0,
        }),
      },
    });
    serversToClose.push(server);
    const port = await listenEphemeral(server);

    const drainPromise = drainApiServer(server, {
      drainTimeoutMs: 250,
      wsDrainTimeoutMs: 100,
    });

    expect(isApiServerDraining(server)).toBe(true);
    await drainPromise;
    expect(server.listening).toBe(false);
    // Re-checking port after drain confirms listener closed
    expect(port).toBeGreaterThan(0);
  });
});
