# Step 72: Large-Repository Analysis Load Testing & Capacity Tuning — Implementation Report

## 1. Summary

Completed Phase 11, Step 1 (`docs/architecture/17-implementation-roadmap.md`) by building an opt-in, resource-bounded analysis benchmark harness in `apps/workers/src/benchmarks/` (`pnpm --filter @fluxora/workers bench:analysis`) and load-testing Fluxora's deterministic Phase 3 + Graph Projection pipeline against:

1. **Baseline:** `shadcn-ui/taxonomy` (golden fixture, SHA `298a8857c7128a0d121e7f699dfd729f23b3966d`, 157 non-binary text files, 0.60 MiB)
2. **Medium real-world repository:** `nestjs/nest` (MIT, SHA `61580e2bd747fe8af8679443c27d856863701d25`, 2,824 loaded files, 10.01 MiB)
3. **Larger real-world repository:** `typeorm/typeorm` (MIT, SHA `e05d5e7e87a4e5b505aa2ab9d9a2b30c39cbb799`, 3,806 loaded files, 12.46 MiB)

## 2. Architecture & Production Integration Findings

- **`repository.ingest` (`apps/workers/src/ingest/ingest.ts` + `handler.ts`):** Connected in `createDefaultJobHandlers()` (`apps/workers/src/handlers.ts`). Downloads GitHub tarballs, enforces `DEFAULT_INGEST_LIMITS` (`10,000` files, `100 MiB` extracted, `50 MiB` archive, `60,000 ms` timeout), packages snapshots, and uploads to S3/MinIO.
- **Phase 3 (`runPhase3Pipeline`) & Graph Projection (`buildGraphProjection`):** Currently pure, deterministic functions invoked directly in tests and pipeline modules; not yet wired into a `repository.analyze` worker job handler.
- **Worker Concurrency (`JobWorker` in `apps/workers/src/worker.ts`):** Claims and executes **1 job at a time** per worker process (`runOnce()` -> `claimNextJob`).

## 3. Machine & Environment Profile

- **OS:** Windows (`win32` `x64`)
- **CPU:** Intel(R) Core(TM) i3-4005U @ 1.70 GHz (4 logical CPUs)
- **Memory:** 11.93 GiB total RAM, ~2.50 GiB free RAM at start
- **Runtime:** Node.js `v24.18.0`

## 4. Benchmark Results (2 Sequential In-Process Runs per Repository)

> **Execution Methodology Note:** `--runs=2` executes sequentially within a single Node.js process (`sequential_in_process`, `isolatedProcesses: false`). Therefore, Run 1 is a **first in-process run** and Run 2 is a **subsequent in-process run** (which may reflect OS filesystem caching, V8 JIT warm-up, and retained heap/GC state), rather than isolated cold/warm VM runs. RSS and heap figures are checkpoint-sampled peaks, not isolated per-run process peaks.

| Repository | Loaded Files | Loaded MiB | Run 1 (First In-Process, ms) | Run 2 (Subsequent In-Process, ms) | Run 2 Throughput (files/s) | Sampled Peak RSS (MiB) | Sampled Peak Heap (MiB) | Graph Nodes | Graph Edges | Evidence Rows |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `shadcn-ui/taxonomy` | 157 | 0.60 | 3,530.8 | 1,921.8 | 81.69 | 154.9 | 41.0 | 490 | 888 | 1,378 |
| `nestjs/nest` | 2,824 | 10.01 | 71,285.2 | 42,710.4 | 66.12 | 392.7 | 178.0 | 10,457 | 20,479 | 30,936 |
| `typeorm/typeorm` | 3,806 | 12.46 | 67,981.9 | 52,981.8 | 71.84 | 353.4 | 196.4 | 13,774 | 34,277 | 48,051 |

### Latest Golden Verification Rerun (`shadcn-ui/taxonomy`)

- **Rerun status:** 2 sequential in-process runs completed with exit code `0`.
- **Dataset & graph output:** 157 files in each run; identical deterministic graph counts in both runs: `490` nodes, `888` edges, and `1,378` evidence records.

### Subsequent In-Process Run Stage Breakdown (`nestjs/nest` & `typeorm/typeorm`)

