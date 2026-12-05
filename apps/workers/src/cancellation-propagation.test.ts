import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "vitest";

import { JobLeaseLostError, enrichRuntimeGraph } from "@fluxora/db";
import type { Job, Repository } from "@fluxora/shared-types";

import { processChatQueryJob } from "./ai/chat/job-handler.ts";
import { orchestrateChatQuery } from "./ai/chat/orchestrator.ts";
import { orchestrateImpactExplanation } from "./ai/orchestrator.ts";
import { orchestrateSimulationNarration } from "./ai/simulation-orchestrator.ts";
import type { ModelGateway } from "./ai/types.ts";
import { ingestRepositoryJob, type RepositoryIngestDependencies } from "./ingest/ingest.ts";
import { DEFAULT_INGEST_LIMITS } from "./ingest/limits.ts";
import { processPullRequestImpactJob } from "./pull-request/impact-handler.ts";
import { processPullRequestJob } from "./pull-request/processor.ts";
import { processSimulationNarrationJob } from "./simulation/narration-handler.ts";
import { createTelemetryEnrichHandler } from "./telemetry/enrich-handler.ts";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const REPO_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = "33333333-3333-4333-8333-333333333333";
const PR_ID = "44444444-4444-4444-8444-444444444444";
const SIM_ID = "55555555-5555-4555-8555-555555555555";
const CHAT_ID = "66666666-6666-4666-8666-666666666666";

function makeJob(type: string, payload: Record<string, unknown>): Job {
  return {
    id: "77777777-7777-4777-8777-777777777777",
    organizationId: ORG_ID,
    type,
    payload,
    status: "running",
    idempotencyKey: "k-cancel",
    attemptCount: 1,
    maxAttempts: 3,
    configuredMaxAttempts: 3,
    availableAt: new Date(),
    lockedAt: new Date(),
    lockedBy: "w1",
    leaseExpiresAt: new Date(Date.now() + 60_000),
    lastError: null,
    createdAt: new Date(),
    startedAt: new Date(),
    completedAt: null,
    failedAt: null,
  };
}

function makeRepo(): Repository {
  return {
    id: REPO_ID,
    organizationId: ORG_ID,
    githubRepoId: "12345",
    name: "web",
    defaultBranch: "main",
    connectionStatus: "active",
    lastIndexedAt: null,
    createdAt: new Date(),
  };
}

test("processChatQueryJob propagates signal to orchestrator and rethrows abort instead of swallowing", async () => {
  const controller = new AbortController();
  const reason = new JobLeaseLostError("lease lost during chat");
  let receivedSignal: AbortSignal | undefined;

  const job = makeJob("chat.query", {
    chatQueryId: CHAT_ID,
    repositoryId: REPO_ID,
    analysisRunId: RUN_ID,
    question: "What depends on auth?",
  });

  await assert.rejects(
    () =>
      processChatQueryJob(
        job,
        {
          async orchestrateChatQuery(options) {
            receivedSignal = options.signal;
            controller.abort(reason);
            options.signal?.throwIfAborted();
            return {
              status: "completed",
              aiAnalysis: {} as never,
            };
          },
        },
        controller.signal,
      ),
    (err) => err === reason,
  );

  assert.equal(receivedSignal, controller.signal);
});

