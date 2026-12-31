import { KeyAccessDeniedError } from "./types.ts";
import {
  createKeyIdentityAuthority,
  issueTrustedKeyIdentity,
  type KeyCallerService,
  type TrustedKeyCallerIdentity,
} from "./authorization.ts";

export interface BootstrapTrustedKeyIdentityInput {
  readonly service: KeyCallerService;
  readonly organizationId?: string | undefined;
}

const DENIED_WORKER_POOLS = new Set(["analysis", "impact", "simulation", "ai"]);
const DENIED_WORKER_SERVICES = new Set<KeyCallerService>([
  "worker-analysis",
  "worker-impact",
  "worker-simulation",
  "worker-ai",
]);
const ALLOWED_SERVICE_ROLES = new Set<KeyCallerService>([
  "api",
  "worker-ingest",
  "rotation-cli",
]);

function resolveProcessWorkerPool(): string | undefined {
  const rawPool = process.env.FLUXORA_WORKER_POOL?.trim().toLowerCase();
  if (!rawPool) {
    return undefined;
  }

  if (DENIED_WORKER_POOLS.has(rawPool)) {
    throw new KeyAccessDeniedError(
      `Worker pool "${rawPool}" is unconditionally prohibited from obtaining a key-use identity.`,
    );
  }

  if (rawPool !== "ingest") {
    throw new KeyAccessDeniedError(
      `Worker pool "${rawPool}" is not permitted to obtain a key-use identity.`,
    );
  }

  return "ingest";
}

function resolveProcessServiceRole(): "api" | "worker-ingest" | "rotation-cli" {
  const rawRole = process.env.FLUXORA_SERVICE_ROLE?.trim().toLowerCase();
  if (!rawRole) {
    throw new KeyAccessDeniedError(
      "Process service identity is missing: FLUXORA_SERVICE_ROLE must be established by the runtime composition root.",
    );
  }

  if (DENIED_WORKER_SERVICES.has(rawRole as KeyCallerService)) {
    throw new KeyAccessDeniedError(
      `Service "${rawRole}" is unconditionally prohibited from obtaining a key-use identity.`,
    );
  }

  if (!ALLOWED_SERVICE_ROLES.has(rawRole as KeyCallerService)) {
    throw new KeyAccessDeniedError(
      `Unknown process service identity "${rawRole}"; key-use identity issuance denied.`,
    );
  }

  return rawRole as "api" | "worker-ingest" | "rotation-cli";
}

/**
 * Internal runtime-bound entry point for obtaining a `TrustedKeyCallerIdentity`.
 *
 * Security properties:
 * - Reads `process.env.FLUXORA_WORKER_POOL` and `process.env.FLUXORA_SERVICE_ROLE`
 *   directly; never accepts a caller-supplied `environment`, `workerPool`, or
 *   `serviceRole` override.
 * - Unconditionally denies `analysis`, `impact`, `simulation`, and `ai` pools/services.
 * - Fails closed on missing or unknown `FLUXORA_SERVICE_ROLE`.
 * - Isolates `"api"`, `"rotation-cli"`, and `"worker-ingest"` so each runtime can
 *   only obtain its own bound service identity.
 * - Not exported from `@fluxora/infrastructure` (neither root `.` nor any subpath).
 */
export function bootstrapTrustedKeyIdentity(
  input: BootstrapTrustedKeyIdentityInput,
): TrustedKeyCallerIdentity {
  if (DENIED_WORKER_SERVICES.has(input.service)) {
    throw new KeyAccessDeniedError(
      `Service "${input.service}" is unconditionally prohibited from obtaining a key-use identity.`,
    );
  }

  const runtimePool = resolveProcessWorkerPool();
  const runtimeServiceRole = resolveProcessServiceRole();

  if (runtimePool === "ingest") {
    if (runtimeServiceRole !== "worker-ingest") {
      throw new KeyAccessDeniedError(
        `Worker pool "ingest" cannot hold service role "${runtimeServiceRole}".`,
      );
    }
    if (input.service !== "worker-ingest") {
      throw new KeyAccessDeniedError(
        `Worker pool "ingest" cannot obtain an identity for service "${input.service}".`,
      );
    }
  } else {
    if (runtimeServiceRole === "worker-ingest") {
      throw new KeyAccessDeniedError(
        'Service role "worker-ingest" requires an active "ingest" worker runtime (FLUXORA_WORKER_POOL="ingest").',
      );
    }
    if (input.service === "worker-ingest") {
      throw new KeyAccessDeniedError(
        'Service "worker-ingest" can only be issued inside an active "ingest" worker runtime (FLUXORA_WORKER_POOL="ingest").',
      );
    }
  }

  if (runtimeServiceRole !== input.service) {
    throw new KeyAccessDeniedError(
      `Process service role "${runtimeServiceRole}" cannot obtain an identity for service "${input.service}".`,
    );
  }

  if (
    input.service === "rotation-cli" &&
    (!input.organizationId || input.organizationId.trim().length === 0)
  ) {
    throw new KeyAccessDeniedError(
      'Service "rotation-cli" requires an explicit organizationId.',
    );
  }

  const authority = createKeyIdentityAuthority({
    allowedServices: [input.service],
    workerPool: runtimePool,
  });

  return issueTrustedKeyIdentity(authority, {
    service: input.service,
    workerPool: runtimePool,
    organizationId: input.organizationId,
  });
}

/**
 * Composition-root capability helper for the `api` service runtime.
 * Fails closed unless `FLUXORA_SERVICE_ROLE === "api"` and `FLUXORA_WORKER_POOL` is unset.
 */
export function createApiKeyIdentity(options?: {
  readonly organizationId?: string | undefined;
}): TrustedKeyCallerIdentity {
  return bootstrapTrustedKeyIdentity({
    service: "api",
    organizationId: options?.organizationId,
  });
}

/**
 * Composition-root capability helper for the `ingest` worker runtime.
 * Fails closed unless `FLUXORA_WORKER_POOL === "ingest"` and `FLUXORA_SERVICE_ROLE === "worker-ingest"`.
 */
export function createIngestWorkerKeyIdentity(options?: {
  readonly organizationId?: string | undefined;
}): TrustedKeyCallerIdentity {
  return bootstrapTrustedKeyIdentity({
    service: "worker-ingest",
    organizationId: options?.organizationId,
  });
}

/**
 * Composition-root capability helper for the tenant-scoped `rotation-cli` runtime.
 * Fails closed unless `FLUXORA_SERVICE_ROLE === "rotation-cli"`, `FLUXORA_WORKER_POOL` is unset,
 * and `organizationId` is non-empty.
 */
export function createRotationCliKeyIdentity(options: {
  readonly organizationId: string;
}): TrustedKeyCallerIdentity {
  return bootstrapTrustedKeyIdentity({
    service: "rotation-cli",
    organizationId: options.organizationId,
  });
}
