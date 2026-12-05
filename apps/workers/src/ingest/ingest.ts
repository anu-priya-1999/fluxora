import type {
  Job,
  RepositoryIngestJobPayload,
  FluxoraEvent,
  RepositoryIndexedPayload,
} from "@fluxora/shared-types";
import {
  parseRepositoryIngestJobPayload,
  REPOSITORY_INDEXED_EVENT_TYPE,
  repositoryIndexedIdempotencyKey,
} from "@fluxora/shared-types";
import type { Repository, RepositorySnapshot } from "@fluxora/shared-types";
import type { ObjectStorageClient } from "@fluxora/infrastructure";

import {
  getTracer,
  markSpanError,
  markSpanSuccess,
} from "@fluxora/observability";

import type { GithubIngestClient } from "../github/client.ts";
import { redactForLog } from "../github/redact.ts";
import { extractTarGz } from "./archive.ts";
import { IngestionError, permanentIngestionError } from "./errors.ts";
import type { IngestLimits } from "./limits.ts";
import { persistPackagedSnapshot } from "./persist-snapshot.ts";
import type { SnapshotStore } from "./snapshot-store.ts";
import { createIngestWorkDir, removeIngestWorkDir } from "./workdir.ts";

const tracer = getTracer("@fluxora/workers");

export interface RepositoryIngestResult {
  repositoryId: string;
  organizationId: string;
  jobId: string;
  ref: string;
  commitSha: string;
  workDir: string;
  fileCount: number;
  sizeBytes: number;
  fullName: string;
  snapshotId: string;
  storageUri: string;
  sha256: string;
  snapshot: RepositorySnapshot;
  event?: FluxoraEvent;
}

export interface RepositoryLookup {
  getRepositoryById(
    organizationId: string,
    repositoryId: string,
  ): Promise<Repository | null>;
  getGithubInstallationId(organizationId: string): Promise<string | null>;
  updateConnectionStatus(
    organizationId: string,
    repositoryId: string,
    status: Repository["connectionStatus"],
  ): Promise<void>;
}

export interface EventPublisher {
  publish<T extends Record<string, unknown> = Record<string, unknown>>(input: {
    organizationId: string;
    type: string;
    idempotencyKey: string;
    payload: T;
  }): Promise<FluxoraEvent<T>>;
}

export interface RepositoryIngestDependencies {
  lookup: RepositoryLookup;
  github: GithubIngestClient;
  limits: IngestLimits;
  storage: ObjectStorageClient;
  objectStorageUri: (key: string) => string;
  snapshots: SnapshotStore;
  events?: EventPublisher;
  createWorkDir?: () => Promise<string>;
  removeWorkDir?: (directory: string) => Promise<void>;
  createSnapshotId?: () => string;
}

