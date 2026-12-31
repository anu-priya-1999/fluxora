export class SecretsBootstrapError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SecretsBootstrapError";
    this.code = code;
  }
}

export class SecretsAccessDeniedError extends SecretsBootstrapError {
  constructor(message: string) {
    super("secrets_access_denied", message);
    this.name = "SecretsAccessDeniedError";
  }
}
