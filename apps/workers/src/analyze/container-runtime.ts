import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";

import {
  permanentIngestionError,
  retryableIngestionError,
} from "../ingest/errors.ts";

const execFileAsync = promisify(execFile);

export const ANALYSIS_SANDBOX_IMAGE = "fluxora-analysis-sandbox:step81" as const;
export const ANALYSIS_SANDBOX_UID = 10001 as const;
export const ANALYSIS_SANDBOX_GID = 10001 as const;
export const ANALYSIS_SANDBOX_TMPFS_PATH = "/tmp/analysis" as const;

export const DEFAULT_CONTAINER_CPU_LIMIT = 1;
export const MAX_CONTAINER_CPU_LIMIT = 4;
export const DEFAULT_CONTAINER_MEMORY_MB = 512;
export const MAX_CONTAINER_MEMORY_MB = 4096;
export const DEFAULT_CONTAINER_PIDS_LIMIT = 64;
export const MAX_CONTAINER_PIDS_LIMIT = 256;
export const DEFAULT_CONTAINER_TMPFS_MB = 64;
export const MAX_CONTAINER_TMPFS_MB = 256;
export const CONTAINER_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
export const CONTAINER_MAX_STDERR_BYTES = 1024 * 1024;

export interface ContainerIsolationPolicy {
  readonly image: string;
  readonly uid: number;
  readonly gid: number;
  readonly networkMode: "none";
  readonly readOnlyRootfs: true;
  readonly capDropAll: true;
  readonly noNewPrivileges: true;
  readonly tmpfsPath: string;
  readonly tmpfsMb: number;
  readonly cpuLimit: number;
  readonly memoryMb: number;
  readonly pidsLimit: number;
}

export interface VerifiedContainerInspection {
  readonly containerId: string;
  readonly containerName: string;
  readonly image: string;
  readonly user: string;
  readonly networkMode: string;
  readonly readonlyRootfs: boolean;
  readonly privileged: boolean;
  readonly capDrop: readonly string[];
  readonly securityOpt: readonly string[];
  readonly pidsLimit: number;
  readonly memoryBytes: number;
  readonly nanoCpus: number;
  readonly binds: readonly string[];
  readonly mountsCount: number;
  readonly tmpfsSpec: string;
}

export interface ContainerExecutionRequest {
  readonly stdinJson: string;
  readonly timeoutMs: number;
  readonly terminationTimeoutMs: number;
  readonly maxOutputBytes: number;
  readonly policy: ContainerIsolationPolicy;
  readonly signal?: AbortSignal;
}

export interface ContainerExecutionResult {
  readonly stdout: string;
  readonly inspection: VerifiedContainerInspection;
  readonly containerName: string;
}

export interface ContainerRuntime {
  readonly kind: "docker" | "mock";
  runAnalysisContainer(
    request: ContainerExecutionRequest,
  ): Promise<ContainerExecutionResult>;
}

export function validatePositiveIntRange(
  name: string,
  value: number,
  max: number,
): number {
  if (!Number.isInteger(value) || value <= 0 || value > max) {
    throw new RangeError(`${name} must be an integer between 1 and ${max}`);
  }
  return value;
}

export function validatePositiveNumberRange(
  name: string,
  value: number,
  max: number,
): number {
  if (!Number.isFinite(value) || value <= 0 || value > max) {
    throw new RangeError(`${name} must be a number between 0 (exclusive) and ${max}`);
  }
  return value;
}

