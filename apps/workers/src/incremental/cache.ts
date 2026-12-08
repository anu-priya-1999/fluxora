import { createHash } from "node:crypto";
import type { RepositoryModuleGraph } from "@fluxora/shared-types";

import { isIgnoredPath } from "../detect/detector.ts";
import { normalizePosixPath, type SnapshotFileMap } from "../modules/graph.ts";
import {
  INCREMENTAL_CACHE_SCHEMA_VERSION,
  type AnalysisCacheArtifact,
  type CachedFileAnalysisEntry,
  type FileSnapshotDiff,
} from "./types.ts";

const GLOBAL_CONFIG_PATTERNS = [
  /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/i,
  /(?:^|\/)package\.json$/i,
  /(?:^|\/)pnpm-workspace\.yaml$/i,
  /(?:^|\/)next\.config\.(?:js|mjs|cjs|ts)$/i,
];

function validateKeySegment(name: string, value: string): string {
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\")
  ) {
    throw new Error(`${name} contains an invalid cache key segment`);
  }
  return trimmed;
}

/**
 * Builds a tenant-, repository-, snapshot-, and run-scoped object storage key
 * for incremental per-file analysis cache artifacts.
 */
export function analysisCacheObjectKey(
  organizationId: string,
  repositoryId: string,
  snapshotId: string,
  analysisRunId: string,
): string {
  const org = validateKeySegment("organizationId", organizationId);
  const repo = validateKeySegment("repositoryId", repositoryId);
  const snap = validateKeySegment("snapshotId", snapshotId);
  const run = validateKeySegment("analysisRunId", analysisRunId);

  return `${org}/${repo}/${snap}/analysis-cache/${INCREMENTAL_CACHE_SCHEMA_VERSION}/${run}.json`;
}

/**
 * Normalizes snapshot keys to clean POSIX relative paths.
 */
export function normalizeSnapshotFiles(
  files: SnapshotFileMap,
): Map<string, string> {
  const normalized = new Map<string, string>();
  const entries = Array.from(files.entries()).sort(([a], [b]) =>
    normalizePosixPath(a).localeCompare(normalizePosixPath(b)),
  );
  for (const [rawPath, content] of entries) {
    normalized.set(normalizePosixPath(rawPath), content);
  }
  return normalized;
}

/**
 * Computes deterministic SHA-256 hashes of UTF-8 file contents keyed by normalized POSIX path.
 */
export function computeFileContentHashes(
  files: SnapshotFileMap,
): Record<string, string> {
  const hashes: Record<string, string> = {};
  const sortedPaths = Array.from(files.keys()).sort();
  for (const filePath of sortedPaths) {
    const content = files.get(filePath) ?? "";
    hashes[filePath] = createHash("sha256").update(content, "utf8").digest("hex");
  }
  return hashes;
}

/**
 * Determines whether a normalized relative path is a global configuration/manifest file
 * whose modification invalidates repository-wide module resolution or stack detection.
 */
export function isGlobalConfigFile(
  normalizedPath: string,
  tsconfigPath = "tsconfig.json",
): boolean {
  if (isIgnoredPath(normalizedPath)) {
    return false;
  }
  const normalizedTsconfig = normalizePosixPath(tsconfigPath);
  if (normalizedPath === normalizedTsconfig) {
    return true;
  }
  return GLOBAL_CONFIG_PATTERNS.some((pattern) => pattern.test(normalizedPath));
}

/**
 * Computes a deterministic SHA-256 hash over parser versions, rootDir/tsconfigPath,
 * and all global configuration/manifest files in the snapshot.
 */
