import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PostgresBrokerAuthStore } from "@fluxora/db";
import {
  GraphEdgeProvenances,
  GraphEdgeTypes,
  GraphNodeTypes,
  NormalizedExportResolutionStatuses,
  RepositoryDatabaseFamilies,
  RepositoryDatabaseOperations,
  RepositoryDatabaseResolutionStatuses,
  RepositoryEventIdentifierStatuses,
  RepositoryEventMethodShapes,
  RepositoryEventPatternFamilies,
  RepositoryEventPatternRoles,
  RepositoryHttpMethods,
  RepositoryModuleImportKinds,
  RepositoryModuleReferenceKinds,
  RepositoryModuleResolutionStatuses,
  RepositoryRouteFrameworks,
  RepositoryRouteTypes,
  RepositorySymbolKinds,
  SupportedLanguages,
} from "@fluxora/shared-types";

import {
  permanentIngestionError,
  retryableIngestionError,
} from "../ingest/errors.ts";
import {
  INCREMENTAL_CACHE_SCHEMA_VERSION,
  type AnalysisCacheArtifact,
  type IncrementalFallbackReason,
  type IncrementalPhase3AnalysisResult,
  type PreviousAnalysisRunRef,
} from "../incremental/types.ts";
import { normalizePosixPath, type SnapshotFileMap } from "../modules/graph.ts";
import {
  assertNoObsoleteTaskTokenEnv,
  BrokerAuthError,
  BrokerAuthProtocol,
  InMemoryBrokerAuthStore,
  sha256Hex,
  type BrokerAuthStore,
  type BrokerWorkloadProof,
} from "./broker-auth.ts";
import {
  buildDefaultContainerPolicy,
  CONTAINER_MAX_OUTPUT_BYTES,
  DockerContainerRuntime,
  type ContainerRuntime,
} from "./container-runtime.ts";
import type { SandboxWorkerRequest } from "./sandbox-worker.ts";

export const DEFAULT_ANALYSIS_MAX_HEAP_MB = 512;
/** Documented upper bound (4 GiB) to prevent unbounded V8 heap allocation. */
export const MAX_ANALYSIS_MAX_HEAP_MB = 4096;
export const DEFAULT_SANDBOX_TIMEOUT_MS = 180_000;
export const MAX_SANDBOX_TIMEOUT_MS = 600_000;
export const DEFAULT_SANDBOX_TERMINATION_TIMEOUT_MS = 2_000;
export const MAX_SANDBOX_TERMINATION_TIMEOUT_MS = 30_000;
export const DEFAULT_SANDBOX_MAX_OUTPUT_BYTES = CONTAINER_MAX_OUTPUT_BYTES;
export const MAX_SANDBOX_MAX_OUTPUT_BYTES = CONTAINER_MAX_OUTPUT_BYTES;
export const DEFAULT_MAX_SANDBOX_NODES = 250_000;
export const DEFAULT_MAX_SANDBOX_EDGES = 500_000;
export const DEFAULT_MAX_SANDBOX_EVIDENCE = 750_000;
export const DEFAULT_MAX_SANDBOX_FILES = 100_000;
export const DEFAULT_MAX_SANDBOX_NESTED_ITEMS = 10_000;
export const DEFAULT_MAX_SANDBOX_AST_NODES = 100_000;
export const DEFAULT_MAX_SANDBOX_AST_DEPTH = 256;
const SANDBOX_MAX_STDERR_BYTES = 1024 * 1024;
const SANDBOX_WORKER_PATH = fileURLToPath(
  new URL("./sandbox-worker.ts", import.meta.url),
);

function validatePositiveIntegerBound(
  name: string,
  value: number,
  max: number,
): number {
  if (!Number.isInteger(value) || value <= 0 || value > max) {
    throw new RangeError(
      `${name} must be an integer between 1 and ${max}`,
    );
  }
  return value;
}

export function loadAnalysisMaxHeapMb(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.FLUXORA_ANALYSIS_MAX_HEAP_MB;
  if (raw === undefined || raw.trim().length === 0) {
    return DEFAULT_ANALYSIS_MAX_HEAP_MB;
  }

  const parsed = Number(raw);
  if (
    !Number.isInteger(parsed) ||
    parsed <= 0 ||
    parsed > MAX_ANALYSIS_MAX_HEAP_MB
  ) {
    throw new RangeError(
      `FLUXORA_ANALYSIS_MAX_HEAP_MB must be a positive integer <= ${MAX_ANALYSIS_MAX_HEAP_MB}`,
    );
  }

  return parsed;
}

/**
 * Builds a minimal, secret-free environment for the untrusted static-analysis
 * subprocess. Strips database URLs, GitHub keys, storage credentials, and LLM keys.
 */
export function buildSanitizedSandboxEnv(
  nodeEnv: string | undefined = process.env.NODE_ENV,
): NodeJS.ProcessEnv {
  return {
    NODE_ENV: nodeEnv === "test" ? "test" : "production",
    TZ: "UTC",
  };
}

export interface RunIsolatedPhase3Options {
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly snapshotId: string;
  readonly analysisRunId: string;
  readonly files: SnapshotFileMap;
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
  readonly timeoutMs?: number;
  readonly terminationTimeoutMs?: number;
  readonly maxHeapMb?: number;
  readonly maxOutputBytes?: number;
  readonly outputLimits?: {
    readonly maxNodes?: number;
    readonly maxEdges?: number;
    readonly maxEvidence?: number;
    readonly maxFiles?: number;
    readonly maxNestedItems?: number;
    readonly maxAstNodes?: number;
    readonly maxAstDepth?: number;
  };
  readonly signal?: AbortSignal;
  /** Trusted worker identity bound into BrokerAuthProtocol authorizations. */
  readonly workerId?: string;
  /** Optional BrokerAuthStore (defaults to PostgresBrokerAuthStore in production, InMemoryBrokerAuthStore in tests). */
  readonly brokerAuthStore?: BrokerAuthStore;
  /** Optional container runtime adapter (defaults to DockerContainerRuntime in production). */
  readonly containerRuntime?: ContainerRuntime;
  /** Optional container resource limit overrides (validated against documented maxima). */
  readonly containerLimits?: {
    readonly cpuLimit?: number;
    readonly memoryMb?: number;
    readonly pidsLimit?: number;
    readonly tmpfsMb?: number;
  };
  /** Optional override for testing custom worker scripts (non-production tests only). */
  readonly workerScriptPath?: string;
  /** Optional override for deterministic subprocess lifecycle testing (non-production tests only). */
  readonly spawnSubprocess?: typeof spawn;
}

/**
 * Executes pure Phase 3 static analysis + graph projection inside an ephemeral,
 * secret-stripped, memory-bounded, hard-killable Node.js child process.
 *
 * Note: This provides process-level secret stripping, V8 heap caps, and
 * preemptive SIGKILL timeout termination for synchronous CPU-bound parsing.
 * It does NOT provide OS-level container/network/filesystem isolation;
 * container-level sandboxing remains a deployment requirement.
 */
