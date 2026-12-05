import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it, vi } from "vitest";

import { buildGraphProjection } from "../builder/graph-builder.ts";
import { runPhase3Pipeline } from "../pipeline/phase3.ts";
import {
  executeBenchmarkCli,
  MAX_BENCHMARK_RUNS,
  parseArgs,
  resolveGitProvenance,
} from "./cli.ts";
import { runAnalysisBenchmark } from "./runner.ts";

const tempDirs: string[] = [];

function createTempRepoDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Step 72: Analysis Benchmark Harness", () => {
  it("runs deterministically and matches runPhase3Pipeline + buildGraphProjection semantics", async () => {
    const files = new Map<string, string>([
      [
        "package.json",
        JSON.stringify({ name: "synthetic-app", dependencies: { express: "^4.18.0" } }),
      ],
      [
        "tsconfig.json",
        JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext" } }),
      ],
      [
        "src/math.ts",
        "export function add(a: number, b: number): number { return a + b; }\n",
      ],
      [
        "src/index.ts",
        'import { add } from "./math";\nexport function compute(): number { return add(1, 2); }\n',
      ],
    ]);

    const orgId = "00000000-0000-4000-8000-000000000010";
    const runId = "00000000-0000-4000-8000-000000000020";

    const bench = await runAnalysisBenchmark({
      repoName: "synthetic-app",
      files,
      organizationId: orgId,
      analysisRunId: runId,
    });

    const directPhase3 = await runPhase3Pipeline({ files });
    const directProjection = buildGraphProjection({
      organizationId: orgId,
      analysisRunId: runId,
      normalizedResult: directPhase3.normalized,
    });

    assert.equal(bench.status, "completed");
    assert.equal(bench.abortReason, null);
    assert.equal(bench.dataset.loadedFiles, 4);
    assert.equal(bench.stages.length, 10);
    assert.ok(bench.stages.every((s) => s.status === "completed"));
    assert.ok(bench.totalDurationMs >= 0);
    assert.ok(bench.peakRssBytes > 0);
    assert.ok(bench.peakHeapUsedBytes > 0);
    assert.equal(
      bench.analysisMetrics?.totalNormalizedSymbols,
      directPhase3.summary.totalNormalizedSymbols,
    );
    assert.equal(
      bench.analysisMetrics?.totalModuleInternalEdges,
      directPhase3.summary.totalModuleInternalEdges,
    );
    assert.equal(bench.graphProjectionMetrics?.nodeCount, directProjection.nodes.length);
    assert.equal(bench.graphProjectionMetrics?.edgeCount, directProjection.edges.length);
    assert.equal(
      bench.graphProjectionMetrics?.evidenceCount,
      directProjection.evidence.length,
    );
  });

  it("excludes ignored and binary files consistently with the analysis pipeline", async () => {
    const repoDir = createTempRepoDir("fluxora-bench-ignore-");
    mkdirSync(path.join(repoDir, "src"), { recursive: true });
    mkdirSync(path.join(repoDir, "node_modules", "pkg"), { recursive: true });
    mkdirSync(path.join(repoDir, ".git"), { recursive: true });
    mkdirSync(path.join(repoDir, "dist"), { recursive: true });

    writeFileSync(path.join(repoDir, "src", "app.ts"), "export const x = 1;\n");
    writeFileSync(path.join(repoDir, "node_modules", "pkg", "index.js"), "module.exports = 1;\n");
    writeFileSync(path.join(repoDir, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(path.join(repoDir, "dist", "app.js"), "exports.x = 1;\n");
    writeFileSync(path.join(repoDir, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));

    const bench = await runAnalysisBenchmark({
      repoName: "ignored-test",
      repoPath: repoDir,
    });

    assert.equal(bench.status, "completed");
    assert.equal(bench.dataset.loadedFiles, 1);
    assert.equal(bench.dataset.ignoredFiles, 3);
    assert.equal(bench.dataset.binaryOrUnreadableFiles, 1);
  });

  it("enforces maxFileCount and aborts without claiming completion", async () => {
    const repoDir = createTempRepoDir("fluxora-bench-files-");
    mkdirSync(path.join(repoDir, "src"), { recursive: true });
    writeFileSync(path.join(repoDir, "src", "a.ts"), "export const a = 1;\n");
    writeFileSync(path.join(repoDir, "src", "b.ts"), "export const b = 2;\n");
    writeFileSync(path.join(repoDir, "src", "c.ts"), "export const c = 3;\n");

    const bench = await runAnalysisBenchmark({
      repoName: "file-limit-test",
      repoPath: repoDir,
      budgets: { maxFileCount: 2 },
    });

    assert.equal(bench.status, "aborted");
    assert.equal(bench.abortReason?.code, "max_file_count");
    assert.equal(bench.abortReason?.stage, "snapshot_preparation");
    assert.equal(bench.throughput.filesPerSecond, null);
    assert.equal(bench.throughput.mibPerSecond, null);
    assert.equal(bench.analysisMetrics, null);
    assert.equal(bench.graphProjectionMetrics, null);
  });

  it("enforces maxTotalBytes and maxFileBytes budgets", async () => {
    const files = new Map<string, string>([
      ["src/a.ts", "export const a = '1234567890';\n"],
      ["src/b.ts", "export const b = '1234567890';\n"],
    ]);

    const totalAborted = await runAnalysisBenchmark({
      repoName: "total-bytes-test",
      files,
      budgets: { maxTotalBytes: 35 },
    });
    assert.equal(totalAborted.status, "aborted");
    assert.equal(totalAborted.abortReason?.code, "max_total_bytes");

    const singleAborted = await runAnalysisBenchmark({
      repoName: "file-bytes-test",
      files,
      budgets: { maxFileBytes: 10 },
    });
    assert.equal(singleAborted.status, "aborted");
    assert.equal(singleAborted.abortReason?.code, "max_file_bytes");
  });

  it("enforces maxRssBytes and timeoutMs runtime guards", async () => {
    const files = new Map<string, string>([
      ["src/a.ts", "export function hello(): string { return 'world'; }\n"],
    ]);

    const rssAborted = await runAnalysisBenchmark({
      repoName: "rss-guard-test",
      files,
      budgets: { maxRssBytes: 1 },
    });
    assert.equal(rssAborted.status, "aborted");
    assert.equal(rssAborted.abortReason?.code, "max_rss_bytes");
    assert.equal(rssAborted.analysisMetrics, null);

    const timeoutAborted = await runAnalysisBenchmark({
      repoName: "timeout-guard-test",
      files,
      budgets: { timeoutMs: 0.0001 },
    });
    assert.equal(timeoutAborted.status, "aborted");
    assert.equal(timeoutAborted.abortReason?.code, "timeout");
    assert.equal(timeoutAborted.analysisMetrics, null);
  });

  it("aborts cleanly with invalid_input for non-existent repository path", async () => {
    const missingPath = path.join(os.tmpdir(), "fluxora-nonexistent-repo-12345");
    const bench = await runAnalysisBenchmark({
      repoName: "missing-repo",
      repoPath: missingPath,
    });

    assert.equal(bench.status, "aborted");
    assert.equal(bench.abortReason?.code, "invalid_input");
    assert.equal(bench.abortReason?.stage, "snapshot_preparation");
    assert.equal(bench.stages[0]?.status, "aborted");
    assert.equal(bench.analysisMetrics, null);
    assert.equal(bench.graphProjectionMetrics, null);
  });

  it("records symbol_extraction stage as aborted when intra-loop guard trips", async () => {
    const files = new Map<string, string>();
    for (let i = 0; i < 60; i++) {
      files.set(`src/file${i}.ts`, `export const v${i} = ${i};\n`);
    }

    let calls = 0;
    vi.spyOn(process, "memoryUsage").mockImplementation(() => {
      calls++;
      // Trip RSS guard during symbol_extraction's intra-loop check (i === 50)
      const rss = calls >= 12 ? 600_000_000 : 100_000_000;
      return {
        rss,
        heapTotal: 50_000_000,
        heapUsed: 20_000_000,
        external: 0,
        arrayBuffers: 0,
      };
    });

    const bench = await runAnalysisBenchmark({
      repoName: "intra-symbol-abort",
      files,
      budgets: { maxRssBytes: 500_000_000 },
    });

    assert.equal(bench.status, "aborted");
    assert.equal(bench.abortReason?.code, "max_rss_bytes");
    assert.equal(bench.abortReason?.stage, "symbol_extraction");
    const symStage = bench.stages.find((s) => s.stage === "symbol_extraction");
    assert.ok(symStage);
    assert.equal(symStage.status, "aborted");
    assert.ok(symStage.note?.includes("maxRssBytes"));
    assert.equal(bench.analysisMetrics, null);
    assert.equal(bench.graphProjectionMetrics, null);
  });

  it("records tree_sitter_fallback stage as aborted when intra-loop guard trips", async () => {
    const files = new Map<string, string>();
    for (let i = 0; i < 60; i++) {
      files.set(`src/file${i}.ts`, `export const v${i} = ${i};\n`);
    }

    let calls = 0;
    vi.spyOn(process, "memoryUsage").mockImplementation(() => {
      calls++;
      // Allow snapshot_preparation through database_detection (29 calls),
      // plus tree_sitter_fallback guardBefore, sHeapBefore, i=0 (32 calls),
      // then trip inside tree_sitter_fallback at i === 50 (call 33)
      const rss = calls >= 33 ? 600_000_000 : 100_000_000;
      return {
        rss,
        heapTotal: 50_000_000,
        heapUsed: 20_000_000,
        external: 0,
        arrayBuffers: 0,
      };
    });

    const bench = await runAnalysisBenchmark({
      repoName: "intra-ts-abort",
      files,
      budgets: { maxRssBytes: 500_000_000 },
    });

    assert.equal(bench.status, "aborted");
    assert.equal(bench.abortReason?.code, "max_rss_bytes");
    assert.equal(bench.abortReason?.stage, "tree_sitter_fallback");
    const tsStage = bench.stages.find((s) => s.stage === "tree_sitter_fallback");
    assert.ok(tsStage);
    assert.equal(tsStage.status, "aborted");
    assert.ok(tsStage.note?.includes("maxRssBytes"));
    assert.equal(bench.analysisMetrics, null);
    assert.equal(bench.graphProjectionMetrics, null);
  });

  it("does not swallow unexpected stage exceptions as resource-limit aborts", async () => {
    const baseEntries = [["src/a.ts", "export const a = 1;\n"]] as const;
    const badFiles = {
      entries: () => baseEntries[Symbol.iterator](),
      keys: () => {
        throw new Error("unexpected stage failure");
      },
    } as unknown as Map<string, string>;

    await assert.rejects(
      () =>
        runAnalysisBenchmark({
          repoName: "unexpected-error",
          files: badFiles,
        }),
      /unexpected stage failure/,
    );
  });

  it("runs tree-sitter fallback when primary symbol extraction reports error diagnostics", async () => {
    const files = new Map<string, string>([
      ["src/broken.ts", "export function broken( { ;;;\n"],
      ["src/ok.ts", "export const ok = 1;\n"],
    ]);

    const bench = await runAnalysisBenchmark({
      repoName: "ts-fallback-on-syntax-error",
      files,
    });

    assert.equal(bench.status, "completed");
    assert.ok(bench.analysisMetrics);
    assert.ok(
      bench.analysisMetrics.totalTreeSitterFallbacks +
        bench.analysisMetrics.totalTreeSitterFailures >=
        1,
    );
  });

  it("validates CLI arguments strictly and rejects invalid or contradictory flags", () => {
    assert.throws(() => parseArgs([]), /Specify either --golden or --repo/);
    assert.throws(() => parseArgs(["--golden", "--repo=/tmp/x"]), /mutually exclusive/);
    assert.throws(() => parseArgs(["--golden", "--unknown"]), /Unknown or malformed/);
    assert.throws(() => parseArgs(["--golden", "positional"]), /Unknown or malformed/);
    assert.throws(() => parseArgs(["--repo="]), /must not be empty/);
    assert.throws(() => parseArgs(["--golden", "--name=  "]), /must not be empty/);
    assert.throws(() => parseArgs(["--golden", "--out="]), /must not be empty/);
    assert.throws(() => parseArgs(["--golden", "--runs=0"]), /positive safe integer/);
    assert.throws(() => parseArgs(["--golden", "--runs=-2"]), /positive safe integer/);
    assert.throws(() => parseArgs(["--golden", "--runs=1.5"]), /positive safe integer/);
    assert.throws(
      () => parseArgs(["--golden", `--runs=${MAX_BENCHMARK_RUNS + 1}`]),
      /must be <=/,
    );
    assert.throws(() => parseArgs(["--golden", "--timeout-ms=abc"]), /positive safe integer/);

    const parsed = parseArgs([
      "--repo=/tmp/my-repo",
      "--name=custom-name",
      "--runs=2",
      "--max-files=500",
      "--out=out.json",
    ]);
    assert.equal(parsed.golden, false);
    assert.equal(parsed.repoPath, "/tmp/my-repo");
    assert.equal(parsed.name, "custom-name");
    assert.equal(parsed.runs, 2);
    assert.equal(parsed.maxFiles, 500);
    assert.equal(parsed.outPath, "out.json");
  });

  it("reports clean vs dirty git working-tree provenance accurately", () => {
    const repoDir = createTempRepoDir("fluxora-bench-git-");
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "bench@example.com"], {
      cwd: repoDir,
      stdio: "ignore",
    });
    execFileSync("git", ["config", "user.name", "Bench User"], {
      cwd: repoDir,
      stdio: "ignore",
    });
    writeFileSync(path.join(repoDir, "index.ts"), "export const a = 1;\n");
    execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" });

    const clean = resolveGitProvenance(repoDir);
    assert.ok(clean.commitSha && clean.commitSha.length === 40);
    assert.equal(clean.workingTreeState, "clean");
    assert.equal(clean.hasUncommittedChanges, false);

    writeFileSync(path.join(repoDir, "index.ts"), "export const a = 2;\n");
    const dirty = resolveGitProvenance(repoDir);
    assert.equal(dirty.commitSha, clean.commitSha);
    assert.equal(dirty.workingTreeState, "dirty");
    assert.equal(dirty.hasUncommittedChanges, true);
  });

  it("labels sequential in-process runs and preserves partial results on later run failure", async () => {
    const outDir = createTempRepoDir("fluxora-bench-out-");
    const outPath = path.join(outDir, "result.json");
    const baseSummary = await runAnalysisBenchmark({
      repoName: "synthetic-cli",
      files: new Map([["src/a.ts", "export const a = 1;\n"]]),
    });

    assert.ok(baseSummary.baselineRssBytes > 0);
    assert.ok(baseSummary.baselineHeapUsedBytes > 0);

    const okRes = await executeBenchmarkCli(["--golden", "--runs=2"], {
      runBenchmark: async () => baseSummary,
      log: () => {},
    });
    assert.equal(okRes.exitCode, 0);
    assert.equal(okRes.output.runCount, 2);
    assert.equal(okRes.output.executionMethodology.mode, "sequential_in_process");
    assert.equal(okRes.output.executionMethodology.isolatedProcesses, false);
    assert.equal(okRes.output.runs[0]?.runLabel, "first_in_process_run");
    assert.equal(okRes.output.runs[1]?.runLabel, "subsequent_in_process_run");
    assert.equal(okRes.output.failedRun, null);

    let call = 0;
    const partialRes = await executeBenchmarkCli(
      ["--golden", "--runs=2", `--out=${outPath}`],
      {
        runBenchmark: async () => {
          call++;
          if (call === 2) {
            throw new Error("simulated run 2 crash");
          }
          return baseSummary;
        },
        log: () => {},
      },
    );

    assert.equal(partialRes.exitCode, 1);
    assert.equal(partialRes.output.runCount, 1);
    assert.equal(partialRes.output.runs[0]?.runLabel, "first_in_process_run");
    assert.deepEqual(partialRes.output.failedRun, {
      runIndex: 2,
      runLabel: "subsequent_in_process_run",
      error: "simulated run 2 crash",
    });

    const written = JSON.parse(readFileSync(outPath, "utf8")) as typeof partialRes.output;
    assert.equal(written.runCount, 1);
    assert.equal(written.failedRun?.error, "simulated run 2 crash");
  });
});
