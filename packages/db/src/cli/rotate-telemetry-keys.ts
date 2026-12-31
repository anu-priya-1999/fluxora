import {
  LocalTestKeyProvider,
  createRotationCliKeyIdentity,
  type KeyProvider,
} from "@fluxora/infrastructure";
import type pg from "pg";

import { closePool, configurePool, getPool } from "../pool.ts";
import { rotateTelemetrySourceKeysForTenant, type TelemetrySourceRotationSummary } from "../repositories/telemetry.ts";
import { loadRootEnvFile } from "../cli/env.ts";

export interface RotateTelemetryKeysCliOptions {
  readonly organizationId: string;
  readonly dryRun: boolean;
  readonly correlationId?: string | undefined;
}

export function parseRotateTelemetryKeysArgs(
  argv: readonly string[],
): RotateTelemetryKeysCliOptions {
  let organizationId = "";
  let dryRun = false;
  let correlationId: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--organization-id" || arg === "--org") {
      organizationId = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--organization-id=")) {
      organizationId = arg.slice("--organization-id=".length);
    } else if (arg === "--correlation-id") {
      correlationId = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--correlation-id=")) {
      correlationId = arg.slice("--correlation-id=".length);
    }
  }

  if (!organizationId.trim()) {
    throw new Error(
      "Missing required --organization-id <uuid>. Rotation must be explicitly tenant-scoped to preserve RLS.",
    );
  }

  return {
    organizationId: organizationId.trim(),
    dryRun,
    ...(correlationId ? { correlationId: correlationId.trim() } : {}),
  };
}

export async function runRotateTelemetryKeysCli(
  pool: pg.Pool,
  keyProvider: KeyProvider,
  options: RotateTelemetryKeysCliOptions,
): Promise<TelemetrySourceRotationSummary> {
  const callerIdentity = createRotationCliKeyIdentity({
    organizationId: options.organizationId,
  });

  return rotateTelemetrySourceKeysForTenant(
    pool,
    {
      organizationId: options.organizationId,
      dryRun: options.dryRun,
      ...(options.correlationId !== undefined
        ? { correlationId: options.correlationId }
        : {}),
    },
    {
      keyProvider,
      callerIdentity,
      correlationId: options.correlationId,
    },
  );
}

function buildCliKeyProviderFromEnv(env: NodeJS.ProcessEnv): KeyProvider {
  if (env.NODE_ENV === "production") {
    throw new Error(
      "LocalTestKeyProvider CLI key loading is prohibited in NODE_ENV=production; wire AWS KMS KeyProvider in Post-Step-96.",
    );
  }

  const keyId = env.FLUXORA_LOCAL_KMS_KEY_ID?.trim() || "local-telemetry-key";
  const rawKeys = env.FLUXORA_LOCAL_KMS_KEYS_JSON?.trim();
  if (!rawKeys) {
    throw new Error(
      "FLUXORA_LOCAL_KMS_KEYS_JSON must be set to rotate telemetry keys locally.",
    );
  }

  const parsed = JSON.parse(rawKeys) as Array<{
    keyId?: string;
    keyVersion: number;
    keyMaterial: string;
  }>;

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("FLUXORA_LOCAL_KMS_KEYS_JSON must be a non-empty JSON array.");
  }

  return new LocalTestKeyProvider({
    keys: parsed.map((k) => ({
      keyId: k.keyId ?? keyId,
      keyVersion: k.keyVersion,
      keyMaterial: k.keyMaterial,
    })),
  });
}

function establishRotationCliServiceIdentity(
  env: NodeJS.ProcessEnv = process.env,
): void {
  const workerPool = env.FLUXORA_WORKER_POOL?.trim();
  if (workerPool) {
    throw new Error(
      `Security violation: rotation CLI cannot run with FLUXORA_WORKER_POOL="${workerPool}".`,
    );
  }

  const existingRole = env.FLUXORA_SERVICE_ROLE?.trim().toLowerCase();
  if (existingRole && existingRole !== "rotation-cli") {
    throw new Error(
      `Security violation: rotation CLI cannot run with FLUXORA_SERVICE_ROLE="${existingRole}".`,
    );
  }

  env.FLUXORA_SERVICE_ROLE = "rotation-cli";
}

async function main(): Promise<void> {
  loadRootEnvFile();
  establishRotationCliServiceIdentity();
  const options = parseRotateTelemetryKeysArgs(process.argv.slice(2));
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required.");
  }

  configurePool(databaseUrl);
  const keyProvider = buildCliKeyProviderFromEnv(process.env);
  try {
    const summary = await runRotateTelemetryKeysCli(
      getPool(),
      keyProvider,
      options,
    );
    console.info(
      JSON.stringify({
        organizationId: summary.organizationId,
        dryRun: summary.dryRun,
        totalScanned: summary.totalScanned,
        rotatedCount: summary.rotatedCount,
        wouldRotateCount: summary.wouldRotateCount,
        skippedCount: summary.skippedCount,
        failedCount: summary.failedCount,
      }),
    );
    if (summary.failedCount > 0) {
      process.exitCode = 1;
    }
  } finally {
    await keyProvider.close?.();
    await closePool();
  }
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  process.argv[1].endsWith("rotate-telemetry-keys.ts");

if (isEntrypoint) {
  void main().catch((error: unknown) => {
    console.error(
      "[rotate-telemetry-keys] failed:",
      error instanceof Error ? error.message : String(error),
    );
    process.exitCode = 1;
  });
}
