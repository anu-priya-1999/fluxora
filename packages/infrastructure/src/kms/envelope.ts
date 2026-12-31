import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { buildCanonicalAad } from "./aad.ts";
import {
  AES_256_KEY_BYTES,
  ENVELOPE_ALGORITHM,
  ENVELOPE_FORMAT_VERSION,
  ENVELOPE_PREFIX,
  EnvelopeDecryptionError,
  EnvelopeFormatError,
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  type DecryptResult,
  type EncryptResult,
  type EnvelopeContext,
  type EnvelopeMetadata,
  type KeyProvider,
  type ParsedEnvelope,
} from "./types.ts";

interface SerializedEnvelopeHeader {
  readonly v: number;
  readonly alg: string;
  readonly kid: string;
  readonly kv: number;
}

const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;

function decodeBase64Url(segment: string, label: string): Buffer {
  if (!segment || !BASE64URL_REGEX.test(segment)) {
    throw new EnvelopeFormatError(
      `Malformed envelope segment: ${label}.`,
      "invalid_envelope",
    );
  }
  const decoded = Buffer.from(segment, "base64url");
  if (decoded.toString("base64url") !== segment) {
    throw new EnvelopeFormatError(
      `Non-canonical base64url encoding in ${label}.`,
      "invalid_envelope",
    );
  }
  return decoded;
}

export function serializeEnvelope(parts: {
  keyId: string;
  keyVersion: number;
  encryptedDek: string;
  iv: Buffer;
  tag: Buffer;
  ciphertext: Buffer;
}): string {
  const header: SerializedEnvelopeHeader = {
    v: ENVELOPE_FORMAT_VERSION,
    alg: ENVELOPE_ALGORITHM,
    kid: parts.keyId,
    kv: parts.keyVersion,
  };

  const encodedHeader = Buffer.from(JSON.stringify(header), "utf8").toString(
    "base64url",
  );
  const encodedDek = Buffer.from(parts.encryptedDek, "utf8").toString(
    "base64url",
  );
  const encodedIv = parts.iv.toString("base64url");
  const encodedTag = parts.tag.toString("base64url");
  const encodedCiphertext = parts.ciphertext.toString("base64url");

  return `${ENVELOPE_PREFIX}:v${ENVELOPE_FORMAT_VERSION}:${encodedHeader}.${encodedDek}.${encodedIv}.${encodedTag}.${encodedCiphertext}`;
}

