import type { SecretValue, SecretsClient } from "./client.ts";
import { SecretsBootstrapError } from "./errors.ts";

function assertNotProduction(): void {
  if (process.env.NODE_ENV?.trim().toLowerCase() === "production") {
    throw new SecretsBootstrapError(
      "production_env_secrets_forbidden",
      "EnvSecretsProvider cannot be instantiated or used when NODE_ENV=production.",
    );
  }
}

export class EnvSecretsProvider implements SecretsClient {
  private readonly environment: NodeJS.ProcessEnv;

  constructor(environment: NodeJS.ProcessEnv = process.env) {
    assertNotProduction();
    this.environment = environment;
  }

  async getSecret(name: string): Promise<SecretValue> {
    assertNotProduction();
    const value = this.environment[name];

    if (value === undefined || value.length === 0) {
      throw new Error(`Secret "${name}" is not configured`);
    }

    return { value };
  }
}
