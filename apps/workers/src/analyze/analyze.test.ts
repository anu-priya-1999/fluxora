import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "vitest";
import {
  parseRepositoryAnalyzeJobPayload,
  REPOSITORY_ANALYZE_JOB_TYPE,
  repositoryAnalyzeIdempotencyKey,
  type Job,
} from "@fluxora/shared-types";

import { createDefaultJobHandlers } from "../handlers.ts";
import { extractTarGz } from "../ingest/archive.ts";
import { IngestionError } from "../ingest/errors.ts";
import { DEFAULT_INGEST_LIMITS } from "../ingest/limits.ts";
import { gzipTar } from "../ingest/tar-fixture.ts";
import {
  analyzeRepositorySnapshotJob,
  DEFAULT_ANALYSIS_TIMEOUT_MS,
  loadAnalysisTimeoutMs,
} from "./analyze.ts";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const REPO_ID = "22222222-2222-4222-8222-222222222222";
const SNAP_ID = "33333333-3333-4333-8333-333333333333";
const SHA = "a".repeat(40);

function makeAnalyzeJob(payload: Record<string, unknown>): Job {
  const now = new Date();
  return {
    id: "44444444-4444-4444-8444-444444444444",
    organizationId: ORG_ID,
    type: REPOSITORY_ANALYZE_JOB_TYPE,
    payload,
    status: "running",
    idempotencyKey: repositoryAnalyzeIdempotencyKey(REPO_ID, SNAP_ID),
    attemptCount: 1,
    maxAttempts: 3,
    configuredMaxAttempts: 3,
    availableAt: now,
    lockedAt: now,
    lockedBy: "worker-test",
    leaseExpiresAt: new Date(now.getTime() + 60_000),
    lastError: null,
    createdAt: now,
    startedAt: now,
    completedAt: null,
    failedAt: null,
  };
}

test("repository.analyze payload parser and idempotency key validate inputs", () => {
  assert.equal(
    repositoryAnalyzeIdempotencyKey(REPO_ID, SNAP_ID),
    `repository.analyze:${REPO_ID}:${SNAP_ID}`,
  );

  assert.deepEqual(
    parseRepositoryAnalyzeJobPayload({
      repositoryId: REPO_ID,
      snapshotId: SNAP_ID,
      commitSha: SHA,
    }),
    { repositoryId: REPO_ID, snapshotId: SNAP_ID, commitSha: SHA },
  );

  assert.deepEqual(
    parseRepositoryAnalyzeJobPayload({
      repositoryId: REPO_ID,
      snapshotId: SNAP_ID,
    }),
    { repositoryId: REPO_ID, snapshotId: SNAP_ID },
  );

  assert.equal(parseRepositoryAnalyzeJobPayload({ repositoryId: REPO_ID }), null);
  assert.equal(
    parseRepositoryAnalyzeJobPayload({
      repositoryId: "not-a-uuid",
      snapshotId: SNAP_ID,
    }),
    null,
  );
  assert.equal(
    parseRepositoryAnalyzeJobPayload({
      repositoryId: REPO_ID,
      snapshotId: SNAP_ID,
      commitSha: "invalid-sha",
    }),
    null,
  );
});

test("loadAnalysisTimeoutMs defaults to 180s and validates positive integers", () => {
  assert.equal(loadAnalysisTimeoutMs({}), DEFAULT_ANALYSIS_TIMEOUT_MS);
  assert.equal(
    loadAnalysisTimeoutMs({ FLUXORA_ANALYSIS_TIMEOUT_MS: "240000" }),
    240_000,
  );
  assert.throws(() =>
    loadAnalysisTimeoutMs({ FLUXORA_ANALYSIS_TIMEOUT_MS: "0" }),
  );
  assert.throws(() =>
    loadAnalysisTimeoutMs({ FLUXORA_ANALYSIS_TIMEOUT_MS: "-5" }),
  );
});

test("createDefaultJobHandlers registers repository.analyze", () => {
  const handlers = createDefaultJobHandlers({
    ingestHandler: async () => undefined,
    analyzeHandler: async () => undefined,
  });
  assert.equal(typeof handlers[REPOSITORY_ANALYZE_JOB_TYPE], "function");
});

test("analyzeRepositorySnapshotJob rejects malformed payloads as permanent errors", async () => {
  const unusedPool = {} as Parameters<typeof analyzeRepositorySnapshotJob>[1]["pool"];
  await assert.rejects(
    () =>
      analyzeRepositorySnapshotJob(makeAnalyzeJob({ repositoryId: "bad" }), {
        pool: unusedPool,
        storage: {
          put: async () => {},
          get: async () => new Uint8Array(),
          exists: async () => false,
          delete: async () => false,
          close: async () => {},
        },
        limits: DEFAULT_INGEST_LIMITS,
      }),
    (error: unknown) => {
      assert.ok(error instanceof IngestionError);
      assert.equal(error.code, "invalid_payload");
      assert.equal(error.retryable, false);
      return true;
    },
  );
});

test("extractTarGz with stripRoot=false preserves root files and blocks path traversal", async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "fluxora-extract-root-"));
  try {
    const validTar = gzipTar([
      { name: "package.json", body: Buffer.from('{"name":"demo"}\n') },
      { name: "src/index.ts", body: Buffer.from("export const x = 1;\n") },
    ]);

    const result = await extractTarGz(
      Readable.from(validTar),
      workDir,
      DEFAULT_INGEST_LIMITS,
      undefined,
      { stripRoot: false },
    );

    assert.equal(result.fileCount, 2);
    assert.equal(
      await readFile(path.join(workDir, "package.json"), "utf8"),
      '{"name":"demo"}\n',
    );
    assert.equal(
      await readFile(path.join(workDir, "src", "index.ts"), "utf8"),
      "export const x = 1;\n",
    );

    const traversalTar = gzipTar([
      { name: "../escape.txt", body: Buffer.from("nope") },
    ]);

    await assert.rejects(
      () =>
        extractTarGz(
          Readable.from(traversalTar),
          workDir,
          DEFAULT_INGEST_LIMITS,
          undefined,
          { stripRoot: false },
        ),
      (error: unknown) => {
        assert.ok(error instanceof IngestionError);
        assert.equal(error.code, "unsafe_archive");
        assert.equal(error.retryable, false);
        return true;
      },
    );
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
