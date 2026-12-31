import type { SecretValue, SecretsClient } from "./client.ts";
import { SecretsAccessDeniedError } from "./errors.ts";

/**
 * Least-privilege SecretsClient wrapper that restricts secret lookups to an
 * immutable allowlist bound at construction time.
 *
 * Uses ES private fields and `Object.freeze` so consumers cannot inspect the
 * underlying client or expand the allowlist.
 */
export class ScopedSecretsClient implements SecretsClient {
  readonly scope: string;
  readonly #inner: SecretsClient;
  readonly #allowedSecrets: ReadonlySet<string>;

  constructor(
    inner: SecretsClient,
    allowedSecrets: Iterable<string>,
    scope: string,
  ) {
    if (!inner || typeof inner.getSecret !== "function") {
      throw new SecretsAccessDeniedError(
        "ScopedSecretsClient requires a valid inner SecretsClient.",
      );
    }

    const normalizedScope = typeof scope === "string" ? scope.trim() : "";
    if (!normalizedScope) {
      throw new SecretsAccessDeniedError(
        "ScopedSecretsClient requires a non-empty scope name.",
      );
    }

    const allowlist = new Set<string>();
    for (const name of allowedSecrets) {
      if (typeof name === "string" && name.trim().length > 0) {
        allowlist.add(name);
      }
    }

    this.scope = normalizedScope;
    this.#inner = inner;
    this.#allowedSecrets = allowlist;
    Object.freeze(this);
  }

  hasAllowedSecret(name: string): boolean {
    return typeof name === "string" && this.#allowedSecrets.has(name);
  }

  async getSecret(name: string): Promise<SecretValue> {
    if (typeof name !== "string" || !this.#allowedSecrets.has(name)) {
      throw new SecretsAccessDeniedError(
        `Secret "${typeof name === "string" ? name : ""}" is not permitted for runtime scope "${this.scope}".`,
      );
    }
    return this.#inner.getSecret(name);
  }

  async close(): Promise<void> {
    await this.#inner.close?.();
  }
}