export async function runIsolatedPhase3Analysis(
  options: RunIsolatedPhase3Options,
): Promise<IncrementalPhase3AnalysisResult> {
  assertNoObsoleteTaskTokenEnv(process.env);

  const isProduction = process.env.NODE_ENV === "production";
  const timeoutMs = validatePositiveIntegerBound(
    "timeoutMs",
    options.timeoutMs ?? DEFAULT_SANDBOX_TIMEOUT_MS,
    MAX_SANDBOX_TIMEOUT_MS,
  );
  const terminationTimeoutMs = validatePositiveIntegerBound(
    "terminationTimeoutMs",
    options.terminationTimeoutMs ?? DEFAULT_SANDBOX_TERMINATION_TIMEOUT_MS,
    MAX_SANDBOX_TERMINATION_TIMEOUT_MS,
  );
  const maxHeapMb = validatePositiveIntegerBound(
    "maxHeapMb",
    options.maxHeapMb ?? loadAnalysisMaxHeapMb(),
    MAX_ANALYSIS_MAX_HEAP_MB,
  );
  const maxOutputBytes = validatePositiveIntegerBound(
    "maxOutputBytes",
    options.maxOutputBytes ?? DEFAULT_SANDBOX_MAX_OUTPUT_BYTES,
    MAX_SANDBOX_MAX_OUTPUT_BYTES,
  );
  const outputLimits: SandboxOutputLimits = {
    maxNodes: options.outputLimits?.maxNodes ?? DEFAULT_MAX_SANDBOX_NODES,
    maxEdges: options.outputLimits?.maxEdges ?? DEFAULT_MAX_SANDBOX_EDGES,
    maxEvidence:
      options.outputLimits?.maxEvidence ?? DEFAULT_MAX_SANDBOX_EVIDENCE,
    maxFiles: options.outputLimits?.maxFiles ?? DEFAULT_MAX_SANDBOX_FILES,
    maxNestedItems:
      options.outputLimits?.maxNestedItems ?? DEFAULT_MAX_SANDBOX_NESTED_ITEMS,
    maxAstNodes:
      options.outputLimits?.maxAstNodes ?? DEFAULT_MAX_SANDBOX_AST_NODES,
    maxAstDepth:
      options.outputLimits?.maxAstDepth ?? DEFAULT_MAX_SANDBOX_AST_DEPTH,
  };

  if (options.signal?.aborted) {
    throw retryableIngestionError(
      "timeout",
      "repository analysis was cancelled or exceeded its lease",
    );
  }

  const useContainerRuntime =
    isProduction ||
    options.containerRuntime !== undefined ||
    process.env.FLUXORA_ANALYSIS_RUNTIME === "docker";

  if (isProduction && (options.workerScriptPath !== undefined || options.spawnSubprocess !== undefined)) {
    throw permanentIngestionError(
      "misconfigured",
      "Node.js subprocess overrides are forbidden in production; container isolation is mandatory",
      { repositoryStatus: "error" },
    );
  }

  const brokerAuthStore =
    options.brokerAuthStore ??
    (isProduction
      ? new PostgresBrokerAuthStore()
      : new InMemoryBrokerAuthStore());
  const brokerAuth = new BrokerAuthProtocol({
    brokerId: `fluxora-broker-${process.pid}`,
    workerId: options.workerId ?? `fluxora-worker-${process.pid}`,
    store: brokerAuthStore,
  });

  const brokerBootstrap = brokerAuth.getBootstrapContext("phase3.static_analyze");
  const brokerEnvelope = await brokerAuth.issueTaskAuthorization({
    organizationId: options.organizationId,
    taskId: options.analysisRunId,
    workloadType: "analysis",
    permittedOperations: ["phase3.static_analyze"],
    ttlMs: timeoutMs,
  });

  const expectedFilePaths = new Set(
    Array.from(options.files.keys(), (filePath) => normalizePosixPath(filePath)),
  );

  const buildRequest = (): SandboxWorkerRequest => ({
    organizationId: options.organizationId,
    repositoryId: options.repositoryId,
    snapshotId: options.snapshotId,
    analysisRunId: options.analysisRunId,
    files: Array.from(options.files.entries()),
    ...(options.rootDir !== undefined ? { rootDir: options.rootDir } : {}),
    ...(options.tsconfigPath !== undefined
      ? { tsconfigPath: options.tsconfigPath }
      : {}),
    ...(options.parserVersions !== undefined
      ? { parserVersions: options.parserVersions }
      : {}),
    ...(options.previousAnalysisRun !== undefined
      ? {
          previousAnalysisRun:
            options.previousAnalysisRun === null
              ? null
              : {
                  id: options.previousAnalysisRun.id,
                  snapshotId: options.previousAnalysisRun.snapshotId,
                  status: options.previousAnalysisRun.status,
                  parserVersions: options.previousAnalysisRun.parserVersions,
                },
        }
      : {}),
    ...(options.preloadedCache !== undefined
      ? { preloadedCache: options.preloadedCache }
      : {}),
    brokerBootstrap,
    brokerAuth: brokerEnvelope,
  });

  let authConsumed = false;
  const revokeUnconsumedAuthorization = async (): Promise<void> => {
    if (authConsumed) {
      return;
    }
    try {
      await brokerAuth.revokeTaskAuthorization({
        tokenId: brokerEnvelope.claims.tokenId,
        organizationId: options.organizationId,
        taskId: options.analysisRunId,
        workloadType: "analysis",
      });
    } catch {
      // Best-effort cleanup: preserve the original error and avoid logging credentials;
      // durable expiry remains the fallback if the store is unavailable.
    }
  };

  try {
    if (useContainerRuntime) {
      const runtime = options.containerRuntime ?? new DockerContainerRuntime();
      const policy = buildDefaultContainerPolicy({
        ...(options.containerLimits?.cpuLimit !== undefined
          ? { cpuLimit: options.containerLimits.cpuLimit }
          : {}),
        memoryMb: options.containerLimits?.memoryMb ?? maxHeapMb,
        ...(options.containerLimits?.pidsLimit !== undefined
          ? { pidsLimit: options.containerLimits.pidsLimit }
          : {}),
        ...(options.containerLimits?.tmpfsMb !== undefined
          ? { tmpfsMb: options.containerLimits.tmpfsMb }
          : {}),
      });

      const containerResult = await runtime.runAnalysisContainer({
        stdinJson: JSON.stringify(buildRequest()),
        timeoutMs,
        terminationTimeoutMs,
        maxOutputBytes,
        policy,
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      });

      return await parseVerifyAndValidateSandboxOutput({
        rawStdout: containerResult.stdout,
        expected: {
          organizationId: options.organizationId,
          repositoryId: options.repositoryId,
          snapshotId: options.snapshotId,
          analysisRunId: options.analysisRunId,
          filePaths: expectedFilePaths,
        },
        limits: outputLimits,
        brokerAuth,
        issuedEnvelope: brokerEnvelope,
        allowLegacyUnauthenticatedMock: false,
        onAuthConsumed: () => {
          authConsumed = true;
        },
      });
    }

    // Non-production unit-test subprocess path (never reachable when NODE_ENV=production).
    const workerScriptPath = options.workerScriptPath ?? SANDBOX_WORKER_PATH;
    const sandboxCwd = await mkdtemp(path.join(tmpdir(), "fluxora-sandbox-"));
    let terminationConfirmed = true;
    let unconfirmedTerminationReason: string | undefined;
    let cleanupPromise: Promise<void> | undefined;

    const removeSandboxCwd = (): Promise<void> => {
      if (cleanupPromise === undefined) {
        cleanupPromise = rm(sandboxCwd, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 50,
        }).catch((cleanupError: unknown) => {
          const detail =
            cleanupError instanceof Error
              ? `${cleanupError.name}: ${cleanupError.message}`
              : String(cleanupError);
          console.warn(
            `[sandbox] failed to remove temporary working directory ${sandboxCwd}: ${detail}`,
          );
        });
      }
      return cleanupPromise;
    };

    try {
      const rawStdout = await spawnAnalysisSubprocess({
        workerScriptPath,
        sandboxCwd,
        maxHeapMb,
        timeoutMs,
        terminationTimeoutMs,
        maxOutputBytes,
        stdinJson: JSON.stringify(buildRequest()),
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
        ...(options.spawnSubprocess !== undefined
          ? { spawnSubprocess: options.spawnSubprocess }
          : {}),
        onUnconfirmedTermination: (reason) => {
          terminationConfirmed = false;
          unconfirmedTerminationReason = reason;
        },
        onConfirmedLateClose: () => removeSandboxCwd(),
      });

      return await parseVerifyAndValidateSandboxOutput({
        rawStdout,
        expected: {
          organizationId: options.organizationId,
          repositoryId: options.repositoryId,
          snapshotId: options.snapshotId,
          analysisRunId: options.analysisRunId,
          filePaths: expectedFilePaths,
        },
        limits: outputLimits,
        brokerAuth,
        issuedEnvelope: brokerEnvelope,
        allowLegacyUnauthenticatedMock:
          options.workerScriptPath !== undefined ||
          options.spawnSubprocess !== undefined,
        onAuthConsumed: () => {
          authConsumed = true;
        },
      });
    } finally {
      if (!terminationConfirmed) {
        console.warn(
          `[sandbox] skipping temporary working directory cleanup for ${sandboxCwd}: child process termination could not be confirmed (${unconfirmedTerminationReason ?? "unknown reason"})`,
        );
      } else {
        await removeSandboxCwd();
      }
    }
  } catch (error) {
    await revokeUnconsumedAuthorization();
    throw error;
  }
}

interface SpawnSubprocessParams {
  readonly workerScriptPath: string;
  readonly sandboxCwd: string;
  readonly maxHeapMb: number;
  readonly timeoutMs: number;
  readonly terminationTimeoutMs: number;
  readonly maxOutputBytes: number;
  readonly stdinJson: string;
  readonly signal?: AbortSignal;
  readonly spawnSubprocess?: typeof spawn;
  readonly onUnconfirmedTermination?: (reason: string) => void;
  readonly onConfirmedLateClose?: () => Promise<void>;
}

interface TerminationWaitResult {
  readonly confirmed: boolean;
  readonly reason?: string;
}

function waitForChildTermination(
  childClosedPromise: Promise<void>,
  terminationTimeoutMs: number,
  killFailureReason?: string,
): Promise<TerminationWaitResult> {
  return new Promise<TerminationWaitResult>((resolve) => {
    let done = false;
    const safety = setTimeout(() => {
      if (done) {
        return;
      }
      done = true;
      resolve({
        confirmed: false,
        reason:
          killFailureReason ??
          `child process did not close within ${terminationTimeoutMs}ms after termination signal`,
      });
    }, terminationTimeoutMs);
    safety.unref();

    void childClosedPromise.then(() => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(safety);
      resolve({ confirmed: true });
    });
  });
}

function terminateChildProcess(child: ChildProcess): string | undefined {
  if (child.exitCode !== null || child.signalCode !== null) {
    return undefined;
  }

  // On Windows, ChildProcess.kill("SIGKILL") maps to TerminateProcess via libuv;
  // do not assume POSIX process-group (-pid) semantics.
  try {
    const signalSent = child.kill("SIGKILL");
    if (!signalSent && child.exitCode === null && child.signalCode === null) {
      return "child.kill('SIGKILL') returned false";
    }
    return undefined;
  } catch (error) {
    if (child.exitCode !== null || child.signalCode !== null) {
      return undefined;
    }
    const detail =
      error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error);
    return `child.kill('SIGKILL') threw ${detail}`;
  }
}

