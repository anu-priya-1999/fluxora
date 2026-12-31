import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "vitest";

import * as publicInfra from "../index.ts";
import {
  AuthorizedKeyProvider,
  EnvelopeDecryptionError,
  EnvelopeEncryptor,
  EnvelopeFormatError,
  KeyAccessDeniedError,
  KeyProviderError,
  LocalTestKeyProvider,
  ProductionSecurityError,
  UnsupportedEnvelopeForRotationError,
  authorizeKeyOperation,
  buildCanonicalAad,
  createApiKeyIdentity,
  createIngestWorkerKeyIdentity,
  createRotationCliKeyIdentity,
  parseEnvelope,
  rotateEnvelope,
  type KeyProvider,
  type RotationAuditEvent,
  type TrustedKeyCallerIdentity,
} from "../index.ts";
import {
  createKeyIdentityAuthority,
  issueTrustedKeyIdentity,
  type KeyIdentityIssuanceAuthority,
} from "./authorization.ts";
import { bootstrapTrustedKeyIdentity } from "./bootstrap.ts";

function withRuntimeEnv<T>(
  options: {
    readonly serviceRole?: string | undefined;
    readonly workerPool?: string | undefined;
  },
  fn: () => T,
): T {
  const prevRole = process.env.FLUXORA_SERVICE_ROLE;
  const prevPool = process.env.FLUXORA_WORKER_POOL;
  if (options.serviceRole === undefined) {
    delete process.env.FLUXORA_SERVICE_ROLE;
  } else {
    process.env.FLUXORA_SERVICE_ROLE = options.serviceRole;
  }
  if (options.workerPool === undefined) {
    delete process.env.FLUXORA_WORKER_POOL;
  } else {
    process.env.FLUXORA_WORKER_POOL = options.workerPool;
  }
  try {
    return fn();
  } finally {
    if (prevRole === undefined) {
      delete process.env.FLUXORA_SERVICE_ROLE;
    } else {
      process.env.FLUXORA_SERVICE_ROLE = prevRole;
    }
    if (prevPool === undefined) {
      delete process.env.FLUXORA_WORKER_POOL;
    } else {
      process.env.FLUXORA_WORKER_POOL = prevPool;
    }
  }
}

const TEST_KEY_V1 = randomBytes(32);
const TEST_KEY_V2 = randomBytes(32);
const OTHER_KEY = randomBytes(32);

function makeProvider(options?: {
  currentVersion?: 1 | 2;
}): LocalTestKeyProvider {
  const version = options?.currentVersion ?? 1;
  return new LocalTestKeyProvider({
    keys: [
      { keyId: "test-key", keyVersion: 1, keyMaterial: TEST_KEY_V1 },
      { keyId: "test-key", keyVersion: 2, keyMaterial: TEST_KEY_V2 },
    ],
    currentKey: { keyId: "test-key", keyVersion: version },
  });
}

const CONTEXT_A = {
  organizationId: "11111111-1111-4111-8111-111111111111",
  resourceType: "telemetry_source",
  purpose: "telemetry_connection_config",
} as const;

