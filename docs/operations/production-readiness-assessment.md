# Fluxora — Production Readiness & Launch Audit

**Audit Date:** 2026-12-12

**Audit Baseline:** `anu-priya-1999/fluxora` (`main` @ `dc7dc27` + uncommitted Global Step 78 working-tree changes + Step 79 `ADR-027` proposal)

**Scope:** Full-repository production-readiness audit across Execution Security, Encryption & Key Management, Disaster Recovery & Durability, Observability & Alerting, Infrastructure & Deployment Security, Reliability & Operations, and Production Validation.

> **Step 79 Update (`ADR-027`, `Proposed`, Revised 2026-12-13):** [`docs/architecture/ADR-027-production-architecture.md`](../architecture/ADR-027-production-architecture.md) defines the `Proposed` target AWS architecture (ECS Fargate Firecracker microVMs with a brokered zero-`taskRoleArn` `analysis` pool, private VPC SG-to-SG snapshot/result transfer, `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` unset while `ECS_CONTAINER_METADATA_URI_V4` remains non-secret metadata only, Route 53 Resolver DNS Firewall filtering `AmazonProvidedDNS`, scoped Fargate 1.4+ `ecr.api`/`ecr.dkr`/`logs`/`s3` VPC endpoints, Remediation A mutual-auth bootstrap replacing plaintext `FLUXORA_TASK_TOKEN` in `containerOverrides`, Remediation B isolated analysis workload boundary, and Remediation C cloud-independent `KeyProvider` envelope encryption), **$195.00** AWS credit budget (**$156.00** planned validation ceiling / **$39.00** protected reserve; **$35.90** line-item active spend + **$74.10** idle/debugging buffer = **$110.00** planned validation total), and Free Plan vs. Paid Plan eligibility matrix (`Owner verification required`). **Non-negotiable sequencing:** All **96 Global Steps** (Steps 80–91 pre-AWS engineering + Steps 92–96 portfolio/demo polish, `$0.00` AWS spend) must complete **before** any AWS provisioning or live AWS integration in the explicitly deferred **Post-Step-96 AWS Phase**. All seven P0 blockers remain **open and unimplemented**, and local/application tests do **not** constitute deployed production security guarantees.

---

## 1. Executive Assessment

**Verdict: NOT PRODUCTION-READY.**

Fluxora has a strong, well-tested deterministic core, PostgreSQL `FORCE ROW LEVEL SECURITY` tenant isolation, runtime identity separation (`fluxora_app`, `fluxora_worker`, `fluxora_read_replica`, `fluxora_queue`), fail-closed per-organization Redis rate limiting, and solid Phase 11 hardening foundations (process-level analysis sandboxing, archive/parser hardening, durable `audit_log`, OpenTelemetry SDK wiring, and a verified local DR drill).

However, **seven P0 launch blockers** prevent Fluxora from safely serving production multi-tenant traffic today:

1. **No OS-level container/microVM sandbox or network egress isolation (Area A):** `apps/workers/src/analyze/sandbox.ts` isolates static analysis in an ephemeral Node.js child process with a stripped environment, V8 heap cap, and `SIGKILL` timeout, **not** an OS-isolated container (`--network=none`, non-root UID, read-only rootfs, seccomp, cgroup CPU/PID limits). Furthermore, `apps/workers/src/handlers.ts` registers all job types in a single worker process holding S3, GitHub App, and Anthropic credentials.
2. **No KMS envelope encryption or Secrets Manager runtime integration (Area B):** `packages/infrastructure` has no KMS client, DEK/KEK envelope encryption, key hierarchy, or rotation/revocation mechanism (`telemetry_sources.connection_config` only enforces a regex format placeholder). `SecretsManagerProvider` exists in `packages/infrastructure/src/secrets/aws-secrets-manager.ts` but is never wired into API or worker startup.
3. **No enforced encryption in transit or at rest across data stores (Area B):** `packages/db/src/pool.ts`, `packages/infrastructure/src/redis/node-redis.ts`, and `packages/infrastructure/src/object-storage/s3.ts` do not enforce PostgreSQL SSL (`rejectUnauthorized`), Redis TLS, or S3 `ServerSideEncryption` (`aws:kms`).
4. **No automated production backups, WAL archiving/PITR, or S3 durability controls (Area C):** Global Step 78 proved recoverability only for a **single isolated local drill** (`4,948 ms` local RTO on a 3-snapshot fixture; **local RPO was not measured**). Automated scheduled PostgreSQL backups, WAL archiving/PITR, off-site immutable storage, S3 Bucket Versioning, Object Lock, and Cross-Region Replication are not configured.
5. **No production containerization, IaC, environment separation, or CD pipeline (Area E):** The repository contains zero `Dockerfile`s, zero IaC/deployment manifests (Terraform, ECS, Cloud Run, Kubernetes), no `apps/web/next.config.*`, and `.github/workflows/ci.yml` runs CI checks only.
6. **No live observability collector, alert evaluation, or on-call paging (Area D):** `docs/operations/on-call-alerting.md` explicitly notes that alert delivery is **not live**. `.observability/collector-config.yaml` uses a local `debug` exporter only; no Prometheus, Alertmanager, Grafana, PagerDuty/Opsgenie, or exporter dead-man's switch is provisioned.
7. **Incomplete readiness probes and WebSocket/HTTP drain on shutdown (Area E/F):** `apps/api/src/http/server.ts` exposes `/healthz` (checking primary DB `SELECT 1` only) with no `/readyz` or `/livez` separation, no Redis/S3/replica readiness checks, and `setupWebSocketServer`'s handle is ignored so `server.ts` does not explicitly close WebSocket connections or enforce a drain timeout on `SIGINT`/`SIGTERM`.

