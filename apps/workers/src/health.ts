import http from "node:http";

import type { WorkerPool } from "./pools.ts";

export const DEFAULT_WORKER_HEALTH_TIMEOUT_MS = 2_000;
export const DEFAULT_WORKER_HEALTH_CLOSE_TIMEOUT_MS = 2_000;

export interface WorkerHealthServerOptions {
  readonly port: number;
  readonly host?: string;
  readonly workerId: string;
  readonly workerPool: WorkerPool;
  readonly isDraining: () => boolean;
  readonly checkDb: () => Promise<void>;
  readonly timeoutMs?: number;
}

export interface WorkerHealthServerHandle {
  readonly port: number;
  readonly server: http.Server;
  close(): Promise<void>;
}

export function resolveWorkerHealthPort(
  env: NodeJS.ProcessEnv = process.env,
): number | undefined {
  const raw = env.WORKER_HEALTH_PORT?.trim();
  if (!raw) {
    return undefined;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error("WORKER_HEALTH_PORT must be an integer.");
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("WORKER_HEALTH_PORT must be between 1 and 65535.");
  }
  return port;
}

async function runWithTimeout<T>(
  operation: () => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("WorkerHealthCheckTimeout"));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
): void {
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(body));
}

export async function startWorkerHealthServer(
  options: WorkerHealthServerOptions,
): Promise<WorkerHealthServerHandle> {
  const timeoutMs =
    options.timeoutMs !== undefined &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_WORKER_HEALTH_TIMEOUT_MS;

  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const method = req.method ?? "GET";

      if (url.pathname === "/livez" && method === "GET") {
        sendJson(res, 200, {
          status: "ok",
          service: "fluxora-worker",
          workerPool: options.workerPool,
          workerId: options.workerId,
        });
        return;
      }

      if (
        (url.pathname === "/readyz" || url.pathname === "/healthz") &&
        method === "GET"
      ) {
        if (options.isDraining()) {
          sendJson(res, 503, {
            status: "draining",
            service: "fluxora-worker",
            workerPool: options.workerPool,
          });
          return;
        }

        try {
          await runWithTimeout(options.checkDb, timeoutMs);
          sendJson(res, 200, {
            status: "ok",
            service: "fluxora-worker",
            workerPool: options.workerPool,
            checks: {
              database: { status: "ok" },
            },
          });
        } catch (error) {
          const reason =
            error instanceof Error &&
            error.message === "WorkerHealthCheckTimeout"
              ? "timeout"
              : "unavailable";
          sendJson(res, 503, {
            status: "unhealthy",
            service: "fluxora-worker",
            workerPool: options.workerPool,
            checks: {
              database: { status: "unhealthy", reason },
            },
          });
        }
        return;
      }

      sendJson(res, 404, {
        error: {
          code: "not_found",
          message: "Not found.",
        },
      });
    })().catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: {
            code: "internal_error",
            message: "Internal server error.",
          },
        });
      }
    });
  });

  const host = options.host ?? "127.0.0.1";
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const boundPort =
    address !== null && typeof address === "object" ? address.port : options.port;

  let closePromise: Promise<void> | undefined;

  return {
    port: boundPort,
    server,
    close() {
      if (closePromise !== undefined) {
        return closePromise;
      }
      closePromise = new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve();
        };

        const timer = setTimeout(() => {
          server.closeAllConnections?.();
          finish();
        }, DEFAULT_WORKER_HEALTH_CLOSE_TIMEOUT_MS);
        timer.unref?.();

        if (!server.listening) {
          finish();
          return;
        }

        server.close(() => {
          finish();
        });
      });
      return closePromise;
    },
  };
}