function spawnAnalysisSubprocess(
  params: SpawnSubprocessParams,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (params.signal?.aborted) {
      reject(
        retryableIngestionError(
          "timeout",
          "repository analysis was cancelled or exceeded its lease",
        ),
      );
      return;
    }

    const spawnFn = params.spawnSubprocess ?? spawn;
    let child: ChildProcess;
    try {
      child = spawnFn(
        process.execPath,
        [
          "--experimental-strip-types",
          `--max-old-space-size=${params.maxHeapMb}`,
          params.workerScriptPath,
        ],
        {
          cwd: params.sandboxCwd,
          env: buildSanitizedSandboxEnv(process.env.NODE_ENV),
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        },
      );
    } catch {
      reject(
        permanentIngestionError(
          "unsafe_archive",
          "repository analysis sandbox failed to start",
          { repositoryStatus: "error" },
        ),
      );
      return;
    }

    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stderrTail = "";
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let outputExceeded = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let childClosed = false;
    let listenersCleanedUp = false;
    let childListenersDetached = false;
    let resolveChildClosed: (() => void) | undefined;
    const childClosedPromise = new Promise<void>((resClosed) => {
      resolveChildClosed = resClosed;
    });

    const onStdoutData = (chunk: Buffer): void => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > params.maxOutputBytes) {
        outputExceeded = true;
        fail(
          permanentIngestionError(
            "unsafe_archive",
            "repository analysis output exceeded the maximum allowed size",
            { repositoryStatus: "error" },
          ),
        );
        return;
      }
      stdoutChunks.push(chunk);
    };

    const onStderrData = (chunk: Buffer): void => {
      stderrBytes += chunk.length;
      if (stderrBytes > SANDBOX_MAX_STDERR_BYTES) {
        outputExceeded = true;
        fail(
          permanentIngestionError(
            "unsafe_archive",
            "repository analysis stderr exceeded the maximum allowed size",
            { repositoryStatus: "error" },
          ),
        );
        return;
      }
      // Detect V8 fatal OOM immediately: on Linux with pipe core_pattern handlers
      // (e.g. WSL /wsl-capture-crash or systemd-coredump), SIGABRT from abort()
      // can stall child process exit past timeoutMs while capturing a core dump.
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1024);
      if (
        stderrTail.includes("FATAL ERROR:") &&
        (stderrTail.includes("JavaScript heap out of memory") ||
          stderrTail.includes("Allocation failed"))
      ) {
        fail(
          permanentIngestionError(
            "unsafe_archive",
            "repository analysis sandbox ran out of memory",
            { repositoryStatus: "error" },
          ),
        );
      }
    };

    const onStdinError = (): void => {
      // Child may exit before consuming all stdin; close handler will report status.
    };

    const cleanup = (): void => {
      if (listenersCleanedUp) {
        return;
      }
      listenersCleanedUp = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      params.signal?.removeEventListener("abort", onAbort);
      child.stdout?.removeListener("data", onStdoutData);
      child.stderr?.removeListener("data", onStderrData);
      child.stdin?.removeListener("error", onStdinError);
    };

    const detachChildListeners = (): void => {
      if (childListenersDetached) {
        return;
      }
      childListenersDetached = true;
      child.removeListener("close", onClose);
      child.removeListener("error", onError);
    };

    const markChildClosed = (): void => {
      if (!childClosed) {
        childClosed = true;
        detachChildListeners();
        resolveChildClosed?.();
      }
    };

    const fail = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      const killFailureReason = terminateChildProcess(child);
      if (killFailureReason !== undefined) {
        console.warn(
          `[sandbox] failed to terminate child process${child.pid !== undefined ? ` (pid=${child.pid})` : ""}: ${killFailureReason}`,
        );
      }
      void waitForChildTermination(
        childClosedPromise,
        params.terminationTimeoutMs,
        killFailureReason,
      ).then((termination) => {
        if (!termination.confirmed) {
          // Retain the close listener so a late child exit still triggers deferred cleanup.
          params.onUnconfirmedTermination?.(
            termination.reason ?? "child process termination unconfirmed",
          );
          void childClosedPromise.then(() => {
            void params.onConfirmedLateClose?.();
          });
        }
        reject(err);
      });
    };

    const onAbort = (): void => {
      aborted = true;
      fail(
        retryableIngestionError(
          "timeout",
          "repository analysis was cancelled or exceeded its lease",
        ),
      );
    };

    const onError = (): void => {
      if (child.pid === undefined) {
        markChildClosed();
      }
      fail(
        permanentIngestionError(
          "unsafe_archive",
          "repository analysis sandbox failed to start",
          { repositoryStatus: "error" },
        ),
      );
    };

    const onClose = (
      code: number | null,
      signalName: NodeJS.Signals | null,
    ): void => {
      markChildClosed();
      if (settled) {
        return;
      }
      settled = true;
      cleanup();

      if (timedOut || aborted) {
        reject(
          retryableIngestionError(
            "timeout",
            "repository analysis exceeded the configured time limit",
          ),
        );
        return;
      }

      if (outputExceeded) {
        reject(
          permanentIngestionError(
            "unsafe_archive",
            "repository analysis output exceeded the maximum allowed size",
            { repositoryStatus: "error" },
          ),
        );
        return;
      }

      const stdoutText = Buffer.concat(stdoutChunks).toString("utf8");
      if (code !== 0) {
        reject(
          permanentIngestionError(
            "unsafe_archive",
            `repository analysis sandbox exited abnormally (code=${code ?? "null"}, signal=${signalName ?? "none"})`,
            { repositoryStatus: "error" },
          ),
        );
        return;
      }

      resolve(stdoutText);
    };

    params.signal?.addEventListener("abort", onAbort, { once: true });

    if (params.signal?.aborted) {
      onAbort();
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      fail(
        retryableIngestionError(
          "timeout",
          "repository analysis exceeded the configured time limit",
        ),
      );
    }, params.timeoutMs);

    child.stdout?.on("data", onStdoutData);
    child.stderr?.on("data", onStderrData);
    child.on("error", onError);
    child.once("close", onClose);
    child.stdin?.on("error", onStdinError);
    child.stdin?.end(params.stdinJson, "utf8");
  });
}

interface SandboxExpectedScope {
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly snapshotId: string;
  readonly analysisRunId: string;
  readonly filePaths: ReadonlySet<string>;
}

interface SandboxOutputLimits {
  readonly maxNodes: number;
  readonly maxEdges: number;
  readonly maxEvidence: number;
  readonly maxFiles: number;
  readonly maxNestedItems: number;
  readonly maxAstNodes: number;
  readonly maxAstDepth: number;
}

const MAX_PARSER_VERSION_ENTRIES = 64;

const VALID_GRAPH_NODE_TYPES = new Set<string>(GraphNodeTypes);
const VALID_GRAPH_EDGE_TYPES = new Set<string>(GraphEdgeTypes);
const VALID_GRAPH_EDGE_PROVENANCES = new Set<string>(GraphEdgeProvenances);
const VALID_SYMBOL_KINDS = new Set<string>(RepositorySymbolKinds);
const VALID_MODULE_REF_KINDS = new Set<string>(RepositoryModuleReferenceKinds);
const VALID_MODULE_IMPORT_KINDS = new Set<string>(RepositoryModuleImportKinds);
const VALID_MODULE_RESOLUTION_STATUSES = new Set<string>(
  RepositoryModuleResolutionStatuses,
);
const VALID_ROUTE_FRAMEWORKS = new Set<string>(RepositoryRouteFrameworks);
const VALID_ROUTE_TYPES = new Set<string>(RepositoryRouteTypes);
const VALID_HTTP_METHODS = new Set<string>(RepositoryHttpMethods);
const VALID_EVENT_ROLES = new Set<string>(RepositoryEventPatternRoles);
const VALID_EVENT_FAMILIES = new Set<string>(RepositoryEventPatternFamilies);
const VALID_EVENT_METHOD_SHAPES = new Set<string>(RepositoryEventMethodShapes);
const VALID_EVENT_STATUSES = new Set<string>(RepositoryEventIdentifierStatuses);
const VALID_DATABASE_FAMILIES = new Set<string>(RepositoryDatabaseFamilies);
const VALID_DATABASE_OPERATIONS = new Set<string>(RepositoryDatabaseOperations);
const VALID_DATABASE_STATUSES = new Set<string>(
  RepositoryDatabaseResolutionStatuses,
);
const VALID_EXPORT_RESOLUTION_STATUSES = new Set<string>(
  NormalizedExportResolutionStatuses,
);
const VALID_TREE_SITTER_LANGUAGES = new Set<string>([
  ...SupportedLanguages,
  "unsupported",
]);
const VALID_STRUCTURAL_UNIT_KINDS = new Set<string>([
  "json_property",
  "css_rule",
  "html_element",
  "markdown_heading",
  "code_block",
  "generic_node",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isConfidence(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
  );
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!isPlainObject(value)) {
    return false;
  }
  return Object.values(value).every((v) => typeof v === "string");
}