---

## 2. Classification Definitions

Every finding in this assessment uses one of five strict classifications:

- **Implemented and verified:** Actual implementation exists in code/config and relevant behavior has been tested.
- **Implemented, partially verified:** Implementation exists, but production behavior, scale, or failure modes remain unverified.
- **Documentation-only:** Described in `docs/` but not operationally implemented in code, config, or infrastructure.
- **Missing:** No adequate implementation found in the repository.
- **External dependency / decision required:** Requires cloud infrastructure, credentials, cloud-provider selection, budget approval, or an explicit architecture decision.

---

## 3. Audit Findings by Priority

### 3.1 P0 — Launch Blockers

#### [P0-1] OS-Level Analysis Sandbox & Worker Pool Privilege Separation (Area A)
- **Classification:** `Implemented, partially verified` (process-level subprocess sandbox & archive hardening) / `Missing` (OS-level container/microVM isolation, network egress block, worker pool separation).
- **Evidence:**
  - `apps/workers/src/analyze/sandbox.ts`: `runIsolatedPhase3Analysis`, `spawnAnalysisSubprocess`, `buildSanitizedSandboxEnv`, `parseAndValidateSandboxOutput`, `--max-old-space-size` (`DEFAULT_ANALYSIS_MAX_HEAP_MB = 512`, `MAX_ANALYSIS_MAX_HEAP_MB = 4096`), `SIGKILL` preemption.
  - `apps/workers/src/analyze/sandbox-worker.ts`: Subprocess entrypoint with `cacheStorage: null`.
  - `apps/workers/src/incremental/runner.ts:114, 589`: `useIsolatedSandbox = input.isolated ?? true`.
  - `apps/workers/src/ingest/archive.ts`: `extractTarGz`, `TarExtractWritable`, `assertSafeRawArchiveEntryName`, `resolveSafeArchivePath`, `MAX_TAR_META_BYTES = 1 MiB`, symlink/hardlink/device/FIFO rejection.
  - `apps/workers/src/handlers.ts:72-109`: `createDefaultJobHandlers()` registers `repository.ingest`, `repository.analyze`, `ai.*`, `simulation.*`, and `telemetry.enrich` in one worker process.
  - `apps/workers/src/analyze/sandbox-pentest.test.ts` (17 tests) & `apps/workers/src/ingest/archive-pentest.test.ts` (18 scenarios).
  - `docs/architecture/11-security-architecture.md` §11.7 & §11.12.
- **Current behavior:** Static analysis runs in an ephemeral Node.js child process with stripped env vars, V8 heap limit, output byte caps, runtime schema validation, and `SIGKILL` timeout. Archive extraction blocks path traversal, symlinks, and decompression bombs.
- **Missing behavior or risk:** A restricted Node.js subprocess is **not** an OS-isolated sandbox. It lacks non-root UID isolation, `--network=none` / egress firewalling, read-only rootfs, seccomp-bpf, and cgroup CPU/PID limits. There is no runtime fail-closed check verifying OS isolation is active. Additionally, all job handlers run in the same worker process, meaning the parent process of `sandbox-worker.ts` still holds `GITHUB_APP_PRIVATE_KEY`, `ANTHROPIC_API_KEY`, and S3 credentials.
- **Why it matters in production:** Untrusted customer repositories are attacker-controlled input. Any Node.js/V8/Tree-sitter WASM memory-corruption or sandbox-escape bug in a shared process without OS-level containment exposes host credentials, network egress, and sibling tenants' in-flight data.
- **Required implementation and verification:** Deploy `repository.analyze` in an isolated worker pool with OS-level container/microVM boundaries (non-root UID, `--network=none`, read-only rootfs, `PIDs` limit, cgroup CPU/memory limits, seccomp), enforce a startup fail-closed isolation check in production, split worker pools per `13-deployment-architecture.md` §13.3, and run adversarial verification in the containerized environment.
- **Dependencies and decisions:** Compute platform choice (e.g., ECS Fargate task isolation, Cloud Run/gVisor, Firecracker, or dedicated sandbox runner).

