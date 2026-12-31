import { EnvelopeFormatError, type EncryptionAadContext } from "./types.ts";

const AAD_DOMAIN_TAG = "fluxora:aad:v1";

function assertNonEmptyField(value: string, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new EnvelopeFormatError(
      `AAD context field "${fieldName}" must be a non-empty string.`,
      "invalid_aad_context",
    );
  }
  return value.trim();
}

export function validateAadContext(
  context: EncryptionAadContext,
): EncryptionAadContext {
  if (context === null || typeof context !== "object") {
    throw new EnvelopeFormatError(
      "AAD context is required.",
      "missing_aad_context",
    );
  }

  const organizationId = assertNonEmptyField(
    context.organizationId,
    "organizationId",
  );
  const resourceType = assertNonEmptyField(
    context.resourceType,
    "resourceType",
  );
  const purpose = assertNonEmptyField(context.purpose, "purpose");

  if (
    typeof context.keyVersion !== "number" ||
    !Number.isInteger(context.keyVersion) ||
    context.keyVersion < 1
  ) {
    throw new EnvelopeFormatError(
      'AAD context field "keyVersion" must be a positive integer.',
      "invalid_aad_context",
    );
  }

  return {
    organizationId,
    resourceType,
    purpose,
    keyVersion: context.keyVersion,
  };
}

/**
 * Produces an unambiguous, canonical UTF-8 buffer for AES-GCM AAD.
 * Uses an ordered JSON array with a fixed domain tag so JavaScript object
 * property ordering can never affect authentication.
 */
export function buildCanonicalAad(context: EncryptionAadContext): Buffer {
  const validated = validateAadContext(context);
  const canonical = JSON.stringify([
    AAD_DOMAIN_TAG,
    validated.organizationId,
    validated.resourceType,
    validated.purpose,
    validated.keyVersion,
  ]);
  return Buffer.from(canonical, "utf8");
}
