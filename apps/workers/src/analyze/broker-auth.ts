import {
  createHash,
  createHmac,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from "node:crypto";

export const BROKER_AUTH_PROTOCOL_VERSION = 1 as const;
export const BROKER_AUTH_AUDIENCE = "fluxora.analysis.sandbox" as const;
export const DEFAULT_BROKER_AUTH_TTL_MS = 180_000;
export const MAX_BROKER_AUTH_TTL_MS = 600_000;
export const MAX_CLOCK_SKEW_MS = 5_000;

export type BrokerAuthWorkloadType = "analysis";
export type BrokerAuthOperation = "phase3.static_analyze";

export type BrokerAuthFailureCode =
  | "missing_bootstrap"
  | "malformed_credential"
  | "forged_broker"
  | "forged_workload"
  | "invalid_audience"
  | "cross_tenant_mismatch"
  | "task_mismatch"
  | "workload_mismatch"
  | "worker_mismatch"
  | "unauthorized_operation"
  | "expired"
  | "revoked"
  | "replayed"
  | "store_unavailable";

export class BrokerAuthError extends Error {
  readonly code: BrokerAuthFailureCode;

  constructor(code: BrokerAuthFailureCode, message: string) {
    super(message);
    this.name = "BrokerAuthError";
    this.code = code;
  }
}

export interface BrokerTaskAuthorizationClaims {
  readonly version: typeof BROKER_AUTH_PROTOCOL_VERSION;
  readonly tokenId: string;
  readonly issuer: string;
  readonly audience: typeof BROKER_AUTH_AUDIENCE;
  readonly workerId: string;
  readonly organizationId: string;
  readonly taskId: string;
  readonly workloadType: BrokerAuthWorkloadType;
  readonly permittedOperations: readonly BrokerAuthOperation[];
  readonly nonce: string;
  readonly brokerChallenge: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
}

export interface BrokerTaskAuthorizationEnvelope {
  readonly claims: BrokerTaskAuthorizationClaims;
  readonly brokerSignatureB64: string;
  /** Ephemeral per-task proof key delivered only via private stdin channel. */
  readonly proofKeyB64: string;
}

export interface BrokerBootstrapContext {
  readonly brokerPublicKeyPem: string;
  readonly expectedAudience: typeof BROKER_AUTH_AUDIENCE;
  readonly expectedWorkloadType: BrokerAuthWorkloadType;
  readonly requiredOperation: BrokerAuthOperation;
}

export interface BrokerWorkloadProof {
  readonly tokenId: string;
  readonly workloadNonce: string;
  readonly resultDigestSha256: string;
  readonly hmacSha256B64: string;
}

export type BrokerAuthConsumeOutcome =
  | "consumed"
  | "not_found"
  | "scope_mismatch"
  | "revoked"
  | "expired"
  | "replayed";

export type BrokerAuthRevokeOutcome =
  | "revoked"
  | "not_found"
  | "scope_mismatch"
  | "already_consumed"
  | "already_revoked";

export interface BrokerAuthStore {
  issue(record: {
    readonly tokenId: string;
    readonly organizationId: string;
    readonly taskId: string;
    readonly workloadType: string;
    readonly workerId: string;
    readonly nonceHash: string;
    readonly expiresAt: Date;
  }): Promise<void>;

  consumeOnce(query: {
    readonly tokenId: string;
    readonly organizationId: string;
    readonly taskId: string;
    readonly workloadType: string;
    readonly workerId: string;
    readonly nonceHash: string;
  }): Promise<BrokerAuthConsumeOutcome>;

  revoke(query: {
    readonly tokenId: string;
    readonly organizationId: string;
    readonly taskId: string;
    readonly workloadType: string;
    readonly workerId: string;
  }): Promise<BrokerAuthRevokeOutcome>;
}

/**
 * Synchronous compare-and-set in-memory store for unit tests.
 * Production multi-worker deployments must use `PostgresBrokerAuthStore`.
 */
export class InMemoryBrokerAuthStore implements BrokerAuthStore {
  private readonly records = new Map<
    string,
    {
      readonly organizationId: string;
      readonly taskId: string;
      readonly workloadType: string;
      readonly workerId: string;
      readonly nonceHash: string;
      readonly expiresAtMs: number;
      consumed: boolean;
      revoked: boolean;
    }
  >();

  async issue(record: {
    readonly tokenId: string;
    readonly organizationId: string;
    readonly taskId: string;
    readonly workloadType: string;
    readonly workerId: string;
    readonly nonceHash: string;
    readonly expiresAt: Date;
  }): Promise<void> {
    if (this.records.has(record.tokenId)) {
      throw new Error("Duplicate broker auth tokenId");
    }
    this.records.set(record.tokenId, {
      organizationId: record.organizationId,
      taskId: record.taskId,
      workloadType: record.workloadType,
      workerId: record.workerId,
      nonceHash: record.nonceHash,
      expiresAtMs: record.expiresAt.getTime(),
      consumed: false,
      revoked: false,
    });
  }

  async consumeOnce(query: {
    readonly tokenId: string;
    readonly organizationId: string;
    readonly taskId: string;
    readonly workloadType: string;
    readonly workerId: string;
    readonly nonceHash: string;
  }): Promise<BrokerAuthConsumeOutcome> {
    const rec = this.records.get(query.tokenId);
    if (rec === undefined) {
      return "not_found";
    }
    if (
      rec.organizationId !== query.organizationId ||
      rec.taskId !== query.taskId ||
      rec.workloadType !== query.workloadType ||
      rec.workerId !== query.workerId ||
      rec.nonceHash !== query.nonceHash
    ) {
      return "scope_mismatch";
    }
    if (rec.revoked) {
      return "revoked";
    }
    if (rec.consumed) {
      return "replayed";
    }
    if (rec.expiresAtMs <= Date.now()) {
      return "expired";
    }
    rec.consumed = true;
    return "consumed";
  }

  async revoke(query: {
    readonly tokenId: string;
    readonly organizationId: string;
    readonly taskId: string;
    readonly workloadType: string;
    readonly workerId: string;
  }): Promise<BrokerAuthRevokeOutcome> {
    const rec = this.records.get(query.tokenId);
    if (rec === undefined) {
      return "not_found";
    }
    if (
      rec.organizationId !== query.organizationId ||
      rec.taskId !== query.taskId ||
      rec.workloadType !== query.workloadType ||
      rec.workerId !== query.workerId
    ) {
      return "scope_mismatch";
    }
    if (rec.consumed) {
      return "already_consumed";
    }
    if (rec.revoked) {
      return "already_revoked";
    }
    rec.revoked = true;
    return "revoked";
  }
}

export function sha256Hex(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

function canonicalClaimsBytes(claims: BrokerTaskAuthorizationClaims): Buffer {
  const canonical = JSON.stringify({
    version: claims.version,
    tokenId: claims.tokenId,
    issuer: claims.issuer,
    audience: claims.audience,
    workerId: claims.workerId,
    organizationId: claims.organizationId,
    taskId: claims.taskId,
    workloadType: claims.workloadType,
    permittedOperations: [...claims.permittedOperations],
    nonce: claims.nonce,
    brokerChallenge: claims.brokerChallenge,
    issuedAtMs: claims.issuedAtMs,
    expiresAtMs: claims.expiresAtMs,
  });
  return Buffer.from(canonical, "utf8");
}

function computeWorkloadProofHmac(
  proofKeyB64: string,
  claims: BrokerTaskAuthorizationClaims,
  workloadNonce: string,
  resultDigestSha256: string,
): Buffer {
  const key = Buffer.from(proofKeyB64, "base64url");
  const message = JSON.stringify({
    version: claims.version,
    tokenId: claims.tokenId,
    issuer: claims.issuer,
    audience: claims.audience,
    workerId: claims.workerId,
    organizationId: claims.organizationId,
    taskId: claims.taskId,
    workloadType: claims.workloadType,
    brokerChallenge: claims.brokerChallenge,
    workloadNonce,
    resultDigestSha256,
  });
  return createHmac("sha256", key).update(message, "utf8").digest();
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function validateClaimsStructure(
  claims: unknown,
): BrokerTaskAuthorizationClaims {
  if (typeof claims !== "object" || claims === null || Array.isArray(claims)) {
    throw new BrokerAuthError(
      "malformed_credential",
      "broker authorization claims must be an object",
    );
  }
  const c = claims as Record<string, unknown>;
  if (c.version !== BROKER_AUTH_PROTOCOL_VERSION) {
    throw new BrokerAuthError(
      "malformed_credential",
      "unsupported broker authorization protocol version",
    );
  }
  if (
    !isNonEmptyString(c.tokenId) ||
    !isNonEmptyString(c.issuer) ||
    !isNonEmptyString(c.workerId) ||
    !isNonEmptyString(c.organizationId) ||
    !isNonEmptyString(c.taskId) ||
    !isNonEmptyString(c.nonce) ||
    !isNonEmptyString(c.brokerChallenge)
  ) {
    throw new BrokerAuthError(
      "malformed_credential",
      "broker authorization claims contain missing or invalid fields",
    );
  }
  if (
    typeof c.issuedAtMs !== "number" ||
    !Number.isFinite(c.issuedAtMs) ||
    typeof c.expiresAtMs !== "number" ||
    !Number.isFinite(c.expiresAtMs) ||
    c.expiresAtMs <= c.issuedAtMs
  ) {
    throw new BrokerAuthError(
      "malformed_credential",
      "broker authorization timestamps are invalid",
    );
  }
  if (!Array.isArray(c.permittedOperations)) {
    throw new BrokerAuthError(
      "malformed_credential",
      "permittedOperations must be an array",
    );
  }
  if (c.audience !== BROKER_AUTH_AUDIENCE) {
    throw new BrokerAuthError(
      "invalid_audience",
      "broker authorization audience mismatch",
    );
  }
  if (c.workloadType !== "analysis") {
    throw new BrokerAuthError(
      "workload_mismatch",
      "broker authorization workloadType mismatch",
    );
  }

  return claims as BrokerTaskAuthorizationClaims;
}

/**
 * Verifies the broker's authorization inside the isolated analysis workload
 * BEFORE executing any static analysis, and produces a mutual-auth proof
 * bound to the exact task, tenant, challenge, and result digest.
 */
export function verifyAuthorizationAndSignWorkloadProof(params: {
  readonly bootstrap: BrokerBootstrapContext | undefined;
  readonly auth: BrokerTaskAuthorizationEnvelope | undefined;
  readonly expectedOrganizationId: string;
  readonly expectedTaskId: string;
}): {
  readonly claims: BrokerTaskAuthorizationClaims;
  readonly buildProof: (resultDigestSha256: string) => BrokerWorkloadProof;
} {
  if (
    params.bootstrap === undefined ||
    params.auth === undefined ||
    !isNonEmptyString(params.bootstrap.brokerPublicKeyPem) ||
    !isNonEmptyString(params.auth.brokerSignatureB64) ||
    !isNonEmptyString(params.auth.proofKeyB64)
  ) {
    throw new BrokerAuthError(
      "missing_bootstrap",
      "missing broker mutual-authentication bootstrap or authorization envelope",
    );
  }

  const claims = validateClaimsStructure(params.auth.claims);

  let publicKey: KeyObject;
  try {
    publicKey = createPublicKey(params.bootstrap.brokerPublicKeyPem);
  } catch {
    throw new BrokerAuthError(
      "forged_broker",
      "invalid broker bootstrap public key",
    );
  }

  const signatureValid = verify(
    null,
    canonicalClaimsBytes(claims),
    publicKey,
    Buffer.from(params.auth.brokerSignatureB64, "base64url"),
  );
  if (!signatureValid) {
    throw new BrokerAuthError(
      "forged_broker",
      "broker authorization signature verification failed",
    );
  }

  if (claims.audience !== params.bootstrap.expectedAudience) {
    throw new BrokerAuthError(
      "invalid_audience",
      "broker authorization audience does not match bootstrap",
    );
  }
  if (claims.workloadType !== params.bootstrap.expectedWorkloadType) {
    throw new BrokerAuthError(
      "workload_mismatch",
      "broker authorization workloadType does not match bootstrap",
    );
  }
  if (!claims.permittedOperations.includes(params.bootstrap.requiredOperation)) {
    throw new BrokerAuthError(
      "unauthorized_operation",
      `operation "${params.bootstrap.requiredOperation}" is not permitted by task authorization`,
    );
  }
  if (claims.organizationId !== params.expectedOrganizationId) {
    throw new BrokerAuthError(
      "cross_tenant_mismatch",
      "task organizationId does not match broker authorization",
    );
  }
  if (claims.taskId !== params.expectedTaskId) {
    throw new BrokerAuthError(
      "task_mismatch",
      "taskId does not match broker authorization",
    );
  }

  const nowMs = Date.now();
  if (claims.issuedAtMs > nowMs + MAX_CLOCK_SKEW_MS) {
    throw new BrokerAuthError(
      "malformed_credential",
      "broker authorization issuedAtMs is in the future",
    );
  }
  if (claims.expiresAtMs <= nowMs) {
    throw new BrokerAuthError("expired", "broker authorization has expired");
  }

  const proofKeyBytes = Buffer.from(params.auth.proofKeyB64, "base64url");
  if (proofKeyBytes.length < 32) {
    throw new BrokerAuthError(
      "malformed_credential",
      "ephemeral proof key length is insufficient",
    );
  }

  const proofKeyB64 = params.auth.proofKeyB64;

  return {
    claims,
    buildProof: (resultDigestSha256: string): BrokerWorkloadProof => {
      const workloadNonce = randomBytes(32).toString("base64url");
      const mac = computeWorkloadProofHmac(
        proofKeyB64,
        claims,
        workloadNonce,
        resultDigestSha256,
      );
      return {
        tokenId: claims.tokenId,
        workloadNonce,
        resultDigestSha256,
        hmacSha256B64: mac.toString("base64url"),
      };
    },
  };
}

/**
 * Trusted broker-side authority for `BrokerAuthProtocol`.
 * Holds an ephemeral Ed25519 signing keypair strictly in memory (never in env,
 * argv, logs, or task payloads) and binds every task authorization to a
 * durable `BrokerAuthStore` for atomic replay prevention and revocation.
 */
export class BrokerAuthProtocol {
  readonly brokerId: string;
  readonly workerId: string;
  private readonly privateKey: KeyObject;
  readonly publicKeyPem: string;
  private readonly store: BrokerAuthStore;
  private readonly now: () => number;

  constructor(options: {
    readonly brokerId: string;
    readonly workerId: string;
    readonly store: BrokerAuthStore;
    readonly now?: () => number;
  }) {
    if (!isNonEmptyString(options.brokerId)) {
      throw new Error("brokerId must not be empty");
    }
    if (!isNonEmptyString(options.workerId)) {
      throw new Error("workerId must not be empty");
    }
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    this.brokerId = options.brokerId.trim();
    this.workerId = options.workerId.trim();
    this.privateKey = privateKey;
    this.publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    this.store = options.store;
    this.now = options.now ?? (() => Date.now());
  }

  getBootstrapContext(
    requiredOperation: BrokerAuthOperation = "phase3.static_analyze",
  ): BrokerBootstrapContext {
    return {
      brokerPublicKeyPem: this.publicKeyPem,
      expectedAudience: BROKER_AUTH_AUDIENCE,
      expectedWorkloadType: "analysis",
      requiredOperation,
    };
  }

  async issueTaskAuthorization(params: {
    readonly organizationId: string;
    readonly taskId: string;
    readonly workloadType?: BrokerAuthWorkloadType;
    readonly permittedOperations?: readonly BrokerAuthOperation[];
    readonly ttlMs?: number;
  }): Promise<BrokerTaskAuthorizationEnvelope> {
    if (!isNonEmptyString(params.organizationId)) {
      throw new BrokerAuthError(
        "malformed_credential",
        "organizationId is required for broker task authorization",
      );
    }
    if (!isNonEmptyString(params.taskId)) {
      throw new BrokerAuthError(
        "malformed_credential",
        "taskId is required for broker task authorization",
      );
    }

    const ttlMs = params.ttlMs ?? DEFAULT_BROKER_AUTH_TTL_MS;
    if (!Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_BROKER_AUTH_TTL_MS) {
      throw new RangeError(
        `ttlMs must be an integer between 1 and ${MAX_BROKER_AUTH_TTL_MS}`,
      );
    }

    const workloadType: BrokerAuthWorkloadType = params.workloadType ?? "analysis";
    const permittedOperations: readonly BrokerAuthOperation[] =
      params.permittedOperations ?? ["phase3.static_analyze"];

    const issuedAtMs = this.now();
    const expiresAtMs = issuedAtMs + ttlMs;
    const tokenId = randomUUID();
    const nonce = randomBytes(32).toString("base64url");
    const brokerChallenge = randomBytes(32).toString("base64url");
    const proofKeyB64 = randomBytes(32).toString("base64url");

    const claims: BrokerTaskAuthorizationClaims = {
      version: BROKER_AUTH_PROTOCOL_VERSION,
      tokenId,
      issuer: this.brokerId,
      audience: BROKER_AUTH_AUDIENCE,
      workerId: this.workerId,
      organizationId: params.organizationId,
      taskId: params.taskId,
      workloadType,
      permittedOperations,
      nonce,
      brokerChallenge,
      issuedAtMs,
      expiresAtMs,
    };

    try {
      await this.store.issue({
        tokenId,
        organizationId: params.organizationId,
        taskId: params.taskId,
        workloadType,
        workerId: this.workerId,
        nonceHash: sha256Hex(nonce),
        expiresAt: new Date(expiresAtMs),
      });
    } catch {
      throw new BrokerAuthError(
        "store_unavailable",
        "failed to persist broker task authorization",
      );
    }

    const brokerSignatureB64 = sign(
      null,
      canonicalClaimsBytes(claims),
      this.privateKey,
    ).toString("base64url");

    return {
      claims,
      brokerSignatureB64,
      proofKeyB64,
    };
  }

  async revokeTaskAuthorization(params: {
    readonly tokenId: string;
    readonly organizationId: string;
    readonly taskId: string;
    readonly workloadType?: BrokerAuthWorkloadType;
  }): Promise<BrokerAuthRevokeOutcome> {
    if (!isNonEmptyString(params.tokenId)) {
      return "not_found";
    }
    if (!isNonEmptyString(params.organizationId) || !isNonEmptyString(params.taskId)) {
      return "scope_mismatch";
    }
    try {
      return await this.store.revoke({
        tokenId: params.tokenId,
        organizationId: params.organizationId,
        taskId: params.taskId,
        workloadType: params.workloadType ?? "analysis",
        workerId: this.workerId,
      });
    } catch {
      throw new BrokerAuthError(
        "store_unavailable",
        "failed to revoke broker task authorization",
      );
    }
  }

  /**
   * Verifies the workload's mutual-authentication proof and atomically consumes
   * the task authorization in `BrokerAuthStore`. Fails closed on any forgery,
   * scope mismatch, expiry, revocation, replay, or store outage.
   */
  async verifyAndConsumeWorkloadResult(params: {
    readonly issuedEnvelope: BrokerTaskAuthorizationEnvelope;
    readonly proof: BrokerWorkloadProof | undefined;
    readonly expectedOrganizationId: string;
    readonly expectedTaskId: string;
    readonly expectedResultDigestSha256: string;
    readonly requiredOperation?: BrokerAuthOperation;
  }): Promise<void> {
    const claims = validateClaimsStructure(params.issuedEnvelope.claims);
    const requiredOperation = params.requiredOperation ?? "phase3.static_analyze";

    // 1. Verify broker signature on the issued envelope.
    const sigOk = verify(
      null,
      canonicalClaimsBytes(claims),
      createPublicKey(this.publicKeyPem),
      Buffer.from(params.issuedEnvelope.brokerSignatureB64, "base64url"),
    );
    if (!sigOk) {
      throw new BrokerAuthError(
        "forged_broker",
        "broker authorization signature mismatch",
      );
    }

    // 2. Verify worker, tenant, task, workload, and operation bindings.
    if (claims.issuer !== this.brokerId || claims.workerId !== this.workerId) {
      throw new BrokerAuthError(
        "worker_mismatch",
        "broker or worker identity mismatch",
      );
    }
    if (claims.organizationId !== params.expectedOrganizationId) {
      throw new BrokerAuthError(
        "cross_tenant_mismatch",
        "organizationId mismatch on broker authorization",
      );
    }
    if (claims.taskId !== params.expectedTaskId) {
      throw new BrokerAuthError(
        "task_mismatch",
        "taskId mismatch on broker authorization",
      );
    }
    if (!claims.permittedOperations.includes(requiredOperation)) {
      throw new BrokerAuthError(
        "unauthorized_operation",
        `operation "${requiredOperation}" is not permitted`,
      );
    }

    // 3. Check local clock expiry before touching store.
    if (claims.expiresAtMs <= this.now()) {
      throw new BrokerAuthError("expired", "broker authorization has expired");
    }

    // 4. Verify workload mutual-auth proof (bound to challenge & result digest).
    const proof = params.proof;
    if (
      proof === undefined ||
      !isNonEmptyString(proof.tokenId) ||
      !isNonEmptyString(proof.workloadNonce) ||
      !isNonEmptyString(proof.resultDigestSha256) ||
      !isNonEmptyString(proof.hmacSha256B64)
    ) {
      throw new BrokerAuthError(
        "forged_workload",
        "missing or malformed workload mutual-authentication proof",
      );
    }
    if (proof.tokenId !== claims.tokenId) {
      throw new BrokerAuthError(
        "forged_workload",
        "workload proof tokenId does not match authorization",
      );
    }
    if (proof.resultDigestSha256 !== params.expectedResultDigestSha256) {
      throw new BrokerAuthError(
        "forged_workload",
        "workload proof result digest mismatch",
      );
    }

    const expectedMac = computeWorkloadProofHmac(
      params.issuedEnvelope.proofKeyB64,
      claims,
      proof.workloadNonce,
      params.expectedResultDigestSha256,
    );
    const actualMac = Buffer.from(proof.hmacSha256B64, "base64url");
    if (
      actualMac.length !== expectedMac.length ||
      !timingSafeEqual(actualMac, expectedMac)
    ) {
      throw new BrokerAuthError(
        "forged_workload",
        "workload mutual-authentication proof verification failed",
      );
    }

    // 5. Atomically consume the authorization in the durable store.
    let outcome: BrokerAuthConsumeOutcome;
    try {
      outcome = await this.store.consumeOnce({
        tokenId: claims.tokenId,
        organizationId: params.expectedOrganizationId,
        taskId: params.expectedTaskId,
        workloadType: claims.workloadType,
        workerId: this.workerId,
        nonceHash: sha256Hex(claims.nonce),
      });
    } catch {
      throw new BrokerAuthError(
        "store_unavailable",
        "broker authorization store is unavailable",
      );
    }

    switch (outcome) {
      case "consumed":
        return;
      case "replayed":
        throw new BrokerAuthError(
          "replayed",
          "broker authorization has already been consumed",
        );
      case "revoked":
        throw new BrokerAuthError(
          "revoked",
          "broker authorization has been revoked",
        );
      case "expired":
        throw new BrokerAuthError(
          "expired",
          "broker authorization has expired",
        );
      case "scope_mismatch":
        throw new BrokerAuthError(
          "cross_tenant_mismatch",
          "broker authorization scope mismatch in store",
        );
      case "not_found":
        throw new BrokerAuthError(
          "forged_broker",
          "broker authorization record not found",
        );
    }
  }
}

/**
 * Rejects obsolete reusable `FLUXORA_TASK_TOKEN` environment overrides so
 * no reusable bearer token can be smuggled via process environment.
 */
export function assertNoObsoleteTaskTokenEnv(
  env: NodeJS.ProcessEnv = process.env,
): void {
  const legacy = env.FLUXORA_TASK_TOKEN;
  if (legacy !== undefined && legacy.trim().length > 0) {
    throw new BrokerAuthError(
      "malformed_credential",
      "Obsolete reusable FLUXORA_TASK_TOKEN environment override is forbidden; use BrokerAuthProtocol",
    );
  }
}