export function buildDefaultContainerPolicy(overrides?: {
  readonly cpuLimit?: number;
  readonly memoryMb?: number;
  readonly pidsLimit?: number;
  readonly tmpfsMb?: number;
}): ContainerIsolationPolicy {
  return {
    image: ANALYSIS_SANDBOX_IMAGE,
    uid: ANALYSIS_SANDBOX_UID,
    gid: ANALYSIS_SANDBOX_GID,
    networkMode: "none",
    readOnlyRootfs: true,
    capDropAll: true,
    noNewPrivileges: true,
    tmpfsPath: ANALYSIS_SANDBOX_TMPFS_PATH,
    tmpfsMb: validatePositiveIntRange(
      "tmpfsMb",
      overrides?.tmpfsMb ?? DEFAULT_CONTAINER_TMPFS_MB,
      MAX_CONTAINER_TMPFS_MB,
    ),
    cpuLimit: validatePositiveNumberRange(
      "cpuLimit",
      overrides?.cpuLimit ?? DEFAULT_CONTAINER_CPU_LIMIT,
      MAX_CONTAINER_CPU_LIMIT,
    ),
    memoryMb: validatePositiveIntRange(
      "memoryMb",
      overrides?.memoryMb ?? DEFAULT_CONTAINER_MEMORY_MB,
      MAX_CONTAINER_MEMORY_MB,
    ),
    pidsLimit: validatePositiveIntRange(
      "pidsLimit",
      overrides?.pidsLimit ?? DEFAULT_CONTAINER_PIDS_LIMIT,
      MAX_CONTAINER_PIDS_LIMIT,
    ),
  };
}

export function buildDockerCreateArgs(
  containerName: string,
  policy: ContainerIsolationPolicy,
): string[] {
  if (policy.image !== ANALYSIS_SANDBOX_IMAGE) {
    throw new Error(
      `Refusing to launch unapproved analysis image "${policy.image}"`,
    );
  }
  return [
    "create",
    "--name",
    containerName,
    "--user",
    `${policy.uid}:${policy.gid}`,
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--tmpfs",
    `${policy.tmpfsPath}:rw,noexec,nosuid,nodev,size=${policy.tmpfsMb}m`,
    "--cpus",
    String(policy.cpuLimit),
    "--memory",
    `${policy.memoryMb}m`,
    "--memory-swap",
    `${policy.memoryMb}m`,
    "--pids-limit",
    String(policy.pidsLimit),
    "--env",
    "NODE_ENV=production",
    "--env",
    "TZ=UTC",
    "--env",
    `TMPDIR=${policy.tmpfsPath}`,
    "--interactive",
    policy.image,
  ];
}

const FORBIDDEN_ENV_PREFIXES = [
  "DATABASE_URL=",
  "WORKER_DATABASE_URL=",
  "WORKER_INGEST_DATABASE_URL=",
  "WORKER_ANALYSIS_DATABASE_URL=",
  "WORKER_IMPACT_DATABASE_URL=",
  "WORKER_SIMULATION_DATABASE_URL=",
  "WORKER_AI_DATABASE_URL=",
  "READ_REPLICA_DATABASE_URL=",
  "MIGRATOR_DATABASE_URL=",
  "FLUXORA_TASK_TOKEN=",
  "ANTHROPIC_API_KEY=",
  "GITHUB_APP_PRIVATE_KEY=",
  "S3_SECRET_ACCESS_KEY=",
  "AWS_SECRET_ACCESS_KEY=",
  "AWS_SESSION_TOKEN=",
  "REDIS_URL=",
  "CLERK_SECRET_KEY=",
] as const;

