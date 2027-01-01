import { assertProductionTlsEnabled } from "@fluxora/infrastructure";

/**
 * Establishes and verifies the API process service identity at the API composition root.
 * Fails closed if a worker pool or a conflicting service role is already set,
 * or if global TLS verification is disabled in production.
 */
export function establishApiServiceIdentity(
  env: NodeJS.ProcessEnv = process.env,
): void {
  assertProductionTlsEnabled(env);

  const workerPool = env.FLUXORA_WORKER_POOL?.trim();
  if (workerPool) {
    throw new Error(
      `Security violation: API runtime cannot start with FLUXORA_WORKER_POOL="${workerPool}".`,
    );
  }

  const existingRole = env.FLUXORA_SERVICE_ROLE?.trim().toLowerCase();
  if (existingRole && existingRole !== "api") {
    throw new Error(
      `Security violation: API runtime cannot start with FLUXORA_SERVICE_ROLE="${existingRole}".`,
    );
  }

  env.FLUXORA_SERVICE_ROLE = "api";
}