- **`snapshot_preparation`:** 11,074.6 ms (Nest) / 16,779.3 ms (TypeORM) — Windows NTFS directory walk & file reads.
- **5 Separate TypeScript AST Passes** (`symbol_extraction`, `module_graph_extraction`, `route_detection`, `event_detection`, `database_detection`): 24,983.0 ms combined (Nest) / 26,837.5 ms combined (TypeORM) — ~74–79% of in-memory analysis time.
- **`tree_sitter_fallback`:** 1,903.5 ms (Nest, 273 fallbacks, 29 failures) / 794.4 ms (TypeORM, 126 fallbacks, 2 failures).
- **`normalization`:** 205.4 ms (Nest) / 328.8 ms (TypeORM).
- **`graph_projection`:** 4,491.4 ms (Nest) / 8,179.9 ms (TypeORM).

## 5. Resource Guard Limitations

- **Sampled RSS:** `process.memoryUsage().rss` is sampled at stage boundaries and every 50 iterations in `symbol_extraction` / `tree_sitter_fallback` (plus directory entries in `loadLocalRepositorySnapshot`); it is not a guaranteed true peak and cannot guarantee capture of transient memory spikes.
- **Cooperative timeout checks:** Timeout checks are cooperative (not hard process-level interruption); a single expensive synchronous operation (such as a large AST parse or graph projection call) can delay detection until that call returns.

## 6. Capacity Conclusions, Provisional Recommendations & Evidence Boundaries

1. **Measured vs. unmeasured scope:**
   - **Measured:** Single-process sequential Phase 3 + Graph Projection on local Windows hardware up to 3,806 files / 12.46 MiB.
   - **Unmeasured:** Concurrent multi-worker execution, PostgreSQL graph/evidence persistence (`GraphRepository` / `EvidenceWriter` under load), ingestion near the configured `10,000`-file / `100 MiB` maxima, and production Linux container behavior.
2. **No production limit changes:** `DEFAULT_INGEST_LIMITS` (`10,000` files, `100 MiB` extracted, `50 MiB` archive, `60s` ingestion timeout) and traversal depth caps (`DEFAULT_MAX_TRAVERSAL_DEPTH = 5`, `HARD_MAX_TRAVERSAL_DEPTH = 20`, `DEFAULT_IMPACT_MAX_DEPTH = 5`, `HARD_MAX_IMPACT_DEPTH = 20`) are left unchanged. Upper-bound safety at `10,000` files / `100 MiB` is not experimentally established by 3,806-file runs.
3. **Provisional analysis timeout separation:** First in-process runs exceeded 60s on `nestjs/nest` (71.29s) and `typeorm/typeorm` (67.98s). A future `repository.analyze` job handler should use a dedicated analysis timeout (provisional `180s–300s` target, pending production-like validation) rather than reusing `DEFAULT_INGEST_LIMITS.timeoutMs` (60s).
4. **Provisional worker sizing:** Keeping `JobWorker` at **1 job per process** is grounded in the synchronous, single-threaded nature of Node.js TypeScript AST parsing. Sizing worker containers at **1 worker per vCPU / 1.0–1.5 GiB RAM per worker** is a provisional recommendation until concurrent multi-worker and DB-persistence load tests are run.

## 7. Extended Capacity Validation (Worker Concurrency, DB Persistence, Boundaries & Depth)

### 7.1 Multi-Process Worker Concurrency (`JobWorker` + PostgreSQL Queue)

Measured using `apps/workers/src/benchmarks/worker-concurrency.ts` and `worker-process.ts` against a dedicated disposable PostgreSQL database (`fluxora_step72_bench_test`, non-superuser `fluxora_worker` role), spawning independent OS processes each running `JobWorker` (`apps/workers/src/worker.ts`):

