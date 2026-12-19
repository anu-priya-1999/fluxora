/** Workspace package identifier. */
export const packageName = "@fluxora/evidence" as const;

export {
  EvidenceIntegrityError,
  EvidenceValidationError,
} from "./errors.ts";

export {
  EvidenceBuilder,
  type BuildEvidenceParams,
} from "./evidence-builder.ts";