#### [P0-2] KMS Envelope Encryption, Key Hierarchy, Rotation & Secrets Manager Wiring (Area B)
- **Classification:** `Missing` (KMS, envelope encryption, rotation, revocation, crypto audit) / `Implemented, partially verified` (`SecretsManagerProvider` exists unused at startup).
- **Evidence:**
  - `packages/infrastructure/src/secrets/aws-secrets-manager.ts`: `SecretsManagerProvider` (`GetSecretValueCommand`).
  - `packages/infrastructure/src/secrets/cached.ts` & `env.ts`: `CachedSecretsClient`, `EnvSecretsProvider`.
  - `apps/workers/src/ai/config.ts:51-57`: Sole caller of `SecretsClient` (defaults to `EnvSecretsProvider`).
  - `apps/api/src/config.ts`, `apps/api/src/auth/clerk.ts`, `apps/api/src/github/config.ts`, `apps/workers/src/github/config.ts`: Read `CLERK_SECRET_KEY` and `GITHUB_APP_PRIVATE_KEY` directly from `process.env` / file path.
  - `apps/api/src/env.ts` & `apps/workers/src/env.ts`: `loadRootEnv()` reads `.env` at startup.
  - `packages/db/migrations/0029_runtime_telemetry_storage.sql:33-35` & `packages/db/src/repositories/telemetry.ts:31, 189-198`: Regex constraint `^(enc|kms):v[0-9]+:[^\s]+$` only.
  - Zero occurrences of `createCipheriv`, `createDecipheriv`, or `@aws-sdk/client-kms` across `apps/` and `packages/`.
- **Current behavior:** Secrets are read from environment variables / `.env` files. `telemetry_sources.connection_config` validates an opaque string prefix without actual encryption or decryption.
- **Missing behavior or risk:** No KMS-backed DEK/KEK envelope encryption, no key hierarchy or per-tenant encryption context, no key rotation or revocation, no cryptographic audit trail, and `SecretsManagerProvider` is not wired into API/worker bootstrap.
- **Why it matters in production:** Storing customer telemetry credentials or GitHub App keys without KMS envelope encryption violates `11-security-architecture.md` §11.2/§11.3 and prevents safe key rotation or revocation on compromise.
- **Required implementation and verification:** Implement KMS client + AES-256-GCM envelope encryption/decryption in `packages/infrastructure` with tenant-bound AAD (`organizationId`), key version metadata, rotation/revocation support, and startup `SecretsClient` wiring across API and workers. Verify with integration tests against a KMS-compatible endpoint/emulator and a rotation drill.
- **Dependencies and decisions:** Cloud KMS provider selection (AWS KMS / GCP KMS / Vault Transit) and IAM key policies.

#### [P0-3] Encryption in Transit & at Rest Across PostgreSQL, Redis, S3 & Backups (Area B)
- **Classification:** `Missing` / `External dependency / decision required`.
- **Evidence:**
  - `packages/db/src/pool.ts:71-100`: `createPool` and `createReadReplicaPool` pass `connectionString` to `new pg.Pool(...)` without explicit TLS/CA verification (`ssl: { rejectUnauthorized: true }`) in production.
  - `packages/infrastructure/src/redis/node-redis.ts:34-36`: `RedisAdapter` calls `createClient({ url: options.url })` without explicit TLS enforcement in production.
  - `packages/infrastructure/src/object-storage/s3.ts:39-67`: `S3ObjectStorage.put` sends `PutObjectCommand` without `ServerSideEncryption` (`aws:kms` / `AES256`) or `SSEKMSKeyId`.
  - `docker-compose.yml:7-59`: Local Postgres, Redis, and MinIO run unencrypted.
- **Current behavior:** Transport and storage encryption rely entirely on external URL query parameters (`?sslmode=verify-full`, `rediss://`) or default bucket policies, with no code-level enforcement.
- **Missing behavior or risk:** Misconfigured production URLs or buckets can silently fall back to plaintext traffic or unencrypted S3 objects.
- **Why it matters in production:** Violates `11-security-architecture.md` §11.8 (encryption in transit everywhere and at rest for private repository snapshots and graph data).
- **Required implementation and verification:** Enforce TLS (`sslmode=verify-full` / `rejectUnauthorized: true` for Postgres, `rediss://` for Redis) when `NODE_ENV === "production"`, pass `ServerSideEncryption` (+ optional `SSEKMSKeyId`) in `S3ObjectStorage`, and enable managed encryption at rest on RDS/Postgres, Redis, S3, and backup buckets.
- **Dependencies and decisions:** Cloud provider managed service TLS CA bundles and KMS key ARNs/IDs.

