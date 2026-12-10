# Phase 11, Step 75 — Full Security Review & Sandbox Penetration Testing

## 1. Threat Model & Attack Surface

Fluxora processes untrusted repository archives and source code from multi-tenant organizations while holding sensitive infrastructure credentials (`WORKER_DATABASE_URL`, `ObjectStorageClient` S3 keys, `GITHUB_APP_PRIVATE_KEY`, `ANTHROPIC_API_KEY`).

Primary attack surfaces:
1. **Repository Archive Ingestion (`apps/workers/src/ingest/archive.ts`)**: Malicious TAR.GZ archives (path traversal, symlinks, hard links, devices, PAX/GNU longname exploits, zip/gzip bombs, duplicate paths, truncated streams).
2. **Static Analysis Execution (`apps/workers/src/analyze/analyze.ts`, `apps/workers/src/incremental/runner.ts`)**: Pathological ASTs, deeply nested syntax, catastrophic CPU/memory exhaustion, non-preemptible synchronous JS/WASM parsing, and potential access to host secrets/DB if run in-process.
3. **API & RBAC Boundary (`apps/api/src/http/`)**: Unauthenticated routes, missing role checks (`viewer` performing mutations), cross-tenant ID spoofing.
4. **Database & Tenant Isolation (`packages/db/`)**: PostgreSQL RLS enforcement, least-privilege roles (`fluxora_app`, `fluxora_worker`, `fluxora_read_replica`), append-only `audit_log`.
5. **AI Layer (`apps/workers/src/ai/`)**: Prompt injection from repository content, tool-argument manipulation, unbounded tool/simulation loops.
6. **Secrets & Logging (`apps/workers/src/github/redact.ts`, `packages/infrastructure/`)**: Secret leakage in logs/spans, Redis key-delimiter injection.

## 2. Control-by-Control Matrix (§11.1–§11.10)

| Section | Control | Status | Enforcement Point & Evidence | Gaps / Notes |
|---|---|---|---|---|
| §11.1 | Clerk JWT auth & GitHub identity | IMPLEMENTED AND VERIFIED | `apps/api/src/auth/clerk.ts`, `apps/api/src/http/server.ts` | `GET /api/v1/telemetry/dummy` lacked auth; fixed in Step 75. |
| §11.1 | RBAC (`owner/admin/member/viewer`) | IMPLEMENTED AND VERIFIED | `apps/api/src/auth/rbac.ts`, `complete-installation.ts`, `repositories.ts`, `impact-analysis.ts`, `simulation.ts`, `chat-query.ts`, `telemetry-ingest.ts` | Step 75 added role checks on all mutating endpoints + `rbac-security.test.ts`. |
| §11.2 | Short-lived GitHub App tokens | IMPLEMENTED AND VERIFIED | `apps/workers/src/github/jwt.ts`, `client.ts` | RS256 8-min JWT, 1h installation token in memory only. |
| §11.2 | KMS envelope encryption at rest | DESIGN ONLY / NOT ENFORCED | `telemetry_sources` regex check only | No KMS provider implemented in `packages/infrastructure` yet. |
| §11.3 | Secrets Manager & `SecretsClient` | PARTIALLY IMPLEMENTED | `packages/infrastructure/src/secrets/*` | `loadGithubAppConfig` reads `process.env` directly instead of `SecretsClient`. |
| §11.4 | PostgreSQL RLS & `FORCE RLS` | IMPLEMENTED AND VERIFIED | `packages/db/migrations/0001`–`0038` | All 25 tables (incl. `audit_log`) enforce `ENABLE` + `FORCE ROW LEVEL SECURITY`. |
| §11.4 | Object storage & Redis tenant prefixing | PARTIALLY IMPLEMENTED | `snapshotObjectKey`, `organizationRedisKey` | Redis key-delimiter (`:`) fixed in Step 75; `S3ObjectStorage` relies on caller prefixing. |
| §11.5 | Least-privilege DB roles | IMPLEMENTED AND VERIFIED | `fluxora_app`, `fluxora_worker`, `fluxora_read_replica` | Verified by `test-database.test.ts`, `read-replica.integration.test.ts`. |
| §11.6 | Append-only `audit_log` | IMPLEMENTED AND VERIFIED | `packages/db/migrations/0038_audit_log.sql`, `audit-log.ts` | Added in Step 75 with `BEFORE UPDATE OR DELETE` trigger + role revokes. |
| §11.7 | Ephemeral resource-limited OS/container sandbox | DESIGN ONLY / NOT ENFORCED | `apps/workers/src/analyze/sandbox.ts` (process-level only) | Subprocess provides secret stripping, `--max-old-space-size`, and `SIGKILL` timeout; **OS container/network/FS sandbox is missing (release blocker)**. |
| §11.7 | No code execution (static analysis only) | IMPLEMENTED AND VERIFIED | `sandbox-pentest.test.ts` | Verified with `package.json` lifecycle scripts, `eval`, `execSync` fixtures. |
| §11.7 | Snapshot immutability & SHA-256 verification | IMPLEMENTED AND VERIFIED | `persist-snapshot.ts`, `analyze.ts` | SHA-256 verified before extraction. |
| §11.8 | Private repo content protection | PARTIALLY IMPLEMENTED | `09-ai-architecture.md`, `ingest.ts` | Scoped AI context; configurable retention purge not yet implemented. |
| §11.9 | Prompt injection & AI tool isolation | IMPLEMENTED AND VERIFIED | `apps/workers/src/ai/chat/tools.ts`, `orchestrator.ts`, `request-builder.ts` | Step 75 sanitized `truncationReason` and clamped orchestrator execution limits. |
| §11.10 | Malicious archives & parser exhaustion | IMPLEMENTED AND VERIFIED | `apps/workers/src/ingest/archive.ts`, `archive-pentest.test.ts`, `sandbox-pentest.test.ts` | Step 75 fixed root-stripping bypass, compressed size limit, duplicate paths, PAX caps, and iterative Tree-sitter AST traversal. |