export function verifyDockerInspectPayload(
  rawInspectJson: string,
  containerName: string,
  policy: ContainerIsolationPolicy,
): VerifiedContainerInspection {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawInspectJson);
  } catch {
    throw permanentIngestionError(
      "unsafe_archive",
      "docker inspect returned invalid JSON",
      { repositoryStatus: "error" },
    );
  }

  if (!Array.isArray(parsed) || parsed.length !== 1 || typeof parsed[0] !== "object" || parsed[0] === null) {
    throw permanentIngestionError(
      "unsafe_archive",
      "docker inspect returned unexpected container metadata",
      { repositoryStatus: "error" },
    );
  }

  const info = parsed[0] as Record<string, unknown>;
  const config = (info["Config"] ?? {}) as Record<string, unknown>;
  const hostConfig = (info["HostConfig"] ?? {}) as Record<string, unknown>;
  const mounts = Array.isArray(info["Mounts"]) ? info["Mounts"] : [];

  const containerId = typeof info["Id"] === "string" ? info["Id"] : "";
  const image = typeof config["Image"] === "string" ? config["Image"] : "";
  const user = typeof config["User"] === "string" ? config["User"] : "";
  const envList = Array.isArray(config["Env"])
    ? config["Env"].filter((e): e is string => typeof e === "string")
    : [];

  const networkMode =
    typeof hostConfig["NetworkMode"] === "string" ? hostConfig["NetworkMode"] : "";
  const readonlyRootfs = hostConfig["ReadonlyRootfs"] === true;
  const privileged = hostConfig["Privileged"] === true;
  const capDrop = Array.isArray(hostConfig["CapDrop"])
    ? hostConfig["CapDrop"].filter((c): c is string => typeof c === "string")
    : [];
  const securityOpt = Array.isArray(hostConfig["SecurityOpt"])
    ? hostConfig["SecurityOpt"].filter((s): s is string => typeof s === "string")
    : [];
  const pidsLimit =
    typeof hostConfig["PidsLimit"] === "number" ? hostConfig["PidsLimit"] : 0;
  const memoryBytes =
    typeof hostConfig["Memory"] === "number" ? hostConfig["Memory"] : 0;
  const nanoCpus =
    typeof hostConfig["NanoCpus"] === "number" ? hostConfig["NanoCpus"] : 0;
  const binds = Array.isArray(hostConfig["Binds"])
    ? hostConfig["Binds"].filter((b): b is string => typeof b === "string")
    : [];
  const tmpfsMap =
    typeof hostConfig["Tmpfs"] === "object" && hostConfig["Tmpfs"] !== null
      ? (hostConfig["Tmpfs"] as Record<string, unknown>)
      : {};
  const tmpfsSpec =
    typeof tmpfsMap[policy.tmpfsPath] === "string"
      ? (tmpfsMap[policy.tmpfsPath] as string)
      : "";

  const expectedUser = `${policy.uid}:${policy.gid}`;
  const expectedMemoryBytes = policy.memoryMb * 1024 * 1024;
  const expectedNanoCpus = Math.round(policy.cpuLimit * 1_000_000_000);

  const violations: string[] = [];
  if (image !== policy.image) violations.push(`image=${image}`);
  if (user !== expectedUser) violations.push(`user=${user}`);
  if (networkMode !== "none") violations.push(`networkMode=${networkMode}`);
  if (!readonlyRootfs) violations.push("readonlyRootfs=false");
  if (privileged) violations.push("privileged=true");
  if (!capDrop.includes("ALL")) violations.push("capDrop!=ALL");
  if (!securityOpt.some((opt) => opt === "no-new-privileges:true" || opt === "no-new-privileges")) {
    violations.push("no-new-privileges missing");
  }
  if (pidsLimit !== policy.pidsLimit || pidsLimit <= 0) {
    violations.push(`pidsLimit=${pidsLimit}`);
  }
  if (memoryBytes !== expectedMemoryBytes || memoryBytes <= 0) {
    violations.push(`memory=${memoryBytes}`);
  }
  if (nanoCpus !== expectedNanoCpus || nanoCpus <= 0) {
    violations.push(`nanoCpus=${nanoCpus}`);
  }
  if (binds.length > 0 || mounts.length > 0) {
    violations.push(`unexpected_mounts(binds=${binds.length},mounts=${mounts.length})`);
  }
  if (
    !tmpfsSpec.includes("noexec") ||
    !tmpfsSpec.includes("nosuid") ||
    !tmpfsSpec.includes("nodev")
  ) {
    violations.push(`tmpfsSpec=${tmpfsSpec}`);
  }
  for (const envEntry of envList) {
    if (FORBIDDEN_ENV_PREFIXES.some((prefix) => envEntry.startsWith(prefix))) {
      violations.push("forbidden_env_present");
      break;
    }
  }

  if (violations.length > 0) {
    throw permanentIngestionError(
      "unsafe_archive",
      `container isolation policy verification failed: ${violations.join(", ")}`,
      { repositoryStatus: "error" },
    );
  }

  return {
    containerId,
    containerName,
    image,
    user,
    networkMode,
    readonlyRootfs,
    privileged,
    capDrop,
    securityOpt,
    pidsLimit,
    memoryBytes,
    nanoCpus,
    binds,
    mountsCount: mounts.length,
    tmpfsSpec,
  };
}