export function computeGlobalConfigHash(input: {
  readonly files: SnapshotFileMap;
  readonly parserVersions: Readonly<Record<string, string>>;
  readonly rootDir: string;
  readonly tsconfigPath: string;
}): string {
  const hash = createHash("sha256");
  hash.update(INCREMENTAL_CACHE_SCHEMA_VERSION);
  hash.update("\0");
  hash.update(normalizePosixPath(input.rootDir));
  hash.update("\0");
  hash.update(normalizePosixPath(input.tsconfigPath));

  const versionKeys = Object.keys(input.parserVersions).sort();
  for (const key of versionKeys) {
    hash.update("\0v:");
    hash.update(key);
    hash.update("=");
    hash.update(input.parserVersions[key] ?? "");
  }

  const configPaths = Array.from(input.files.keys())
    .filter((p) => isGlobalConfigFile(p, input.tsconfigPath))
    .sort();

  for (const configPath of configPaths) {
    hash.update("\0cfg:");
    hash.update(configPath);
    hash.update("\0");
    hash.update(input.files.get(configPath) ?? "");
  }

  return hash.digest("hex");
}

/**
 * Computes deterministic added, modified, deleted, and unchanged file lists
 * using normalized relative paths and SHA-256 content hashes.
 * Renames appear as a deletion of the old path plus an addition of the new path.
 */
export function computeSnapshotDiff(
  previousFileHashes: Readonly<Record<string, string>>,
  currentFileHashes: Readonly<Record<string, string>>,
): FileSnapshotDiff {
  const addedFiles: string[] = [];
  const modifiedFiles: string[] = [];
  const deletedFiles: string[] = [];
  const unchangedFiles: string[] = [];

  const currentPaths = Object.keys(currentFileHashes).sort();
  const prevPaths = Object.keys(previousFileHashes).sort();

  for (const filePath of currentPaths) {
    const prevHash = previousFileHashes[filePath];
    if (prevHash === undefined) {
      addedFiles.push(filePath);
    } else if (prevHash !== currentFileHashes[filePath]) {
      modifiedFiles.push(filePath);
    } else {
      unchangedFiles.push(filePath);
    }
  }

  for (const filePath of prevPaths) {
    if (currentFileHashes[filePath] === undefined) {
      deletedFiles.push(filePath);
    }
  }

  return {
    addedFiles,
    modifiedFiles,
    deletedFiles,
    unchangedFiles,
  };
}

/**
 * Builds a deterministic reverse dependency index: targetFile -> sorted unique sourceFile[].
 */
export function buildReverseDependencyMap(
  moduleGraph: RepositoryModuleGraph,
): Record<string, string[]> {
  const reverseSets = new Map<string, Set<string>>();

  for (const edge of moduleGraph.internalEdges) {
    if (!edge.targetFile || edge.sourceFile === edge.targetFile) {
      continue;
    }
    let dependents = reverseSets.get(edge.targetFile);
    if (!dependents) {
      dependents = new Set<string>();
      reverseSets.set(edge.targetFile, dependents);
    }
    dependents.add(edge.sourceFile);
  }

  const result: Record<string, string[]> = {};
  for (const target of Array.from(reverseSets.keys()).sort()) {
    result[target] = Array.from(reverseSets.get(target)!).sort();
  }
  return result;
}

/**
 * Collects sorted unique direct dependents of any changed, added, or deleted files
 * that still exist in the current snapshot.
 */
export function collectDirectDependents(
  changedOrDeletedFiles: readonly string[],
  reverseDependencies: Readonly<Record<string, readonly string[]>>,
  currentFiles: ReadonlySet<string>,
): string[] {
  const dependents = new Set<string>();

  for (const changedPath of changedOrDeletedFiles) {
    const directDeps = reverseDependencies[changedPath];
    if (!directDeps) {
      continue;
    }
    for (const depPath of directDeps) {
      if (currentFiles.has(depPath)) {
        dependents.add(depPath);
      }
    }
  }

  return Array.from(dependents).sort();
}

