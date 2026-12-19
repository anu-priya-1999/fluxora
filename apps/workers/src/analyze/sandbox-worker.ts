import { runIncrementalPhase3Analysis } from "../incremental/analysis.ts";
import type {
  AnalysisCacheArtifact,
  IncrementalFallbackReason,
  IncrementalPhase3AnalysisResult,
  PreviousAnalysisRunRef,
} from "../incremental/types.ts";

export interface SandboxWorkerRequest {
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly snapshotId: string;
  readonly analysisRunId: string;
  readonly files: readonly (readonly [string, string])[];
  readonly rootDir?: string;
  readonly tsconfigPath?: string;
  readonly parserVersions?: Readonly<Record<string, string>>;
  readonly previousAnalysisRun?: PreviousAnalysisRunRef | null;
  readonly preloadedCache?:
    | { readonly ok: true; readonly artifact: AnalysisCacheArtifact }
    | {
        readonly ok: false;
        readonly fallbackReason: Exclude<IncrementalFallbackReason, null>;
      };
}

export type SandboxWorkerResponse =
  | {
      readonly ok: true;
      readonly result: IncrementalPhase3AnalysisResult;
    }
  | {
      readonly ok: false;
      readonly error: {
        readonly name: string;
        readonly message: string;
      };
    };

async function readStdinUtf8(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function main(): Promise<void> {
  try {
    const raw = await readStdinUtf8();
    const payload = JSON.parse(raw) as SandboxWorkerRequest;
    const files = new Map<string, string>(payload.files);

    const result = await runIncrementalPhase3Analysis({
      organizationId: payload.organizationId,
      repositoryId: payload.repositoryId,
      snapshotId: payload.snapshotId,
      analysisRunId: payload.analysisRunId,
      files,
      ...(payload.rootDir !== undefined ? { rootDir: payload.rootDir } : {}),
      ...(payload.tsconfigPath !== undefined
        ? { tsconfigPath: payload.tsconfigPath }
        : {}),
      ...(payload.parserVersions !== undefined
        ? { parserVersions: payload.parserVersions }
        : {}),
      ...(payload.previousAnalysisRun !== undefined
        ? { previousAnalysisRun: payload.previousAnalysisRun }
        : {}),
      cacheStorage: null,
      ...(payload.preloadedCache !== undefined
        ? { preloadedCache: payload.preloadedCache }
        : {}),
    });

    process.stdout.write(JSON.stringify({ ok: true, result }));
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";
    const message = error instanceof Error ? error.message : String(error);
    process.stdout.write(
      JSON.stringify({ ok: false, error: { name, message } }),
    );
    process.exitCode = 1;
  }
}

void main();
