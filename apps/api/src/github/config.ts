import { readFileSync } from "node:fs";

import {
  EnvSecretsProvider,
  SecretsAccessDeniedError,
  SecretsBootstrapError,
  resolveRequiredSecret,
  type SecretsClient,
} from "@fluxora/infrastructure";

export interface GithubAppConfig {
  appId: string;
  privateKeyPem: string;
  apiBaseUrl: string;
  webhookSecret?: string;
}

export interface LoadGithubAppConfigFromSecretsOptions {
  readonly secretsClient?: SecretsClient | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
}

/**
 * Loads the GitHub webhook secret synchronously (non-production local/test helper).
 * Refuses to read from environment variables in `NODE_ENV=production`.
 * Checks GITHUB_WEBHOOK_SECRET, falling back to GITHUB_APP_WEBHOOK_SECRET.
 */
export function loadGithubWebhookSecret(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (env.NODE_ENV?.trim().toLowerCase() === "production") {
    throw new SecretsBootstrapError(
      "production_env_secrets_forbidden",
      "loadGithubWebhookSecret() cannot read GITHUB_WEBHOOK_SECRET from environment in NODE_ENV=production; use loadGithubWebhookSecretFromSecrets().",
    );
  }
  return blankToUndefined(env.GITHUB_WEBHOOK_SECRET ?? env.GITHUB_APP_WEBHOOK_SECRET);
}

async function resolveOptionalSecretFromClient(
  client: SecretsClient,
  name: string,
): Promise<string | undefined> {
  try {
    const secret = await client.getSecret(name);
    return blankToUndefined(secret.value);
  } catch (error) {
    if (error instanceof SecretsAccessDeniedError) {
      throw error;
    }
    return undefined;
  }
}

/**
 * Resolves the GitHub webhook secret via `SecretsClient`.
 * Checks `GITHUB_WEBHOOK_SECRET` first, falling back to `GITHUB_APP_WEBHOOK_SECRET`.
 * Fails closed in `NODE_ENV=production` if no `SecretsClient` is supplied.
 */
export async function loadGithubWebhookSecretFromSecrets(
  options: LoadGithubAppConfigFromSecretsOptions = {},
): Promise<string | undefined> {
  const env = options.env ?? process.env;
  const isProduction = env.NODE_ENV?.trim().toLowerCase() === "production";

  let client = options.secretsClient;
  if (!client) {
    if (isProduction) {
      throw new SecretsBootstrapError(
        "missing_secrets_client",
        "SecretsClient is required to resolve GITHUB_WEBHOOK_SECRET when NODE_ENV=production.",
      );
    }
    client = new EnvSecretsProvider(env);
  }

  return (
    (await resolveOptionalSecretFromClient(client, "GITHUB_WEBHOOK_SECRET")) ??
    (await resolveOptionalSecretFromClient(client, "GITHUB_APP_WEBHOOK_SECRET"))
  );
}

/**
 * Resolves GitHub App credentials using `SecretsClient` for `GITHUB_APP_PRIVATE_KEY`.
 *
 * - In `NODE_ENV=production`, requires an explicit `SecretsClient`, forbids
 *   `GITHUB_APP_PRIVATE_KEY_FILE`, and never falls back to `process.env`.
 * - Returns `null` when `GITHUB_APP_ID` is unset (and no key file/var is set in non-prod)
 *   so unrelated API routes still start.
 * - Throws sanitized errors without exposing private key material.
 */
export async function loadGithubAppConfigFromSecrets(
  options: LoadGithubAppConfigFromSecretsOptions = {},
): Promise<GithubAppConfig | null> {
  const env = options.env ?? process.env;
  const isProduction = env.NODE_ENV === "production";
  const appId = blankToUndefined(env.GITHUB_APP_ID);
  const keyFile = blankToUndefined(env.GITHUB_APP_PRIVATE_KEY_FILE);
  const inlineEnvKey = blankToUndefined(env.GITHUB_APP_PRIVATE_KEY);

  if (isProduction && keyFile !== undefined) {
    throw new SecretsBootstrapError(
      "production_key_file_forbidden",
      "GITHUB_APP_PRIVATE_KEY_FILE cannot be used when NODE_ENV=production; use SecretsClient.",
    );
  }

  if (appId === undefined) {
    if (!isProduction && (inlineEnvKey !== undefined || keyFile !== undefined)) {
      throw new Error(
        "GITHUB_APP_ID and one of GITHUB_APP_PRIVATE_KEY or GITHUB_APP_PRIVATE_KEY_FILE must be set together.",
      );
    }
    return null;
  }

  if (!/^[1-9]\d*$/.test(appId)) {
    throw new Error("GITHUB_APP_ID must be a positive decimal GitHub App ID.");
  }

  let privateKeyPem: string;
  if (!isProduction && keyFile !== undefined) {
    if (inlineEnvKey !== undefined) {
      throw new Error(
        "Set only one of GITHUB_APP_PRIVATE_KEY or GITHUB_APP_PRIVATE_KEY_FILE.",
      );
    }
    privateKeyPem = readPrivateKeyFile(keyFile);
  } else {
    let client = options.secretsClient;
    if (!client) {
      if (isProduction) {
        throw new SecretsBootstrapError(
          "missing_secrets_client",
          "SecretsClient is required to resolve GITHUB_APP_PRIVATE_KEY when NODE_ENV=production.",
        );
      }
      client = new EnvSecretsProvider(env);
    }

    const rawSecret = await resolveRequiredSecret(client, "GITHUB_APP_PRIVATE_KEY");
    privateKeyPem = normalizePrivateKeyPem(rawSecret);
  }

  const webhookSecret = await loadGithubWebhookSecretFromSecrets({
    ...(options.secretsClient !== undefined
      ? { secretsClient: options.secretsClient }
      : {}),
    env,
  });

  return {
    appId,
    privateKeyPem,
    apiBaseUrl: githubApiBaseUrl(env.GITHUB_API_BASE_URL, env),
    ...(webhookSecret !== undefined ? { webhookSecret } : {}),
  };
}