function isSafeRelativeFilePath(value: unknown): value is string {
  if (!isNonEmptyString(value)) {
    return false;
  }
  if (value.includes("\0") || value.includes("\\") || value.startsWith("/")) {
    return false;
  }
  return !value
    .split("/")
    .some((segment) => segment.length === 0 || segment === "." || segment === "..");
}

function isExpectedFilePath(
  value: unknown,
  expected: SandboxExpectedScope,
  allowUnknown = false,
): value is string {
  if (allowUnknown && value === "unknown") {
    return true;
  }
  return isSafeRelativeFilePath(value) && expected.filePaths.has(value);
}

function hasValidOptionalScopeFields(
  record: Record<string, unknown>,
  expected: SandboxExpectedScope,
): boolean {
  if (
    record["repositoryId"] !== undefined &&
    record["repositoryId"] !== expected.repositoryId
  ) {
    return false;
  }
  if (
    record["snapshotId"] !== undefined &&
    record["snapshotId"] !== expected.snapshotId
  ) {
    return false;
  }
  return true;
}

function hasValidScopedMetadata(
  metadata: unknown,
  expected: SandboxExpectedScope,
): boolean {
  if (metadata === undefined) {
    return true;
  }
  if (!isPlainObject(metadata)) {
    return false;
  }
  if (
    metadata["organizationId"] !== undefined &&
    metadata["organizationId"] !== expected.organizationId
  ) {
    return false;
  }
  if (
    metadata["analysisRunId"] !== undefined &&
    metadata["analysisRunId"] !== expected.analysisRunId
  ) {
    return false;
  }
  return hasValidOptionalScopeFields(metadata, expected);
}

function isInStringSet(value: unknown, allowed: ReadonlySet<string>): value is string {
  return typeof value === "string" && allowed.has(value);
}

function isSeverity(value: unknown): value is "error" | "warning" {
  return value === "error" || value === "warning";
}

function isValidSourcePosition(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    isNonNegInt(value["line"]) &&
    isNonNegInt(value["column"]) &&
    isNonNegInt(value["offset"])
  );
}

function isValidSourceLocation(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    isValidSourcePosition(value["start"]) &&
    isValidSourcePosition(value["end"])
  );
}

function isValidOptionalTypedArray(
  obj: Record<string, unknown>,
  key: string,
  maxLength: number,
  validateElement: (item: unknown) => boolean,
): boolean {
  const val = obj[key];
  if (val === undefined) {
    return true;
  }
  return (
    Array.isArray(val) &&
    val.length <= maxLength &&
    val.every((item) => validateElement(item))
  );
}

function isValidRequiredTypedArray(
  val: unknown,
  maxLength: number,
  validateElement: (item: unknown) => boolean,
): boolean {
  return (
    Array.isArray(val) &&
    val.length <= maxLength &&
    val.every((item) => validateElement(item))
  );
}

function isValidEvidenceRecord(
  value: unknown,
  expected: SandboxExpectedScope,
  options?: {
    readonly requiredSubjectType?: "graph_node" | "graph_edge";
    readonly requiredSubjectId?: string;
    readonly allowUnknownFilePath?: boolean;
  },
): value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    return false;
  }
  if (
    !isNonEmptyString(value["id"]) ||
    value["organizationId"] !== expected.organizationId ||
    value["analysisRunId"] !== expected.analysisRunId ||
    !hasValidOptionalScopeFields(value, expected) ||
    !isNonEmptyString(value["subjectType"]) ||
    !isNonEmptyString(value["subjectId"]) ||
    !isNonEmptyString(value["relationshipDescription"])
  ) {
    return false;
  }

  const subjectType = value["subjectType"];
  if (
    options?.requiredSubjectType !== undefined &&
    subjectType !== options.requiredSubjectType
  ) {
    return false;
  }
  if (
    options?.requiredSubjectId !== undefined &&
    value["subjectId"] !== options.requiredSubjectId
  ) {
    return false;
  }

  const allowUnknown =
    options?.allowUnknownFilePath ?? subjectType === "graph_edge";
  if (!isExpectedFilePath(value["filePath"], expected, allowUnknown)) {
    return false;
  }

  if (
    value["symbolId"] !== undefined &&
    value["symbolId"] !== null &&
    typeof value["symbolId"] !== "string"
  ) {
    return false;
  }
  for (const posField of [
    "lineStart",
    "lineEnd",
    "columnStart",
    "columnEnd",
  ] as const) {
    const fieldVal = value[posField];
    if (
      fieldVal !== undefined &&
      fieldVal !== null &&
      !isNonNegInt(fieldVal)
    ) {
      return false;
    }
  }
  if (value["confidence"] !== undefined && !isConfidence(value["confidence"])) {
    return false;
  }
  if (!hasValidScopedMetadata(value["metadata"], expected)) {
    return false;
  }
  return true;
}

function isValidNodeRecord(
  value: unknown,
  expected: SandboxExpectedScope,
): value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    return false;
  }
  const id = value["id"];
  if (
    !isNonEmptyString(id) ||
    value["organizationId"] !== expected.organizationId ||
    value["analysisRunId"] !== expected.analysisRunId ||
    !hasValidOptionalScopeFields(value, expected) ||
    !isNonEmptyString(value["canonicalId"]) ||
    !isInStringSet(value["nodeType"], VALID_GRAPH_NODE_TYPES) ||
    !isNonEmptyString(value["name"])
  ) {
    return false;
  }
  if (
    value["path"] !== undefined &&
    value["path"] !== null &&
    !isExpectedFilePath(value["path"], expected, false)
  ) {
    return false;
  }
  if (!hasValidScopedMetadata(value["metadata"], expected)) {
    return false;
  }
  if (value["confidence"] !== undefined && !isConfidence(value["confidence"])) {
    return false;
  }
  if (
    value["evidence"] !== undefined &&
    !isValidEvidenceRecord(value["evidence"], expected, {
      requiredSubjectType: "graph_node",
      requiredSubjectId: id,
      allowUnknownFilePath: false,
    })
  ) {
    return false;
  }
  return true;
}

function isValidEdgeRecord(
  value: unknown,
  expected: SandboxExpectedScope,
): value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    return false;
  }
  const id = value["id"];
  if (
    !isNonEmptyString(id) ||
    value["organizationId"] !== expected.organizationId ||
    value["analysisRunId"] !== expected.analysisRunId ||
    !hasValidOptionalScopeFields(value, expected) ||
    !isNonEmptyString(value["sourceNodeId"]) ||
    !isNonEmptyString(value["targetNodeId"]) ||
    !isInStringSet(value["edgeType"], VALID_GRAPH_EDGE_TYPES)
  ) {
    return false;
  }
  if (
    value["canonicalId"] !== undefined &&
    value["canonicalId"] !== null &&
    !isNonEmptyString(value["canonicalId"])
  ) {
    return false;
  }
  if (!hasValidScopedMetadata(value["metadata"], expected)) {
    return false;
  }
  if (value["confidence"] !== undefined && !isConfidence(value["confidence"])) {
    return false;
  }
  if (
    value["provenance"] !== undefined &&
    !isInStringSet(value["provenance"], VALID_GRAPH_EDGE_PROVENANCES)
  ) {
    return false;
  }
  if (
    value["evidence"] !== undefined &&
    !isValidEvidenceRecord(value["evidence"], expected, {
      requiredSubjectType: "graph_edge",
      requiredSubjectId: id,
      allowUnknownFilePath: true,
    })
  ) {
    return false;
  }
  return true;
}

function isValidSymbolExportInfo(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  if (
    typeof value["isExported"] !== "boolean" ||
    typeof value["isDefaultExport"] !== "boolean"
  ) {
    return false;
  }
  if (
    value["exportName"] !== undefined &&
    typeof value["exportName"] !== "string"
  ) {
    return false;
  }
  return true;
}