| Scenario | Workers | Total Elapsed (ms) | Job Elapsed (ms) | Queue Wait (ms) | Aggregate Throughput | Peak RSS (MiB) | CPU Utilization | Counts (Ok / Fail / Retry) |
| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| `1_worker_golden_taxonomy` | 1 | 14,651.56 | 2,984.49 | 11,556 | 10.72 files/s (`0.0409 MiB/s`) | 211.63 | 27.3% | 1 / 0 / 0 |
| `2_workers_golden_taxonomy_concurrent` | 2 | 14,112.34 | 3,229.35 / 3,351.81 | 10,559 / 10,638 | 22.25 files/s (`0.0850 MiB/s`) | 332.21 total (`166.02` + `166.20`) | 55.5% | 2 / 0 / 0 |
| `1_worker_real_nest` (300s lease) | 1 | 43,293.10 | 36,444.07 | 6,538 | 65.23 files/s (`0.2313 MiB/s`) | 348.18 | 80.8% | 1 / 0 / 0 |
| `2_workers_real_nest_and_typeorm_concurrent` (300s lease) | 2 | 57,915.74 | 48,365.04 (`nest`) / 52,923.01 (`typeorm`) | 4,459 / 4,496 | 114.48 files/s (`0.3880 MiB/s`) | 771.52 total (`340.60` + `430.92`) | 158.5% | 2 / 0 / 0 |

- **Production Queue Lease Finding:** In an initial run using `JobWorker`'s hardcoded default `leaseSeconds = 60` (`claimNextJob(this.workerId)` in `apps/workers/src/worker.ts`), `nestjs/nest` took `64,865.96 ms` (> 60s), causing `completeJob` to fail with `"Job completion rejected: job is not owned by the worker or its lease has expired"` and making the job reclaimable by another worker. Any long-running `repository.analyze` job requires a configurable lease duration (e.g. `300s`) and/or a lease-renewal heartbeat.

### 7.2 PostgreSQL Graph-Persistence Benchmark (`persistGraphBuild`)

Measured using `apps/workers/src/benchmarks/pg-persistence.ts` on `fluxora_step72_bench_test` with `FLUXORA_DATABASE_ROLE=fluxora_app` (non-superuser, `NOBYPASSRLS`, `app.current_org_id` verified inside `withTenant`):

| Workload | Files | Projection (ms) | Persistence / Tx (ms) | Nodes | Edges | Evidence | Total Records | Records/sec | Failures / Rollbacks / Integrity |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `golden_shadcn_taxonomy` | 157 | 3,031.86 | 7,425.56 | 490 | 888 | 1,378 | 2,756 | 371.2 | 0 / 0 / 0 |
| `real_nestjs_nest` | 2,824 | 49,932.72 | 96,185.47 | 10,457 | 20,479 | 30,936 | 61,872 | 643.3 | 0 / 0 / 0 |

- **Count parity:** PostgreSQL-verified row counts (`graph_nodes`, `graph_edges`, `evidence`) matched `buildGraphProjection` output 100% (`countsMatchProjection: true`).
- **Persistence bottleneck:** `persistGraphBuild` (`packages/db/src/repositories/graph.ts`) executes row-by-row sequential `INSERT` queries inside a single `withTenant` transaction (~61,872 round-trips for `nestjs/nest`), taking `96.19s` — nearly 2x the Phase 3 + Graph Projection time (`49.93s`). Post-write relation sizes in `fluxora_step72_bench_test`: `graph_nodes` `10.73 MiB`, `graph_edges` `17.20 MiB`, `evidence` `19.80 MiB`, `events` `1.27 MiB`.

### 7.3 Progressive Synthetic Workloads & Boundary / Depth Validation

- **Progressive synthetic workloads (`progressive-workload.ts`):**
  - `100` files (`0.0097 MiB`): `1,801.36 ms`, `55.51 files/s`, `114.39 MiB` peak RSS, `196` nodes / `292` edges / `488` evidence.
  - `500` files (`0.0512 MiB`): `1,467.17 ms`, `340.79 files/s`, `117.04 MiB` peak RSS, `996` nodes / `1,492` edges / `2,488` evidence.
  - `1,500` files (`0.1570 MiB`): `3,038.99 ms`, `493.59 files/s`, `175.83 MiB` peak RSS, `2,996` nodes / `4,492` edges / `7,488` evidence.
  - `3,000` files (`0.3191 MiB`): `7,159.91 ms`, `419.00 files/s`, `259.66 MiB` peak RSS, `5,996` nodes / `8,992` edges / `14,988` evidence.