## 3. Remediations Implemented in Step 75

1. **Preemptive Analysis Subprocess (`apps/workers/src/analyze/sandbox.ts`, `sandbox-worker.ts`, `runner.ts`)**: Moved pure Phase 3 + Graph Projection into a secret-stripped (`buildSanitizedSandboxEnv`), V8-heap-capped (`--max-old-space-size`, bounded to `MAX_ANALYSIS_MAX_HEAP_MB = 4096`), output-bounded, `SIGKILL`-terminable child process. Fixed abort/timer initialization races, synchronized temp-cwd cleanup with child termination, logged cleanup failures observably, typed `SandboxWorkerResponse` properly without `as never`, and added runtime schema + collection-size validation on untrusted stdout.
2. **Archive Hardening (`apps/workers/src/ingest/archive.ts`)**: Validated both `rawName` and `prefix` against absolute, drive-letter, single-backslash root-relative, UNC, NUL, and `..` paths *before* header assembly and `stripArchiveRoot` (and in `resolveSafeArchivePath` before normalization); enforced `maxArchiveBytes` on compressed stream; capped PAX/GNU longname metadata at 1 MiB; rejected duplicate file paths and file/dir collisions.
3. **Tree-sitter Hardening (`apps/workers/src/tree-sitter/parser.ts`)**: Resolved WASM grammars via `createRequire(import.meta.url)` (cwd-independent) and converted `extractAstStructuralUnits` to iterative traversal to prevent stack overflow on deeply nested ASTs.
4. **API RBAC & Auth (`apps/api/src/auth/rbac.ts`, `server.ts`, `repositories.ts`, `github-installations.ts`, `impact-analysis.ts`, `simulation.ts`, `chat-query.ts`, `telemetry-ingest.ts`)**: Separated `READ_ROLES`, `MUTATION_ROLES`, and `ADMIN_ROLES`; fixed `handleGetImpactAnalysis` to use `READ_ROLES`; enforced `MUTATION_ROLES` before body parsing in `handleChatQuery` (due to `AIAnalysis`/job writes and `run_simulation` tool); enforced `ADMIN_ROLES` on `handleConnectRepository`, `handleCompleteGithubInstallation`, and `handleTelemetryIngest`; and added Clerk auth to `/api/v1/telemetry/dummy`.
5. **Durable Append-only Audit Log (`packages/db/migrations/0038_audit_log.sql`, `audit-log.ts`)**: Verified required runtime roles (`fluxora_app`, `fluxora_worker`, `fluxora_read_replica`) exist in `0038_audit_log.sql` before grants, enforced `FORCE ROW LEVEL SECURITY` and `BEFORE UPDATE OR DELETE OR TRUNCATE` immutability trigger, and made `repository.connected` and `github_installation.connected` audit writes atomic within `withTenant` transactions (rolling back on audit failure without holding DB transactions open across external GitHub calls).
6. **AI, Redis, and Log Redaction (`request-builder.ts`, `orchestrator.ts`, `keys.ts`, `redact.ts`)**: Sanitized `truncationReason`, clamped chat orchestrator limits to `CHAT_EXECUTION_LIMITS`, blocked `:`/whitespace in `organizationRedisKey`, and expanded `redactForLog` for `ghp_`/`gho_`/`ghu_`/`ghr_`, `sk-ant-`, and Postgres URL passwords.