function isValidSymbolExtraction(
  value: unknown,
  expected: SandboxExpectedScope,
  maxNestedItems: number,
  expectedFileKey?: string,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const relativePath = value["relativePath"];
  if (!isExpectedFilePath(relativePath, expected, false)) {
    return false;
  }
  if (expectedFileKey !== undefined && relativePath !== expectedFileKey) {
    return false;
  }
  const symbols = value["symbols"];
  const diagnostics = value["diagnostics"];
  if (
    !Array.isArray(symbols) ||
    symbols.length > maxNestedItems ||
    !Array.isArray(diagnostics) ||
    diagnostics.length > maxNestedItems
  ) {
    return false;
  }
  for (const sym of symbols) {
    if (
      !isPlainObject(sym) ||
      !isNonEmptyString(sym["id"]) ||
      !isNonEmptyString(sym["name"]) ||
      !isInStringSet(sym["kind"], VALID_SYMBOL_KINDS) ||
      sym["relativePath"] !== relativePath ||
      !isValidSourceLocation(sym["location"]) ||
      !isValidSymbolExportInfo(sym["exported"])
    ) {
      return false;
    }
  }
  for (const diag of diagnostics) {
    if (
      !isPlainObject(diag) ||
      !isNonEmptyString(diag["message"]) ||
      !isSeverity(diag["severity"]) ||
      (diag["line"] !== undefined && !isNonNegInt(diag["line"])) ||
      (diag["column"] !== undefined && !isNonNegInt(diag["column"])) ||
      (diag["code"] !== undefined && !isNonNegInt(diag["code"]))
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Validates the documented `TreeSitterSyntaxNodeInfo` root summary contract
 * (`type`, optional `textSnippet`, `range`, `childCount`, optional `isError`).
 * Rejects undeclared nested `children` payloads because the shared-types
 * contract and production parser emit only a flat root summary.
 */
function isValidTreeSitterSyntaxNodeInfo(
  node: unknown,
  maxAstNodes: number,
): boolean {
  if (
    !isPlainObject(node) ||
    !isNonEmptyString(node["type"]) ||
    (node["textSnippet"] !== undefined && typeof node["textSnippet"] !== "string") ||
    !isValidSourceLocation(node["range"]) ||
    !isNonNegInt(node["childCount"]) ||
    node["childCount"] > maxAstNodes ||
    (node["isError"] !== undefined && typeof node["isError"] !== "boolean") ||
    Object.prototype.hasOwnProperty.call(node, "children")
  ) {
    return false;
  }
  return true;
}

function isValidStructuralUnit(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  if (
    !isInStringSet(value["kind"], VALID_STRUCTURAL_UNIT_KINDS) ||
    typeof value["name"] !== "string" ||
    !isValidSourceLocation(value["range"]) ||
    (value["detail"] !== undefined && typeof value["detail"] !== "string")
  ) {
    return false;
  }
  return true;
}

function isValidTreeSitterResult(
  value: unknown,
  expected: SandboxExpectedScope,
  limits: Pick<SandboxOutputLimits, "maxNestedItems" | "maxAstNodes" | "maxAstDepth">,
  expectedFileKey?: string,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const relativePath = value["relativePath"];
  if (!isExpectedFilePath(relativePath, expected, false)) {
    return false;
  }
  if (expectedFileKey !== undefined && relativePath !== expectedFileKey) {
    return false;
  }
  if (
    !isNonEmptyString(value["id"]) ||
    !isInStringSet(value["language"], VALID_TREE_SITTER_LANGUAGES) ||
    !isNonEmptyString(value["parserUsed"]) ||
    typeof value["success"] !== "boolean" ||
    typeof value["usedFallback"] !== "boolean"
  ) {
    return false;
  }
  const diagnostics = value["diagnostics"];
  if (!Array.isArray(diagnostics) || diagnostics.length > limits.maxNestedItems) {
    return false;
  }
  for (const diag of diagnostics) {
    if (
      !isPlainObject(diag) ||
      !isNonEmptyString(diag["message"]) ||
      !isSeverity(diag["severity"]) ||
      (diag["line"] !== undefined && !isNonNegInt(diag["line"])) ||
      (diag["column"] !== undefined && !isNonNegInt(diag["column"]))
    ) {
      return false;
    }
  }
  if (
    value["rootNode"] !== undefined &&
    !isValidTreeSitterSyntaxNodeInfo(value["rootNode"], limits.maxAstNodes)
  ) {
    return false;
  }
  if (value["genericStructure"] !== undefined) {
    const gs = value["genericStructure"];
    if (
      !isPlainObject(gs) ||
      !isNonEmptyString(gs["rootNodeType"]) ||
      !isNonNegInt(gs["totalNodeCount"]) ||
      gs["totalNodeCount"] > limits.maxAstNodes ||
      !isValidRequiredTypedArray(
        gs["structuralUnits"],
        limits.maxNestedItems,
        isValidStructuralUnit,
      )
    ) {
      return false;
    }
  }
  return true;
}

function isValidModuleImportedName(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  if (
    !isNonEmptyString(value["name"]) ||
    (value["alias"] !== undefined && !isNonEmptyString(value["alias"])) ||
    (value["isTypeOnly"] !== undefined && typeof value["isTypeOnly"] !== "boolean")
  ) {
    return false;
  }
  return true;
}

function isValidRawModuleReference(
  value: unknown,
  maxNestedItems: number,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  if (
    value["specifier"] !== null &&
    typeof value["specifier"] !== "string"
  ) {
    return false;
  }
  if (
    !isInStringSet(value["referenceKind"], VALID_MODULE_REF_KINDS) ||
    !isInStringSet(value["importKind"], VALID_MODULE_IMPORT_KINDS) ||
    !isValidRequiredTypedArray(
      value["names"],
      maxNestedItems,
      isValidModuleImportedName,
    ) ||
    !isValidSourceLocation(value["location"])
  ) {
    return false;
  }
  return true;
}

function isValidModuleGraphDiagnostic(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isSafeRelativeFilePath(value["file"]) &&
    isNonEmptyString(value["message"]) &&
    isSeverity(value["severity"]) &&
    (value["line"] === undefined || isNonNegInt(value["line"])) &&
    (value["column"] === undefined || isNonNegInt(value["column"])) &&
    (value["code"] === undefined || isNonNegInt(value["code"]))
  );
}

function isValidPathScopedDiagnostic(
  value: unknown,
  expected: SandboxExpectedScope,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isExpectedFilePath(value["filePath"], expected, false) &&
    isNonEmptyString(value["message"]) &&
    isSeverity(value["severity"]) &&
    (value["line"] === undefined || isNonNegInt(value["line"])) &&
    (value["column"] === undefined || isNonNegInt(value["column"]))
  );
}

function isValidModuleReferenceRecord(
  value: unknown,
  expected: SandboxExpectedScope,
  maxNestedItems: number,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["id"]) &&
    isExpectedFilePath(value["sourceFile"], expected, false) &&
    typeof value["specifier"] === "string" &&
    isInStringSet(value["referenceKind"], VALID_MODULE_REF_KINDS) &&
    isInStringSet(value["importKind"], VALID_MODULE_IMPORT_KINDS) &&
    isValidRequiredTypedArray(
      value["names"],
      maxNestedItems,
      isValidModuleImportedName,
    ) &&
    isValidSourceLocation(value["location"]) &&
    isInStringSet(value["resolutionStatus"], VALID_MODULE_RESOLUTION_STATUSES) &&
    (value["targetFile"] === undefined ||
      isExpectedFilePath(value["targetFile"], expected, false)) &&
    (value["isTypeOnly"] === undefined || typeof value["isTypeOnly"] === "boolean")
  );
}

function isValidModuleEdgeRecord(
  value: unknown,
  expected: SandboxExpectedScope,
  maxNestedItems: number,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["id"]) &&
    isExpectedFilePath(value["sourceFile"], expected, false) &&
    (value["targetFile"] === undefined ||
      isExpectedFilePath(value["targetFile"], expected, false)) &&
    isInStringSet(value["edgeKind"], VALID_MODULE_REF_KINDS) &&
    isInStringSet(value["importKind"], VALID_MODULE_IMPORT_KINDS) &&
    typeof value["specifier"] === "string" &&
    isValidRequiredTypedArray(
      value["names"],
      maxNestedItems,
      isValidModuleImportedName,
    ) &&
    isValidSourceLocation(value["location"]) &&
    isInStringSet(value["resolutionStatus"], VALID_MODULE_RESOLUTION_STATUSES) &&
    (value["isTypeOnly"] === undefined || typeof value["isTypeOnly"] === "boolean")
  );
}

function isValidApiRouteRecord(
  value: unknown,
  expected: SandboxExpectedScope,
  maxNestedItems: number,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["id"]) &&
    isInStringSet(value["framework"], VALID_ROUTE_FRAMEWORKS) &&
    isInStringSet(value["routeType"], VALID_ROUTE_TYPES) &&
    isExpectedFilePath(value["filePath"], expected, false) &&
    typeof value["routePath"] === "string" &&
    isValidRequiredTypedArray(value["httpMethods"], maxNestedItems, (m) =>
      isInStringSet(m, VALID_HTTP_METHODS),
    ) &&
    (value["symbolName"] === undefined || typeof value["symbolName"] === "string") &&
    isValidSourceLocation(value["sourceLocation"]) &&
    typeof value["evidence"] === "string"
  );
}

function isValidExpressRouteEntry(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isInStringSet(value["method"], VALID_HTTP_METHODS) &&
    (value["path"] === null || typeof value["path"] === "string") &&
    isValidSourceLocation(value["sourceLocation"]) &&
    typeof value["evidence"] === "string"
  );
}

function isValidExpressRouterRecord(
  value: unknown,
  expected: SandboxExpectedScope,
  maxNestedItems: number,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["id"]) &&
    isExpectedFilePath(value["filePath"], expected, false) &&
    (value["routerSymbol"] === undefined ||
      typeof value["routerSymbol"] === "string") &&
    isValidRequiredTypedArray(
      value["routes"],
      maxNestedItems,
      isValidExpressRouteEntry,
    ) &&
    (value["mountPath"] === null || typeof value["mountPath"] === "string") &&
    isValidSourceLocation(value["sourceLocation"]) &&
    typeof value["evidence"] === "string"
  );
}