test("orchestrateChatQuery cancels between gateway round and DB save without persisting failed status", async () => {
  const controller = new AbortController();
  const reason = new JobLeaseLostError("lease lost mid-chat");
  let saveCalls = 0;
  let gatewaySignalAborted = false;

  const gateway: ModelGateway = {
    async generate(req) {
      controller.abort(reason);
      gatewaySignalAborted = req.signal?.aborted ?? false;
      return {
        text: JSON.stringify({
          summary: "ok",
          claims: [],
          confidence: 0.9,
          caveats: [],
        }),
        taskType: "chat_query",
        promptVersion: "v1",
        model: "mock-model",
        provider: "mock",
        inputTokens: 10,
        outputTokens: 10,
        totalTokens: 20,
        costUsd: 0,
        latencyMs: 5,
        providerRequestId: null,
        stopReason: "end_turn",
        isMock: true,
        usedFallback: false,
        attemptCount: 1,
        attempts: [],
      };
    },
  };

  await assert.rejects(
    () =>
      orchestrateChatQuery(
        {
          organizationId: ORG_ID,
          repositoryId: REPO_ID,
          analysisRunId: RUN_ID,
          chatQueryId: CHAT_ID,
          question: "Explain auth",
          signal: controller.signal,
        },
        {
          pool: {} as never,
          gateway,
          getAIAnalysisBySubject: async () => null,
          saveAIAnalysis: async (_pool, input) => {
            saveCalls += 1;
            return {
              id: CHAT_ID,
              organizationId: ORG_ID,
              subjectType: "chat_query",
              subjectId: CHAT_ID,
              status: input.status ?? "pending",
              modelUsed: null,
              promptVersion: "v1",
              inputEvidenceIds: [],
              outputText: null,
              outputStructured: null,
              validationStatus: null,
              tokenCount: 0,
              costUsd: 0,
              latencyMs: 0,
              errorMessage: null,
              metadata: {},
              createdAt: new Date(),
              updatedAt: new Date(),
            };
          },
          getRepositoryById: async () => makeRepo(),
          getAnalysisRunById: async () => ({ id: RUN_ID }) as never,
        },
      ),
    (err) => err === reason,
  );

  // Only the initial pending placeholder save happened before abort; no completed/failed save after abort
  assert.equal(saveCalls, 1);
  assert.equal(gatewaySignalAborted, true);
});

test("ingestRepositoryJob cancels between GitHub resolution and DB snapshot write, preserving workDir cleanup", async () => {
  const controller = new AbortController();
  const reason = new JobLeaseLostError("lease lost during ingest");
  let snapshotCreated = false;
  let eventPublished = false;
  let statusUpdated = false;
  let removedWorkDir: string | undefined;
  const signalsPassed: Array<AbortSignal | undefined> = [];

  const deps: RepositoryIngestDependencies = {
    lookup: {
      async getRepositoryById() {
        return makeRepo();
      },
      async getGithubInstallationId() {
        return "999";
      },
      async updateConnectionStatus() {
        statusUpdated = true;
      },
    },
    github: {
      async mintInstallationToken(_id, signal) {
        signalsPassed.push(signal);
        return "gh-token";
      },
      async getRepository(_token, _repoId, signal) {
        signalsPassed.push(signal);
        return { fullName: "acme/web", defaultBranch: "main" };
      },
      async resolveCommit(_token, _fullName, _ref, signal) {
        signalsPassed.push(signal);
        // Abort right after commit resolution, before workDir/download/DB writes
        controller.abort(reason);
        return {
          sha: "a".repeat(40),
          author: "dev",
          message: "init",
          committedAt: new Date(),
          parentShas: [],
        };
      },
      async downloadTarball() {
        return Readable.from([]);
      },
    },
    limits: DEFAULT_INGEST_LIMITS,
    storage: {
      put: async () => {
        throw new Error("should not upload");
      },
      get: async () => {
        throw new Error("should not get");
      },
      exists: async () => false,
      delete: async () => true,
      close: async () => {},
    },
    objectStorageUri: (key) => `s3://bucket/${key}`,
    snapshots: {
      async create() {
        snapshotCreated = true;
        throw new Error("should not create snapshot");
      },
    },
    events: {
      async publish() {
        eventPublished = true;
        throw new Error("should not publish event");
      },
    },
    createWorkDir: async () => "/tmp/mock-workdir",
    removeWorkDir: async (dir) => {
      removedWorkDir = dir;
    },
  };

  const job = makeJob("repository.ingest", {
    repositoryId: REPO_ID,
    ref: "main",
  });

  await assert.rejects(
    () => ingestRepositoryJob(job, deps, controller.signal),
    (err) => err === reason,
  );

  assert.equal(signalsPassed.length, 3);
  assert.ok(signalsPassed.every((s) => s === controller.signal));
  assert.equal(snapshotCreated, false);
  assert.equal(eventPublished, false);
  assert.equal(statusUpdated, false);
  assert.equal(removedWorkDir, undefined); // aborted before createWorkDir
});