## 4. Remaining Production Release Blockers

- **Missing OS-Level Container Sandbox (§11.7)**: Node.js child processes do not enforce non-root UID, `--network=none`, read-only rootfs, PID limits, or seccomp/cgroups. Deploying workers without a container/microVM sandbox (e.g., Docker/gVisor/Firecracker) is a **release blocker**.
- **KMS Envelope Encryption (§11.2 / §11.3)**: Not yet implemented in `packages/infrastructure`.
- **Docker Container Penetration Tests**: Not run on this Windows host (no Docker runtime installed).

## 5. Focused Sandbox Hardening Remediation

- **Deferred Child Termination Cleanup (`apps/workers/src/analyze/sandbox.ts`)**: Removed `detachChildListeners()` from the unconfirmed-termination branch of `fail()`, keeping the `close` listener attached until the child actually closes. Added an idempotent `removeSandboxCwd()` helper wired to `onConfirmedLateClose` via `childClosedPromise` so that if a child closes after `terminationTimeoutMs` (post-rejection), the temp working directory is cleaned up without risking premature deletion or duplicate cleanup attempts. If the child never closes, the directory is preserved and a warning is logged.
- **Complete Structural Output Validation (`apps/workers/src/analyze/sandbox.ts`)**: Hardened `parseAndValidateSandboxOutput()` to validate `GraphNodeTypes` and `GraphEdgeTypes` against `@fluxora/shared-types`, validate `rootNode` and nested AST `children` iteratively (`isValidAstNodeTree`) with `DEFAULT_MAX_SANDBOX_AST_DEPTH = 256` and `DEFAULT_MAX_SANDBOX_AST_NODES = 100_000`, bound `genericStructure.totalNodeCount` and validate `structuralUnits`, and replace length-only `isValidOptionalBoundedArray()` / `isBoundedPlainObjectArray()` checks with element-level validators for `moduleGraph`, `routes`, `events`, `databaseReferences`, `normalized`, and `cacheArtifact.files`.
- **Verification**:
  - `pnpm --filter @fluxora/workers exec vitest run src/analyze/sandbox-pentest.test.ts --reporter=verbose --pool=forks --maxWorkers=1`: 17/17 passed.
  - `pnpm --filter @fluxora/workers exec vitest run src/analyze/analyze-e2e.integration.test.ts --reporter=verbose --pool=forks --maxWorkers=1`: 10/10 passed.
  - `pnpm typecheck`, `pnpm lint`, `pnpm lint:evidence`, `pnpm build`: all passed.
  - `pnpm --filter @fluxora/workers exec vitest run --reporter=dot --pool=forks --maxWorkers=1`: 58 test files passed (667 tests passed).

## 6. Final AST Validation Contract Correction

- **Discovered-Node Budget in `isValidAstNodeTree()` (`apps/workers/src/analyze/sandbox.ts`)**: Fixed node-budget accounting from `visitedNodes + children.length > maxAstNodes` to `visitedNodes + stack.length + children.length > maxAstNodes` so pending entries already waiting on the traversal stack are counted before pushing children. Exported `isValidAstNodeTree()` for direct regression testing.
- **Root-Node Contract Alignment (`apps/workers/src/analyze/sandbox.ts`)**: Added `isValidTreeSitterSyntaxNodeInfo()` to validate `TreeSitterParseResult.rootNode` strictly against `TreeSitterSyntaxNodeInfo` (`type`, optional `textSnippet`, `range`, `childCount`, optional `isError`) without assuming `childCount === children.length`, rejecting any undeclared `children` property (`Object.prototype.hasOwnProperty.call(node, "children")`) while keeping `genericStructure.totalNodeCount` independently bounded by `limits.maxAstNodes`.
- **Regression Tests (`apps/workers/src/analyze/sandbox-pentest.test.ts`)**: Added tests for valid nonzero `childCount` with no `children` array, rejection of undocumented `rootNode.children` payloads, rejection of oversized `rootNode.childCount` and `genericStructure.totalNodeCount`, and rejection of wide/branching ASTs that exceed `maxAstNodes` via pending stack entries in `isValidAstNodeTree()`.
- **Verification**:
  - `pnpm --filter @fluxora/workers exec vitest run src/analyze/sandbox-pentest.test.ts --reporter=verbose --pool=forks --maxWorkers=1`: 17/17 passed.
  - `pnpm typecheck`: passed across all 7 workspace projects.
  - `pnpm lint`: passed.
  - `pnpm lint:evidence`: passed (6 conclusion-producing target files scanned).