- **Boundary tests (`capacity-validation.test.ts`):** Verified below, exact, and +1 above limits for `maxFileCount`, `maxTotalBytes`, `maxFileBytes`, and compressed `maxArchiveBytes` (`packageSnapshotArchive` / `extractTarGz` / `runAnalysisBenchmark`), plus 25-level nested directory traversal without bypassing resource controls (noting neither `loader.ts` nor `archive.ts` imposes a separate directory-depth integer cap).
- **Graph & impact depth-limit validation (`depth-validation.ts`):** Verified against `fluxora_step72_bench_test` with `fluxora_app` RLS on a 25-node linear chain and a 3-node cycle:
  - `traverseGraph`: `maxDepth = 20` (`HARD_MAX_TRAVERSAL_DEPTH`) returns 21 nodes (`maxDepthReached = 20`); `maxDepth = 21` throws `GraphTraversalValidationError`; cycle terminates cleanly at `3` nodes (`maxDepthReached = 2`); cross-tenant access blocked (`startNode = null`).
  - `computeImpactAnalysis`: `maxDepth = 5` and `maxDepth = 20` (`HARD_MAX_IMPACT_DEPTH`) both report `truncated: true`; `maxDepth = 21` throws `ImpactAnalysisValidationError`; cycle terminates with `truncated: false`.

### 7.4 Updated Capacity Boundaries & Unverified Risks

- **Measured:** Single-worker (`348.18 MiB` RSS on `nest`), 2-worker concurrent (`771.52 MiB` aggregate RSS on `nest` + `typeorm`, `114.48 files/s`, `158.5%` CPU), PostgreSQL persistence (`96.19s` for `61,872` rows on `nest` under `fluxora_app` RLS), boundary/depth/resource-guard enforcement.
- **Still unverified:** Full `10,000`-file / `100 MiB` upper-bound analysis + persistence, >2 concurrent workers, production Linux container cgroup memory/CPU behavior, and `persistGraphBuild` lock/connection contention under concurrent DB writes.
- **Process-level guard requirement:** Because Node.js AST parsing and `persistGraphBuild` loops check `timeoutMs` and `maxRssBytes` cooperatively, an external worker/process supervisor or container memory/time limit is required for hard termination of runaway synchronous stages.

## 8. Files Created & Modified

- `apps/workers/src/benchmarks/types.ts`
- `apps/workers/src/benchmarks/loader.ts`
- `apps/workers/src/benchmarks/runner.ts`
- `apps/workers/src/benchmarks/cli.ts`
- `apps/workers/src/benchmarks/bench-db.ts`
- `apps/workers/src/benchmarks/worker-process.ts`
- `apps/workers/src/benchmarks/worker-concurrency.ts`
- `apps/workers/src/benchmarks/pg-persistence.ts`
- `apps/workers/src/benchmarks/progressive-workload.ts`
- `apps/workers/src/benchmarks/depth-validation.ts`
- `apps/workers/src/benchmarks/benchmark.test.ts`
- `apps/workers/src/benchmarks/capacity-validation.test.ts`
- `apps/workers/package.json` (`bench:analysis` script)

## 9. Final Benchmark Integrity Corrections & Production Worker Lease Reliability

### 9.1 Benchmark Integrity Corrections (Workstream A)

1. **Per-Workload Repository & Snapshot Provenance (`pg-persistence.ts`):**
   - Historical `pg-persistence.ts` runs created a single `repository` and `repository_snapshot` using `shadcn-ui/taxonomy` metadata (`GOLDEN_FIXTURE_PINNED_SHA`, `157` files, `629145` bytes) and reused that snapshot for `real_nestjs_nest`.
   - Corrected so each workload creates its own distinct `repository` and `repository_snapshot` with its actual commit SHA (`GOLDEN_FIXTURE_PINNED_SHA` for Taxonomy; `git rev-parse HEAD` for NestJS), actual `fileCount`, actual UTF-8 `sizeBytes`, and content-derived `sha256`.
2. **Split Persistence & Projection Timing Boundaries (`pg-persistence.ts`):**
   - Historical `projectionDurationMs` combined Phase 3 analysis, `AnalysisRun` creation, and `buildGraphProjection` into one number, and `transactionDurationMs` duplicated `persistGraphBuild` elapsed time. (Historical combined figures in Section 7.2 are preserved as-is and cannot be separated retroactively.)
   - Corrected to report five separate stages: `snapshotLoadDurationMs`, `phase3DurationMs`, `analysisRunCreateDurationMs`, `graphProjectionDurationMs`, and `persistGraphBuildDurationMs`.
