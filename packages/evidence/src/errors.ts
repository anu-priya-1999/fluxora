export class EvidenceValidationError extends Error {
  constructor(message = "Evidence fields are invalid.") {
    super(message);
    this.name = "EvidenceValidationError";
  }
}

export class EvidenceIntegrityError extends Error {
  readonly code = "evidence_integrity_error";
  constructor(message: string) {
    super(message);
    this.name = "EvidenceIntegrityError";
  }
}