export function parseEnvelope(envelope: string): ParsedEnvelope {
  if (typeof envelope !== "string" || envelope.trim().length === 0) {
    throw new EnvelopeFormatError("Envelope must be a non-empty string.");
  }

  if (/\s/.test(envelope)) {
    throw new EnvelopeFormatError("Envelope must not contain whitespace.");
  }

  const firstColon = envelope.indexOf(":");
  const secondColon =
    firstColon === -1 ? -1 : envelope.indexOf(":", firstColon + 1);
  if (firstColon === -1 || secondColon === -1) {
    throw new EnvelopeFormatError("Envelope missing required prefix.");
  }

  const prefix = envelope.slice(0, firstColon);
  const versionTag = envelope.slice(firstColon + 1, secondColon);
  const body = envelope.slice(secondColon + 1);

  if (prefix !== ENVELOPE_PREFIX) {
    throw new EnvelopeFormatError(
      `Unsupported envelope prefix "${prefix}".`,
      "unsupported_envelope_format",
    );
  }

  if (versionTag !== `v${ENVELOPE_FORMAT_VERSION}`) {
    throw new EnvelopeFormatError(
      `Unsupported envelope version "${versionTag}".`,
      "unsupported_envelope_version",
    );
  }

  const segments = body.split(".");
  if (segments.length !== 5) {
    throw new EnvelopeFormatError(
      "Malformed envelope payload: expected 5 dot-separated segments.",
    );
  }

  const [headerSeg, dekSeg, ivSeg, tagSeg, ciphertextSeg] = segments as [
    string,
    string,
    string,
    string,
    string,
  ];

  const headerBuf = decodeBase64Url(headerSeg, "header");
  let header: unknown;
  try {
    header = JSON.parse(headerBuf.toString("utf8"));
  } catch {
    throw new EnvelopeFormatError("Envelope header is not valid JSON.");
  }

  if (
    header === null ||
    typeof header !== "object" ||
    Array.isArray(header)
  ) {
    throw new EnvelopeFormatError("Envelope header must be a JSON object.");
  }

  const h = header as Record<string, unknown>;
  if (h.v !== ENVELOPE_FORMAT_VERSION) {
    throw new EnvelopeFormatError(
      "Envelope header version mismatch.",
      "unsupported_envelope_version",
    );
  }
  if (h.alg !== ENVELOPE_ALGORITHM) {
    throw new EnvelopeFormatError(
      "Unsupported envelope algorithm.",
      "unsupported_algorithm",
    );
  }
  if (typeof h.kid !== "string" || h.kid.trim().length === 0) {
    throw new EnvelopeFormatError("Envelope header missing valid keyId.");
  }
  if (
    typeof h.kv !== "number" ||
    !Number.isInteger(h.kv) ||
    h.kv < 1
  ) {
    throw new EnvelopeFormatError("Envelope header missing valid keyVersion.");
  }

  const dekBuf = decodeBase64Url(dekSeg, "encryptedDek");
  const encryptedDek = dekBuf.toString("utf8");
  if (!encryptedDek) {
    throw new EnvelopeFormatError("Envelope encryptedDek is empty.");
  }

  const iv = decodeBase64Url(ivSeg, "iv");
  if (iv.length !== GCM_IV_BYTES) {
    throw new EnvelopeFormatError(
      `Invalid GCM IV length: expected ${GCM_IV_BYTES} bytes.`,
    );
  }

  const tag = decodeBase64Url(tagSeg, "tag");
  if (tag.length !== GCM_TAG_BYTES) {
    throw new EnvelopeFormatError(
      `Invalid GCM auth tag length: expected ${GCM_TAG_BYTES} bytes.`,
    );
  }

  const ciphertext =
    ciphertextSeg.length === 0
      ? Buffer.alloc(0)
      : decodeBase64Url(ciphertextSeg, "ciphertext");

  return {
    prefix: ENVELOPE_PREFIX,
    formatVersion: ENVELOPE_FORMAT_VERSION,
    algorithm: ENVELOPE_ALGORITHM,
    keyId: h.kid,
    keyVersion: h.kv,
    encryptedDek,
    iv,
    tag,
    ciphertext,
  };
}

export interface DecryptEnvelopeOptions {
  readonly expectedKeyVersion?: number | undefined;
}

export class EnvelopeEncryptor {
  private readonly keyProvider: KeyProvider;

  constructor(keyProvider: KeyProvider) {
    if (!keyProvider) {
      throw new Error("KeyProvider is required.");
    }
    this.keyProvider = keyProvider;
  }

