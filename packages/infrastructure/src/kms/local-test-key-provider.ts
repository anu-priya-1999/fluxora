import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import {
  AES_256_KEY_BYTES,
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  KeyProviderError,
  ProductionSecurityError,
  type DecryptDataKeyInput,
  type GeneratedDataKey,
  type KeyMetadata,
  type KeyProvider,
} from "./types.ts";

export interface LocalTestKeyMaterial {
  readonly keyId: string;
  readonly keyVersion: number;
  readonly keyMaterial: Buffer | string;
}

export interface LocalTestKeyProviderOptions {
  readonly keys: readonly LocalTestKeyMaterial[];
  readonly currentKey?: KeyMetadata | undefined;
}

interface ParsedWrappedDek {
  readonly v: 1;
  readonly iv: string;
  readonly tag: string;
  readonly ct: string;
}

function assertNonProduction(): void {
  if (process.env.NODE_ENV?.trim().toLowerCase() === "production") {
    throw new ProductionSecurityError(
      "LocalTestKeyProvider cannot be constructed or used when NODE_ENV=production.",
    );
  }
}

function parseKeyMaterial(material: Buffer | string): Buffer {
  if (Buffer.isBuffer(material)) {
    if (material.length !== AES_256_KEY_BYTES) {
      throw new KeyProviderError(
        `LocalTestKeyProvider keyMaterial must be ${AES_256_KEY_BYTES} bytes.`,
        "invalid_key_material",
      );
    }
    return Buffer.from(material);
  }

  if (typeof material !== "string" || material.trim().length === 0) {
    throw new KeyProviderError(
      "LocalTestKeyProvider keyMaterial must be a non-empty Buffer, 64-char hex, or base64 string.",
      "invalid_key_material",
    );
  }

  const trimmed = material.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }

  const decoded = Buffer.from(trimmed, "base64");
  if (decoded.length === AES_256_KEY_BYTES) {
    return decoded;
  }

  throw new KeyProviderError(
    `LocalTestKeyProvider keyMaterial must decode to ${AES_256_KEY_BYTES} bytes.`,
    "invalid_key_material",
  );
}

function keyMapKey(keyId: string, keyVersion: number): string {
  return `${keyId}::${keyVersion}`;
}

function buildKekAad(keyId: string, keyVersion: number): Buffer {
  return Buffer.from(
    JSON.stringify(["fluxora:local-kek:v1", keyId, keyVersion]),
    "utf8",
  );
}

/**
 * Deterministic-configuration local test KeyProvider using explicitly supplied
 * 256-bit key material and node:crypto AES-256-GCM DEK wrapping.
 *
 * SECURITY BOUNDARY:
 * - Refuses construction and use when NODE_ENV === "production".
 * - Never falls back to hardcoded keys.
 * - Does NOT prove AWS KMS compatibility or live KMS integration.
 */
export class LocalTestKeyProvider implements KeyProvider {
  readonly providerName = "local-test-key-provider";

  private readonly keys = new Map<string, Buffer>();
  private current: KeyMetadata;
  private closed = false;

  constructor(options: LocalTestKeyProviderOptions) {
    assertNonProduction();

    if (!options.keys || options.keys.length === 0) {
      throw new KeyProviderError(
        "LocalTestKeyProvider requires at least one explicitly supplied key.",
        "missing_key_material",
      );
    }

    for (const entry of options.keys) {
      if (typeof entry.keyId !== "string" || entry.keyId.trim().length === 0) {
        throw new KeyProviderError(
          "LocalTestKeyProvider keyId must be a non-empty string.",
          "invalid_key_material",
        );
      }
      if (!Number.isInteger(entry.keyVersion) || entry.keyVersion < 1) {
        throw new KeyProviderError(
          "LocalTestKeyProvider keyVersion must be a positive integer.",
          "invalid_key_material",
        );
      }
      const mapKey = keyMapKey(entry.keyId.trim(), entry.keyVersion);
      if (this.keys.has(mapKey)) {
        throw new KeyProviderError(
          `Duplicate key entry for ${entry.keyId} v${entry.keyVersion}.`,
          "duplicate_key_material",
        );
      }
      this.keys.set(mapKey, parseKeyMaterial(entry.keyMaterial));
    }

    if (options.currentKey) {
      const target = keyMapKey(
        options.currentKey.keyId.trim(),
        options.currentKey.keyVersion,
      );
      if (!this.keys.has(target)) {
        throw new KeyProviderError(
          `Configured currentKey ${options.currentKey.keyId} v${options.currentKey.keyVersion} is not in keys.`,
          "unknown_key",
        );
      }
      this.current = {
        keyId: options.currentKey.keyId.trim(),
        keyVersion: options.currentKey.keyVersion,
      };
    } else {
      const latest = options.keys[options.keys.length - 1]!;
      this.current = {
        keyId: latest.keyId.trim(),
        keyVersion: latest.keyVersion,
      };
    }
  }