test("ingestRepositoryJob cleans up created workDir in finally when aborted after createWorkDir", async () => {
  const controller = new AbortController();
  const reason = new JobLeaseLostError("lease lost during download");
  let removedWorkDir: string | undefined;

  const deps: RepositoryIngestDependencies = {
    lookup: {
      async getRepositoryById() {
        return makeRepo();
      },
      async getGithubInstallationId() {
        return "999";
      },
      async updateConnectionStatus() {},
    },
    github: {
      async mintInstallationToken() {
        return "gh-token";
      },
      async getRepository() {
        return { fullName: "acme/web", defaultBranch: "main" };
      },
      async resolveCommit() {
        return {
          sha: "a".repeat(40),
          author: "dev",
          message: "init",
          committedAt: new Date(),
          parentShas: [],
        };
      },
      async downloadTarball(_t, _f, _c, _l, signal) {
        controller.abort(reason);
        signal.throwIfAborted();
        return Readable.from([]);
      },
    },
    limits: DEFAULT_INGEST_LIMITS,
    storage: {
      put: async () => {},
      get: async () => new Uint8Array(),
      exists: async () => false,
      delete: async () => true,
      close: async () => {},
    },
    objectStorageUri: (key) => `s3://bucket/${key}`,
    snapshots: {
      async create() {
        throw new Error("should not create snapshot");
      },
    },
    createWorkDir: async () => "/tmp/mock-workdir-2",
    removeWorkDir: async (dir) => {
      removedWorkDir = dir;
    },
  };

  const job = makeJob("repository.ingest", {
    repositoryId: REPO_ID,
    ref: "main",
  });

  await assert.rejects(
    () => ingestRepositoryJob(job, deps, controller.signal),
    (err) => err === reason,
  );

  assert.equal(removedWorkDir, "/tmp/mock-workdir-2");
});

test("processPullRequestJob passes signal to GitHub client and aborts before savePullRequestWithFiles", async () => {
  const controller = new AbortController();
  const reason = new JobLeaseLostError("lease lost during PR fetch");
  let savedCalled = false;
  let prSignal: AbortSignal | undefined;
  let filesSignal: AbortSignal | undefined;

  const job = makeJob("pull_request.webhook", {
    eventType: "pull_request",
    organizationId: ORG_ID,
    installationId: "999",
    action: "opened",
    repository: {
      githubRepoId: "12345",
      name: "web",
      owner: "acme",
      fullName: "acme/web",
    },
    pullRequest: {
      number: 42,
      url: "https://github.com/acme/web/pull/42",
      baseRef: "main",
      baseSha: "a".repeat(40),
      headRef: "feat",
      headSha: "b".repeat(40),
    },
  });

  await assert.rejects(
    () =>
      processPullRequestJob(
        job,
        {
          lookup: {
            async getRepositoryByGithubRepoId() {
              return makeRepo();
            },
          },
          github: {
            async mintInstallationToken(_id, signal) {
              assert.equal(signal, controller.signal);
              return "gh-token";
            },
            async getPullRequest(_t, _f, _n, signal) {
              prSignal = signal;
              return {
                githubPrId: "100",
                number: 42,
                title: "Test PR",
                htmlUrl: "https://github.com/acme/web/pull/42",
                state: "open",
                merged: false,
                baseRef: "main",
                baseSha: "a".repeat(40),
                headRef: "feat",
                headSha: "b".repeat(40),
                authorLogin: "dev",
                authorId: "1",
              };
            },
            async getPullRequestFiles(_t, _f, _n, opts) {
              filesSignal = opts?.signal;
              controller.abort(reason);
              return [];
            },
          },
          storage: {
            async savePullRequestWithFiles() {
              savedCalled = true;
              throw new Error("should not save");
            },
          },
          limits: {
            maxFileCount: 100,
            maxPatchBytesPerFile: 10_000,
            maxTotalPatchBytes: 50_000,
          },
        },
        controller.signal,
      ),
    (err) => err === reason,
  );

  assert.equal(prSignal, controller.signal);
  assert.equal(filesSignal, controller.signal);
  assert.equal(savedCalled, false);
});

