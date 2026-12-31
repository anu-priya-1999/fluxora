import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface LoadRootEnvOptions {
  readonly nodeEnv?: string | undefined;
  readonly envPath?: string | undefined;
  readonly targetEnv?: NodeJS.ProcessEnv | undefined;
}

export function shouldLoadRootEnv(
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  return nodeEnv !== "production";
}

/**
 * Loads repo-root `.env` when a variable is not already set.
 * Does not override the process environment.
 * Skips `.env` loading completely when `NODE_ENV === "production"`.
 */
export function loadRootEnv(options: LoadRootEnvOptions = {}): boolean {
  const targetEnv = options.targetEnv ?? process.env;
  const nodeEnv = options.nodeEnv ?? targetEnv.NODE_ENV;
  if (!shouldLoadRootEnv(nodeEnv)) {
    return false;
  }

  const envPath =
    options.envPath ??
    path.resolve(fileURLToPath(new URL("../../../.env", import.meta.url)));
  if (!existsSync(envPath)) {
    return false;
  }

  const content = readFileSync(envPath, "utf8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    const separatorIndex = trimmed.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }
    const key = trimmed.slice(0, separatorIndex).trim();
    let value = trimmed.slice(separatorIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key.length > 0 && targetEnv[key] === undefined) {
      targetEnv[key] = value;
    }
  }

  return true;
}