export async function ingestRepository(input: {
  organizationId: string;
  jobId: string;
  payload: RepositoryIngestJobPayload;
  deps: RepositoryIngestDependencies;
  signal?: AbortSignal;
}): Promise<RepositoryIngestResult> {
  const { organizationId, jobId, payload, deps, signal: callerSignal } = input;
  const span = tracer.startSpan("fluxora.ingest.repository", {
    attributes: {
      "fluxora.repository.id": payload.repositoryId,
      "fluxora.job.organization_id": organizationId,
      "fluxora.job.id": jobId,
      "fluxora.ingest.ref": payload.ref,
    },
  });
  const started = Date.now();
  let workDir: string | undefined;
  const createWorkDir = deps.createWorkDir ?? createIngestWorkDir;
  const removeWorkDir = deps.removeWorkDir ?? removeIngestWorkDir;

  try {
    callerSignal?.throwIfAborted();
    const repository = await deps.lookup.getRepositoryById(
      organizationId,
      payload.repositoryId,
    );

    if (repository === null || repository.organizationId !== organizationId) {
      throw permanentIngestionError(
        "tenant_mismatch",
        "repository does not belong to the job organization",
      );
    }

    callerSignal?.throwIfAborted();
    const installationId =
      await deps.lookup.getGithubInstallationId(organizationId);
    if (installationId === null) {
      throw permanentIngestionError(
        "github_auth",
        "organization has no GitHub App installation",
        { repositoryStatus: "needs_reauth" },
      );
    }

    callerSignal?.throwIfAborted();
    const token = await deps.github.mintInstallationToken(
      installationId,
      callerSignal,
    );
    callerSignal?.throwIfAborted();
    const repoInfo = await deps.github.getRepository(
      token,
      repository.githubRepoId,
      callerSignal,
    );
    callerSignal?.throwIfAborted();
    const commit = await deps.github.resolveCommit(
      token,
      repoInfo.fullName,
      payload.ref,
      callerSignal,
    );

    if (payload.commitSha !== undefined && payload.commitSha !== commit.sha) {
      throw permanentIngestionError(
        "invalid_ref",
        "payload commitSha does not match the resolved GitHub ref",
        { repositoryStatus: "error" },
      );
    }

    callerSignal?.throwIfAborted();
    workDir = await createWorkDir();
    callerSignal?.throwIfAborted();
    const timeoutSignal = AbortSignal.timeout(deps.limits.timeoutMs);
    const signal =
      callerSignal !== undefined
        ? AbortSignal.any([timeoutSignal, callerSignal])
        : timeoutSignal;
    const archive = await deps.github.downloadTarball(
      token,
      repoInfo.fullName,
      commit.sha,
      deps.limits,
      signal,
    );
    callerSignal?.throwIfAborted();
    const extracted = await extractTarGz(archive, workDir, deps.limits, signal);

    callerSignal?.throwIfAborted();
    const persisted = await persistPackagedSnapshot({
      organizationId,
      repositoryId: repository.id,
      commitSha: commit.sha,
      ref: payload.ref,
      workDir,
      fileCount: extracted.fileCount,
      limits: deps.limits,
      storage: deps.storage,
      objectStorageUri: deps.objectStorageUri,
      snapshots: deps.snapshots,
      ...(deps.createSnapshotId === undefined
        ? {}
        : { createSnapshotId: deps.createSnapshotId }),
      signal,
    });

    callerSignal?.throwIfAborted();
    await deps.lookup.updateConnectionStatus(
      organizationId,
      repository.id,
      "active",
    );

    let indexedEvent: FluxoraEvent | undefined;
    if (deps.events !== undefined) {
      callerSignal?.throwIfAborted();
      const eventPayload: RepositoryIndexedPayload = {
        repositoryId: repository.id,
        repository_id: repository.id,
        snapshotId: persisted.snapshot.id,
        snapshot_id: persisted.snapshot.id,
        commitSha: commit.sha,
        commit_sha: commit.sha,
        ref: payload.ref,
      };

      indexedEvent = await deps.events.publish({
        organizationId,
        type: REPOSITORY_INDEXED_EVENT_TYPE,
        idempotencyKey: repositoryIndexedIdempotencyKey(
          repository.id,
          commit.sha,
        ),
        payload: eventPayload,
      });

      span.setAttribute("fluxora.event.id", indexedEvent.id);
    }

    span.setAttributes({
      "fluxora.ingest.commit_sha": commit.sha,
      "fluxora.ingest.file_count": persisted.snapshot.fileCount,
      "fluxora.ingest.size_bytes": Number(persisted.snapshot.sizeBytes),
      "fluxora.ingest.snapshot_id": persisted.snapshot.id,
      "fluxora.ingest.sha256": persisted.snapshot.sha256,
      "fluxora.ingest.duration_ms": Date.now() - started,
    });
    markSpanSuccess(span);

    return {
      repositoryId: repository.id,
      organizationId,
      jobId,
      ref: payload.ref,
      commitSha: commit.sha,
      workDir,
      fileCount: persisted.snapshot.fileCount,
      sizeBytes: Number(persisted.snapshot.sizeBytes),
      fullName: repoInfo.fullName,
      snapshotId: persisted.snapshot.id,
      storageUri: persisted.snapshot.storageUri,
      sha256: persisted.snapshot.sha256,
      snapshot: persisted.snapshot,
      ...(indexedEvent === undefined ? {} : { event: indexedEvent }),
    };
  } catch (error) {
    if (workDir !== undefined) {
      await removeWorkDir(workDir).catch(() => undefined);
    }

    if (callerSignal?.aborted) {
      markSpanError(span, error);
      callerSignal.throwIfAborted();
    }

    if (error instanceof IngestionError) {
      await applyFailureStatus(
        deps.lookup,
        organizationId,
        payload.repositoryId,
        error,
      );
      logIngestFailure({
        organizationId,
        jobId,
        repositoryId: payload.repositoryId,
        ref: payload.ref,
        error,
        durationMs: Date.now() - started,
      });
      markSpanError(span, error);
      throw error;
    }

    markSpanError(span, error);
    throw error;
  } finally {
    span.end();
  }
}

export async function ingestRepositoryJob(
  job: Job,
  deps: RepositoryIngestDependencies,
  signal?: AbortSignal,
): Promise<RepositoryIngestResult> {
  signal?.throwIfAborted();
  const payload = parseRepositoryIngestJobPayload(job.payload);
  if (payload === null) {
    throw permanentIngestionError(
      "invalid_payload",
      "repository.ingest payload is invalid",
    );
  }

  return ingestRepository({
    organizationId: job.organizationId,
    jobId: job.id,
    payload,
    deps,
    ...(signal === undefined ? {} : { signal }),
  });
}

async function applyFailureStatus(
  lookup: RepositoryLookup,
  organizationId: string,
  repositoryId: string,
  error: IngestionError,
): Promise<void> {
  if (error.repositoryStatus === null) {
    return;
  }

  await lookup
    .updateConnectionStatus(
      organizationId,
      repositoryId,
      error.repositoryStatus,
    )
    .catch(() => undefined);
}

function logIngestFailure(input: {
  organizationId: string;
  jobId: string;
  repositoryId: string;
  ref: string;
  error: IngestionError;
  durationMs: number;
}): void {
  console.error(
    redactForLog(
      `[repository.ingest] failed job=${input.jobId} org=${input.organizationId} repo=${input.repositoryId} ref=${input.ref} code=${input.error.code} duration_ms=${input.durationMs}`,
    ),
  );
}