test("processPullRequestImpactJob aborts between persistAnalysis and explainImpact", async () => {
  const controller = new AbortController();
  const reason = new JobLeaseLostError("lease lost after impact persist");
  let explainCalled = false;

  const job = makeJob("pull_request.impact_analysis", {
    pullRequestId: PR_ID,
    analysisRunId: RUN_ID,
  });

  await assert.rejects(
    () =>
      processPullRequestImpactJob(
        job,
        {
          async persistAnalysis(_opts, signal) {
            assert.equal(signal, controller.signal);
            controller.abort(reason);
            return {
              impactAnalysis: {
                id: "88888888-8888-4888-8888-888888888888",
                status: "completed",
              } as never,
              evidenceRecords: [],
            };
          },
          async explainImpact() {
            explainCalled = true;
            throw new Error("should not explain");
          },
        },
        controller.signal,
      ),
    (err) => err === reason,
  );

  assert.equal(explainCalled, false);
});

test("orchestrateImpactExplanation aborts before gateway and does not persist failed status", async () => {
  const controller = new AbortController();
  const reason = new JobLeaseLostError("lease lost in impact explanation");
  let gatewayCalled = false;
  let saveCalls = 0;

  await assert.rejects(
    () =>
      orchestrateImpactExplanation(
        {
          organizationId: ORG_ID,
          impactAnalysisId: PR_ID,
          signal: controller.signal,
        },
        {
          pool: {} as never,
          gateway: {
            async generate() {
              gatewayCalled = true;
              throw new Error("should not call gateway");
            },
          },
          getAIAnalysisBySubject: async () => null,
          saveAIAnalysis: async (_pool, input) => {
            saveCalls += 1;
            return { id: PR_ID, status: input.status } as never;
          },
          loadContext: async () => {
            controller.abort(reason);
            return { allowedEvidenceIds: new Set<string>() } as never;
          },
        },
      ),
    (err) => err === reason,
  );

  assert.equal(gatewayCalled, false);
  assert.equal(saveCalls, 1); // only pending placeholder
});

test("processSimulationNarrationJob and orchestrateSimulationNarration propagate abort without swallowing", async () => {
  const controller = new AbortController();
  const reason = new JobLeaseLostError("lease lost in simulation narration");
  let saveCalls = 0;
  let gatewayCalled = false;

  const job = makeJob("simulation.narration", {
    simulationId: SIM_ID,
  });

  await assert.rejects(
    () =>
      processSimulationNarrationJob(
        job,
        {
          async orchestrateNarration(options) {
            return orchestrateSimulationNarration(options, {
              pool: {} as never,
              gateway: {
                async generate() {
                  gatewayCalled = true;
                  throw new Error("should not call gateway");
                },
              },
              getAIAnalysisBySubject: async () => null,
              saveAIAnalysis: async (_pool, input) => {
                saveCalls += 1;
                return { id: SIM_ID, status: input.status } as never;
              },
              loadContext: async () => {
                controller.abort(reason);
                return { allowedEvidenceIds: new Set<string>() } as never;
              },
            });
          },
        },
        controller.signal,
      ),
    (err) => err === reason,
  );

  assert.equal(gatewayCalled, false);
  assert.equal(saveCalls, 1); // only pending placeholder
});

test("telemetry.enrich handler passes signal to enrichRuntimeGraph and aborts before DB pool checkout", async () => {
  const controller = new AbortController();
  const reason = new JobLeaseLostError("lease lost in telemetry enrich");
  controller.abort(reason);

  let poolConnectCalled = false;
  const fakePool = {
    async connect() {
      poolConnectCalled = true;
      throw new Error("should not connect");
    },
  } as never;

  const handler = createTelemetryEnrichHandler({
    pool: fakePool,
    enrichRuntimeGraph,
  });

  const job = makeJob("telemetry.enrich", {
    repositoryId: REPO_ID,
    analysisRunId: RUN_ID,
  });

  await assert.rejects(
    () => handler(job, { signal: controller.signal }),
    (err) => err === reason,
  );
  assert.equal(poolConnectCalled, false);
});