#### [P0-4] Automated PostgreSQL Backups, WAL Archiving / PITR, Off-Site Storage & S3 Durability (Area C)
- **Classification:** `Implemented, partially verified` (local DR drill & outbox replay) / `Missing` & `External dependency / decision required` (automated prod backups, PITR, off-site immutability, S3 versioning/CRR).
- **Evidence:**
  - `scripts/disaster-recovery/drill.ts`, `safety.ts`, `object-storage-dr.ts`, `consistency.ts`: Verified local `pg_dump`/`pg_restore` + `FilesystemObjectStorage` SHA-256 verification + `JobWorker` + RLS drill (`pnpm dr:drill`).
  - `packages/db/src/repositories/outbox-replay.ts` & `packages/db/migrations/0039_outbox_replay_ledger.sql`: Idempotent outbox replay (`repository.indexed` -> `repository.analyze`) with `outbox_replay_records` ledger under `FORCE RLS`.
  - `docs/operations/disaster-recovery.md` §10 & §13: Explicitly records that local RPO was **not measured** (`localRpoMeasured = false` on a static idle fixture), local RTO (`4,948 ms`) was a single isolated local-drill measurement on 3 snapshots (**not** a production guarantee), and scheduled backups, WAL/PITR, off-site immutable storage, and S3 versioning/CRR are unconfigured.
  - `docker-compose.yml:57`: `minio-init` creates `local/fluxora` without versioning or replication.
- **Current behavior:** Recovery procedures and outbox replay work in a local isolated drill, but zero automated backup or replication infrastructure exists.
- **Missing behavior or risk:** No automated scheduled PostgreSQL backups, no WAL archiving or tested PITR, no off-site/immutable backup storage (Object Lock), no S3 bucket versioning or cross-region replication, no backup failure alerts, and no measured production RTO/RPO.
- **Why it matters in production:** A single database corruption, accidental deletion, or region/AZ storage loss would result in permanent customer data loss.
- **Required implementation and verification:** Configure automated PostgreSQL backups + continuous WAL archiving/PITR, encrypted off-site immutable backup storage, S3 Bucket Versioning + Object Lock + CRR, backup monitoring/alerts, and execute a staging PITR drill under concurrent write load to measure actual RPO and RTO.
- **Dependencies and decisions:** Cloud provider backup/RDS/PITR selection, approved production RTO/RPO SLA targets, retention duration, and cross-region budget.

#### [P0-5] Production Containerization, IaC, Environment Separation & CD Pipeline (Area E)
- **Classification:** `Missing` (container builds, IaC, CD) / `Documentation-only` (`docs/architecture/13-deployment-architecture.md` §13.1–13.4).
- **Evidence:**
  - Workspace search confirms **zero** `Dockerfile`s, Terraform/Pulumi/CDK/CloudFormation/Helm/k8s manifests, or `apps/web/next.config.*`.
  - `.github/workflows/ci.yml` (lines 1–101): Runs `db:migrate`, `lint`, `lint:evidence`, `typecheck`, `test`, `build` only.
  - `docs/architecture/13-deployment-architecture.md`: Documents preview/staging/production environments, container platform, worker pools, and rolling/blue-green CD with auto-rollback, none of which exist in code.
- **Current behavior:** Services can only run locally via Node.js/pnpm (`--experimental-strip-types` for API/workers, `next build` for web) against `docker-compose.yml`.
- **Missing behavior or risk:** No reproducible container images, no network/VPC boundaries, no IAM service identities, no automated staging/production deployment, and no rollback automation.
- **Why it matters in production:** Fluxora cannot be deployed, scaled, network-isolated, or safely rolled back without container images and IaC.
- **Required implementation and verification:** Create hardened multi-stage `Dockerfile`s (non-root user) for API, Web, Workers, and Analysis Sandbox; add `apps/web/next.config.*` with security headers; author IaC for VPC/private subnets, managed Postgres (primary + replica), Redis, S3, and container platform; build CD pipelines for staging and production with migration gating and rollback.
- **Dependencies and decisions:** Cloud provider (AWS/GCP/etc.), container runtime (ECS Fargate / Cloud Run / etc.), and domain/TLS/CDN provider.

