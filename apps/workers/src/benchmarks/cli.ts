import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { GOLDEN_FIXTURE_PINNED_SHA } from "../fixtures/golden.ts";
import { runAnalysisBenchmark, type RunAnalysisBenchmarkInput } from "./runner.ts";
import {
  DEFAULT_BENCHMARK_BUDGETS,
  type BenchmarkCliOutput,
  type BenchmarkCliRunRecord,
  type BenchmarkExecutionMethodology,
  type BenchmarkRunLabel,
  type BenchmarkSummary,
  type RepositoryProvenance,
} from "./types.ts";

export const MAX_BENCHMARK_RUNS = 20;

export const SEQUENTIAL_IN_PROCESS_METHODOLOGY: BenchmarkExecutionMethodology = {
  mode: "sequential_in_process",
  isolatedProcesses: false,
  note: "All runs execute sequentially within a single Node.js process. Later runs may reflect OS filesystem caching, V8 JIT warm-up, and retained heap/GC state from earlier runs. Sampled RSS and heap metrics are checkpoint observations, not isolated per-run process peaks.",
};

export interface CliArgs {
  repoPath?: string;
  golden: boolean;
  name?: string;
  maxFiles: number;
  maxBytes: number;
  maxFileBytes: number;
  timeoutMs: number;
  maxRssBytes: number;
  runs: number;
  outPath?: string;
}

