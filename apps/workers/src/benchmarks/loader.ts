import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { isIgnoredPath } from "../detect/detector.ts";
import { loadGoldenFixtureFileMap } from "../fixtures/golden.ts";
import type {
  BenchmarkAbortReason,
  BenchmarkBudgets,
  DatasetStats,
  FileSizeDistribution,
} from "./types.ts";

const BINARY_EXTENSIONS = new Set<string>([
  ".png",
  ".jpg",
  ".jpeg",
  ".ico",
  ".ttf",
  ".woff",
  ".woff2",
  ".gif",
  ".svg",
  ".eot",
  ".otf",
  ".webp",
  ".pdf",
  ".zip",
  ".gz",
  ".tar",
  ".tgz",
  ".wasm",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".db",
  ".sqlite",
  ".mp3",
  ".mp4",
  ".mov",
  ".avi",
]);

function getExtension(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const basename = normalized.split("/").pop() ?? "";
  const lastDot = basename.lastIndexOf(".");
  if (lastDot <= 0) {
    return "";
  }
  return basename.slice(lastDot).toLowerCase();
}

function classifyExtensionLanguage(ext: string): string {
  switch (ext) {
    case ".ts":
    case ".mts":
    case ".cts":
    case ".tsx":
      return "TypeScript";
    case ".js":
    case ".mjs":
    case ".cjs":
    case ".jsx":
      return "JavaScript";
    case ".json":
      return "JSON";
    case ".css":
    case ".scss":
      return "CSS";
    case ".html":
    case ".htm":
      return "HTML";
    case ".md":
    case ".markdown":
    case ".mdx":
      return "Markdown";
    default:
      return "Other";
  }
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

export function computeFileSizeDistribution(
  sizes: readonly number[],
): FileSizeDistribution {
  if (sizes.length === 0) {
    return {
      count: 0,
      totalBytes: 0,
      minBytes: null,
      maxBytes: null,
      meanBytes: null,
      p50Bytes: null,
      p95Bytes: null,
      p99Bytes: null,
    };
  }

  const sorted = [...sizes].sort((a, b) => a - b);
  const totalBytes = sorted.reduce((acc, v) => acc + v, 0);
  const percentile = (p: number): number => {
    const idx = Math.min(
      sorted.length - 1,
      Math.max(0, Math.ceil(p * sorted.length) - 1),
    );
    return sorted[idx] ?? 0;
  };

  return {
    count: sorted.length,
    totalBytes,
    minBytes: sorted[0] ?? 0,
    maxBytes: sorted[sorted.length - 1] ?? 0,
    meanBytes: Math.round(totalBytes / sorted.length),
    p50Bytes: percentile(0.5),
    p95Bytes: percentile(0.95),
    p99Bytes: percentile(0.99),
  };
}

export interface LoadedRepositoryResult {
  readonly status: "completed" | "aborted";
  readonly abortReason: BenchmarkAbortReason | null;
  readonly files: ReadonlyMap<string, string>;
  readonly dataset: DatasetStats;
  readonly fileSizeDistribution: FileSizeDistribution;
}

function buildLanguageCounts(files: ReadonlyMap<string, string>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const filePath of files.keys()) {
    const lang = classifyExtensionLanguage(getExtension(filePath));
    counts[lang] = (counts[lang] ?? 0) + 1;
  }
  return counts;
}

export function loadGoldenBenchmarkSnapshot(
  budgets: BenchmarkBudgets,
): LoadedRepositoryResult {
  const goldenFiles = loadGoldenFixtureFileMap();
  const files = new Map<string, string>();
  const sizes: number[] = [];
  let totalBytes = 0;
  let ignoredFiles = 0;

  const sortedPaths = Array.from(goldenFiles.keys()).sort();
  for (const relPath of sortedPaths) {
    if (isIgnoredPath(relPath)) {
      ignoredFiles++;
      continue;
    }

    const content = goldenFiles.get(relPath) ?? "";
    const byteLen = Buffer.byteLength(content, "utf8");
    sizes.push(byteLen);
    totalBytes += byteLen;

    if (byteLen > budgets.maxFileBytes) {
      return {
        status: "aborted",
        abortReason: {
          code: "max_file_bytes",
          stage: "snapshot_preparation",
          message: `File "${relPath}" (${byteLen} bytes) exceeded maxFileBytes (${budgets.maxFileBytes})`,
        },
        files,
        dataset: {
          totalWalkedFiles: sortedPaths.length,
          totalWalkedBytes: totalBytes,
          ignoredFiles,
          binaryOrUnreadableFiles: 0,
          loadedFiles: files.size,
          loadedBytes: totalBytes - byteLen,
          languageCounts: buildLanguageCounts(files),
        },
        fileSizeDistribution: computeFileSizeDistribution(sizes),
      };
    }

    if (files.size + 1 > budgets.maxFileCount) {
      return {
        status: "aborted",
        abortReason: {
          code: "max_file_count",
          stage: "snapshot_preparation",
          message: `Loaded file count exceeded maxFileCount (${budgets.maxFileCount})`,
        },
        files,
        dataset: {
          totalWalkedFiles: sortedPaths.length,
          totalWalkedBytes: totalBytes,
          ignoredFiles,
          binaryOrUnreadableFiles: 0,
          loadedFiles: files.size,
          loadedBytes: totalBytes - byteLen,
          languageCounts: buildLanguageCounts(files),
        },
        fileSizeDistribution: computeFileSizeDistribution(sizes),
      };
    }

    if (totalBytes > budgets.maxTotalBytes) {
      return {
        status: "aborted",
        abortReason: {
          code: "max_total_bytes",
          stage: "snapshot_preparation",
          message: `Total loaded bytes (${totalBytes}) exceeded maxTotalBytes (${budgets.maxTotalBytes})`,
        },
        files,
        dataset: {
          totalWalkedFiles: sortedPaths.length,
          totalWalkedBytes: totalBytes,
          ignoredFiles,
          binaryOrUnreadableFiles: 0,
          loadedFiles: files.size,
          loadedBytes: totalBytes - byteLen,
          languageCounts: buildLanguageCounts(files),
        },
        fileSizeDistribution: computeFileSizeDistribution(sizes),
      };
    }

    files.set(relPath, content);
  }

  return {
    status: "completed",
    abortReason: null,
    files,
    dataset: {
      totalWalkedFiles: sortedPaths.length,
      totalWalkedBytes: totalBytes,
      ignoredFiles,
      binaryOrUnreadableFiles: 0,
      loadedFiles: files.size,
      loadedBytes: totalBytes,
      languageCounts: buildLanguageCounts(files),
    },
    fileSizeDistribution: computeFileSizeDistribution(sizes),
  };
}