#### [P0-6] Live Observability Collection, Alert Evaluation & On-Call Paging Pipeline (Area D)
- **Classification:** `Implemented, partially verified` (OTel SDK in API & Workers) / `Documentation-only` (alerting & paging in `docs/operations/on-call-alerting.md`).
- **Evidence:**
  - `packages/observability/src/sdk.ts`, `config.ts`, `signals.ts`, `tracer.ts`: OTLP/HTTP protobuf exporters defaulting to `http://localhost:4318`.
  - `apps/api/src/telemetry.ts` & `apps/workers/src/telemetry.ts`: Preloaded OTel SDK bootstrap with shutdown flush.
  - `.observability/collector-config.yaml`: Local `debug` exporter only.
  - `docs/operations/on-call-alerting.md:3-4, 138-151`: Explicitly states alert delivery is **not live** and no OTel Collector, Prometheus/Alertmanager, Grafana, PagerDuty, or dead-man's switch is provisioned.
- **Current behavior:** Metrics, traces, and logs are emitted in-process and exported over OTLP/HTTP, but nothing collects, stores, graphs, or alerts on them in production.
- **Missing behavior or risk:** Production outages (`503` fail-closed rate limiting, DB pool exhaustion, AI provider failure, OTel pipeline failure) will go undetected until customers report them.
- **Why it matters in production:** Operating multi-tenant services without live telemetry retention, alert evaluation, and paging makes SLA/incident response impossible.
- **Required implementation and verification:** Provision production OTel Collector, metrics/logs/traces backend, alert rules from `on-call-alerting.md`, Grafana/APM dashboards, PagerDuty/Opsgenie routing, and an external dead-man's switch; verify end-to-end alert firing and paging in staging.
- **Dependencies and decisions:** Observability vendor/stack selection (managed APM vs. self-hosted Prometheus/Grafana/Tempo/Loki) and on-call rotation ownership.

#### [P0-7] Health/Readiness/Liveness Probes & Graceful WebSocket/HTTP Shutdown (Area E/F)
- **Classification:** `Implemented, partially verified`.
- **Evidence:**
  - `apps/api/src/http/server.ts:222-225, 819-835`: `GET /healthz` runs `getPool().query("SELECT 1")` only.
  - `apps/api/src/http/server.ts:198`: `setupWebSocketServer(server)` return value (`FluxoraWsServer`) is ignored.
  - `apps/api/src/server.ts:20-35`: `shutdown()` calls `server.close(...)`, `closeApiRedisClient()`, `closePool()`, `shutdownTelemetry()`, `process.exit(0)` with no forced drain timeout and no `wsServer.close()`.
  - `apps/workers/src/run.ts`: No health/liveness endpoint for container orchestrator probing.
- **Current behavior:** `/healthz` only checks primary Postgres; API shutdown waits indefinitely on open HTTP/WS connections.
- **Missing behavior or risk:** Load balancers/orchestrators cannot distinguish liveness from readiness (e.g., Redis unavailable -> API fails closed with `503` on protected routes while `/healthz` still returns `200`). Rolling deploys can hang or drop active WebSocket clients ungracefully.
- **Why it matters in production:** Causes failed rolling deployments, traffic routed to unready API instances, and hanging shutdowns past orchestrator `SIGTERM` grace periods.
- **Required implementation and verification:** Separate `/livez` (process alive) and `/readyz` (primary DB, Redis, S3, and optional replica checks), close `FluxoraWsServer` with a bounded drain timeout on `SIGINT`/`SIGTERM`, and expose a worker liveness/readiness probe. Verify with integration tests and rolling-restart tests.
- **Dependencies and decisions:** Container orchestrator health-check contract.

---

### 3.2 P1 — Required Before General Availability

#### [P1-1] Missing Operational Telemetry Signals (Area D/F)
- **Classification:** `Missing` (documented as gaps in `docs/operations/on-call-alerting.md` §7).
- **Evidence:** `docs/operations/on-call-alerting.md:138-151`, `packages/observability/src/signals.ts`, `packages/db/src/pool.ts` (`checkReadReplicaHealth()` never scheduled periodically, probes `SELECT 1` not WAL lag), `apps/workers/src/worker.ts` (no `failJob`/`retryFailedJob`/`JobLeaseLostError` counters), `packages/infrastructure/src/object-storage/s3.ts` & `redis/node-redis.ts` (no OTel error/latency counters), `apps/web/` (no OTel SDK).
- **Missing behavior or risk:** No visibility into job queue backlog/oldest pending job age, worker failure/lease-loss rates, read-replica WAL replay lag, API route-group HTTP 5xx rates, S3/Redis non-rate-limit errors, or container CPU/RSS/OOM events.
- **Required implementation and verification:** Add periodic queue depth/age gauge, worker outcome & lease-loss counters, periodic replica health + WAL lag probe (`pg_last_xact_replay_timestamp()`), bounded HTTP 5xx route-group counter, S3/Redis error/latency counters, and host/container cgroup metrics.