function isValidEventPatternDetails(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    (value["eventName"] === null || typeof value["eventName"] === "string") &&
    isInStringSet(value["status"], VALID_EVENT_STATUSES) &&
    (value["routingKey"] === undefined ||
      value["routingKey"] === null ||
      typeof value["routingKey"] === "string") &&
    (value["exchange"] === undefined ||
      value["exchange"] === null ||
      typeof value["exchange"] === "string") &&
    (value["handlerSymbol"] === undefined ||
      typeof value["handlerSymbol"] === "string") &&
    (value["receiverSymbol"] === undefined ||
      typeof value["receiverSymbol"] === "string")
  );
}

function isValidEventPatternRecord(
  value: unknown,
  expected: SandboxExpectedScope,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["id"]) &&
    isInStringSet(value["role"], VALID_EVENT_ROLES) &&
    isInStringSet(value["family"], VALID_EVENT_FAMILIES) &&
    isInStringSet(value["methodShape"], VALID_EVENT_METHOD_SHAPES) &&
    isExpectedFilePath(value["filePath"], expected, false) &&
    isValidEventPatternDetails(value["details"]) &&
    isValidSourceLocation(value["sourceLocation"]) &&
    typeof value["evidence"] === "string"
  );
}

function isValidDatabaseReferenceDetails(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    (value["resourceName"] === null ||
      typeof value["resourceName"] === "string") &&
    isInStringSet(value["status"], VALID_DATABASE_STATUSES) &&
    (value["receiverSymbol"] === undefined ||
      typeof value["receiverSymbol"] === "string")
  );
}

function isValidDatabaseReferenceRecord(
  value: unknown,
  expected: SandboxExpectedScope,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["id"]) &&
    isInStringSet(value["family"], VALID_DATABASE_FAMILIES) &&
    isInStringSet(value["operation"], VALID_DATABASE_OPERATIONS) &&
    isNonEmptyString(value["methodShape"]) &&
    isExpectedFilePath(value["filePath"], expected, false) &&
    isValidDatabaseReferenceDetails(value["details"]) &&
    isValidSourceLocation(value["sourceLocation"]) &&
    typeof value["evidence"] === "string"
  );
}

function isValidNormalizedAlias(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["exportName"]) &&
    isSafeRelativeFilePath(value["exportingFile"]) &&
    (value["importKind"] === undefined ||
      isInStringSet(value["importKind"], VALID_MODULE_IMPORT_KINDS)) &&
    (value["location"] === undefined || isValidSourceLocation(value["location"]))
  );
}

function isValidNormalizedProvenance(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["detector"]) &&
    isNonEmptyString(value["sourceId"]) &&
    isSafeRelativeFilePath(value["sourceFile"])
  );
}

function isValidNormalizedSymbolRecord(
  value: unknown,
  expected: SandboxExpectedScope,
  maxNestedItems: number,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["canonicalId"]) &&
    isNonEmptyString(value["name"]) &&
    isInStringSet(value["kind"], VALID_SYMBOL_KINDS) &&
    isExpectedFilePath(value["relativePath"], expected, false) &&
    isValidSourceLocation(value["location"]) &&
    isValidSymbolExportInfo(value["exported"]) &&
    (value["parentSymbolId"] === undefined ||
      isNonEmptyString(value["parentSymbolId"])) &&
    (value["parentName"] === undefined || typeof value["parentName"] === "string") &&
    (value["metadata"] === undefined || isPlainObject(value["metadata"])) &&
    isValidRequiredTypedArray(
      value["aliases"],
      maxNestedItems,
      isValidNormalizedAlias,
    ) &&
    isValidRequiredTypedArray(
      value["provenance"],
      maxNestedItems,
      isValidNormalizedProvenance,
    )
  );
}

function isValidNormalizedRouteRecord(
  value: unknown,
  expected: SandboxExpectedScope,
  maxNestedItems: number,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["canonicalId"]) &&
    isInStringSet(value["framework"], VALID_ROUTE_FRAMEWORKS) &&
    isInStringSet(value["routeType"], VALID_ROUTE_TYPES) &&
    isExpectedFilePath(value["filePath"], expected, false) &&
    typeof value["routePath"] === "string" &&
    isValidRequiredTypedArray(value["httpMethods"], maxNestedItems, (m) =>
      isInStringSet(m, VALID_HTTP_METHODS),
    ) &&
    (value["symbolName"] === undefined || typeof value["symbolName"] === "string") &&
    (value["canonicalSymbolId"] === undefined ||
      isNonEmptyString(value["canonicalSymbolId"])) &&
    isValidSourceLocation(value["sourceLocation"]) &&
    typeof value["evidence"] === "string"
  );
}

function isValidNormalizedEventPatternRecord(
  value: unknown,
  expected: SandboxExpectedScope,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["canonicalId"]) &&
    isInStringSet(value["role"], VALID_EVENT_ROLES) &&
    isInStringSet(value["family"], VALID_EVENT_FAMILIES) &&
    isInStringSet(value["methodShape"], VALID_EVENT_METHOD_SHAPES) &&
    isExpectedFilePath(value["filePath"], expected, false) &&
    isValidEventPatternDetails(value["details"]) &&
    (value["canonicalSymbolId"] === undefined ||
      isNonEmptyString(value["canonicalSymbolId"])) &&
    isValidSourceLocation(value["sourceLocation"]) &&
    typeof value["evidence"] === "string"
  );
}

function isValidNormalizedDatabaseReferenceRecord(
  value: unknown,
  expected: SandboxExpectedScope,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["canonicalId"]) &&
    isInStringSet(value["family"], VALID_DATABASE_FAMILIES) &&
    isInStringSet(value["operation"], VALID_DATABASE_OPERATIONS) &&
    isNonEmptyString(value["methodShape"]) &&
    isExpectedFilePath(value["filePath"], expected, false) &&
    isValidDatabaseReferenceDetails(value["details"]) &&
    (value["canonicalSymbolId"] === undefined ||
      isNonEmptyString(value["canonicalSymbolId"])) &&
    isValidSourceLocation(value["sourceLocation"]) &&
    typeof value["evidence"] === "string"
  );
}

function isValidNormalizedModuleEdgeRecord(
  value: unknown,
  expected: SandboxExpectedScope,
  maxNestedItems: number,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isNonEmptyString(value["canonicalId"]) &&
    isExpectedFilePath(value["sourceFile"], expected, false) &&
    (value["targetFile"] === undefined ||
      isExpectedFilePath(value["targetFile"], expected, false)) &&
    isInStringSet(value["edgeKind"], VALID_MODULE_REF_KINDS) &&
    isInStringSet(value["importKind"], VALID_MODULE_IMPORT_KINDS) &&
    typeof value["specifier"] === "string" &&
    isValidRequiredTypedArray(
      value["names"],
      maxNestedItems,
      isValidModuleImportedName,
    ) &&
    isValidSourceLocation(value["location"]) &&
    isInStringSet(value["resolutionStatus"], VALID_MODULE_RESOLUTION_STATUSES) &&
    (value["isTypeOnly"] === undefined ||
      typeof value["isTypeOnly"] === "boolean") &&
    (value["resolvedSymbolIds"] === undefined ||
      isValidRequiredTypedArray(
        value["resolvedSymbolIds"],
        maxNestedItems,
        isNonEmptyString,
      ))
  );
}

function isValidNormalizedExportResolutionRecord(
  value: unknown,
  expected: SandboxExpectedScope,
  maxNestedItems: number,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isExpectedFilePath(value["exportingFile"], expected, false) &&
    isNonEmptyString(value["exportName"]) &&
    (value["canonicalSymbolId"] === undefined ||
      isNonEmptyString(value["canonicalSymbolId"])) &&
    (value["canonicalFile"] === undefined ||
      isExpectedFilePath(value["canonicalFile"], expected, false)) &&
    typeof value["isReExport"] === "boolean" &&
    isInStringSet(value["status"], VALID_EXPORT_RESOLUTION_STATUSES) &&
    isValidRequiredTypedArray(
      value["resolutionChain"],
      maxNestedItems,
      (entry) => typeof entry === "string",
    ) &&
    (value["reason"] === undefined || typeof value["reason"] === "string")
  );
}