describe("EnvelopeEncryptor & LocalTestKeyProvider", () => {
  it("encrypts and decrypts with AES-256-GCM and kms:v1: envelope format", async () => {
    const provider = makeProvider({ currentVersion: 1 });
    const encryptor = new EnvelopeEncryptor(provider);
    const secret = JSON.stringify({ apiKey: "dd-secret-token-123" });

    const { envelope, metadata } = await encryptor.encrypt(secret, CONTEXT_A);
    assert.ok(envelope.startsWith("kms:v1:"));
    assert.match(envelope, /^kms:v1:[^\s]+$/);
    assert.equal(metadata.formatVersion, 1);
    assert.equal(metadata.algorithm, "aes-256-gcm");
    assert.equal(metadata.keyId, "test-key");
    assert.equal(metadata.keyVersion, 1);

    const parsed = parseEnvelope(envelope);
    assert.equal(parsed.iv.length, 12);
    assert.equal(parsed.tag.length, 16);

    const decrypted = await encryptor.decryptUtf8(envelope, CONTEXT_A);
    assert.equal(decrypted.plaintext, secret);
    assert.equal(decrypted.metadata.keyVersion, 1);
    provider.close();
  });

  it("generates a fresh DEK and unique random nonce per encryption operation", async () => {
    const provider = makeProvider();
    const encryptor = new EnvelopeEncryptor(provider);

    const r1 = await encryptor.encrypt("same-plaintext", CONTEXT_A);
    const r2 = await encryptor.encrypt("same-plaintext", CONTEXT_A);

    assert.notEqual(r1.envelope, r2.envelope);
    const p1 = parseEnvelope(r1.envelope);
    const p2 = parseEnvelope(r2.envelope);
    assert.notEqual(p1.encryptedDek, p2.encryptedDek);
    assert.equal(p1.iv.equals(p2.iv), false);
    assert.equal(p1.ciphertext.equals(p2.ciphertext), false);
    provider.close();
  });

  it("rejects tampered ciphertext, auth tag, IV, and encrypted DEK", async () => {
    const provider = makeProvider();
    const encryptor = new EnvelopeEncryptor(provider);
    const { envelope } = await encryptor.encrypt("sensitive-payload", CONTEXT_A);
    const prefix = "kms:v1:";
    const segments = envelope.slice(prefix.length).split(".");
    assert.equal(segments.length, 5);

    const flipFirstByte = (b64: string): string => {
      const buf = Buffer.from(b64, "base64url");
      buf[0] = (buf[0]! ^ 0xff) & 0xff;
      return buf.toString("base64url");
    };

    // Tampered encrypted DEK
    const tamperedDek = `${prefix}${[segments[0], flipFirstByte(segments[1]!), segments[2], segments[3], segments[4]].join(".")}`;
    await assert.rejects(
      () => encryptor.decrypt(tamperedDek, CONTEXT_A),
      KeyProviderError,
    );

    // Tampered IV
    const tamperedIv = `${prefix}${[segments[0], segments[1], flipFirstByte(segments[2]!), segments[3], segments[4]].join(".")}`;
    await assert.rejects(
      () => encryptor.decrypt(tamperedIv, CONTEXT_A),
      EnvelopeDecryptionError,
    );

    // Tampered auth tag
    const tamperedTag = `${prefix}${[segments[0], segments[1], segments[2], flipFirstByte(segments[3]!), segments[4]].join(".")}`;
    await assert.rejects(
      () => encryptor.decrypt(tamperedTag, CONTEXT_A),
      EnvelopeDecryptionError,
    );

    // Tampered ciphertext
    const tamperedCt = `${prefix}${[segments[0], segments[1], segments[2], segments[3], flipFirstByte(segments[4]!)].join(".")}`;
    await assert.rejects(
      () => encryptor.decrypt(tamperedCt, CONTEXT_A),
      EnvelopeDecryptionError,
    );

    provider.close();
  });

  it("rejects incorrect provider key and unknown key ID/version", async () => {
    const provider1 = makeProvider({ currentVersion: 1 });
    const encryptor1 = new EnvelopeEncryptor(provider1);
    const { envelope } = await encryptor1.encrypt("secret", CONTEXT_A);

    const wrongKeyProvider = new LocalTestKeyProvider({
      keys: [{ keyId: "test-key", keyVersion: 1, keyMaterial: OTHER_KEY }],
    });
    const wrongEncryptor = new EnvelopeEncryptor(wrongKeyProvider);
    await assert.rejects(
      () => wrongEncryptor.decrypt(envelope, CONTEXT_A),
      KeyProviderError,
    );

    const unknownKeyProvider = new LocalTestKeyProvider({
      keys: [{ keyId: "other-key", keyVersion: 1, keyMaterial: TEST_KEY_V1 }],
    });
    const unknownEncryptor = new EnvelopeEncryptor(unknownKeyProvider);
    await assert.rejects(
      () => unknownEncryptor.decrypt(envelope, CONTEXT_A),
      KeyProviderError,
    );

    provider1.close();
    wrongKeyProvider.close();
    unknownKeyProvider.close();
  });

  it("rejects malformed envelopes and unsupported versions", async () => {
    const provider = makeProvider();
    const encryptor = new EnvelopeEncryptor(provider);

    const badInputs = [
      "",
      "   ",
      "enc:v1:legacy-opaque",
      "kms:v2:abc.def.ghi.jkl.mno",
      "kms:v1:only-one-segment",
      "kms:v1:a.b.c.d.e f",
      "kms:v1:not-json.dek.iv.tag.ct",
    ];

    for (const bad of badInputs) {
      await assert.rejects(
        () => encryptor.decrypt(bad, CONTEXT_A),
        EnvelopeFormatError,
      );
    }
    provider.close();
  });

  it("rejects wrong organizationId, resourceType, purpose, keyVersion, and missing AAD", async () => {
    const provider = makeProvider({ currentVersion: 1 });
    const encryptor = new EnvelopeEncryptor(provider);
    const { envelope } = await encryptor.encrypt("tenant-secret", CONTEXT_A);

    await assert.rejects(
      () =>
        encryptor.decrypt(envelope, {
          ...CONTEXT_A,
          organizationId: "22222222-2222-4222-8222-222222222222",
        }),
      EnvelopeDecryptionError,
    );

    await assert.rejects(
      () =>
        encryptor.decrypt(envelope, {
          ...CONTEXT_A,
          resourceType: "github_installation",
        }),
      EnvelopeDecryptionError,
    );

    await assert.rejects(
      () =>
        encryptor.decrypt(envelope, {
          ...CONTEXT_A,
          purpose: "other_purpose",
        }),
      EnvelopeDecryptionError,
    );

    await assert.rejects(
      () =>
        encryptor.decrypt(envelope, CONTEXT_A, { expectedKeyVersion: 2 }),
      EnvelopeDecryptionError,
    );

    await assert.rejects(
      () =>
        encryptor.encrypt("x", {
          organizationId: "",
          resourceType: "telemetry_source",
          purpose: "telemetry_connection_config",
        }),
      EnvelopeFormatError,
    );

    const aad1 = buildCanonicalAad({
      organizationId: "org-1",
      resourceType: "res",
      purpose: "purp",
      keyVersion: 1,
    });
    const aad2 = buildCanonicalAad({
      keyVersion: 1,
      purpose: "purp",
      resourceType: "res",
      organizationId: "org-1",
    });
    assert.equal(aad1.equals(aad2), true);
    provider.close();
  });

  it("zeroes plaintext DEK buffers in both success and failure paths", async () => {
    const observedDeks: Buffer[] = [];
    const baseProvider = makeProvider();

    const spyingProvider: KeyProvider = {
      providerName: "spy",
      getCurrentKeyMetadata: () => baseProvider.getCurrentKeyMetadata(),
      async generateDataKey() {
        const res = await baseProvider.generateDataKey();
        observedDeks.push(res.plaintextDek);
        return res;
      },
      async decryptDataKey(input) {
        const dek = await baseProvider.decryptDataKey(input);
        observedDeks.push(dek);
        return dek;
      },
    };

    const encryptor = new EnvelopeEncryptor(spyingProvider);
    const { envelope } = await encryptor.encrypt("zero-me", CONTEXT_A);
    assert.equal(observedDeks[0]!.every((b) => b === 0), true);

    await encryptor.decrypt(envelope, CONTEXT_A);
    assert.equal(observedDeks[1]!.every((b) => b === 0), true);

    // Failure path (wrong org AAD)
    await assert.rejects(() =>
      encryptor.decrypt(envelope, {
        ...CONTEXT_A,
        organizationId: "wrong-org",
      }),
    );
    assert.equal(observedDeks[2]!.every((b) => b === 0), true);
    baseProvider.close();
  });

  it("refuses construction and use in NODE_ENV=production regardless of caller overrides", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const testProvider = makeProvider();
    try {
      process.env.NODE_ENV = "production";

      assert.throws(
        () =>
          new LocalTestKeyProvider({
            keys: [{ keyId: "k", keyVersion: 1, keyMaterial: TEST_KEY_V1 }],
            nodeEnv: "test",
            environment: { NODE_ENV: "test" },
          } as unknown as ConstructorParameters<typeof LocalTestKeyProvider>[0]),
        ProductionSecurityError,
      );

      await assert.rejects(
        () => testProvider.getCurrentKeyMetadata(),
        ProductionSecurityError,
      );
      await assert.rejects(
        () => testProvider.generateDataKey(),
        ProductionSecurityError,
      );
      assert.throws(
        () => testProvider.setCurrentKey("test-key", 2),
        ProductionSecurityError,
      );
    } finally {
      if (prevNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = prevNodeEnv;
      }
      testProvider.close();
    }
  });
});