#### [P1-2] Worker Concurrency, Pool Tuning & Dependency Resilience (Area F)
- **Classification:** `Implemented, partially verified` / `Missing`.
- **Evidence:** `apps/workers/src/worker.ts:191-208` (sequential single-job `runOnce()` loop), `packages/db/src/pool.ts:71-83` (primary pool `max: 10` hardcoded), `packages/infrastructure/src/redis/node-redis.ts` & `object-storage/s3.ts` (default SDK retries only, no explicit timeouts or circuit breakers).
- **Missing behavior or risk:** Single-job sequential worker loop limits throughput per container; hardcoded `max: 10` primary pool cannot be tuned per workload without code changes; transient S3/Redis stalls lack explicit timeout/circuit-breaker bounds.
- **Required implementation and verification:** Make primary pool size configurable (`DATABASE_MAX_POOL_SIZE`), configure explicit timeouts/retries on Redis and S3 clients, add queue-depth-aware backpressure/concurrency controls, and test under simulated dependency stalls.

#### [P1-3] CI/CD Security Gates & Test-Scope Completeness (Area E/G)
- **Classification:** `Missing`.
- **Evidence:** `.github/workflows/ci.yml` (no `pnpm audit`, no CodeQL/Semgrep SAST, no secret scanning, no container scanning, no Redis service in CI, no `eval:ai`), `vitest.config.ts:6-9` (excludes `scripts/disaster-recovery/dr-drill.test.ts`).
- **Missing behavior or risk:** Vulnerable dependencies, leaked secrets, or DR regressions in `scripts/disaster-recovery/` can merge to `main` undetected by CI.
- **Required implementation and verification:** Add `pnpm audit`, SAST, secret scanning, container image scanning (Trivy/Grype), Redis CI service for real Redis rate-limit integration tests, and `dr-drill.test.ts` execution to CI.

#### [P1-4] Production-Like E2E, Load/Stress/Endurance & Chaos/Failure-Injection Validation (Area G)
- **Classification:** `Missing`.
- **Evidence:** `apps/workers/src/benchmarks/cli.ts` (`SEQUENTIAL_IN_PROCESS_METHODOLOGY`, max 20 runs), `docs/DESIGN.md:14188` (multi-node replica failover untested), zero Playwright/Cypress browser E2E tests, zero chaos/failure-injection suites.
- **Missing behavior or risk:** No evidence of sustained concurrent API + worker throughput at 10x target volume, memory leak stability over hours, or clean recovery during live Postgres/replica/Redis/S3 outages.
- **Required implementation and verification:** Implement staging E2E suite (Playwright), concurrent API+worker load/stress/soak test suite, and failure-injection drills (primary/replica failover, Redis outage, S3 timeout, worker `SIGKILL` mid-job).

#### [P1-5] Web Security Headers (`next.config.*`) & Runtime `.env` Loading Guard (Area E)
- **Classification:** `Missing` (`apps/web/next.config.*`) / `Implemented, partially verified` (log redaction).
- **Evidence:** `apps/web/` has no `next.config.*`; `apps/api/src/env.ts` & `apps/workers/src/env.ts` call `loadRootEnv()` unconditionally; `apps/api/src/github/redact.ts` & `apps/workers/src/github/redact.ts` redact known token prefixes.
- **Missing behavior or risk:** Next.js frontend lacks explicit CSP, `X-Frame-Options`, `Strict-Transport-Security`, and `X-Content-Type-Options` configuration. Production processes should not depend on local `.env` file discovery.
- **Required implementation and verification:** Add `apps/web/next.config.ts` with production security headers/CSP, skip `.env` file loading when `NODE_ENV === "production"`, and audit structured logs for PII/secret leakage.

---

### 3.3 P2 — Post-Launch Improvements

#### [P2-1] Automated Migration Expand/Contract & Rollback Playbooks (Area E/G)
- **Classification:** `Documentation-only` (`docs/architecture/13-deployment-architecture.md` §13.5).
- **Evidence:** `packages/db/package.json:11-15` (`migrate`, `seed`, `reset` only; forward-only migrations).
- **Required implementation and verification:** Add CI schema-compatibility checks (ensuring N-1 application compatibility during rolling deploys) and documented forward-fix/rollback playbooks tested in staging.

#### [P2-2] Automated Secret & DB Role Credential Rotation + Audit Log Retention Automation (Area B/E)
- **Classification:** `Missing`.
- **Evidence:** `docs/architecture/13-deployment-architecture.md` §13.5 (manual `ALTER ROLE` rotation), `packages/db/migrations/0038_audit_log.sql` (append-only `audit_log` with no automated archival/retention job).
- **Required implementation and verification:** Automate zero-downtime dual-password/secret rotation and `audit_log` cold-storage archival/retention policy.