/**
 * Loads GitHub App credentials synchronously (non-production local/test helper).
 * Refuses to read private keys from environment variables or files in `NODE_ENV=production`.
 * Returns null when the App is not configured so unrelated API routes still start.
 * Throws when configuration is partial or the private key is not a PEM.
 * The thrown messages do not include key material.
 */
export function loadGithubAppConfig(
  env: NodeJS.ProcessEnv = process.env,
): GithubAppConfig | null {
  const appId = blankToUndefined(env.GITHUB_APP_ID);
  const inlineKey = blankToUndefined(env.GITHUB_APP_PRIVATE_KEY);
  const keyFile = blankToUndefined(env.GITHUB_APP_PRIVATE_KEY_FILE);

  if (appId === undefined && inlineKey === undefined && keyFile === undefined) {
    return null;
  }

  if (env.NODE_ENV === "production") {
    throw new SecretsBootstrapError(
      "production_env_secrets_forbidden",
      "loadGithubAppConfig() cannot read GITHUB_APP_PRIVATE_KEY from environment or file in NODE_ENV=production; use loadGithubAppConfigFromSecrets().",
    );
  }

  if (appId === undefined || (inlineKey === undefined && keyFile === undefined)) {
    throw new Error(
      "GITHUB_APP_ID and one of GITHUB_APP_PRIVATE_KEY or GITHUB_APP_PRIVATE_KEY_FILE must be set together.",
    );
  }

  if (inlineKey !== undefined && keyFile !== undefined) {
    throw new Error(
      "Set only one of GITHUB_APP_PRIVATE_KEY or GITHUB_APP_PRIVATE_KEY_FILE.",
    );
  }

  if (!/^[1-9]\d*$/.test(appId)) {
    throw new Error("GITHUB_APP_ID must be a positive decimal GitHub App ID.");
  }

  const privateKeyPem =
    inlineKey !== undefined
      ? normalizePrivateKeyPem(inlineKey)
      : readPrivateKeyFile(keyFile ?? "");

  const webhookSecret = loadGithubWebhookSecret(env);

  return {
    appId,
    privateKeyPem,
    apiBaseUrl: githubApiBaseUrl(env.GITHUB_API_BASE_URL, env),
    ...(webhookSecret !== undefined ? { webhookSecret } : {}),
  };
}

export function normalizePrivateKeyPem(value: string): string {
  const normalized = canonicalizePrivateKeyPem(value);

  if (
    !normalized.includes("BEGIN") ||
    !normalized.includes("PRIVATE KEY") ||
    !normalized.includes("END")
  ) {
    throw new Error("GITHUB_APP_PRIVATE_KEY must be a PEM private key.");
  }

  return normalized;
}

function canonicalizePrivateKeyPem(value: string): string {
  let text = value.replace(/^\uFEFF/, "").trim();
  text = unwrapMatchingQuotes(text);
  text = text.replace(/\\n/g, "\n").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  text = unwrapMatchingQuotes(text);

  const match = text.match(
    /^-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----\s*([\s\S]+?)\s*-----END \1-----$/,
  );
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return text;
  }

  const label = match[1];
  const body = match[2].replace(/\s+/g, "");
  if (body.length === 0) {
    return text;
  }

  const wrapped = body.match(/.{1,64}/g)?.join("\n") ?? body;
  return `-----BEGIN ${label}-----\n${wrapped}\n-----END ${label}-----`;
}

function unwrapMatchingQuotes(value: string): string {
  if (value.length < 2) {
    return value;
  }

  const start = value[0];
  const end = value[value.length - 1];
  if ((start === '"' && end === '"') || (start === "'" && end === "'")) {
    return value.slice(1, -1).trim();
  }

  return value;
}

function readPrivateKeyFile(filePath: string): string {
  try {
    return normalizePrivateKeyPem(readFileSync(filePath, "utf8"));
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "GITHUB_APP_PRIVATE_KEY must be a PEM private key."
    ) {
      throw error;
    }

    throw new Error("GITHUB_APP_PRIVATE_KEY_FILE could not be read.");
  }
}

export function githubApiBaseUrl(
  value: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = blankToUndefined(value) ?? "https://api.github.com";
  let url: URL;

  try {
    url = new URL(raw);
  } catch {
    throw new Error("GITHUB_API_BASE_URL is not a valid URL.");
  }

  if (url.username.length > 0 || url.password.length > 0) {
    throw new Error("GITHUB_API_BASE_URL must not include credentials.");
  }

  const isProduction = env.NODE_ENV?.trim().toLowerCase() === "production";
  const local =
    url.hostname === "localhost" || url.hostname === "127.0.0.1";
  const allowed =
    url.protocol === "https:" || (!isProduction && url.protocol === "http:" && local);

  if (!allowed) {
    throw new Error(
      isProduction
        ? "GITHUB_API_BASE_URL must use https:// in NODE_ENV=production."
        : "GITHUB_API_BASE_URL must use https, or http on localhost.",
    );
  }

  return url.origin;
}

function blankToUndefined(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}
