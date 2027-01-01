import { SecretsManagerProvider } from "./aws-secrets-manager.ts";
import { CachedSecretsClient } from "./cached.ts";
import type { SecretsClient } from "./client.ts";
import { EnvSecretsProvider } from "./env.ts";
import { SecretsAccessDeniedError, SecretsBootstrapError } from "./errors.ts";
import { ScopedSecretsClient } from "./scoped.ts";
import { assertProductionTlsEnabled } from "../tls.ts";

export { SecretsAccessDeniedError, SecretsBootstrapError } from "./errors.ts";

export const DEFAULT_SECRETS_CACHE_TTL_SECONDS = 300;
export const MAX_SECRETS_CACHE_TTL_SECONDS = 3600;

export type SecretsProviderKind = "env" | "aws_secrets_manager";

export type SecretsRuntimeScope =
  | "api"
  | "worker-ingest"
  | "worker-ai"
  | "rotation-cli";

export const RUNTIME_SECRET_ALLOWLISTS: Readonly<
  Record<SecretsRuntimeScope, readonly string[]>
> = Object.freeze({
  api: Object.freeze([
    "CLERK_SECRET_KEY",
    "GITHUB_APP_PRIVATE_KEY",
    "GITHUB_WEBHOOK_SECRET",
    "GITHUB_APP_WEBHOOK_SECRET",
  ]),
  "worker-ingest": Object.freeze(["GITHUB_APP_PRIVATE_KEY"]),
  "worker-ai": Object.freeze(["ANTHROPIC_API_KEY"]),
  "rotation-cli": Object.freeze([]),
});

export interface SecretsBootstrapOptions {
  readonly provider?: SecretsProviderKind | undefined;
  readonly secretsClient?: SecretsClient | undefined;
  readonly awsRegion?: string | undefined;
  readonly cacheTtlSeconds?: number | undefined;
}

function resolveRuntimeSecretsScope(): SecretsRuntimeScope {
  const rawPool = process.env.FLUXORA_WORKER_POOL?.trim().toLowerCase();
  const rawRole = process.env.FLUXORA_SERVICE_ROLE?.trim().toLowerCase();

  if (rawPool) {
    if (rawPool !== "ingest" && rawPool !== "ai") {
      throw new SecretsAccessDeniedError(
        `The "${rawPool}" worker pool is prohibited from bootstrapping or accessing SecretsClient.`,
      );
    }

    if (!rawRole) {
      throw new SecretsAccessDeniedError(
        `Missing FLUXORA_SERVICE_ROLE for worker pool "${rawPool}".`,
      );
    }

    const expectedRole = `worker-${rawPool}`;
    if (rawRole !== expectedRole) {
      throw new SecretsAccessDeniedError(
        `Conflicting runtime identity: worker pool "${rawPool}" cannot bootstrap SecretsClient with FLUXORA_SERVICE_ROLE="${rawRole}".`,
      );
    }

    return expectedRole as "worker-ingest" | "worker-ai";
  }

  if (!rawRole) {
    throw new SecretsAccessDeniedError(
      "Missing process runtime identity: FLUXORA_SERVICE_ROLE must be established before bootstrapping SecretsClient.",
    );
  }

  if (rawRole === "api" || rawRole === "rotation-cli") {
    return rawRole;
  }

  throw new SecretsAccessDeniedError(
    `Runtime identity "${rawRole}" is not permitted to bootstrap SecretsClient without a matching eligible worker pool.`,
  );
}

/**
 * Bootstraps a bounded-TTL, least-privilege scoped SecretsClient for the current
 * process runtime.
 *
 * Security properties:
 * - Derives production mode strictly from `process.env.NODE_ENV`.
 * - Derives worker pool and service role strictly from `process.env.FLUXORA_WORKER_POOL`
 *   and `process.env.FLUXORA_SERVICE_ROLE` (never accepts caller-supplied overrides).
 * - Unconditionally rejects `analysis`, `impact`, `simulation`, and unknown/conflicting runtimes.
 * - Forbids `EnvSecretsProvider` when `process.env.NODE_ENV === "production"`.
 * - Wraps the cached client in `ScopedSecretsClient` enforcing per-runtime secret allowlists.
 * - Does not perform any live AWS API calls during construction.
 */