#### [P2-3] Scheduled Continuous DR & Chaos Game Days (Area C/G)
- **Classification:** `Missing`.
- **Evidence:** `scripts/disaster-recovery/drill.ts` is manual/opt-in local only.
- **Required implementation and verification:** Schedule automated monthly staging PITR + outbox replay drills and chaos game days with automated compliance reporting.

---

## 4. Controls Already Implemented & Verified (Baseline Strengths)

| Capability | Classification | Evidence |
|---|---|---|
| **Multi-tenant PostgreSQL RLS (`FORCE ROW LEVEL SECURITY`)** | `Implemented and verified` | `packages/db/migrations/*`, `packages/db/src/tenant.ts`, `job-queue-rls.test.ts`, `read-replica.integration.test.ts` |
| **DB Runtime Identity Separation (`fluxora_app`, `fluxora_worker`, `fluxora_read_replica`, `fluxora_queue`)** | `Implemented and verified` | `packages/db/src/config.ts`, `migrations/0035_*`, `0037_*`, `0038_*`, `runtime-identity.test.ts`, `worker-telemetry-least-privilege.test.ts` |
| **API RBAC (`READ_ROLES`, `MUTATION_ROLES`, `ADMIN_ROLES`) & Clerk JWT Auth** | `Implemented and verified` | `apps/api/src/auth/clerk.ts`, `rbac.ts`, `rbac-security.test.ts`, `costs.test.ts` |
| **Fail-Closed Per-Org Redis Rate Limiting** | `Implemented and verified` | `apps/api/src/rate-limit/limiter.ts`, `redis.ts`, `packages/infrastructure/src/redis/node-redis.ts`, `rate-limit.test.ts` |
| **Archive Extraction & Tree-Sitter Hardening** | `Implemented and verified` | `apps/workers/src/ingest/archive.ts`, `apps/workers/src/tree-sitter/parser.ts`, `archive-pentest.test.ts` |
| **Process-Level Analysis Subprocess Sandbox** | `Implemented, partially verified` | `apps/workers/src/analyze/sandbox.ts`, `sandbox-worker.ts`, `sandbox-pentest.test.ts` (lacks OS container isolation) |
| **Durable Append-Only `audit_log` (Transactional)** | `Implemented and verified` | `packages/db/migrations/0038_audit_log.sql`, `packages/db/src/repositories/audit-log.ts` |
| **Job Queue Idempotency, Threaded Lease Renewal & Dead-Letter** | `Implemented and verified` | `packages/db/migrations/0024_*`, `0033_*`, `apps/workers/src/worker.ts`, `lease-heartbeat-worker.ts`, `lease-renewal.integration.test.ts` |
| **Read-Replica Routing with Bounded Primary Fallback** | `Implemented, partially verified` | `packages/db/src/routing.ts`, `pool.ts`, `routing.test.ts`, `read-replica.integration.test.ts` (physical standby lag/failover untested) |
| **EvidenceWriter Provenance & CI AST Gate (`pnpm lint:evidence`)** | `Implemented and verified` | `scripts/evidence-lint.ts`, `.github/workflows/ci.yml:92` |
| **Isolated Local DR Drill & Idempotent Outbox Replay** | `Implemented, partially verified` | `scripts/disaster-recovery/*`, `packages/db/src/repositories/outbox-replay.ts`, `0039_outbox_replay_ledger.sql` (local only; prod backups/PITR unconfigured) |

---

## 5. External Infrastructure, Cloud-Provider & Budget Decisions Required

Before executing Phase 12 implementation steps, the architect/owner must explicitly decide:

1. **Cloud Provider & Managed Services:** AWS (ECS Fargate + RDS PostgreSQL + ElastiCache Redis + S3 + KMS + Secrets Manager) vs. GCP (Cloud Run + Cloud SQL + Memorystore + GCS + Cloud KMS + Secret Manager) vs. alternative.
2. **OS-Level Analysis Sandbox Runtime:** Dedicated AWS Fargate per-task Firecracker microVMs (with zero-`taskRoleArn` broker boundary) vs. ECS Managed Instances (`ISOLATED_SANDBOX` / `CONFIDENTIAL_SANDBOX`) vs. self-managed EC2 gVisor/Firecracker for `repository.analyze`.
3. **Production RTO & RPO SLA Commitments:** Formalize approved targets (e.g., `RTO <= 1h` or `4h`, `RPO <= 5m` PITR) and backup retention window (e.g., 30-day PITR + 90-day immutable off-site snapshots).
4. **Observability & Paging Vendor:** Managed OTLP APM (Datadog/Grafana Cloud/Honeycomb) vs. self-hosted Prometheus + Alertmanager + Grafana + Loki/Tempo, plus PagerDuty/Opsgenie/Slack on-call rotation.
5. **Domain, TLS, WAF & CDN:** Production domain(s), ACM/Cloudflare TLS termination, WAF rules, and `CLERK_AUTHORIZED_PARTIES` production origins.
6. **LLM & GitHub Production Quotas/Budgets:** Production Anthropic API tier/spend caps and GitHub App production registration.