  private assertUsable(): void {
    assertNonProduction();
    if (this.closed) {
      throw new KeyProviderError(
        "LocalTestKeyProvider has been closed.",
        "provider_closed",
      );
    }
  }

  setCurrentKey(keyId: string, keyVersion: number): void {
    this.assertUsable();
    const mapKey = keyMapKey(keyId, keyVersion);
    if (!this.keys.has(mapKey)) {
      throw new KeyProviderError(
        `Unknown key ${keyId} v${keyVersion}.`,
        "unknown_key",
      );
    }
    this.current = { keyId, keyVersion };
  }

  async getCurrentKeyMetadata(): Promise<KeyMetadata> {
    this.assertUsable();
    return { ...this.current };
  }

  async generateDataKey(): Promise<GeneratedDataKey> {
    this.assertUsable();

    const kek = this.keys.get(
      keyMapKey(this.current.keyId, this.current.keyVersion),
    );
    if (!kek) {
      throw new KeyProviderError(
        `Current key ${this.current.keyId} v${this.current.keyVersion} not found.`,
        "unknown_key",
      );
    }

    const plaintextDek = randomBytes(AES_256_KEY_BYTES);
    const iv = randomBytes(GCM_IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", kek, iv);
    cipher.setAAD(buildKekAad(this.current.keyId, this.current.keyVersion));

    const ct = Buffer.concat([cipher.update(plaintextDek), cipher.final()]);
    const tag = cipher.getAuthTag();

    const wrapped: ParsedWrappedDek = {
      v: 1,
      iv: iv.toString("base64url"),
      tag: tag.toString("base64url"),
      ct: ct.toString("base64url"),
    };

    const encryptedDek = Buffer.from(JSON.stringify(wrapped), "utf8").toString(
      "base64url",
    );

    return {
      keyId: this.current.keyId,
      keyVersion: this.current.keyVersion,
      plaintextDek,
      encryptedDek,
    };
  }

  async decryptDataKey(input: DecryptDataKeyInput): Promise<Buffer> {
    this.assertUsable();

    const kek = this.keys.get(keyMapKey(input.keyId, input.keyVersion));
    if (!kek) {
      throw new KeyProviderError(
        `Unknown key ${input.keyId} v${input.keyVersion}.`,
        "unknown_key",
      );
    }

    let parsed: ParsedWrappedDek;
    try {
      const json = Buffer.from(input.encryptedDek, "base64url").toString(
        "utf8",
      );
      parsed = JSON.parse(json) as ParsedWrappedDek;
    } catch {
      throw new KeyProviderError(
        "Malformed wrapped DEK.",
        "invalid_encrypted_dek",
      );
    }

    if (
      !parsed ||
      parsed.v !== 1 ||
      typeof parsed.iv !== "string" ||
      typeof parsed.tag !== "string" ||
      typeof parsed.ct !== "string"
    ) {
      throw new KeyProviderError(
        "Invalid wrapped DEK structure.",
        "invalid_encrypted_dek",
      );
    }

    const iv = Buffer.from(parsed.iv, "base64url");
    const tag = Buffer.from(parsed.tag, "base64url");
    const ct = Buffer.from(parsed.ct, "base64url");

    if (iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES) {
      throw new KeyProviderError(
        "Invalid wrapped DEK IV or tag length.",
        "invalid_encrypted_dek",
      );
    }

    const decipher = createDecipheriv("aes-256-gcm", kek, iv);
    decipher.setAAD(buildKekAad(input.keyId, input.keyVersion));
    decipher.setAuthTag(tag);

    try {
      const plaintextDek = Buffer.concat([
        decipher.update(ct),
        decipher.final(),
      ]);
      if (plaintextDek.length !== AES_256_KEY_BYTES) {
        plaintextDek.fill(0);
        throw new KeyProviderError(
          "Unwrapped DEK has invalid length.",
          "invalid_encrypted_dek",
        );
      }
      return plaintextDek;
    } catch (error) {
      if (error instanceof KeyProviderError) {
        throw error;
      }
      throw new KeyProviderError(
        "Failed to unwrap DEK with configured key.",
        "dek_unwrap_failed",
      );
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    for (const buf of this.keys.values()) {
      buf.fill(0);
    }
    this.keys.clear();
    this.closed = true;
  }
}
