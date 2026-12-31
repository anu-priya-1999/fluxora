import { EnvelopeEncryptor, parseEnvelope } from "./envelope.ts";
import {
  EnvelopeFormatError,
  type EnvelopeContext,
  type KeyProvider,
} from "./types.ts";

export type RotationOutcome =
  | "rotated"
  | "would_rotate"
  | "skipped_up_to_date"
  | "failed";

export interface RotationAuditEvent {
  readonly operation: "key_rotation";
  readonly outcome: "success" | "failure" | "skipped" | "dry_run";
  readonly organizationId: string;
  readonly resourceType: string;
  readonly purpose: string;
  readonly keyId: string;
  readonly oldKeyVersion?: number | undefined;
  readonly newKeyVersion?: number | undefined;
  readonly dryRun: boolean;
  readonly reasonCode?: string | undefined;
  readonly correlationId?: string | undefined;
}

export interface RotateEnvelopeInput {
  readonly envelope: string;
  readonly keyProvider: KeyProvider;
  readonly context: EnvelopeContext;
  readonly dryRun?: boolean | undefined;
  readonly correlationId?: string | undefined;
  readonly onAuditEvent?: ((event: RotationAuditEvent) => Promise<void> | void) | undefined;
}

export interface RotateEnvelopeResult {
  readonly status: "rotated" | "would_rotate" | "skipped_up_to_date";
  readonly envelope: string;
  readonly keyId: string;
  readonly oldKeyVersion: number;
  readonly newKeyVersion: number;
}

export class UnsupportedEnvelopeForRotationError extends EnvelopeFormatError {
  constructor(message: string) {
    super(message, "unsupported_envelope_for_rotation");
    this.name = "UnsupportedEnvelopeForRotationError";
  }
}

/**
 * Rotates a single `kms:v1:` envelope to the KeyProvider's current key version.
 *
 * - Rejects legacy `enc:vN:` or malformed envelopes without assuming decryptability.
 * - Preserves original tenant/resource/purpose AAD.
 * - Generates a fresh DEK and nonce on re-encryption.
 * - Idempotent when already encrypted with the current keyId and keyVersion.
 * - Supports dry-run verification without mutating the envelope.
 * - Emits safe audit metadata with zero plaintext, DEK, or ciphertext exposure.
 */
export async function rotateEnvelope(
  input: RotateEnvelopeInput,
): Promise<RotateEnvelopeResult> {
  const dryRun = input.dryRun ?? false;

  if (!input.envelope.startsWith("kms:v1:")) {
    const err = new UnsupportedEnvelopeForRotationError(
      "Only kms:v1: envelopes can be rotated; legacy or unknown envelope formats are not assumed decryptable.",
    );
    await input.onAuditEvent?.({
      operation: "key_rotation",
      outcome: "failure",
      organizationId: input.context.organizationId,
      resourceType: input.context.resourceType,
      purpose: input.context.purpose,
      keyId: "unknown",
      dryRun,
      reasonCode: err.code,
      correlationId: input.correlationId,
    });
    throw err;
  }

  const parsed = parseEnvelope(input.envelope);
  const target = await input.keyProvider.getCurrentKeyMetadata();

  if (
    parsed.keyId === target.keyId &&
    parsed.keyVersion === target.keyVersion
  ) {
    await input.onAuditEvent?.({
      operation: "key_rotation",
      outcome: "skipped",
      organizationId: input.context.organizationId,
      resourceType: input.context.resourceType,
      purpose: input.context.purpose,
      keyId: parsed.keyId,
      oldKeyVersion: parsed.keyVersion,
      newKeyVersion: target.keyVersion,
      dryRun,
      reasonCode: "already_at_current_key_version",
      correlationId: input.correlationId,
    });

    return {
      status: "skipped_up_to_date",
      envelope: input.envelope,
      keyId: parsed.keyId,
      oldKeyVersion: parsed.keyVersion,
      newKeyVersion: target.keyVersion,
    };
  }

  const encryptor = new EnvelopeEncryptor(input.keyProvider);
  let decryptedBuffer: Buffer | undefined;

  try {
    const decrypted = await encryptor.decrypt(input.envelope, input.context);
    decryptedBuffer = decrypted.plaintext;

    if (dryRun) {
      await input.onAuditEvent?.({
        operation: "key_rotation",
        outcome: "dry_run",
        organizationId: input.context.organizationId,
        resourceType: input.context.resourceType,
        purpose: input.context.purpose,
        keyId: target.keyId,
        oldKeyVersion: parsed.keyVersion,
        newKeyVersion: target.keyVersion,
        dryRun: true,
        correlationId: input.correlationId,
      });

      return {
        status: "would_rotate",
        envelope: input.envelope,
        keyId: target.keyId,
        oldKeyVersion: parsed.keyVersion,
        newKeyVersion: target.keyVersion,
      };
    }

    const reencrypted = await encryptor.encrypt(decryptedBuffer, input.context);

    await input.onAuditEvent?.({
      operation: "key_rotation",
      outcome: "success",
      organizationId: input.context.organizationId,
      resourceType: input.context.resourceType,
      purpose: input.context.purpose,
      keyId: reencrypted.metadata.keyId,
      oldKeyVersion: parsed.keyVersion,
      newKeyVersion: reencrypted.metadata.keyVersion,
      dryRun: false,
      correlationId: input.correlationId,
    });

    return {
      status: "rotated",
      envelope: reencrypted.envelope,
      keyId: reencrypted.metadata.keyId,
      oldKeyVersion: parsed.keyVersion,
      newKeyVersion: reencrypted.metadata.keyVersion,
    };
  } catch (error) {
    const reasonCode =
      error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code
        : "rotation_failed";

    await input.onAuditEvent?.({
      operation: "key_rotation",
      outcome: "failure",
      organizationId: input.context.organizationId,
      resourceType: input.context.resourceType,
      purpose: input.context.purpose,
      keyId: parsed.keyId,
      oldKeyVersion: parsed.keyVersion,
      newKeyVersion: target.keyVersion,
      dryRun,
      reasonCode,
      correlationId: input.correlationId,
    });

    throw error;
  } finally {
    if (decryptedBuffer) {
      decryptedBuffer.fill(0);
    }
  }
}