3. **Enforced PostgreSQL, RLS & Count-Parity Assertions (`bench-db.ts`, `pg-persistence.ts`):**
   - Before reporting `"completed"`, each persistence workload now asserts: disposable DB identity (`current_database()` matches target and is never `fluxora_dev` or `prod`), `fluxora_app` has `rolsuper = false` and `rolbypassrls = false`, effective role inside `withTenant` is `fluxora_app`, `app.current_org_id` equals the benchmark `organizationId`, and persisted/DB-verified node, edge, and evidence counts match `buildGraphProjection` output. Any failed assertion fails the workload and exits non-zero.
4. **Worker Concurrency Result Integrity & Terminology (`worker-concurrency.ts`):**
   - Removed the broad `DELETE FROM jobs WHERE type = 'benchmark.analyze'` statement; no pre-existing benchmark data is deleted automatically, and retained records are reported under a run-scoped `organizationId`.
   - Added explicit scenario statuses: `"completed"`, `"failed"`, `"skipped due to insufficient memory"`, and `"timed out"`, failing whenever a child exits non-zero, a job fails, expected reports are missing, enqueued/completed counts fail to reconcile, a watchdog timeout kills a worker, or child errors occur.
   - Renamed `aggregatePeakRssMiB` to `sumOfPerWorkerPeakRssMiB`, labeled `perWorkerRssBudgetMiB` as cooperative (not an OS-enforced hard limit), and documented that the concurrency benchmark uses `JobWorker` + PostgreSQL queue with the benchmark-specific `benchmark.analyze` handler and benchmark-only `300s` lease (separate from production).

### 9.2 Production Worker Lease Reliability Fix (Workstream B, ADR-026)

- **Root Cause:** `JobWorker` (`apps/workers/src/worker.ts`) claimed jobs with the `60s` default lease without renewing ownership during execution. When NestJS analysis ran `64.87s`, the lease expired and `completeJob` rejected completion.
- **Why a Main-Thread Timer Is Insufficient:** Phase 3 TypeScript AST parsing and graph projection execute synchronously on the Node.js main event loop, starving in-process `setInterval()` callbacks.
- **Implemented Design:**
  - **Migration `0033_job_lease_renewal.sql`:** Adds `public.fluxora_renew_job_lease(uuid, text, integer)` (`SECURITY DEFINER` owned by `fluxora_queue`, executable by `fluxora_worker`), atomically extending `lease_expires_at` only when `status = 'running'`, `locked_by = p_worker_id`, and `lease_expires_at > now()`.
  - **Repository (`packages/db/src/repositories/job.ts`):** Exports `renewJobLease` and `JobLeaseLostError`.
  - **Independent Heartbeat (`apps/workers/src/lease-heartbeat-worker.ts` + `worker.ts`):** Preserves `DEFAULT_LEASE_SECONDS = 60` and runs a `node:worker_threads` heartbeat (default `20s` interval) on an independent V8 event loop when `JobWorker` runs against PostgreSQL. Stops and cleans up before `completeJob` / `failJob` / `retryFailedJob`, and handles `JobLeaseLostError` and transient renewal errors explicitly.
- **Verification:** Covered by `packages/db/src/repositories/job-queue-rls.test.ts`, `apps/workers/src/worker.test.ts`, and `apps/workers/src/lease-renewal.integration.test.ts` (including a `5.5s` synchronous CPU-blocked event-loop test on a `4s` lease).
- `docs/architecture/12-testing-strategy.md`, `15-scaling-strategy.md`, `16-cost-model.md`, `17-implementation-roadmap.md`, `18-decision-log.md` (ADR-025)
- Step 72 prompt, technical notes, and interview cheat sheet.

## 10. Step 72 Closure & Capacity Validation Addendum (2026-12-03)

### 10.1 Benchmark Isolation, N-Worker Concurrency & Custom Persistence Fixes