  async encrypt(
    plaintext: string | Buffer,
    context: EnvelopeContext,
  ): Promise<EncryptResult> {
    const plaintextBuffer =
      typeof plaintext === "string"
        ? Buffer.from(plaintext, "utf8")
        : plaintext;

    const dataKey = await this.keyProvider.generateDataKey({
      organizationId: context.organizationId,
      resourceType: context.resourceType,
      purpose: context.purpose,
    });

    try {
      if (
        !Buffer.isBuffer(dataKey.plaintextDek) ||
        dataKey.plaintextDek.length !== AES_256_KEY_BYTES
      ) {
        throw new EnvelopeDecryptionError(
          "KeyProvider returned an invalid DEK length.",
          "invalid_dek",
        );
      }

      const aad = buildCanonicalAad({
        organizationId: context.organizationId,
        resourceType: context.resourceType,
        purpose: context.purpose,
        keyVersion: dataKey.keyVersion,
      });

      const iv = randomBytes(GCM_IV_BYTES);
      const cipher = createCipheriv(
        ENVELOPE_ALGORITHM,
        dataKey.plaintextDek,
        iv,
      );
      cipher.setAAD(aad);

      const ciphertext = Buffer.concat([
        cipher.update(plaintextBuffer),
        cipher.final(),
      ]);
      const tag = cipher.getAuthTag();

      const envelope = serializeEnvelope({
        keyId: dataKey.keyId,
        keyVersion: dataKey.keyVersion,
        encryptedDek: dataKey.encryptedDek,
        iv,
        tag,
        ciphertext,
      });

      const metadata: EnvelopeMetadata = {
        formatVersion: ENVELOPE_FORMAT_VERSION,
        algorithm: ENVELOPE_ALGORITHM,
        keyId: dataKey.keyId,
        keyVersion: dataKey.keyVersion,
      };

      return { envelope, metadata };
    } finally {
      if (Buffer.isBuffer(dataKey.plaintextDek)) {
        dataKey.plaintextDek.fill(0);
      }
    }
  }

  async decrypt(
    envelope: string,
    context: EnvelopeContext,
    options?: DecryptEnvelopeOptions,
  ): Promise<DecryptResult> {
    const parsed = parseEnvelope(envelope);

    if (
      options?.expectedKeyVersion !== undefined &&
      parsed.keyVersion !== options.expectedKeyVersion
    ) {
      throw new EnvelopeDecryptionError(
        "Envelope keyVersion does not match expectedKeyVersion.",
        "key_version_mismatch",
      );
    }

    const aad = buildCanonicalAad({
      organizationId: context.organizationId,
      resourceType: context.resourceType,
      purpose: context.purpose,
      keyVersion: parsed.keyVersion,
    });

    const plaintextDek = await this.keyProvider.decryptDataKey({
      keyId: parsed.keyId,
      keyVersion: parsed.keyVersion,
      encryptedDek: parsed.encryptedDek,
      context: {
        organizationId: context.organizationId,
        resourceType: context.resourceType,
        purpose: context.purpose,
      },
    });

    try {
      if (
        !Buffer.isBuffer(plaintextDek) ||
        plaintextDek.length !== AES_256_KEY_BYTES
      ) {
        throw new EnvelopeDecryptionError(
          "KeyProvider returned an invalid unwrapped DEK length.",
          "invalid_dek",
        );
      }

      const decipher = createDecipheriv(
        ENVELOPE_ALGORITHM,
        plaintextDek,
        parsed.iv,
      );
      decipher.setAAD(aad);
      decipher.setAuthTag(parsed.tag);

      let plaintext: Buffer;
      try {
        plaintext = Buffer.concat([
          decipher.update(parsed.ciphertext),
          decipher.final(),
        ]);
      } catch {
        throw new EnvelopeDecryptionError(
          "Envelope authentication or decryption failed.",
        );
      }

      return {
        plaintext,
        metadata: {
          formatVersion: parsed.formatVersion,
          algorithm: parsed.algorithm,
          keyId: parsed.keyId,
          keyVersion: parsed.keyVersion,
        },
      };
    } finally {
      if (Buffer.isBuffer(plaintextDek)) {
        plaintextDek.fill(0);
      }
    }
  }

  async decryptUtf8(
    envelope: string,
    context: EnvelopeContext,
    options?: DecryptEnvelopeOptions,
  ): Promise<{ readonly plaintext: string; readonly metadata: EnvelopeMetadata }> {
    const result = await this.decrypt(envelope, context, options);
    try {
      return {
        plaintext: result.plaintext.toString("utf8"),
        metadata: result.metadata,
      };
    } finally {
      result.plaintext.fill(0);
    }
  }
}
