import { runAnalysisBenchmark } from "./runner.ts";

function generateSyntheticRepo(fileCount: number): Map<string, string> {
  const files = new Map<string, string>();
  files.set(
    "package.json",
    JSON.stringify({ name: `synthetic-${fileCount}`, version: "1.0.0" }),
  );
  files.set(
    "tsconfig.json",
    JSON.stringify({ compilerOptions: { target: "ES2022", module: "NodeNext" } }),
  );

  const remaining = Math.max(0, fileCount - 2);
  for (let i = 0; i < remaining; i++) {
    const dir = `src/mod_${Math.floor(i / 25)}`;
    const prevImport =
      i > 0
        ? `import { fn${i - 1} } from "../mod_${Math.floor((i - 1) / 25)}/f${i - 1}.js";\n`
        : "";
    const body =
      i > 0
        ? `export function fn${i}(x: number): number { return fn${i - 1}(x) + 1; }\n`
        : `export function fn0(x: number): number { return x + 1; }\n`;
    files.set(`${dir}/f${i}.ts`, `${prevImport}${body}`);
  }

  return files;
}

async function main(): Promise<void> {
  const tiers = [100, 500, 1500, 3000];
  const results: Array<Record<string, unknown>> = [];

  for (const count of tiers) {
    const files = generateSyntheticRepo(count);
    const summary = await runAnalysisBenchmark({
      repoName: `progressive-${count}`,
      files,
      budgets: {
        maxFileCount: 10_000,
        maxTotalBytes: 100 * 1024 * 1024,
        maxRssBytes: 1024 * 1024 * 1024,
        timeoutMs: 120_000,
      },
    });

    results.push({
      targetFiles: count,
      status: summary.status,
      abortReason: summary.abortReason,
      loadedFiles: summary.dataset.loadedFiles,
      loadedBytes: summary.dataset.loadedBytes,
      loadedMiB: Number((summary.dataset.loadedBytes / (1024 * 1024)).toFixed(4)),
      totalDurationMs: summary.totalDurationMs,
      filesPerSecond: summary.throughput.filesPerSecond,
      mibPerSecond: summary.throughput.mibPerSecond,
      peakRssMiB: Number((summary.peakRssBytes / (1024 * 1024)).toFixed(2)),
      peakHeapMiB: Number((summary.peakHeapUsedBytes / (1024 * 1024)).toFixed(2)),
      graphNodes: summary.graphProjectionMetrics?.nodeCount ?? 0,
      graphEdges: summary.graphProjectionMetrics?.edgeCount ?? 0,
      evidenceCount: summary.graphProjectionMetrics?.evidenceCount ?? 0,
    });
  }

  console.log(JSON.stringify({ benchmark: "progressive_workloads", results }, null, 2));
}

void main().catch((error: unknown) => {
  console.error("[progressive-workload] fatal:", error);
  process.exitCode = 1;
});