- **`apps/workers/src/benchmarks/bench-db.ts` & `worker-process.ts`:**
  - Added `resolveBenchWorkerDatabaseUrl()` to derive the child worker's `WORKER_DATABASE_URL` targeting `fluxora_step72_bench_test` while preserving `fluxora_worker` credentials and never inheriting `fluxora_dev`.
  - Updated `resolveBenchDatabaseUrl()`, `prepareBenchDatabase()`, and `ensureBenchAppRoleGrants()` to use `MIGRATOR_DATABASE_URL` only for benchmark database creation, migrations, and app-role grants.
  - Updated `worker-process.ts` to validate `assertSafeBenchDatabaseUrl(workerDatabaseUrl)` and verify `current_database()`, `current_user`, `rolsuper = false`, and `rolbypassrls = false` before claiming jobs.
- **`apps/workers/src/benchmarks/worker-concurrency.ts`:**
  - Replaced the `1 | 2` worker-count cap with validated `--workers=N` (`1..8`, plus `--golden-only`), preserving default scenarios when omitted.
  - Isolated child worker environments (`WORKER_DATABASE_URL: workerBenchUrl`, `DATABASE_URL: benchUrl`, `FLUXORA_DATABASE_ROLE: "fluxora_worker"`, `MIGRATOR_DATABASE_URL` deleted).
- **`apps/workers/src/benchmarks/pg-persistence.ts`:**
  - Added `--repo=<path>`, `--name=<name>`, and `--persistence-timeout-ms=<ms>` (default `600,000 ms`, bounded without raising file/byte/RSS budgets), plus deterministic `content_sha1` provenance for non-git custom repositories.
- **`apps/workers/src/benchmarks/capacity-validation.test.ts`:**
  - Added regression tests covering worker benchmark URL derivation/`fluxora_dev` rejection, `--workers=N` validation (1–4+), and `--repo`/`--name`/default `pg-persistence` workloads.

### 10.2 Part 1 — Corrected PostgreSQL Persistence (`fluxora_step72_bench_test`, `fluxora_app` RLS)

| Workload | Files | UTF-8 MiB | Snapshot Load (ms) | Phase 3 (ms) | Run Create (ms) | Graph Proj (ms) | Persist Tx (ms) | Nodes / Edges / Evidence | Total Records | Rec/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: |
| `golden_shadcn_taxonomy` | 157 | 0.60 | 2,429.83 | 2,934.39 | 61.09 | 202.53 | 8,254.56 | 490 / 888 / 1,378 | 2,756 | 333.9 |
| `real_nestjs_nest` | 2,824 | 10.02 | 16,531.78 | 41,593.44 | 3.67 | 3,521.37 | 110,742.10 | 10,457 / 20,479 / 30,936 | 61,872 | 558.7 |

- Both workloads passed with distinct `repositoryId`, `snapshotId`, `analysisRunId`, exact `commitSha`, `countsMatchProjection: true`, `effectiveRole: "fluxora_app"` (`rolsuper: false`, `rolbypassrls: false`), `rlsOrgMatches: true`, and `0` failures/rollbacks/integrity violations.

### 10.3 Part 2 — 10,000-File / 93.33-MiB Synthetic Persistence Workload

- Generated a deterministic synthetic TypeScript repository outside the Git working tree (`synthetic_10k_100mib`: `10,000` files, `97,868,278` UTF-8 bytes / `93.33 MiB`, `provenanceSource: "content_sha1"`, preserving `10,000`-file, `100-MiB` total, `5-MiB` per-file, and `1,536-MiB` RSS limits).
- **Result (`completed`):**
  - `snapshotLoadDurationMs`: `25,743.6 ms`
  - `phase3DurationMs`: `12,429.72 ms`
  - `analysisRunCreateDurationMs`: `596.35 ms`
  - `graphProjectionDurationMs`: `4,477.52 ms`
  - `persistGraphBuildDurationMs`: `191,614.99 ms` (`730.5 records/s`)
  - **Counts (`countsMatchProjection: true`):** `29,994` nodes, `39,990` edges, `69,984` evidence (`139,968` total records), `0` failures/rollbacks/integrity violations, `fluxora_app` RLS verified.

### 10.4 Part 3 — Three-Worker Concurrency (`--workers=3`, `benchmark.analyze`)