export function bootstrapSecretsClient(
  options: SecretsBootstrapOptions = {},
): ScopedSecretsClient {
  assertProductionTlsEnabled(process.env);
  const scope = resolveRuntimeSecretsScope();
  const isProduction =
    process.env.NODE_ENV?.trim().toLowerCase() === "production";

  const ttlSeconds =
    options.cacheTtlSeconds ?? DEFAULT_SECRETS_CACHE_TTL_SECONDS;
  if (
    !Number.isFinite(ttlSeconds) ||
    ttlSeconds <= 0 ||
    ttlSeconds > MAX_SECRETS_CACHE_TTL_SECONDS
  ) {
    throw new SecretsBootstrapError(
      "invalid_ttl",
      `cacheTtlSeconds must be between 1 and ${MAX_SECRETS_CACHE_TTL_SECONDS}.`,
    );
  }

  let cachedClient: CachedSecretsClient;

  if (options.secretsClient) {
    if (isProduction && options.secretsClient instanceof EnvSecretsProvider) {
      throw new SecretsBootstrapError(
        "production_env_secrets_forbidden",
        "EnvSecretsProvider cannot be used when NODE_ENV=production.",
      );
    }

    cachedClient =
      options.secretsClient instanceof CachedSecretsClient
        ? options.secretsClient
        : new CachedSecretsClient(options.secretsClient, { ttlSeconds });
  } else {
    const configuredProvider =
      options.provider ??
      parseProviderKind(process.env.FLUXORA_SECRETS_PROVIDER) ??
      (isProduction ? "aws_secrets_manager" : "env");

    if (isProduction && configuredProvider === "env") {
      throw new SecretsBootstrapError(
        "production_env_secrets_forbidden",
        "EnvSecretsProvider cannot be used when NODE_ENV=production.",
      );
    }

    let source: SecretsClient;
    if (configuredProvider === "aws_secrets_manager") {
      const region =
        options.awsRegion?.trim() ||
        process.env.AWS_REGION?.trim() ||
        process.env.AWS_DEFAULT_REGION?.trim() ||
        "";
      if (!region) {
        throw new SecretsBootstrapError(
          "missing_aws_region",
          "AWS_REGION is required when using SecretsManagerProvider.",
        );
      }
      source = new SecretsManagerProvider({ region });
    } else {
      source = new EnvSecretsProvider(process.env);
    }

    cachedClient = new CachedSecretsClient(source, { ttlSeconds });
  }

  return new ScopedSecretsClient(
    cachedClient,
    RUNTIME_SECRET_ALLOWLISTS[scope],
    scope,
  );
}

function parseProviderKind(
  raw: string | undefined,
): SecretsProviderKind | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed === "env" || trimmed === "aws_secrets_manager") {
    return trimmed;
  }
  throw new SecretsBootstrapError(
    "invalid_secrets_provider",
    `Unsupported FLUXORA_SECRETS_PROVIDER "${trimmed}".`,
  );
}

/**
 * Resolves a required secret from SecretsClient and fails closed with a
 * sanitized error message (never exposing secret values or falling back to env).
 */
export async function resolveRequiredSecret(
  client: SecretsClient,
  name: string,
): Promise<string> {
  try {
    const secret = await client.getSecret(name);
    const trimmed = secret.value?.trim();
    if (!trimmed) {
      throw new SecretsBootstrapError(
        "empty_secret",
        `Required secret "${name}" resolved to an empty value.`,
      );
    }
    return trimmed;
  } catch (error) {
    if (error instanceof SecretsBootstrapError) {
      throw error;
    }
    throw new SecretsBootstrapError(
      "secret_resolution_failed",
      `Failed to resolve required secret "${name}" from SecretsClient.`,
    );
  }
}