export function loadLocalRepositorySnapshot(
  repoRoot: string,
  budgets: BenchmarkBudgets,
  startedAtMs: number,
): LoadedRepositoryResult {
  const resolvedRoot = path.resolve(repoRoot);
  const files = new Map<string, string>();
  const sizes: number[] = [];

  let totalWalkedFiles = 0;
  let totalWalkedBytes = 0;
  let ignoredFiles = 0;
  let binaryOrUnreadableFiles = 0;
  let loadedBytes = 0;

  const makeAborted = (
    code: BenchmarkAbortReason["code"],
    message: string,
  ): LoadedRepositoryResult => ({
    status: "aborted",
    abortReason: {
      code,
      stage: "snapshot_preparation",
      message,
    },
    files,
    dataset: {
      totalWalkedFiles,
      totalWalkedBytes,
      ignoredFiles,
      binaryOrUnreadableFiles,
      loadedFiles: files.size,
      loadedBytes,
      languageCounts: buildLanguageCounts(files),
    },
    fileSizeDistribution: computeFileSizeDistribution(sizes),
  });

  const walk = (dirPath: string): LoadedRepositoryResult | null => {
    const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );

    for (const entry of entries) {
      if (performance.now() - startedAtMs > budgets.timeoutMs) {
        return makeAborted(
          "timeout",
          `Snapshot loading exceeded timeoutMs (${budgets.timeoutMs} ms)`,
        );
      }
      const rss = process.memoryUsage().rss;
      if (rss > budgets.maxRssBytes) {
        return makeAborted(
          "max_rss_bytes",
          `Process RSS (${rss} bytes) exceeded maxRssBytes (${budgets.maxRssBytes})`,
        );
      }

      const fullPath = path.join(dirPath, entry.name);
      const relPosix = path.relative(resolvedRoot, fullPath).replace(/\\/g, "/");

      if (entry.isSymbolicLink()) {
        ignoredFiles++;
        continue;
      }

      if (entry.isDirectory()) {
        if (isIgnoredPath(`${relPosix}/__placeholder__`)) {
          ignoredFiles++;
          continue;
        }
        const subResult = walk(fullPath);
        if (subResult !== null) {
          return subResult;
        }
        continue;
      }

      if (!entry.isFile()) {
        continue;
      }

      totalWalkedFiles++;

      if (isIgnoredPath(relPosix)) {
        ignoredFiles++;
        continue;
      }

      let statSize = 0;
      try {
        statSize = lstatSync(fullPath).size;
      } catch {
        binaryOrUnreadableFiles++;
        continue;
      }
      totalWalkedBytes += statSize;

      const ext = getExtension(relPosix);
      if (BINARY_EXTENSIONS.has(ext)) {
        binaryOrUnreadableFiles++;
        continue;
      }

      if (statSize > budgets.maxFileBytes) {
        return makeAborted(
          "max_file_bytes",
          `File "${relPosix}" (${statSize} bytes) exceeded maxFileBytes (${budgets.maxFileBytes})`,
        );
      }

      if (files.size + 1 > budgets.maxFileCount) {
        return makeAborted(
          "max_file_count",
          `Loaded file count exceeded maxFileCount (${budgets.maxFileCount})`,
        );
      }

      if (loadedBytes + statSize > budgets.maxTotalBytes) {
        return makeAborted(
          "max_total_bytes",
          `Total loaded bytes (${loadedBytes + statSize}) exceeded maxTotalBytes (${budgets.maxTotalBytes})`,
        );
      }

      let raw: Buffer;
      try {
        raw = readFileSync(fullPath);
      } catch {
        binaryOrUnreadableFiles++;
        continue;
      }

      if (isBinaryBuffer(raw)) {
        binaryOrUnreadableFiles++;
        continue;
      }

      const text = raw.toString("utf8");
      files.set(relPosix, text);
      sizes.push(raw.byteLength);
      loadedBytes += raw.byteLength;
    }

    return null;
  };

  const aborted = walk(resolvedRoot);
  if (aborted !== null) {
    return aborted;
  }

  return {
    status: "completed",
    abortReason: null,
    files,
    dataset: {
      totalWalkedFiles,
      totalWalkedBytes,
      ignoredFiles,
      binaryOrUnreadableFiles,
      loadedFiles: files.size,
      loadedBytes,
      languageCounts: buildLanguageCounts(files),
    },
    fileSizeDistribution: computeFileSizeDistribution(sizes),
  };
}
