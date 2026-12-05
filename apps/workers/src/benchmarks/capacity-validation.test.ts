import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, it, vi } from "vitest";

import { extractTarGz } from "../ingest/archive.ts";
import { IngestionError } from "../ingest/errors.ts";
import { DEFAULT_INGEST_LIMITS } from "../ingest/limits.ts";
import { packageSnapshotArchive } from "../ingest/package-snapshot.ts";
import { gzipTar } from "../ingest/tar-fixture.ts";
import {
  assertSafeBenchDatabaseUrl,
  resolveBenchWorkerDatabaseUrl,
} from "./bench-db.ts";
import { loadLocalRepositorySnapshot } from "./loader.ts";
import {
  buildPersistenceWorkloads,
  DEFAULT_PERSISTENCE_DEADLINE_MS,
  parsePersistenceArgs,
} from "./pg-persistence.ts";
import { runAnalysisBenchmark } from "./runner.ts";
import { DEFAULT_BENCHMARK_BUDGETS } from "./types.ts";
import {
  buildConcurrencyScenarios,
  MAX_BENCHMARK_WORKERS,
  parseConcurrencyArgs,
} from "./worker-concurrency.ts";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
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

describe("Step 72: Capacity Limits, Depth & Resource-Guard Validation", () => {
  it("verifies configured production ingest and benchmark limits match expectations", () => {
    assert.equal(DEFAULT_INGEST_LIMITS.maxFileCount, 10_000);
    assert.equal(DEFAULT_INGEST_LIMITS.maxTotalBytes, 100 * 1024 * 1024);
    assert.equal(DEFAULT_INGEST_LIMITS.maxArchiveBytes, 50 * 1024 * 1024);
    assert.equal(DEFAULT_INGEST_LIMITS.timeoutMs, 60_000);

    assert.equal(DEFAULT_BENCHMARK_BUDGETS.maxFileCount, 10_000);
    assert.equal(DEFAULT_BENCHMARK_BUDGETS.maxTotalBytes, 100 * 1024 * 1024);
    assert.equal(DEFAULT_BENCHMARK_BUDGETS.maxFileBytes, 5 * 1024 * 1024);
    assert.equal(DEFAULT_BENCHMARK_BUDGETS.timeoutMs, 120_000);
    assert.equal(DEFAULT_BENCHMARK_BUDGETS.maxRssBytes, 1536 * 1024 * 1024);
  });

  describe("A. Deterministic boundary tests (below, at, +1 above limit)", () => {
    it("enforces maxFileCount boundary in benchmark loader and tar archive extractor", async () => {
      const limit = 3;

      const makeFiles = (count: number): Map<string, string> => {
        const m = new Map<string, string>();
        for (let i = 0; i < count; i++) {
          m.set(`src/f${i}.ts`, `export const v${i} = ${i};\n`);
        }
        return m;
      };

      const below = await runAnalysisBenchmark({
        repoName: "file-count-below",
        files: makeFiles(limit - 1),
        budgets: { maxFileCount: limit },
      });
      assert.equal(below.status, "completed");

      const exact = await runAnalysisBenchmark({
        repoName: "file-count-exact",
        files: makeFiles(limit),
        budgets: { maxFileCount: limit },
      });
      assert.equal(exact.status, "completed");

      const above = await runAnalysisBenchmark({
        repoName: "file-count-above",
        files: makeFiles(limit + 1),
        budgets: { maxFileCount: limit },
      });
      assert.equal(above.status, "aborted");
      assert.equal(above.abortReason?.code, "max_file_count");

      // Also verify extractTarGz boundary
      const ingestLimits = {
        maxFileCount: limit,
        maxTotalBytes: 1024 * 1024,
        maxArchiveBytes: 1024 * 1024,
        timeoutMs: 5_000,
      };

      const makeTar = (count: number): Buffer =>
        gzipTar(
          Array.from({ length: count }, (_, i) => ({
            name: `repo-sha/f${i}.ts`,
            body: Buffer.from(`export const x${i} = ${i};\n`, "utf8"),
          })),
        );

      const tarDirExact = createTempDir("fluxora-tar-exact-");
      const exactRes = await extractTarGz(
        Readable.from(makeTar(limit)),
        tarDirExact,
        ingestLimits,
      );
      assert.equal(exactRes.fileCount, limit);

      const tarDirAbove = createTempDir("fluxora-tar-above-");
      await assert.rejects(
        () =>
          extractTarGz(
            Readable.from(makeTar(limit + 1)),
            tarDirAbove,
            ingestLimits,
          ),
        (err: unknown) =>
          err instanceof IngestionError && err.code === "repository_too_large",
      );
    });

    it("enforces maxTotalBytes boundary in benchmark loader and tar extractor", async () => {
      const limit = 40;

      const below = await runAnalysisBenchmark({
        repoName: "total-bytes-below",
        files: new Map([
          ["src/a.ts", "a".repeat(20)],
          ["src/b.ts", "b".repeat(19)],
        ]),
        budgets: { maxTotalBytes: limit },
      });
      assert.equal(below.status, "completed");

      const exact = await runAnalysisBenchmark({
        repoName: "total-bytes-exact",
        files: new Map([
          ["src/a.ts", "a".repeat(20)],
          ["src/b.ts", "b".repeat(20)],
        ]),
        budgets: { maxTotalBytes: limit },
      });
      assert.equal(exact.status, "completed");

      const above = await runAnalysisBenchmark({
        repoName: "total-bytes-above",
        files: new Map([
          ["src/a.ts", "a".repeat(20)],
          ["src/b.ts", "b".repeat(21)],
        ]),
        budgets: { maxTotalBytes: limit },
      });
      assert.equal(above.status, "aborted");
      assert.equal(above.abortReason?.code, "max_total_bytes");

      const ingestLimits = {
        maxFileCount: 10,
        maxTotalBytes: limit,
        maxArchiveBytes: 1024 * 1024,
        timeoutMs: 5_000,
      };
      const tarExactDir = createTempDir("fluxora-tar-bytes-exact-");
      const exactTar = await extractTarGz(
        Readable.from(
          gzipTar([{ name: "repo-sha/a.txt", body: Buffer.alloc(limit, 65) }]),
        ),
        tarExactDir,
        ingestLimits,
      );
      assert.equal(exactTar.totalBytes, limit);

      const tarAboveDir = createTempDir("fluxora-tar-bytes-above-");
      await assert.rejects(
        () =>
          extractTarGz(
            Readable.from(
              gzipTar([{ name: "repo-sha/a.txt", body: Buffer.alloc(limit + 1, 65) }]),
            ),
            tarAboveDir,
            ingestLimits,
          ),
        (err: unknown) =>
          err instanceof IngestionError && err.code === "repository_too_large",
      );
    });

    it("enforces maxFileBytes boundary (below, at, +1 above)", async () => {
      const limit = 25;

      const below = await runAnalysisBenchmark({
        repoName: "file-bytes-below",
        files: new Map([["src/a.ts", "x".repeat(limit - 1)]]),
        budgets: { maxFileBytes: limit },
      });
      assert.equal(below.status, "completed");

      const exact = await runAnalysisBenchmark({
        repoName: "file-bytes-exact",
        files: new Map([["src/a.ts", "x".repeat(limit)]]),
        budgets: { maxFileBytes: limit },
      });
      assert.equal(exact.status, "completed");

      const above = await runAnalysisBenchmark({
        repoName: "file-bytes-above",
        files: new Map([["src/a.ts", "x".repeat(limit + 1)]]),
        budgets: { maxFileBytes: limit },
      });
      assert.equal(above.status, "aborted");
      assert.equal(above.abortReason?.code, "max_file_bytes");
    });

    it("enforces compressed maxArchiveBytes boundary in packageSnapshotArchive", async () => {
      const workDir = createTempDir("fluxora-pkg-archive-");
      const outDir = createTempDir("fluxora-pkg-out-");
      writeFileSync(
        path.join(workDir, "index.ts"),
        "export const hello = 'world';\n",
      );

      // Measure exact compressed archive byte size first
      const measured = await packageSnapshotArchive(
        workDir,
        path.join(outDir, "measured.tar.gz"),
        {
          maxFileCount: 10,
          maxTotalBytes: 1024 * 1024,
          maxArchiveBytes: 1024 * 1024,
          timeoutMs: 5_000,
        },
      );
      const exactBytes = measured.sizeBytes;
      assert.ok(exactBytes > 0);

      // Exactly at limit -> passes
      const atLimit = await packageSnapshotArchive(
        workDir,
        path.join(outDir, "at-limit.tar.gz"),
        {
          maxFileCount: 10,
          maxTotalBytes: 1024 * 1024,
          maxArchiveBytes: exactBytes,
          timeoutMs: 5_000,
        },
      );
      assert.equal(atLimit.sizeBytes, exactBytes);

      // 1 byte below compressed size -> rejects
      await assert.rejects(
        () =>
          packageSnapshotArchive(
            workDir,
            path.join(outDir, "over-limit.tar.gz"),
            {
              maxFileCount: 10,
              maxTotalBytes: 1024 * 1024,
              maxArchiveBytes: exactBytes - 1,
              timeoutMs: 5_000,
            },
          ),
        (err: unknown) =>
          err instanceof IngestionError && err.code === "repository_too_large",
      );
    });
  });

  describe("B. Deep directory traversal & resource-control preservation", () => {
    it("handles deeply nested directories without bypassing maxFileCount or maxTotalBytes", async () => {
      const repoDir = createTempDir("fluxora-deep-dir-");
      // 25 levels deep
      const segments = Array.from({ length: 25 }, (_, i) => `d${i}`);
      const deepDir = path.join(repoDir, ...segments);
      mkdirSync(deepDir, { recursive: true });
      writeFileSync(path.join(deepDir, "leaf.ts"), "export const leaf = 1;\n");
      writeFileSync(path.join(repoDir, "root.ts"), "export const root = 2;\n");

      const okRes = loadLocalRepositorySnapshot(
        repoDir,
        {
          ...DEFAULT_BENCHMARK_BUDGETS,
          maxFileCount: 2,
          maxTotalBytes: 1024,
        },
        performance.now(),
      );
      assert.equal(okRes.status, "completed");
      assert.equal(okRes.files.size, 2);

      // Exceeding maxFileCount inside deeply nested tree still aborts cleanly
      const abortedRes = loadLocalRepositorySnapshot(
        repoDir,
        {
          ...DEFAULT_BENCHMARK_BUDGETS,
          maxFileCount: 1,
          maxTotalBytes: 1024,
        },
        performance.now(),
      );
      assert.equal(abortedRes.status, "aborted");
      assert.equal(abortedRes.abortReason?.code, "max_file_count");
    });
  });

  describe("C. Cooperative resource-guard verification & synchronous limitations", () => {
    it("detects cooperative timeout only after an expensive synchronous call yields", async () => {
      const files = new Map<string, string>([
        ["src/a.ts", "export const a = 1;\n"],
        ["src/b.ts", "export const b = 2;\n"],
      ]);

      // Simulate a synchronous stage taking longer than timeoutMs (5ms)
      let nowCall = 0;
      vi.spyOn(performance, "now").mockImplementation(() => {
        nowCall += 1;
        // Start at 0, allow snapshot_preparation, then jump past timeoutMs
        // during a synchronous stage so the *next* checkpoint detects it.
        return nowCall <= 4 ? 0 : 100;
      });

      const bench = await runAnalysisBenchmark({
        repoName: "coop-timeout-check",
        files,
        budgets: { timeoutMs: 5 },
      });

      assert.equal(bench.status, "aborted");
      assert.equal(bench.abortReason?.code, "timeout");
      assert.equal(bench.analysisMetrics, null);
      assert.equal(bench.graphProjectionMetrics, null);
    });
  });

  describe("D. Step 72 benchmark isolation, N-worker concurrency, and custom pg-persistence", () => {
    it("derives worker benchmark URL targeting disposable bench DB and never inherits fluxora_dev", () => {
      const derived = resolveBenchWorkerDatabaseUrl("fluxora_step72_bench_test", {
        DATABASE_URL: "postgresql://fluxora_app:app_secret@localhost:5432/fluxora_dev",
        WORKER_DATABASE_URL:
          "postgresql://fluxora_worker:worker_secret@localhost:5432/fluxora_dev",
      });
      const parsed = new URL(derived);
      assert.equal(parsed.username, "fluxora_worker");
      assert.equal(parsed.password, "worker_secret");
      assert.equal(parsed.pathname, "/fluxora_step72_bench_test");

      assert.throws(
        () =>
          assertSafeBenchDatabaseUrl(
            "postgresql://fluxora_worker:worker_secret@localhost:5432/fluxora_dev",
          ),
        /Safety violation/,
      );
      assert.throws(
        () =>
          resolveBenchWorkerDatabaseUrl("fluxora_step72_bench_test", {
            DATABASE_URL: "postgresql://fluxora_app:app_secret@localhost:5432/fluxora_dev",
            WORKER_DATABASE_URL:
              "postgresql://fluxora_worker:worker_secret@localhost:5432/fluxora_dev",
            FLUXORA_BENCH_WORKER_DATABASE_URL:
              "postgresql://fluxora_worker:worker_secret@localhost:5432/fluxora_dev",
          }),
        /Safety violation/,
      );
    });

    it("supports configurable worker counts (1-4+) and rejects invalid --workers values", () => {
      for (const n of [1, 2, 3, 4]) {
        const args = parseConcurrencyArgs([`--workers=${n}`]);
        assert.equal(args.workers, n);
        const scenarios = buildConcurrencyScenarios({
          workers: args.workers,
          hasRealRepos: false,
          nestPath: "/tmp/nest",
          typeormPath: "/tmp/typeorm",
        });
        assert.equal(scenarios.length, 1);
        assert.equal(scenarios[0]!.workerCount, n);
        assert.equal(scenarios[0]!.jobs.length, n);
      }

      const defaultScenarios = buildConcurrencyScenarios({
        hasRealRepos: false,
        nestPath: "/tmp/nest",
        typeormPath: "/tmp/typeorm",
      });
      assert.equal(defaultScenarios.length, 2);
      assert.equal(defaultScenarios[0]!.workerCount, 1);
      assert.equal(defaultScenarios[1]!.workerCount, 2);

      for (const bad of [
        "--workers=0",
        "--workers=-1",
        "--workers=1.5",
        "--workers=abc",
        `--workers=${MAX_BENCHMARK_WORKERS + 1}`,
      ]) {
        assert.throws(() => parseConcurrencyArgs([bad]), /Invalid --workers/);
      }
    });

    it("supports custom --repo and --name workloads while preserving default pg-persistence workloads", () => {
      const defaultArgs = parsePersistenceArgs([]);
      assert.equal(defaultArgs.repoPath, undefined);
      assert.equal(defaultArgs.persistenceTimeoutMs, DEFAULT_PERSISTENCE_DEADLINE_MS);

      const missingNest = path.join(os.tmpdir(), `nonexistent-nest-${Date.now()}`);
      const defaultWorkloads = buildPersistenceWorkloads(defaultArgs, missingNest);
      assert.equal(defaultWorkloads.length, 1);
      assert.equal(defaultWorkloads[0]!.name, "golden_shadcn_taxonomy");
      assert.equal(defaultWorkloads[0]!.golden, true);

      const customDir = createTempDir("fluxora-custom-persist-");
      writeFileSync(path.join(customDir, "index.ts"), "export const ok = true;\n");

      const customArgs = parsePersistenceArgs([
        `--repo=${customDir}`,
        "--name=synthetic_10k",
        "--persistence-timeout-ms=120000",
      ]);
      assert.equal(customArgs.repoPath, path.resolve(customDir));
      assert.equal(customArgs.name, "synthetic_10k");
      assert.equal(customArgs.persistenceTimeoutMs, 120_000);

      const customWorkloads = buildPersistenceWorkloads(customArgs, missingNest);
      assert.equal(customWorkloads.length, 1);
      assert.equal(customWorkloads[0]!.name, "synthetic_10k");
      assert.equal(customWorkloads[0]!.golden, false);
      assert.equal(customWorkloads[0]!.repoPath, path.resolve(customDir));

      assert.throws(
        () =>
          buildPersistenceWorkloads(
            { repoPath: path.join(customDir, "does-not-exist"), name: "bad" },
            missingNest,
          ),
        /does not exist/,
      );
      assert.throws(
        () => parsePersistenceArgs(["--persistence-timeout-ms=100"]),
        /Invalid --persistence-timeout-ms/,
      );
    });
  });
});
