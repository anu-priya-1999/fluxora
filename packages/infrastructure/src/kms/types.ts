export const ENVELOPE_FORMAT_VERSION = 1 as const;
export const ENVELOPE_PREFIX = "kms" as const;
export const ENVELOPE_ALGORITHM = "aes-256-gcm" as const;
export const AES_256_KEY_BYTES = 32;
export const GCM_IV_BYTES = 12;
export const GCM_TAG_BYTES = 16;

export interface KeyMetadata {
  readonly keyId: string;
  readonly keyVersion: number;
}

export interface KeyOperationContext {
  readonly organizationId?: string | undefined;
  readonly resourceType?: string | undefined;
  readonly purpose?: string | undefined;
}

export interface GeneratedDataKey {
  readonly keyId: string;
  readonly keyVersion: number;
  readonly plaintextDek: Buffer;
  readonly encryptedDek: string;
}

export interface DecryptDataKeyInput {
  readonly keyId: string;
  readonly keyVersion: number;
  readonly encryptedDek: string;
  readonly context?: KeyOperationContext | undefined;
}

export interface KeyProvider {
  readonly providerName: string;
  getCurrentKeyMetadata(): Promise<KeyMetadata>;
  generateDataKey(context?: KeyOperationContext): Promise<GeneratedDataKey>;
  decryptDataKey(input: DecryptDataKeyInput): Promise<Buffer>;
  close?(): Promise<void> | void;
}

export interface EncryptionAadContext {
  readonly organizationId: string;
  readonly resourceType: string;
  readonly purpose: string;
  readonly keyVersion: number;
}

export interface EnvelopeContext {
  readonly organizationId: string;
  readonly resourceType: string;
  readonly purpose: string;
}

export interface EnvelopeMetadata {
  readonly formatVersion: typeof ENVELOPE_FORMAT_VERSION;
  readonly algorithm: typeof ENVELOPE_ALGORITHM;
  readonly keyId: string;
  readonly keyVersion: number;
}

export interface ParsedEnvelope {
  readonly prefix: typeof ENVELOPE_PREFIX;
  readonly formatVersion: typeof ENVELOPE_FORMAT_VERSION;
  readonly algorithm: typeof ENVELOPE_ALGORITHM;
  readonly keyId: string;
  readonly keyVersion: number;
  readonly encryptedDek: string;
  readonly iv: Buffer;
  readonly tag: Buffer;
  readonly ciphertext: Buffer;
}

export interface EncryptResult {
  readonly envelope: string;
  readonly metadata: EnvelopeMetadata;
}

export interface DecryptResult {
  readonly plaintext: Buffer;
  readonly metadata: EnvelopeMetadata;
}

export class KmsError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "KmsError";
    this.code = code;
  }
}

export class ProductionSecurityError extends KmsError {
  constructor(message: string) {
    super("production_security_violation", message);
    this.name = "ProductionSecurityError";
  }
}

export class KeyProviderError extends KmsError {
  constructor(message: string, code = "key_provider_error") {
    super(code, message);
    this.name = "KeyProviderError";
  }
}

export class EnvelopeFormatError extends KmsError {
  constructor(message: string, code = "invalid_envelope") {
    super(code, message);
    this.name = "EnvelopeFormatError";
  }
}

export class EnvelopeDecryptionError extends KmsError {
  constructor(message: string, code = "decryption_failed") {
    super(code, message);
    this.name = "EnvelopeDecryptionError";
  }
}

export class KeyAccessDeniedError extends KmsError {
  constructor(message: string) {
    super("key_access_denied", message);
    this.name = "KeyAccessDeniedError";
  }
}
