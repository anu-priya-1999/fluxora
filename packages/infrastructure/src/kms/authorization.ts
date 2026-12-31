import {
  KeyAccessDeniedError,
  type DecryptDataKeyInput,
  type GeneratedDataKey,
  type KeyMetadata,
  type KeyOperationContext,
  type KeyProvider,
} from "./types.ts";

export type KeyCallerService =
  | "api"
  | "worker-ingest"
  | "worker-analysis"
  | "worker-impact"
  | "worker-simulation"
  | "worker-ai"
  | "rotation-cli";

export type KeyOperation =
  | "get_key_metadata"
  | "generate_data_key"
  | "decrypt_data_key"
  | "encrypt"
  | "decrypt"
  | "rotate";

export type KeyPurpose =
  | "telemetry_connection_config"
  | "github_app_credentials"
  | "webhook_secret"
  | "encryption_rotation";

const TRUSTED_ISSUER_SYMBOL = Symbol("fluxora.trusted_key_identity");
const TRUSTED_AUTHORITY_SYMBOL = Symbol("fluxora.trusted_key_authority");

const DENIED_WORKER_POOLS = new Set(["analysis", "impact", "simulation", "ai"]);
const DENIED_WORKER_SERVICES = new Set<KeyCallerService>([
  "worker-analysis",
  "worker-impact",
  "worker-simulation",
  "worker-ai",
]);

export interface TrustedKeyCallerIdentity {
  readonly service: KeyCallerService;
  readonly workerPool?: string | undefined;
  readonly organizationId?: string | undefined;
  readonly [TRUSTED_ISSUER_SYMBOL]: true;
}

export interface KeyIdentityIssuanceAuthority {
  readonly allowedServices: ReadonlySet<KeyCallerService>;
  readonly workerPool?: string | undefined;
  readonly [TRUSTED_AUTHORITY_SYMBOL]: true;
}

export interface KeyAuthorizationRequest {
  readonly operation: KeyOperation;
  readonly purpose?: string | undefined;
  readonly organizationId?: string | undefined;
}

interface ServicePermissionRule {
  readonly operations: ReadonlySet<KeyOperation>;
  readonly purposes: ReadonlySet<string>;
}

const SERVICE_POLICY: Readonly<
  Partial<Record<KeyCallerService, ServicePermissionRule>>
> = {
  api: {
    operations: new Set<KeyOperation>([
      "get_key_metadata",
      "generate_data_key",
      "decrypt_data_key",
      "encrypt",
      "decrypt",
    ]),
    purposes: new Set<string>([
      "telemetry_connection_config",
      "github_app_credentials",
      "webhook_secret",
    ]),
  },
  "worker-ingest": {
    operations: new Set<KeyOperation>([
      "get_key_metadata",
      "decrypt_data_key",
      "decrypt",
    ]),
    purposes: new Set<string>([
      "telemetry_connection_config",
      "github_app_credentials",
    ]),
  },
  "rotation-cli": {
    operations: new Set<KeyOperation>([
      "get_key_metadata",
      "generate_data_key",
      "decrypt_data_key",
      "encrypt",
      "decrypt",
      "rotate",
    ]),
    purposes: new Set<string>([
      "telemetry_connection_config",
      "encryption_rotation",
    ]),
  },
  // Explicitly omitted (default deny):
  // - worker-analysis (zero key-provider access)
  // - worker-impact
  // - worker-simulation
  // - worker-ai
};

/**
 * Creates a scoped runtime authority capable of issuing TrustedKeyCallerIdentity
 * only for its explicitly authorized services. Not exported from `@fluxora/infrastructure`.
 */
export function createKeyIdentityAuthority(input: {
  readonly allowedServices: readonly KeyCallerService[];
  readonly workerPool?: string | undefined;
}): KeyIdentityIssuanceAuthority {
  const normalizedPool = input.workerPool?.trim().toLowerCase();
  if (normalizedPool !== undefined && normalizedPool.length > 0) {
    if (DENIED_WORKER_POOLS.has(normalizedPool)) {
      throw new KeyAccessDeniedError(
        `The "${normalizedPool}" worker pool is strictly prohibited from obtaining a key-issuance authority.`,
      );
    }
    if (normalizedPool !== "ingest") {
      throw new KeyAccessDeniedError(
        `Worker pool "${normalizedPool}" is not permitted to hold a key-issuance authority.`,
      );
    }
  }

  for (const service of input.allowedServices) {
    if (DENIED_WORKER_SERVICES.has(service) || !SERVICE_POLICY[service]) {
      throw new KeyAccessDeniedError(
        `Service "${service}" is not permitted to hold a key-issuance authority.`,
      );
    }
    if (normalizedPool === "ingest" && service !== "worker-ingest") {
      throw new KeyAccessDeniedError(
        `Worker pool "ingest" cannot hold a key-issuance authority for service "${service}".`,
      );
    }
    if (
      service === "worker-ingest" &&
      normalizedPool !== "ingest"
    ) {
      throw new KeyAccessDeniedError(
        'Service "worker-ingest" requires workerPool "ingest" on its issuance authority.',
      );
    }
  }

  return Object.freeze({
    allowedServices: new Set<KeyCallerService>(input.allowedServices),
    workerPool: normalizedPool || undefined,
    [TRUSTED_AUTHORITY_SYMBOL]: true as const,
  });
}

