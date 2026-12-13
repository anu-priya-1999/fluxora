import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

import type { ObjectStorageClient } from "../../packages/infrastructure/src/object-storage/client.ts";

export interface SnapshotObjectBackupEntry {
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly snapshotId: string;
  readonly storageKey: string;
  readonly storageUri: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

export interface SnapshotObjectBackupManifest {
  readonly version: 1;
  readonly backedUpAt: string;
  readonly entries: readonly SnapshotObjectBackupEntry[];
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function backupBlobPath(backupRootDir: string, storageKey: string): string {
  const normalized = storageKey.replace(/\\/g, "/").trim();
  if (
    normalized.length === 0 ||
    normalized.startsWith("/") ||
    normalized.split("/").some((seg) => !seg || seg === "." || seg === "..")
  ) {
    throw new Error(`Invalid object storage key for backup: "${storageKey}"`);
  }
  return path.join(backupRootDir, "objects", ...normalized.split("/"));
}

/**
 * Backs up a known list of snapshot objects using `ObjectStorageClient.get`
 * (without assuming `ObjectStorageClient` supports object enumeration) and
 * verifies each object's SHA-256 against the expected database checksum.
 */
export async function backupSnapshotObjects(
  sourceStorage: ObjectStorageClient,
  backupRootDir: string,
  entries: readonly SnapshotObjectBackupEntry[],
): Promise<SnapshotObjectBackupManifest> {
  const verifiedEntries: SnapshotObjectBackupEntry[] = [];

  for (const entry of entries) {
    const exists = await sourceStorage.exists(entry.storageKey);
    if (!exists) {
      throw new Error(
        `Source snapshot object missing before backup: ${entry.storageKey}`,
      );
    }

    const bytes = await sourceStorage.get(entry.storageKey);
    const actualSha256 = sha256Hex(bytes);
    if (actualSha256 !== entry.sha256) {
      throw new Error(
        `Source snapshot SHA-256 mismatch for ${entry.storageKey}: expected ${entry.sha256}, got ${actualSha256}`,
      );
    }

    const destination = backupBlobPath(backupRootDir, entry.storageKey);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, bytes);

    verifiedEntries.push({
      ...entry,
      sizeBytes: bytes.byteLength,
    });
  }

  const manifest: SnapshotObjectBackupManifest = {
    version: 1,
    backedUpAt: new Date().toISOString(),
    entries: verifiedEntries,
  };

  await fs.mkdir(backupRootDir, { recursive: true });
  await fs.writeFile(
    path.join(backupRootDir, "snapshot-objects-manifest.json"),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );

  return manifest;
}

export async function restoreSnapshotObjects(
  backupRootDir: string,
  targetStorage: ObjectStorageClient,
  manifest: SnapshotObjectBackupManifest,
): Promise<number> {
  let restoredCount = 0;

  for (const entry of manifest.entries) {
    const sourcePath = backupBlobPath(backupRootDir, entry.storageKey);
    const bytes = await fs.readFile(sourcePath);
    const actualSha256 = sha256Hex(bytes);

    if (actualSha256 !== entry.sha256) {
      throw new Error(
        `Backup artifact SHA-256 mismatch for ${entry.storageKey}: expected ${entry.sha256}, got ${actualSha256}`,
      );
    }

    await targetStorage.put(entry.storageKey, bytes, {
      contentType: "application/gzip",
    });
    restoredCount += 1;
  }

  return restoredCount;
}

export async function verifyRestoredSnapshotObjects(
  targetStorage: ObjectStorageClient,
  expectedEntries: readonly {
    readonly snapshotId: string;
    readonly storageKey: string;
    readonly storageUri: string;
    readonly sha256: string;
  }[],
): Promise<void> {
  for (const entry of expectedEntries) {
    const exists = await targetStorage.exists(entry.storageKey);
    if (!exists) {
      throw new Error(
        `Restored snapshot object missing for snapshot ${entry.snapshotId} (${entry.storageUri})`,
      );
    }

    const bytes = await targetStorage.get(entry.storageKey);
    const actualSha256 = sha256Hex(bytes);
    if (actualSha256 !== entry.sha256) {
      throw new Error(
        `Restored snapshot SHA-256 mismatch for snapshot ${entry.snapshotId}: expected ${entry.sha256}, got ${actualSha256}`,
      );
    }
  }
}