interface DockerCliTransport {
  readonly command: string;
  readonly baseArgs: readonly string[];
}

export class DockerContainerRuntime implements ContainerRuntime {
  readonly kind = "docker" as const;
  private resolvedTransport: DockerCliTransport | null = null;
  private readonly explicitTransport: DockerCliTransport | undefined;

  constructor(transport?: DockerCliTransport) {
    this.explicitTransport = transport;
  }

  private async resolveTransport(): Promise<DockerCliTransport> {
    if (this.explicitTransport !== undefined) {
      return this.explicitTransport;
    }
    if (this.resolvedTransport !== null) {
      return this.resolvedTransport;
    }

    const candidates: DockerCliTransport[] =
      process.platform === "win32"
        ? [
            { command: "wsl", baseArgs: ["-u", "root", "docker"] },
            { command: "wsl", baseArgs: ["docker"] },
            { command: "docker", baseArgs: [] },
          ]
        : [{ command: "docker", baseArgs: [] }];

    for (const candidate of candidates) {
      try {
        await execFileAsync(
          candidate.command,
          [...candidate.baseArgs, "info", "--format", "{{.ServerVersion}}"],
          { timeout: candidate.command === "wsl" ? 120_000 : 15_000, windowsHide: true },
        );
        this.resolvedTransport = candidate;
        return candidate;
      } catch {
        // Try next candidate
      }
    }

    throw permanentIngestionError(
      "misconfigured",
      "Docker runtime is unavailable or unreachable; failing closed",
      { repositoryStatus: "error" },
    );
  }