function parsePositiveSafeInt(flag: string, raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${flag} must be a positive safe integer, received: ${raw}`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`${flag} must be a positive safe integer, received: ${raw}`);
  }
  return n;
}

function requireNonEmptyValue(flag: string, raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error(`${flag} must not be empty`);
  }
  return raw;
}

export function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    golden: false,
    maxFiles: DEFAULT_BENCHMARK_BUDGETS.maxFileCount,
    maxBytes: DEFAULT_BENCHMARK_BUDGETS.maxTotalBytes,
    maxFileBytes: DEFAULT_BENCHMARK_BUDGETS.maxFileBytes,
    timeoutMs: DEFAULT_BENCHMARK_BUDGETS.timeoutMs,
    maxRssBytes: DEFAULT_BENCHMARK_BUDGETS.maxRssBytes,
    runs: 1,
  };

  for (const arg of argv) {
    if (arg === "--golden") {
      args.golden = true;
    } else if (arg.startsWith("--repo=")) {
      args.repoPath = requireNonEmptyValue("--repo", arg.slice("--repo=".length));
    } else if (arg.startsWith("--name=")) {
      args.name = requireNonEmptyValue("--name", arg.slice("--name=".length));
    } else if (arg.startsWith("--max-files=")) {
      args.maxFiles = parsePositiveSafeInt("--max-files", arg.slice("--max-files=".length));
    } else if (arg.startsWith("--max-bytes=")) {
      args.maxBytes = parsePositiveSafeInt("--max-bytes", arg.slice("--max-bytes=".length));
    } else if (arg.startsWith("--max-file-bytes=")) {
      args.maxFileBytes = parsePositiveSafeInt("--max-file-bytes", arg.slice("--max-file-bytes=".length));
    } else if (arg.startsWith("--timeout-ms=")) {
      args.timeoutMs = parsePositiveSafeInt("--timeout-ms", arg.slice("--timeout-ms=".length));
    } else if (arg.startsWith("--max-rss-mb=")) {
      args.maxRssBytes =
        parsePositiveSafeInt("--max-rss-mb", arg.slice("--max-rss-mb=".length)) *
        1024 *
        1024;
    } else if (arg.startsWith("--runs=")) {
      const runs = parsePositiveSafeInt("--runs", arg.slice("--runs=".length));
      if (runs > MAX_BENCHMARK_RUNS) {
        throw new Error(
          `--runs must be <= ${MAX_BENCHMARK_RUNS} to prevent unbounded execution, received: ${runs}`,
        );
      }
      args.runs = runs;
    } else if (arg.startsWith("--out=")) {
      args.outPath = requireNonEmptyValue("--out", arg.slice("--out=".length));
    } else {
      throw new Error(`Unknown or malformed argument: ${arg}`);
    }
  }

  if (args.golden && args.repoPath !== undefined) {
    throw new Error("--golden and --repo are mutually exclusive; specify exactly one");
  }
  if (!args.golden && args.repoPath === undefined) {
    throw new Error("Specify either --golden or --repo=<path-to-local-checkout>");
  }

  return args;
}

export function resolveGitProvenance(repoPath: string): RepositoryProvenance {
  let commitSha: string | null = null;
  try {
    const out = execFileSync("git", ["-C", repoPath, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    commitSha = out.trim() || null;
  } catch {
    return {
      commitSha: null,
      workingTreeState: "not_git_or_unknown",
      hasUncommittedChanges: null,
    };
  }

  try {
    const statusOut = execFileSync("git", ["-C", repoPath, "status", "--porcelain"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const isDirty = statusOut.trim().length > 0;
    return {
      commitSha,
      workingTreeState: isDirty ? "dirty" : "clean",
      hasUncommittedChanges: isDirty,
    };
  } catch {
    return {
      commitSha,
      workingTreeState: "not_git_or_unknown",
      hasUncommittedChanges: null,
    };
  }
}

function getRunLabel(index: number): BenchmarkRunLabel {
  return index === 0 ? "first_in_process_run" : "subsequent_in_process_run";
}

export interface BenchmarkCliDeps {
  readonly runBenchmark?: (input: RunAnalysisBenchmarkInput) => Promise<BenchmarkSummary>;
  readonly writeOutputFile?: (outPath: string, content: string) => void;
  readonly log?: (line: string) => void;
}

export async function executeBenchmarkCli(
  argv: readonly string[],
  deps?: BenchmarkCliDeps,
): Promise<{ output: BenchmarkCliOutput; exitCode: number }> {
  const args = parseArgs(argv);
  const runBenchmark = deps?.runBenchmark ?? runAnalysisBenchmark;
  const writeOutputFile =
    deps?.writeOutputFile ??
    ((outPath: string, content: string) => writeFileSync(outPath, content, "utf8"));
  const log = deps?.log ?? ((line: string) => console.log(line));

  const repoName =
    args.name ??
    (args.golden
      ? "shadcn-ui/taxonomy"
      : path.basename(path.resolve(args.repoPath!)));

  const provenance: RepositoryProvenance = args.repoPath
    ? resolveGitProvenance(args.repoPath)
    : {
        commitSha: GOLDEN_FIXTURE_PINNED_SHA,
        workingTreeState: "golden_fixture",
        hasUncommittedChanges: false,
      };

  const runs: BenchmarkCliRunRecord[] = [];
  let failedRun: BenchmarkCliOutput["failedRun"] = null;

  for (let i = 0; i < args.runs; i++) {
    const runIndex = i + 1;
    const runLabel = getRunLabel(i);
    try {
      const summary = await runBenchmark({
        repoName,
        repoPath: args.repoPath,
        golden: args.golden,
        commitSha: provenance.commitSha,
        provenance,
        budgets: {
          maxFileCount: args.maxFiles,
          maxTotalBytes: args.maxBytes,
          maxFileBytes: args.maxFileBytes,
          timeoutMs: args.timeoutMs,
          maxRssBytes: args.maxRssBytes,
        },
      });
      runs.push({ runIndex, runLabel, summary });
    } catch (err: unknown) {
      failedRun = {
        runIndex,
        runLabel,
        error: err instanceof Error ? err.message : String(err),
      };
      break;
    }
  }

  const output: BenchmarkCliOutput = {
    benchmarkVersion: "1.1.0",
    repoName,
    provenance,
    executionMethodology: SEQUENTIAL_IN_PROCESS_METHODOLOGY,
    runCount: runs.length,
    runs,
    failedRun,
  };

  if (args.outPath) {
    writeOutputFile(args.outPath, `${JSON.stringify(output, null, 2)}\n`);
  }

  log(JSON.stringify(output, null, 2));

  const hasAborted = runs.some((r) => r.summary.status === "aborted");
  const exitCode = failedRun !== null || hasAborted ? 1 : 0;
  return { output, exitCode };
}

async function main(): Promise<void> {
  const { exitCode } = await executeBenchmarkCli(process.argv.slice(2));
  if (exitCode !== 0) {
    process.exitCode = exitCode;
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[bench:analysis] Failed: ${msg}`);
    process.exitCode = 1;
  });
}