export function parserVersionsMatch(
  expected: Readonly<Record<string, string>>,
  actual: Readonly<Record<string, string>>,
): boolean {
  const expectedKeys = Object.keys(expected).sort();
  const actualKeys = Object.keys(actual).sort();
  if (expectedKeys.length !== actualKeys.length) {
    return false;
  }
  for (let i = 0; i < expectedKeys.length; i++) {
    const key = expectedKeys[i]!;
    if (key !== actualKeys[i] || expected[key] !== actual[key]) {
      return false;
    }
  }
  return true;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidCachedFileEntry(
  value: unknown,
): value is CachedFileAnalysisEntry {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.sha256 === "string" &&
    Array.isArray(value.rawModuleReferences) &&
    Array.isArray(value.moduleParseDiagnostics) &&
    isPlainObject(value.routeDetection) &&
    Array.isArray(value.routeDetection.routes) &&
    Array.isArray(value.routeDetection.routers) &&
    Array.isArray(value.routeDetection.diagnostics) &&
    isPlainObject(value.eventDetection) &&
    Array.isArray(value.eventDetection.producers) &&
    Array.isArray(value.eventDetection.consumers) &&
    Array.isArray(value.eventDetection.diagnostics) &&
    isPlainObject(value.databaseDetection) &&
    Array.isArray(value.databaseDetection.references) &&
    Array.isArray(value.databaseDetection.diagnostics)
  );
}

export function serializeAnalysisCacheArtifact(
  artifact: AnalysisCacheArtifact,
): Uint8Array {
  return Buffer.from(JSON.stringify(artifact), "utf8");
}

export type CacheParseResult =
  | { readonly ok: true; readonly artifact: AnalysisCacheArtifact }
  | {
      readonly ok: false;
      readonly reason: "cache_corrupt" | "cache_incompatible";
    };

/**
 * Parses and strictly validates a cached analysis artifact against the expected
 * tenant, repository, snapshot, run, and schema version.
 */
export function parseAndValidateAnalysisCacheArtifact(
  rawBytes: Uint8Array,
  expected: {
    readonly organizationId: string;
    readonly repositoryId: string;
    readonly snapshotId: string;
    readonly analysisRunId: string;
    readonly parserVersions: Readonly<Record<string, string>>;
  },
): CacheParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(rawBytes).toString("utf8"));
  } catch {
    return { ok: false, reason: "cache_corrupt" };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, reason: "cache_corrupt" };
  }

  if (parsed.schemaVersion !== INCREMENTAL_CACHE_SCHEMA_VERSION) {
    return { ok: false, reason: "cache_incompatible" };
  }

  if (
    parsed.organizationId !== expected.organizationId ||
    parsed.repositoryId !== expected.repositoryId ||
    parsed.snapshotId !== expected.snapshotId ||
    parsed.analysisRunId !== expected.analysisRunId
  ) {
    return { ok: false, reason: "cache_incompatible" };
  }

  if (
    typeof parsed.globalConfigHash !== "string" ||
    !isPlainObject(parsed.parserVersions) ||
    !isPlainObject(parsed.fileHashes) ||
    !isPlainObject(parsed.reverseDependencies) ||
    !isPlainObject(parsed.files)
  ) {
    return { ok: false, reason: "cache_corrupt" };
  }

  const parsedVersions: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed.parserVersions)) {
    if (typeof v !== "string") {
      return { ok: false, reason: "cache_corrupt" };
    }
    parsedVersions[k] = v;
  }

  if (!parserVersionsMatch(expected.parserVersions, parsedVersions)) {
    return { ok: false, reason: "cache_incompatible" };
  }

  for (const v of Object.values(parsed.fileHashes)) {
    if (typeof v !== "string") {
      return { ok: false, reason: "cache_corrupt" };
    }
  }

  for (const v of Object.values(parsed.reverseDependencies)) {
    if (!Array.isArray(v) || v.some((item) => typeof item !== "string")) {
      return { ok: false, reason: "cache_corrupt" };
    }
  }

  for (const v of Object.values(parsed.files)) {
    if (!isValidCachedFileEntry(v)) {
      return { ok: false, reason: "cache_corrupt" };
    }
  }

  return {
    ok: true,
    artifact: parsed as unknown as AnalysisCacheArtifact,
  };
}