  private async runDockerCli(
    args: readonly string[],
    timeoutMs = 60_000,
  ): Promise<string> {
    const transport = await this.resolveTransport();
    const effectiveTimeout =
      transport.command === "wsl" ? Math.max(timeoutMs, 120_000) : timeoutMs;
    const { stdout } = await execFileAsync(
      transport.command,
      [...transport.baseArgs, ...args],
      { timeout: effectiveTimeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
    );
    return stdout;
  }

  async runAnalysisContainer(
    request: ContainerExecutionRequest,
  ): Promise<ContainerExecutionResult> {
    if (request.signal?.aborted) {
      throw retryableIngestionError(
        "timeout",
        "repository analysis was cancelled or exceeded its lease",
      );
    }

    const transport = await this.resolveTransport();

    // Verify required pinned image exists locally before creating container.
    try {
      await this.runDockerCli(
        ["image", "inspect", request.policy.image, "--format", "{{.Id}}"],
        10_000,
      );
    } catch {
      throw permanentIngestionError(
        "misconfigured",
        `Required analysis sandbox image "${request.policy.image}" is missing; failing closed`,
        { repositoryStatus: "error" },
      );
    }

    const containerName = `fluxora-analysis-${randomUUID()}`;
    let containerCreated = false;

    try {
      const createArgs = buildDockerCreateArgs(containerName, request.policy);
      await this.runDockerCli(createArgs, 15_000);
      containerCreated = true;

      const inspectJson = await this.runDockerCli(
        ["inspect", containerName],
        10_000,
      );
      const inspection = verifyDockerInspectPayload(
        inspectJson,
        containerName,
        request.policy,
      );

      const stdout = await this.executeCreatedContainer({
        transport,
        containerName,
        stdinJson: request.stdinJson,
        timeoutMs: request.timeoutMs,
        terminationTimeoutMs: request.terminationTimeoutMs,
        maxOutputBytes: request.maxOutputBytes,
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
      });

      return { stdout, inspection, containerName };
    } finally {
      if (containerCreated) {
        await this.cleanupContainer(containerName, request.terminationTimeoutMs);
      }
    }
  }

  private async cleanupContainer(
    containerName: string,
    terminationTimeoutMs: number,
  ): Promise<void> {
    try {
      const runningRaw = await this.runDockerCli(
        ["inspect", "--format", "{{.State.Running}}", containerName],
        5_000,
      ).catch(() => "false");

      if (runningRaw.trim() === "true") {
        await this.runDockerCli(["kill", containerName], terminationTimeoutMs).catch(
          () => undefined,
        );
        await this.runDockerCli(["wait", containerName], terminationTimeoutMs).catch(
          () => undefined,
        );
      }
    } finally {
      await this.runDockerCli(["rm", "-f", containerName], 10_000).catch(
        (err: unknown) => {
          const detail = err instanceof Error ? err.message : String(err);
          console.warn(
            `[sandbox-container] failed to remove container ${containerName}: ${detail}`,
          );
        },
      );
    }
  }

  private executeCreatedContainer(params: {
    readonly transport: DockerCliTransport;
    readonly containerName: string;
    readonly stdinJson: string;
    readonly timeoutMs: number;
    readonly terminationTimeoutMs: number;
    readonly maxOutputBytes: number;
    readonly signal?: AbortSignal;
  }): Promise<string> {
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

      let child: ChildProcess;
      try {
        child = spawn(
          params.transport.command,
          [...params.transport.baseArgs, "start", "-a", "-i", params.containerName],
          {
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          },
        );
      } catch {
        reject(
          permanentIngestionError(
            "unsafe_archive",
            "failed to start analysis container",
            { repositoryStatus: "error" },
          ),
        );
        return;
      }

      const stdoutChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;
      let timedOut = false;
      let aborted = false;
      let outputExceeded = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const cleanupListeners = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        params.signal?.removeEventListener("abort", onAbort);
        child.stdout?.removeListener("data", onStdoutData);
        child.stderr?.removeListener("data", onStderrData);
        child.stdin?.removeListener("error", onStdinError);
      };

      const fail = (err: Error): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanupListeners();
        void this.runDockerCli(
          ["kill", params.containerName],
          params.terminationTimeoutMs,
        )
          .catch(() => undefined)
          .finally(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
            reject(err);
          });
      };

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
        if (stderrBytes > CONTAINER_MAX_STDERR_BYTES) {
          outputExceeded = true;
          fail(
            permanentIngestionError(
              "unsafe_archive",
              "repository analysis stderr exceeded the maximum allowed size",
              { repositoryStatus: "error" },
            ),
          );
        }
      };

      const onStdinError = (): void => {
        // Container may exit before consuming all stdin.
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
        fail(
          permanentIngestionError(
            "unsafe_archive",
            "analysis container process failed to execute",
            { repositoryStatus: "error" },
          ),
        );
      };

      const onClose = (
        code: number | null,
        signalName: NodeJS.Signals | null,
      ): void => {
        if (settled) {
          return;
        }
        settled = true;
        cleanupListeners();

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

        if (code !== 0) {
          reject(
            permanentIngestionError(
              "unsafe_archive",
              `repository analysis container exited abnormally (code=${code ?? "null"}, signal=${signalName ?? "none"})`,
              { repositoryStatus: "error" },
            ),
          );
          return;
        }

        resolve(Buffer.concat(stdoutChunks).toString("utf8"));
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
}