/**
 * Issues an unforgeable runtime identity handle for key-use authorization.
 * Requires a valid runtime `KeyIdentityIssuanceAuthority`; callers cannot
 * mint identities from plain objects, JSON, or TypeScript casts.
 */
export function issueTrustedKeyIdentity(
  authority: KeyIdentityIssuanceAuthority,
  input: {
    readonly service: KeyCallerService;
    readonly workerPool?: string | undefined;
    readonly organizationId?: string | undefined;
  },
): TrustedKeyCallerIdentity {
  if (
    !authority ||
    typeof authority !== "object" ||
    !Object.isFrozen(authority) ||
    authority[TRUSTED_AUTHORITY_SYMBOL] !== true
  ) {
    throw new KeyAccessDeniedError(
      "Key identity issuance denied: missing or unverified issuance authority.",
    );
  }

  const requestedPool = input.workerPool?.trim().toLowerCase();
  const authorityPool = authority.workerPool?.trim().toLowerCase();

  if (
    DENIED_WORKER_SERVICES.has(input.service) ||
    (requestedPool !== undefined && DENIED_WORKER_POOLS.has(requestedPool)) ||
    (authorityPool !== undefined && DENIED_WORKER_POOLS.has(authorityPool))
  ) {
    throw new KeyAccessDeniedError(
      `The "${requestedPool ?? authorityPool ?? input.service}" worker pool is strictly prohibited from obtaining a key-use identity.`,
    );
  }

  if (!authority.allowedServices.has(input.service)) {
    throw new KeyAccessDeniedError(
      `Key identity issuance denied: authority is not permitted to issue for service "${input.service}".`,
    );
  }

  if (input.service === "worker-ingest") {
    if (authorityPool !== "ingest" || requestedPool !== "ingest") {
      throw new KeyAccessDeniedError(
        'Service "worker-ingest" requires an "ingest" workerPool binding.',
      );
    }
  } else if (
    (requestedPool !== undefined && requestedPool.length > 0) ||
    (authorityPool !== undefined && authorityPool.length > 0)
  ) {
    throw new KeyAccessDeniedError(
      `Service "${input.service}" cannot be issued with workerPool "${requestedPool ?? authorityPool}".`,
    );
  }

  if (
    input.organizationId !== undefined &&
    input.organizationId.trim().length === 0
  ) {
    throw new KeyAccessDeniedError(
      "Key identity issuance denied: organizationId cannot be empty or whitespace.",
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

  return Object.freeze({
    service: input.service,
    workerPool: requestedPool || undefined,
    organizationId: input.organizationId,
    [TRUSTED_ISSUER_SYMBOL]: true as const,
  });
}

export function isAnalysisIdentity(
  identity: Partial<TrustedKeyCallerIdentity> | null | undefined,
): boolean {
  if (!identity) {
    return false;
  }
  return (
    identity.service === "worker-analysis" ||
    identity.workerPool?.trim().toLowerCase() === "analysis"
  );
}

/**
 * Default-deny key-use authorizer.
 * Rejects any unissued/forged identity, unknown service, analysis workload,
 * unauthorized operation, unauthorized purpose, or cross-tenant identity mismatch.
 */
export function authorizeKeyOperation(
  identity: TrustedKeyCallerIdentity | null | undefined,
  request: KeyAuthorizationRequest,
): void {
  if (
    !identity ||
    typeof identity !== "object" ||
    !Object.isFrozen(identity) ||
    identity[TRUSTED_ISSUER_SYMBOL] !== true
  ) {
    throw new KeyAccessDeniedError(
      "Key operation denied: missing or unverified caller identity.",
    );
  }

  if (isAnalysisIdentity(identity)) {
    throw new KeyAccessDeniedError(
      "Key operation denied: analysis worker pool has zero key-provider access.",
    );
  }

  if (DENIED_WORKER_SERVICES.has(identity.service)) {
    throw new KeyAccessDeniedError(
      `Key operation denied: service "${identity.service}" has zero key-provider access.`,
    );
  }

  const normalizedPool = identity.workerPool?.trim().toLowerCase();
  if (normalizedPool !== undefined && normalizedPool.length > 0) {
    if (
      DENIED_WORKER_POOLS.has(normalizedPool) ||
      (identity.service === "worker-ingest" && normalizedPool !== "ingest") ||
      (identity.service !== "worker-ingest" && normalizedPool.length > 0)
    ) {
      throw new KeyAccessDeniedError(
        `Key operation denied: workerPool "${identity.workerPool}" is not authorized for service "${identity.service}".`,
      );
    }
  } else if (identity.service === "worker-ingest") {
    throw new KeyAccessDeniedError(
      'Key operation denied: "worker-ingest" identity must be bound to workerPool "ingest".',
    );
  }

  if (
    identity.service === "rotation-cli" &&
    (!identity.organizationId || identity.organizationId.trim().length === 0)
  ) {
    throw new KeyAccessDeniedError(
      'Key operation denied: "rotation-cli" identity must be bound to an organizationId.',
    );
  }

  const rule = SERVICE_POLICY[identity.service];
  if (!rule) {
    throw new KeyAccessDeniedError(
      `Key operation denied: service "${identity.service}" has no key-provider permissions.`,
    );
  }

  if (!rule.operations.has(request.operation)) {
    throw new KeyAccessDeniedError(
      `Key operation "${request.operation}" is denied for service "${identity.service}".`,
    );
  }

  if (request.purpose !== undefined) {
    if (!rule.purposes.has(request.purpose)) {
      throw new KeyAccessDeniedError(
        `Key purpose "${request.purpose}" is denied for service "${identity.service}".`,
      );
    }
  } else if (request.operation !== "get_key_metadata") {
    throw new KeyAccessDeniedError(
      `Key operation "${request.operation}" requires an explicit purpose.`,
    );
  }

  if (identity.organizationId !== undefined) {
    if (identity.organizationId.trim().length === 0) {
      throw new KeyAccessDeniedError(
        "Key operation denied: caller identity has an invalid empty organizationId.",
      );
    }

    if (request.operation !== "get_key_metadata") {
      if (
        request.organizationId === undefined ||
        request.organizationId.trim().length === 0
      ) {
        throw new KeyAccessDeniedError(
          "Key operation denied: tenant-bound identity requires an explicit organizationId.",
        );
      }
      if (identity.organizationId !== request.organizationId) {
        throw new KeyAccessDeniedError(
          "Key operation denied: caller identity is bound to a different organizationId.",
        );
      }
    } else if (
      request.organizationId !== undefined &&
      identity.organizationId !== request.organizationId
    ) {
      throw new KeyAccessDeniedError(
        "Key operation denied: caller identity is bound to a different organizationId.",
      );
    }
  }
}

/**
 * KeyProvider wrapper enforcing least-privilege key-use authorization on every call.
 */
export class AuthorizedKeyProvider implements KeyProvider {
  readonly providerName: string;
  private readonly inner: KeyProvider;
  private readonly identity: TrustedKeyCallerIdentity;

  constructor(inner: KeyProvider, identity: TrustedKeyCallerIdentity) {
    if (
      !identity ||
      typeof identity !== "object" ||
      !Object.isFrozen(identity) ||
      identity[TRUSTED_ISSUER_SYMBOL] !== true
    ) {
      throw new KeyAccessDeniedError(
        "AuthorizedKeyProvider requires a trusted caller identity.",
      );
    }
    if (
      isAnalysisIdentity(identity) ||
      DENIED_WORKER_SERVICES.has(identity.service) ||
      (identity.workerPool !== undefined &&
        DENIED_WORKER_POOLS.has(identity.workerPool.trim().toLowerCase()))
    ) {
      throw new KeyAccessDeniedError(
        "Ineligible worker workload cannot instantiate AuthorizedKeyProvider.",
      );
    }

    this.inner = inner;
    this.identity = identity;
    this.providerName = `authorized(${inner.providerName})`;
  }

  async getCurrentKeyMetadata(): Promise<KeyMetadata> {
    authorizeKeyOperation(this.identity, {
      operation: "get_key_metadata",
    });
    return this.inner.getCurrentKeyMetadata();
  }

  async generateDataKey(
    context?: KeyOperationContext,
  ): Promise<GeneratedDataKey> {
    authorizeKeyOperation(this.identity, {
      operation: "generate_data_key",
      purpose: context?.purpose,
      organizationId: context?.organizationId,
    });
    return this.inner.generateDataKey(context);
  }

  async decryptDataKey(input: DecryptDataKeyInput): Promise<Buffer> {
    authorizeKeyOperation(this.identity, {
      operation: "decrypt_data_key",
      purpose: input.context?.purpose,
      organizationId: input.context?.organizationId,
    });
    return this.inner.decryptDataKey(input);
  }

  close(): Promise<void> | void {
    return this.inner.close?.();
  }
}