describe("Key-use least-privilege authorization", () => {
  it("does not export generic identity-issuance primitives or internal subpaths from @fluxora/infrastructure", async () => {
    const exportedKeys = Object.keys(publicInfra);
    assert.equal(exportedKeys.includes("issueTrustedKeyIdentity"), false);
    assert.equal(exportedKeys.includes("createKeyIdentityAuthority"), false);
    assert.equal(exportedKeys.includes("bootstrapTrustedKeyIdentity"), false);

    const pkgJson = JSON.parse(
      readFileSync(resolve(import.meta.dirname, "../../package.json"), "utf8"),
    ) as { exports: Record<string, unknown> };
    assert.deepEqual(Object.keys(pkgJson.exports), ["."]);
    assert.equal(
      Object.prototype.hasOwnProperty.call(
        pkgJson.exports,
        "./internal/kms-bootstrap",
      ),
      false,
    );

    const unexportedSubpath = "@fluxora/infrastructure/internal/kms-bootstrap";
    await assert.rejects(
      () => import(/* @vite-ignore */ unexportedSubpath),
      (err: unknown) =>
        err instanceof Error &&
        ("code" in err
          ? (err as { code?: string }).code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
          : err.message.includes("kms-bootstrap") ||
            err.message.includes("is not exported")),
    );
  });

  it("allows authorized API, ingest, and rotation-cli operations and denies unauthorized operations", () => {
    withRuntimeEnv({ serviceRole: "api" }, () => {
      const apiId = createApiKeyIdentity();
      authorizeKeyOperation(apiId, {
        operation: "encrypt",
        purpose: "telemetry_connection_config",
        organizationId: CONTEXT_A.organizationId,
      });
      authorizeKeyOperation(apiId, {
        operation: "decrypt",
        purpose: "telemetry_connection_config",
        organizationId: CONTEXT_A.organizationId,
      });
      assert.throws(
        () =>
          authorizeKeyOperation(apiId, {
            operation: "rotate",
            purpose: "encryption_rotation",
          }),
        KeyAccessDeniedError,
      );
    });

    withRuntimeEnv({ serviceRole: "rotation-cli" }, () => {
      const rotationId = createRotationCliKeyIdentity({
        organizationId: CONTEXT_A.organizationId,
      });
      authorizeKeyOperation(rotationId, {
        operation: "rotate",
        purpose: "encryption_rotation",
        organizationId: CONTEXT_A.organizationId,
      });
      authorizeKeyOperation(rotationId, {
        operation: "decrypt",
        purpose: "telemetry_connection_config",
        organizationId: CONTEXT_A.organizationId,
      });
      assert.throws(
        () =>
          authorizeKeyOperation(rotationId, {
            operation: "encrypt",
            purpose: "webhook_secret",
            organizationId: CONTEXT_A.organizationId,
          }),
        KeyAccessDeniedError,
      );
      assert.throws(
        () => createRotationCliKeyIdentity({ organizationId: "   " }),
        KeyAccessDeniedError,
      );
    });

    withRuntimeEnv({ serviceRole: "worker-ingest", workerPool: "ingest" }, () => {
      const ingestId = createIngestWorkerKeyIdentity();
      authorizeKeyOperation(ingestId, {
        operation: "decrypt",
        purpose: "telemetry_connection_config",
      });
      assert.throws(
        () =>
          authorizeKeyOperation(ingestId, {
            operation: "generate_data_key",
            purpose: "telemetry_connection_config",
          }),
        KeyAccessDeniedError,
      );
      assert.throws(
        () =>
          authorizeKeyOperation(ingestId, {
            operation: "rotate",
            purpose: "encryption_rotation",
          }),
        KeyAccessDeniedError,
      );
    });
  });

  it("rejects forged identities, JSON round-tripping, forged authorities, and cross-service authority escalation", () => {
    const baseProvider = makeProvider();

    const forgedSymbolIdentity = {
      service: "api",
      [Symbol("fluxora.trusted_key_identity")]: true,
    } as unknown as TrustedKeyCallerIdentity;

    assert.throws(
      () =>
        authorizeKeyOperation(forgedSymbolIdentity, {
          operation: "encrypt",
          purpose: "telemetry_connection_config",
        }),
      KeyAccessDeniedError,
    );
    assert.throws(
      () => new AuthorizedKeyProvider(baseProvider, forgedSymbolIdentity),
      KeyAccessDeniedError,
    );

    withRuntimeEnv({ serviceRole: "api" }, () => {
      const realApi = createApiKeyIdentity();
      const roundTripped = JSON.parse(
        JSON.stringify(realApi),
      ) as unknown as TrustedKeyCallerIdentity;

      assert.throws(
        () =>
          authorizeKeyOperation(roundTripped, {
            operation: "encrypt",
            purpose: "telemetry_connection_config",
          }),
        KeyAccessDeniedError,
      );
      assert.throws(
        () => new AuthorizedKeyProvider(baseProvider, roundTripped),
        KeyAccessDeniedError,
      );
    });

    const forgedAuthority = Object.freeze({
      allowedServices: new Set(["api"]),
      [Symbol("fluxora.trusted_key_authority")]: true,
    }) as unknown as KeyIdentityIssuanceAuthority;

    assert.throws(
      () => issueTrustedKeyIdentity(forgedAuthority, { service: "api" }),
      KeyAccessDeniedError,
    );

    const ingestOnlyAuthority = createKeyIdentityAuthority({
      allowedServices: ["worker-ingest"],
      workerPool: "ingest",
    });
    assert.throws(
      () => issueTrustedKeyIdentity(ingestOnlyAuthority, { service: "api" }),
      KeyAccessDeniedError,
    );

    assert.throws(
      () =>
        createKeyIdentityAuthority({
          allowedServices: ["worker-ingest"],
        }),
      KeyAccessDeniedError,
    );

    baseProvider.close();
  });

  it("enforces process-service identity isolation (api vs rotation-cli vs worker-ingest) and blocks caller-supplied overrides", () => {
    // Missing or unknown FLUXORA_SERVICE_ROLE must fail closed
    for (const badRole of [undefined, "", "   ", "unknown", "admin", "superuser"]) {
      withRuntimeEnv({ serviceRole: badRole }, () => {
        assert.throws(() => createApiKeyIdentity(), KeyAccessDeniedError);
        assert.throws(() => createIngestWorkerKeyIdentity(), KeyAccessDeniedError);
        assert.throws(
          () =>
            createRotationCliKeyIdentity({
              organizationId: CONTEXT_A.organizationId,
            }),
          KeyAccessDeniedError,
        );
      });
    }

    // API runtime can issue api identity, but cannot issue rotation-cli or worker-ingest
    withRuntimeEnv({ serviceRole: "api" }, () => {
      const apiId = createApiKeyIdentity();
      assert.equal(apiId.service, "api");
      assert.throws(
        () =>
          createRotationCliKeyIdentity({
            organizationId: CONTEXT_A.organizationId,
          }),
        KeyAccessDeniedError,
      );
      assert.throws(() => createIngestWorkerKeyIdentity(), KeyAccessDeniedError);
      // Forged runtime role values passed as ordinary function arguments are rejected
      assert.throws(
        () =>
          (createRotationCliKeyIdentity as (o: unknown) => TrustedKeyCallerIdentity)({
            organizationId: CONTEXT_A.organizationId,
            serviceRole: "rotation-cli",
            environment: { FLUXORA_SERVICE_ROLE: "rotation-cli" },
          }),
        KeyAccessDeniedError,
      );
      assert.throws(
        () =>
          bootstrapTrustedKeyIdentity({
            service: "rotation-cli",
            organizationId: CONTEXT_A.organizationId,
            serviceRole: "rotation-cli",
            environment: { FLUXORA_SERVICE_ROLE: "rotation-cli" },
          } as unknown as Parameters<typeof bootstrapTrustedKeyIdentity>[0]),
        KeyAccessDeniedError,
      );
    });

    // Rotation CLI runtime can issue rotation-cli identity, but cannot issue api or worker-ingest
    withRuntimeEnv({ serviceRole: "rotation-cli" }, () => {
      const rotationId = createRotationCliKeyIdentity({
        organizationId: CONTEXT_A.organizationId,
      });
      assert.equal(rotationId.service, "rotation-cli");
      assert.throws(() => createApiKeyIdentity(), KeyAccessDeniedError);
      assert.throws(() => createIngestWorkerKeyIdentity(), KeyAccessDeniedError);
      assert.throws(
        () =>
          (createApiKeyIdentity as (o: unknown) => TrustedKeyCallerIdentity)({
            serviceRole: "api",
            environment: { FLUXORA_SERVICE_ROLE: "api" },
          }),
        KeyAccessDeniedError,
      );
    });

    // Ingest worker missing FLUXORA_SERVICE_ROLE fails closed
    withRuntimeEnv({ workerPool: "ingest" }, () => {
      assert.throws(() => createIngestWorkerKeyIdentity(), KeyAccessDeniedError);
      assert.throws(() => createApiKeyIdentity(), KeyAccessDeniedError);
      assert.throws(
        () =>
          createRotationCliKeyIdentity({
            organizationId: CONTEXT_A.organizationId,
          }),
        KeyAccessDeniedError,
      );
    });

    // Ingest worker with worker-ingest role cannot obtain api or rotation-cli identities
    withRuntimeEnv({ serviceRole: "worker-ingest", workerPool: "ingest" }, () => {
      const ingestId = createIngestWorkerKeyIdentity();
      assert.equal(ingestId.service, "worker-ingest");
      assert.throws(() => createApiKeyIdentity(), KeyAccessDeniedError);
      assert.throws(
        () =>
          createRotationCliKeyIdentity({
            organizationId: CONTEXT_A.organizationId,
          }),
        KeyAccessDeniedError,
      );
      assert.throws(
        () =>
          bootstrapTrustedKeyIdentity({
            service: "api",
            environment: { FLUXORA_SERVICE_ROLE: "api" },
          } as unknown as Parameters<typeof bootstrapTrustedKeyIdentity>[0]),
        KeyAccessDeniedError,
      );
      assert.throws(
        () =>
          bootstrapTrustedKeyIdentity({
            service: "rotation-cli",
            organizationId: CONTEXT_A.organizationId,
            environment: { FLUXORA_SERVICE_ROLE: "rotation-cli" },
          } as unknown as Parameters<typeof bootstrapTrustedKeyIdentity>[0]),
        KeyAccessDeniedError,
      );
    });

    // Analysis, impact, simulation, and ai pools are unconditionally denied regardless of caller input
    for (const deniedPool of ["analysis", "impact", "simulation", "ai", "unknown"]) {
      withRuntimeEnv({ workerPool: deniedPool, serviceRole: `worker-${deniedPool}` }, () => {
        assert.throws(() => createApiKeyIdentity(), KeyAccessDeniedError);
        assert.throws(() => createIngestWorkerKeyIdentity(), KeyAccessDeniedError);
        assert.throws(
          () =>
            createRotationCliKeyIdentity({
              organizationId: CONTEXT_A.organizationId,
            }),
          KeyAccessDeniedError,
        );
        assert.throws(
          () =>
            bootstrapTrustedKeyIdentity({
              service: "api",
              environment: { FLUXORA_SERVICE_ROLE: "api" },
            } as unknown as Parameters<typeof bootstrapTrustedKeyIdentity>[0]),
          KeyAccessDeniedError,
        );
        assert.throws(
          () =>
            bootstrapTrustedKeyIdentity({
              service: "worker-ingest",
              workerPool: "ingest",
              environment: {
                FLUXORA_WORKER_POOL: "ingest",
                FLUXORA_SERVICE_ROLE: "worker-ingest",
              },
            } as unknown as Parameters<typeof bootstrapTrustedKeyIdentity>[0]),
          KeyAccessDeniedError,
        );
      });
    }
  });

  it("denies analysis and non-ingest worker pools from obtaining identity, provider, DEKs, or decryption", async () => {
    for (const deniedService of [
      "worker-analysis",
      "worker-impact",
      "worker-simulation",
      "worker-ai",
    ] as const) {
      assert.throws(
        () => bootstrapTrustedKeyIdentity({ service: deniedService }),
        KeyAccessDeniedError,
      );
    }

    const baseProvider = makeProvider();
    const forgedAnalysis = {
      service: "worker-analysis",
      workerPool: "analysis",
    } as unknown as TrustedKeyCallerIdentity;

    assert.throws(
      () => new AuthorizedKeyProvider(baseProvider, forgedAnalysis),
      KeyAccessDeniedError,
    );

    assert.throws(
      () =>
        authorizeKeyOperation(forgedAnalysis, {
          operation: "decrypt_data_key",
          purpose: "telemetry_connection_config",
        }),
      KeyAccessDeniedError,
    );

    // Cross-tenant identity mismatch and missing tenant context are denied
    await withRuntimeEnv({ serviceRole: "api" }, async () => {
      const scopedApi = createApiKeyIdentity({
        organizationId: CONTEXT_A.organizationId,
      });
      const authorizedApi = new AuthorizedKeyProvider(baseProvider, scopedApi);

      // 1. Correct organizationId succeeds
      const dk = await authorizedApi.generateDataKey({
        purpose: "telemetry_connection_config",
        organizationId: CONTEXT_A.organizationId,
      });
      const unwrapped = await authorizedApi.decryptDataKey({
        keyId: dk.keyId,
        keyVersion: dk.keyVersion,
        encryptedDek: dk.encryptedDek,
        context: {
          purpose: "telemetry_connection_config",
          organizationId: CONTEXT_A.organizationId,
        },
      });
      unwrapped.fill(0);
      dk.plaintextDek.fill(0);

      // 2. Missing organizationId on tenant-bound identity is denied
      await assert.rejects(
        () =>
          authorizedApi.generateDataKey({
            purpose: "telemetry_connection_config",
          }),
        KeyAccessDeniedError,
      );
      await assert.rejects(
        () =>
          authorizedApi.decryptDataKey({
            keyId: dk.keyId,
            keyVersion: dk.keyVersion,
            encryptedDek: dk.encryptedDek,
            context: {
              purpose: "telemetry_connection_config",
            },
          }),
        KeyAccessDeniedError,
      );
      assert.throws(
        () =>
          authorizeKeyOperation(scopedApi, {
            operation: "encrypt",
            purpose: "telemetry_connection_config",
            organizationId: "   ",
          }),
        KeyAccessDeniedError,
      );

      // 3. Different organizationId is denied
      assert.throws(
        () =>
          authorizeKeyOperation(scopedApi, {
            operation: "decrypt",
            purpose: "telemetry_connection_config",
            organizationId: "22222222-2222-4222-8222-222222222222",
          }),
        KeyAccessDeniedError,
      );

      // 4. EnvelopeEncryptor succeeds for authorized tenant identity
      const apiEncryptor = new EnvelopeEncryptor(authorizedApi);
      const { envelope } = await apiEncryptor.encrypt("tenant-ok", CONTEXT_A);
      const dec = await apiEncryptor.decryptUtf8(envelope, CONTEXT_A);
      assert.equal(dec.plaintext, "tenant-ok");
    });

    // 5. Rotation-cli identity remains strictly tenant-scoped on direct AuthorizedKeyProvider calls
    await withRuntimeEnv({ serviceRole: "rotation-cli" }, async () => {
      const rotationId = createRotationCliKeyIdentity({
        organizationId: CONTEXT_A.organizationId,
      });
      const authorizedRotation = new AuthorizedKeyProvider(baseProvider, rotationId);

      // Metadata-only exemption still works
      const meta = await authorizedRotation.getCurrentKeyMetadata();
      assert.equal(meta.keyId, "test-key");

      // Missing orgId on generateDataKey/decryptDataKey is denied
      await assert.rejects(
        () =>
          authorizedRotation.generateDataKey({
            purpose: "encryption_rotation",
          }),
        KeyAccessDeniedError,
      );
      await assert.rejects(
        () =>
          authorizedRotation.decryptDataKey({
            keyId: "test-key",
            keyVersion: 1,
            encryptedDek: "unused",
            context: {
              purpose: "telemetry_connection_config",
            },
          }),
        KeyAccessDeniedError,
      );
    });

    baseProvider.close();
  });
});