function isValidCachedFileEntry(
  value: unknown,
  fileKey: string,
  expected: SandboxExpectedScope,
  limits: SandboxOutputLimits,
): boolean {
  if (!isPlainObject(value) || !isNonEmptyString(value["sha256"])) {
    return false;
  }

  if (
    value["symbolExtraction"] !== null &&
    !isValidSymbolExtraction(
      value["symbolExtraction"],
      expected,
      limits.maxNestedItems,
      fileKey,
    )
  ) {
    return false;
  }

  if (
    !isValidRequiredTypedArray(
      value["rawModuleReferences"],
      limits.maxNestedItems,
      (ref) => isValidRawModuleReference(ref, limits.maxNestedItems),
    )
  ) {
    return false;
  }

  if (
    !isValidRequiredTypedArray(
      value["moduleParseDiagnostics"],
      limits.maxNestedItems,
      isValidModuleGraphDiagnostic,
    )
  ) {
    return false;
  }

  const routeDet = value["routeDetection"];
  if (
    !isPlainObject(routeDet) ||
    !isValidRequiredTypedArray(routeDet["routes"], limits.maxNestedItems, (r) =>
      isValidApiRouteRecord(r, expected, limits.maxNestedItems),
    ) ||
    !isValidRequiredTypedArray(
      routeDet["routers"],
      limits.maxNestedItems,
      (r) => isValidExpressRouterRecord(r, expected, limits.maxNestedItems),
    ) ||
    !isValidRequiredTypedArray(
      routeDet["diagnostics"],
      limits.maxNestedItems,
      (d) => isValidPathScopedDiagnostic(d, expected),
    )
  ) {
    return false;
  }

  const eventDet = value["eventDetection"];
  if (
    !isPlainObject(eventDet) ||
    !isValidRequiredTypedArray(
      eventDet["producers"],
      limits.maxNestedItems,
      (p) => isValidEventPatternRecord(p, expected),
    ) ||
    !isValidRequiredTypedArray(
      eventDet["consumers"],
      limits.maxNestedItems,
      (c) => isValidEventPatternRecord(c, expected),
    ) ||
    !isValidRequiredTypedArray(
      eventDet["diagnostics"],
      limits.maxNestedItems,
      (d) => isValidPathScopedDiagnostic(d, expected),
    )
  ) {
    return false;
  }

  const dbDet = value["databaseDetection"];
  if (
    !isPlainObject(dbDet) ||
    !isValidRequiredTypedArray(
      dbDet["references"],
      limits.maxNestedItems,
      (r) => isValidDatabaseReferenceRecord(r, expected),
    ) ||
    !isValidRequiredTypedArray(
      dbDet["diagnostics"],
      limits.maxNestedItems,
      (d) => isValidPathScopedDiagnostic(d, expected),
    )
  ) {
    return false;
  }

  if (
    value["treeSitterResult"] !== null &&
    !isValidTreeSitterResult(
      value["treeSitterResult"],
      expected,
      limits,
      fileKey,
    )
  ) {
    return false;
  }

  return true;
}

function isValidCacheArtifact(
  value: unknown,
  expected: SandboxExpectedScope,
  limits: SandboxOutputLimits,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  if (
    value["schemaVersion"] !== INCREMENTAL_CACHE_SCHEMA_VERSION ||
    value["organizationId"] !== expected.organizationId ||
    value["repositoryId"] !== expected.repositoryId ||
    value["snapshotId"] !== expected.snapshotId ||
    value["analysisRunId"] !== expected.analysisRunId ||
    !isNonEmptyString(value["globalConfigHash"]) ||
    !isStringRecord(value["parserVersions"]) ||
    Object.keys(value["parserVersions"] as Record<string, unknown>).length >
      MAX_PARSER_VERSION_ENTRIES ||
    !isStringRecord(value["fileHashes"])
  ) {
    return false;
  }

  const fileHashes = value["fileHashes"] as Record<string, string>;
  const fileHashEntries = Object.entries(fileHashes);
  if (fileHashEntries.length > limits.maxFiles) {
    return false;
  }
  for (const [filePath, hash] of fileHashEntries) {
    if (!isExpectedFilePath(filePath, expected, false) || !isNonEmptyString(hash)) {
      return false;
    }
  }

  const reverseDeps = value["reverseDependencies"];
  if (
    !isPlainObject(reverseDeps) ||
    Object.keys(reverseDeps).length > limits.maxFiles
  ) {
    return false;
  }
  const maxReverseDepsPerFile = Math.min(limits.maxFiles, limits.maxNestedItems);
  for (const [targetPath, deps] of Object.entries(reverseDeps)) {
    if (
      !isExpectedFilePath(targetPath, expected, false) ||
      !Array.isArray(deps) ||
      deps.length > maxReverseDepsPerFile ||
      !deps.every((d) => isExpectedFilePath(d, expected, false))
    ) {
      return false;
    }
  }

  const files = value["files"];
  if (!isPlainObject(files) || Object.keys(files).length > limits.maxFiles) {
    return false;
  }
  for (const [fileKey, entry] of Object.entries(files)) {
    if (
      !isExpectedFilePath(fileKey, expected, false) ||
      !isValidCachedFileEntry(entry, fileKey, expected, limits)
    ) {
      return false;
    }
  }

  return true;
}

function isValidGraphProjection(
  value: unknown,
  expected: SandboxExpectedScope,
  limits: SandboxOutputLimits,
): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  const nodes = value["nodes"];
  const edges = value["edges"];
  const evidence = value["evidence"];
  const statistics = value["statistics"];
  if (
    !Array.isArray(nodes) ||
    !Array.isArray(edges) ||
    !Array.isArray(evidence) ||
    !isPlainObject(statistics)
  ) {
    return false;
  }
  if (
    nodes.length > limits.maxNodes ||
    edges.length > limits.maxEdges ||
    evidence.length > limits.maxEvidence
  ) {
    return false;
  }

  const nodeIds = new Set<string>();
  const canonicalNodeIds = new Set<string>();
  let symbolNodesCount = 0;
  let moduleNodesCount = 0;
  let routeNodesCount = 0;
  let eventNodesCount = 0;
  let databaseNodesCount = 0;

  for (const node of nodes) {
    if (!isValidNodeRecord(node, expected)) {
      return false;
    }
    const nodeId = node["id"];
    const canonicalId = node["canonicalId"];
    const nodeType = node["nodeType"];
    if (
      !isNonEmptyString(nodeId) ||
      !isNonEmptyString(canonicalId) ||
      !isNonEmptyString(nodeType) ||
      nodeIds.has(nodeId) ||
      canonicalNodeIds.has(canonicalId)
    ) {
      return false;
    }
    nodeIds.add(nodeId);
    canonicalNodeIds.add(canonicalId);

    if (nodeType === "symbol") symbolNodesCount++;
    else if (nodeType === "module") moduleNodesCount++;
    else if (nodeType === "api") routeNodesCount++;
    else if (nodeType === "event") eventNodesCount++;
    else if (nodeType === "database") databaseNodesCount++;
  }

  const edgeIds = new Set<string>();
  const edgeKeys = new Set<string>();
  let importEdgesCount = 0;
  let routeEdgesCount = 0;
  let eventEdgesCount = 0;
  let databaseEdgesCount = 0;
  let resolveEdgesCount = 0;

  for (const edge of edges) {
    if (!isValidEdgeRecord(edge, expected)) {
      return false;
    }
    const edgeId = edge["id"];
    const sourceNodeId = edge["sourceNodeId"];
    const targetNodeId = edge["targetNodeId"];
    const edgeType = edge["edgeType"];
    if (
      !isNonEmptyString(edgeId) ||
      !isNonEmptyString(sourceNodeId) ||
      !isNonEmptyString(targetNodeId) ||
      !isNonEmptyString(edgeType)
    ) {
      return false;
    }

    if (!nodeIds.has(sourceNodeId) || !nodeIds.has(targetNodeId)) {
      return false;
    }

    const edgeKey = `${sourceNodeId}\0${targetNodeId}\0${edgeType}`;
    if (edgeIds.has(edgeId) || edgeKeys.has(edgeKey)) {
      return false;
    }
    edgeIds.add(edgeId);
    edgeKeys.add(edgeKey);

    if (edgeType === "IMPORTS") importEdgesCount++;
    else if (edgeType === "EXPOSES_ROUTE") routeEdgesCount++;
    else if (edgeType === "EMITS_EVENT" || edgeType === "CONSUMES_EVENT") {
      eventEdgesCount++;
    } else if (edgeType === "QUERIES_DB" || edgeType === "WRITES") {
      databaseEdgesCount++;
    } else if (edgeType === "RESOLVES_TO") {
      resolveEdgesCount++;
    }
  }

  const evidenceIds = new Set<string>();
  for (const ev of evidence) {
    if (!isValidEvidenceRecord(ev, expected)) {
      return false;
    }
    const evId = ev["id"];
    const subjectType = ev["subjectType"];
    const subjectId = ev["subjectId"];
    if (
      !isNonEmptyString(evId) ||
      !isNonEmptyString(subjectType) ||
      !isNonEmptyString(subjectId) ||
      evidenceIds.has(evId)
    ) {
      return false;
    }
    evidenceIds.add(evId);

    if (subjectType === "graph_node") {
      if (!nodeIds.has(subjectId)) {
        return false;
      }
    } else if (subjectType === "graph_edge") {
      if (!edgeIds.has(subjectId)) {
        return false;
      }
    } else {
      return false;
    }
  }

  for (const statField of [
    "totalNodes",
    "symbolNodes",
    "moduleNodes",
    "routeNodes",
    "eventNodes",
    "databaseNodes",
    "totalEdges",
    "importEdges",
    "routeEdges",
    "eventEdges",
    "databaseEdges",
    "resolveEdges",
    "totalEvidenceRecords",
    "rejectedEdgesCount",
  ] as const) {
    if (!isNonNegInt(statistics[statField])) {
      return false;
    }
  }

  if (
    statistics["totalNodes"] !== nodes.length ||
    statistics["symbolNodes"] !== symbolNodesCount ||
    statistics["moduleNodes"] !== moduleNodesCount ||
    statistics["routeNodes"] !== routeNodesCount ||
    statistics["eventNodes"] !== eventNodesCount ||
    statistics["databaseNodes"] !== databaseNodesCount ||
    statistics["totalEdges"] !== edges.length ||
    statistics["importEdges"] !== importEdgesCount ||
    statistics["routeEdges"] !== routeEdgesCount ||
    statistics["eventEdges"] !== eventEdgesCount ||
    statistics["databaseEdges"] !== databaseEdgesCount ||
    statistics["resolveEdges"] !== resolveEdgesCount ||
    statistics["totalEvidenceRecords"] !== evidence.length
  ) {
    return false;
  }

  return true;
}