| Scenario | Workers | Total Elapsed (ms) | Queue Wait (ms) | Job Durations (ms) | Aggregate Throughput | Sum of Per-Worker Peak RSS (MiB) | CPU Utilization | Counts (Ok / Fail / Retry) |
| --- | ---: | ---: | --- | --- | --- | ---: | ---: | --- |
| `3_workers_golden_taxonomy_concurrent` | 3 | 21,280.39 | 13,482 / 13,481 / 13,413 | 4,639.76 / 4,777.05 / 5,608.22 | 0.141 jobs/s, 22.13 files/s, 0.0846 MiB/s | 530.12 (`178.85` + `179.14` + `172.13`) | 55.0% | 3 / 0 / 0 |
| `3_workers_real_concurrent` (`nest-1`, `typeorm-2`, `nest-3`) | 3 | 96,763.00 | 11,595 / 11,611 / 12,474 | 80,309.03 / 82,893.84 / 79,897.96 | 0.031 jobs/s, 97.70 files/s, 0.3358 MiB/s | 1,042.42 (`331.68` + `375.02` + `335.72`) | 156.3% | 3 / 0 / 0 |

- All 3 child workers exited with code `0`, `workerErrors: []`, `childSpawnErrors: []`, exact queue reconciliation (`3/3`), and `fluxora_worker` non-superuser role verified. Note: `benchmark.analyze` is a benchmark-specific `JobWorker` handler, distinct from full production `repository.analyze`.

### 10.5 Part 4 — Linux cgroup v2 Memory Enforcement (WSL2 `systemd` Active)

> **Historical Note:** Prior runs were blocked because WSL2 `Ubuntu` booted with `init(Ubuntu)` as PID 1 without `systemd` active. After enabling `systemd` in WSL2 Ubuntu, cgroup v2 memory-ceiling enforcement was tested directly.

- **Environment:**
  - **OS / Init:** Ubuntu on WSL2, `systemd` active, `cgroup v2`, `MemorySwapMax=0`
  - **Runtime:** Fluxora benchmark CLI running on Node.js `24.18.0`
  - **Workload:** `nestjs/nest` at commit `61580e2bd747fe8af8679443c27d856863701d25` (`2,824` loaded files, approximately `10.18 MB`)
  - **Configured Limits:** Internal Fluxora RSS budget `1536 MiB`, benchmark timeout `120` seconds

| cgroup `MemoryMax` | Status | Duration | cgroup `memory.peak` | `memory.events` `max` | `oom_kill` |
| --- | --- | ---: | ---: | ---: | ---: |
| `256 MiB` | Completed | `35.52 s` | `256 MiB` | `593` | `0` |
| `224 MiB` | Completed | `38.16 s` | `224 MiB` | `993` | `0` |
| `192 MiB` | Aborted: timeout | `121.81 s` | `192 MiB` | `134,037` | `0` |

- **Findings & Evidence Boundaries:**
  1. **cgroup memory ceilings were enforced:** Across all three runs, `cgroup memory.peak` hit and remained capped at the configured `MemoryMax` (`256 MiB`, `224 MiB`, and `192 MiB`) with swap disabled (`MemorySwapMax=0`).
  2. **`memory.events: max` counts memory-limit hits, not OOM kills:** The `max` counter (`593`, `993`, and `134,037`) records how many times the cgroup hit its memory limit and triggered kernel reclaim/throttling; `oom_kill` remained `0` in every run.
  3. **Fluxora timeout vs. kernel OOM termination:** At `192 MiB`, the run did **not** end via kernel OOM kill (`oom_kill = 0`). Instead, heavy memory reclaim (`memory.events: max = 134,037`) slowed execution until Fluxora's internal `120`-second benchmark timeout aborted the run (`121.81 s`) during `tree_sitter_fallback`.
  4. **Lowest tested vs. guaranteed minimum:** `224 MiB` is the lowest successfully tested `MemoryMax` limit in these runs for this `nestjs/nest` workload; it is **not** a guaranteed minimum memory requirement across arbitrary repositories, workloads, or Node.js/V8 GC conditions.
  5. **OOM-kill behavior remains unverified:** Because Linux did not OOM-kill the process in any of these runs (`oom_kill = 0` throughout), kernel OOM-kill termination behavior under cgroup v2 remains **unverified**.