---

## 6. Areas That Could Not Be Verified Locally

The following could not be verified in this local audit environment and require live staging/production verification in the **Post-Step-96 AWS Phase**:
- Live S3 `OBJECT_STORAGE_DRIVER=s3` uploads/downloads, bucket policies, versioning, Object Lock, and cross-region replication.
- Physical PostgreSQL streaming replication lag, `40001` hot-standby recovery conflicts, and standby promotion/failover.
- Linux kernel OOM-kill behavior under cgroups and OS-level container `--network=none` / seccomp enforcement.
- Live AWS Secrets Manager / KMS API calls, key rotation, and IAM least-privilege policy enforcement.
- Live OTLP Collector ingestion, alert rule evaluation, and PagerDuty/on-call paging delivery.
- Multi-replica WebSocket fanout, rolling-deploy zero-downtime drain, and `10,000`-file / `100 MiB` `repository.analyze` end-to-end execution.

---

## 7. Pre-AWS vs. Post-Step-96 Remediation Gate Matrix

> **Important:** Application-level and local containerized tests completed before Global Step 96 verify **contracts, protocol logic, and local boundaries only**. They are **never** a substitute for deployed production security guarantees on AWS.

| Gate | Before Step 96 | After Step 96 | Required Evidence to Mark Complete |
|---|---|---|---|
| **Broker authentication** (Remediation A — Step 82) | Design, implementation and local security tests (`$0.00` AWS spend) | Deployed identity/bootstrap validation | **Before Step 96:** `BrokerAuthProtocol` spec, elimination of reusable bearer secrets in env overrides, and passing local tests for forged identity, cross-tenant access, replay, expiry, revocation, and log redaction. **After Step 96:** Live ECS `RunTask` bootstrap logs, `ecs:DescribeTasks` / CloudTrail redaction audit, and ENI-IP / atomic revocation test results. |
| **Workload isolation** (Remediation B — Step 82) | Application boundary and adversarial local tests (`$0.00` AWS spend) | Real OS/Fargate isolation validation | **Before Step 96:** Split `analysis` worker pool, non-root/RO rootfs/resource-limit/egress contracts, and passing local/Docker adversarial tests (filesystem, process, network, resource exhaustion, cross-tenant). **After Step 96:** Passing escape/egress/DNS Firewall (`NXDOMAIN`) test report inside a real Fargate `analysis` Firecracker microVM + task-role/SG audit. |
| **Envelope encryption** (Remediation C — Step 83) | Provider contract, encryption implementation and local tests (`$0.00` AWS spend) | Real KMS-backed encryption validation | **Before Step 96:** Cloud-independent `KeyProvider` / `EnvelopeEncryptor` (`AES-256-GCM` + tenant AAD), `LocalTestKeyProvider`, rotation/re-wrap utility, and passing tests for wrong-tenant context, incorrect keys, tampering, rotation, and access denial. **After Step 96:** Live AWS KMS CMK encrypt/decrypt logs, cross-tenant AAD tamper rejection, key rotation drill, and IAM key-policy audit. |
| **AWS infrastructure** (Steps 80–81, 84–91 defs + Post-Step-96 Phase) | Explicitly deferred (static Terraform/Dockerfile/CI validation only) | Provision and validate | **Before Step 96:** Passing `terraform validate`, `tfsec`/`checkov`, local `docker build` + Trivy scans, and CI gates (`$0.00` AWS spend). **After Step 96:** Staging/Prod `terraform apply` inventory, VPC endpoints/DNS Firewall/TLS/SSE checks, live `/readyz` drain, OTel/PagerDuty test page, and concurrent-write PITR DR drill (`RTO <= 1h`, `RPO <= 5m`). |
| **AWS eligibility and pricing** (ADR-027 §2) | No provisioning; prepare requirements | Owner verification before resources are created | **Before Step 96:** Documented `Owner verification required` matrix and `$195.00` credit guardrails (`$156.00` ceiling / `$39.00` reserve). **After Step 96:** Explicit owner sign-off on AWS Billing Console eligibility (Fargate, RDS, ElastiCache, KMS, Secrets Manager, ALB/WAF/Route 53), Paid Plan status, and pre-provisioning cost check before any resource creation. |