describe("Key rotation utility", () => {
  it("rotates old-to-new key version, supports dry-run, idempotency, and safe failure", async () => {
    const provider = makeProvider({ currentVersion: 1 });
    const encryptor = new EnvelopeEncryptor(provider);
    const secret = '{"apiKey":"rotate-me-secret"}';

    const { envelope: v1Envelope } = await encryptor.encrypt(secret, CONTEXT_A);
    assert.equal(parseEnvelope(v1Envelope).keyVersion, 1);

    provider.setCurrentKey("test-key", 2);
    const events: RotationAuditEvent[] = [];

    // Dry run
    const dryResult = await rotateEnvelope({
      envelope: v1Envelope,
      keyProvider: provider,
      context: CONTEXT_A,
      dryRun: true,
      onAuditEvent: (e) => {
        events.push(e);
      },
    });
    assert.equal(dryResult.status, "would_rotate");
    assert.equal(dryResult.envelope, v1Envelope);
    assert.equal(events[0]?.outcome, "dry_run");

    // Actual rotation
    const rotated = await rotateEnvelope({
      envelope: v1Envelope,
      keyProvider: provider,
      context: CONTEXT_A,
      correlationId: "corr-1",
      onAuditEvent: (e) => {
        events.push(e);
      },
    });
    assert.equal(rotated.status, "rotated");
    assert.equal(rotated.oldKeyVersion, 1);
    assert.equal(rotated.newKeyVersion, 2);
    assert.notEqual(rotated.envelope, v1Envelope);

    const decrypted = await encryptor.decryptUtf8(rotated.envelope, CONTEXT_A);
    assert.equal(decrypted.plaintext, secret);
    assert.equal(decrypted.metadata.keyVersion, 2);

    // Idempotent second run
    const secondRun = await rotateEnvelope({
      envelope: rotated.envelope,
      keyProvider: provider,
      context: CONTEXT_A,
      onAuditEvent: (e) => {
        events.push(e);
      },
    });
    assert.equal(secondRun.status, "skipped_up_to_date");
    assert.equal(secondRun.envelope, rotated.envelope);

    // Wrong tenant rejected
    await assert.rejects(
      () =>
        rotateEnvelope({
          envelope: v1Envelope,
          keyProvider: provider,
          context: {
            ...CONTEXT_A,
            organizationId: "22222222-2222-4222-8222-222222222222",
          },
        }),
      EnvelopeDecryptionError,
    );

    // Legacy enc:v1: rejected without assuming decryptable
    await assert.rejects(
      () =>
        rotateEnvelope({
          envelope: "enc:v1:legacy-opaque",
          keyProvider: provider,
          context: CONTEXT_A,
        }),
      UnsupportedEnvelopeForRotationError,
    );

    // Audit metadata contains zero secrets/DEKs/ciphertext
    const serializedEvents = JSON.stringify(events);
    assert.equal(serializedEvents.includes("rotate-me-secret"), false);
    assert.equal(serializedEvents.includes(v1Envelope), false);
    assert.equal(serializedEvents.includes(rotated.envelope), false);

    provider.close();
  });

  it("handles unwrap and re-encryption failures without mutating and supports safe retries", async () => {
    const provider = makeProvider({ currentVersion: 1 });
    const encryptor = new EnvelopeEncryptor(provider);
    const { envelope: v1Envelope } = await encryptor.encrypt("retry-secret", CONTEXT_A);
    provider.setCurrentKey("test-key", 2);

    let failGenerate = true;
    const flakyProvider: KeyProvider = {
      providerName: "flaky",
      getCurrentKeyMetadata: () => provider.getCurrentKeyMetadata(),
      decryptDataKey: (input) => provider.decryptDataKey(input),
      async generateDataKey() {
        if (failGenerate) {
          throw new KeyProviderError("transient_kms_outage");
        }
        return provider.generateDataKey();
      },
    };

    await assert.rejects(
      () =>
        rotateEnvelope({
          envelope: v1Envelope,
          keyProvider: flakyProvider,
          context: CONTEXT_A,
        }),
      KeyProviderError,
    );

    // Retry succeeds cleanly
    failGenerate = false;
    const retried = await rotateEnvelope({
      envelope: v1Envelope,
      keyProvider: flakyProvider,
      context: CONTEXT_A,
    });
    assert.equal(retried.status, "rotated");
    assert.equal(
      (await encryptor.decryptUtf8(retried.envelope, CONTEXT_A)).plaintext,
      "retry-secret",
    );

    provider.close();
  });
});