function isValidPhase3AndStats(
  phase3: unknown,
  stats: unknown,
  expected: SandboxExpectedScope,
  limits: SandboxOutputLimits,
): boolean {
  if (!isPlainObject(phase3) || !isPlainObject(stats)) {
    return false;
  }
  const summary = phase3["summary"];
  if (!isPlainObject(summary)) {
    return false;
  }
  const filesAnalyzed = summary["filesAnalyzed"];
  if (!isNonNegInt(filesAnalyzed) || filesAnalyzed > limits.maxFiles) {
    return false;
  }

  const detection = phase3["detection"];
  const moduleGraph = phase3["moduleGraph"];
  const routes = phase3["routes"];
  const events = phase3["events"];
  const dbRefs = phase3["databaseReferences"];
  const normalized = phase3["normalized"];
  if (
    !isPlainObject(detection) ||
    !isPlainObject(moduleGraph) ||
    !isPlainObject(routes) ||
    !isPlainObject(events) ||
    !isPlainObject(dbRefs) ||
    !isPlainObject(normalized)
  ) {
    return false;
  }

  const symbolExtractions = phase3["symbolExtractions"];
  if (
    !Array.isArray(symbolExtractions) ||
    symbolExtractions.length > limits.maxFiles ||
    !symbolExtractions.every((item) =>
      isValidSymbolExtraction(item, expected, limits.maxNestedItems),
    )
  ) {
    return false;
  }

  const treeSitterResults = phase3["treeSitterResults"];
  if (
    !Array.isArray(treeSitterResults) ||
    treeSitterResults.length > limits.maxFiles ||
    !treeSitterResults.every((item) =>
      isValidTreeSitterResult(item, expected, limits),
    )
  ) {
    return false;
  }

  if (
    !isValidOptionalTypedArray(moduleGraph, "internalEdges", limits.maxEdges, (e) =>
      isValidModuleEdgeRecord(e, expected, limits.maxNestedItems),
    ) ||
    !isValidOptionalTypedArray(moduleGraph, "references", limits.maxEdges, (r) =>
      isValidModuleReferenceRecord(r, expected, limits.maxNestedItems),
    ) ||
    !isValidOptionalTypedArray(
      moduleGraph,
      "externalReferences",
      limits.maxEdges,
      (r) => isValidModuleReferenceRecord(r, expected, limits.maxNestedItems),
    ) ||
    !isValidOptionalTypedArray(
      moduleGraph,
      "unresolvedReferences",
      limits.maxEdges,
      (r) => isValidModuleReferenceRecord(r, expected, limits.maxNestedItems),
    ) ||
    !isValidOptionalTypedArray(
      moduleGraph,
      "unsupportedDynamicReferences",
      limits.maxEdges,
      (r) => isValidModuleReferenceRecord(r, expected, limits.maxNestedItems),
    ) ||
    !isValidOptionalTypedArray(
      moduleGraph,
      "diagnostics",
      limits.maxNestedItems,
      isValidModuleGraphDiagnostic,
    ) ||
    !isValidOptionalTypedArray(routes, "routes", limits.maxNodes, (r) =>
      isValidApiRouteRecord(r, expected, limits.maxNestedItems),
    ) ||
    !isValidOptionalTypedArray(routes, "routers", limits.maxNodes, (r) =>
      isValidExpressRouterRecord(r, expected, limits.maxNestedItems),
    ) ||
    !isValidOptionalTypedArray(
      routes,
      "diagnostics",
      limits.maxNestedItems,
      (d) => isValidPathScopedDiagnostic(d, expected),
    ) ||
    !isValidOptionalTypedArray(events, "producers", limits.maxNodes, (p) =>
      isValidEventPatternRecord(p, expected),
    ) ||
    !isValidOptionalTypedArray(events, "consumers", limits.maxNodes, (c) =>
      isValidEventPatternRecord(c, expected),
    ) ||
    !isValidOptionalTypedArray(
      events,
      "diagnostics",
      limits.maxNestedItems,
      (d) => isValidPathScopedDiagnostic(d, expected),
    ) ||
    !isValidOptionalTypedArray(dbRefs, "references", limits.maxNodes, (r) =>
      isValidDatabaseReferenceRecord(r, expected),
    ) ||
    !isValidOptionalTypedArray(
      dbRefs,
      "diagnostics",
      limits.maxNestedItems,
      (d) => isValidPathScopedDiagnostic(d, expected),
    ) ||
    !isValidOptionalTypedArray(normalized, "symbols", limits.maxNodes, (s) =>
      isValidNormalizedSymbolRecord(s, expected, limits.maxNestedItems),
    ) ||
    !isValidOptionalTypedArray(normalized, "routes", limits.maxNodes, (r) =>
      isValidNormalizedRouteRecord(r, expected, limits.maxNestedItems),
    ) ||
    !isValidOptionalTypedArray(normalized, "events", limits.maxNodes, (e) =>
      isValidNormalizedEventPatternRecord(e, expected),
    ) ||
    !isValidOptionalTypedArray(
      normalized,
      "databaseReferences",
      limits.maxNodes,
      (d) => isValidNormalizedDatabaseReferenceRecord(d, expected),
    ) ||
    !isValidOptionalTypedArray(normalized, "moduleEdges", limits.maxEdges, (m) =>
      isValidNormalizedModuleEdgeRecord(m, expected, limits.maxNestedItems),
    ) ||
    !isValidOptionalTypedArray(
      normalized,
      "exportResolutions",
      limits.maxEdges,
      (er) =>
        isValidNormalizedExportResolutionRecord(
          er,
          expected,
          limits.maxNestedItems,
        ),
    )
  ) {
    return false;
  }

  const totalFiles = stats["totalFiles"];
  const filesParsed = stats["filesParsed"];
  const cachedFilesReused = stats["cachedFilesReused"];
  const durationMs = stats["durationMs"];
  if (
    (stats["mode"] !== "full" && stats["mode"] !== "incremental") ||
    !isNonNegInt(totalFiles) ||
    totalFiles > limits.maxFiles ||
    !isNonNegInt(filesParsed) ||
    filesParsed > limits.maxFiles ||
    !isNonNegInt(cachedFilesReused) ||
    cachedFilesReused > limits.maxFiles ||
    typeof durationMs !== "number" ||
    !Number.isFinite(durationMs) ||
    durationMs < 0
  ) {
    return false;
  }

  return true;
}

async function parseVerifyAndValidateSandboxOutput(params: {
  readonly rawStdout: string;
  readonly expected: SandboxExpectedScope;
  readonly limits: SandboxOutputLimits;
  readonly brokerAuth: BrokerAuthProtocol;
  readonly issuedEnvelope: Awaited<
    ReturnType<BrokerAuthProtocol["issueTaskAuthorization"]>
  >;
  readonly allowLegacyUnauthenticatedMock: boolean;
  readonly onAuthConsumed?: () => void;
}): Promise<IncrementalPhase3AnalysisResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(params.rawStdout);
  } catch {
    throw permanentIngestionError(
      "unsafe_archive",
      "repository analysis sandbox returned malformed output",
      { repositoryStatus: "error" },
    );
  }

  if (!isPlainObject(parsed) || parsed["ok"] !== true) {
    throw permanentIngestionError(
      "unsafe_archive",
      "repository analysis sandbox failed",
      { repositoryStatus: "error" },
    );
  }

  const result = parsed["result"];
  const workloadProof = parsed["workloadProof"] as BrokerWorkloadProof | undefined;

  if (workloadProof !== undefined || !params.allowLegacyUnauthenticatedMock) {
    try {
      await params.brokerAuth.verifyAndConsumeWorkloadResult({
        issuedEnvelope: params.issuedEnvelope,
        proof: workloadProof,
        expectedOrganizationId: params.expected.organizationId,
        expectedTaskId: params.expected.analysisRunId,
        expectedResultDigestSha256: sha256Hex(JSON.stringify(result)),
        requiredOperation: "phase3.static_analyze",
      });
      params.onAuthConsumed?.();
    } catch (error) {
      if (error instanceof BrokerAuthError) {
        throw permanentIngestionError(
          "unsafe_archive",
          `repository analysis broker authentication failed (${error.code})`,
          { repositoryStatus: "error" },
        );
      }
      throw error;
    }
  }

  if (
    !isPlainObject(result) ||
    !isValidCacheArtifact(result["cacheArtifact"], params.expected, params.limits) ||
    !isValidGraphProjection(result["graphProjection"], params.expected, params.limits) ||
    !isValidPhase3AndStats(
      result["phase3"],
      result["stats"],
      params.expected,
      params.limits,
    )
  ) {
    throw permanentIngestionError(
      "unsafe_archive",
      "repository analysis sandbox returned invalid or mismatched output",
      { repositoryStatus: "error" },
    );
  }

  return result as unknown as IncrementalPhase3AnalysisResult;
}
