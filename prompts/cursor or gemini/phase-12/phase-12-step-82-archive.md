# Phase 12 — Step 82 Prompt Archive

## 1. Original Step 82 Master Implementation Prompt
- **Source:** User request (`MASTER IMPLEMENTATION PROMPT — FLUXORA GLOBAL STEP 82: Secure Broker/Task Authentication & Untrusted Analysis Workload Isolation (Remediation A + B)`).
- **Scope:**
  - **Remediation A:** Worker pool separation (`FLUXORA_WORKER_POOL`: `ingest`, `analysis`, `impact`, `simulation`, `ai`) with atomic job claiming, `BrokerAuthProtocol` (`apps/workers/src/analyze/broker-auth.ts`) with mutual authentication, short-lived task-bound authorizations, atomic replay prevention and revocation, removal of obsolete `FLUXORA_TASK_TOKEN` overrides, and 10+ security test scenarios.
  - **Remediation B:** Containerized static analysis execution (`apps/workers/src/analyze/container-runtime.ts`, `sandbox.ts`, `sandbox-worker.ts`) using `fluxora-analysis-sandbox:step81` with non-root `10001:10001`, `--network=none`, `--read-only`, `--cap-drop=ALL`, `no-new-privileges`, `/tmp/analysis` (`noexec,nosuid,nodev`), CPU/memory/PID limits, `<= 16 MiB` streaming output cap, `docker inspect` pre-execution verification, fail-closed `NODE_ENV=production` guard, and local WSL Docker adversarial verification (`sandbox-pentest.test.ts`).
- **Constraints:** `$0.00` AWS spend, no ECR/ECS/Fargate provisioning, no Step 83 `KeyProvider` work, preserve Phase 3 AST parsing, `EvidenceWriter`, and `FORCE ROW LEVEL SECURITY`.

## 2. Reusable Verification & Audit Prompts
- **Worker Pool, Lifecycle Authorization & Broker Auth Audit:**
  > Verify that `FLUXORA_WORKER_POOL` fails closed on unknown/missing production values, `fluxora_claim_next_job_for_types` and the four lifecycle functions (`0044`–`0045`: `fluxora_complete_job`, `fluxora_fail_job`, `fluxora_retry_failed_job`, `fluxora_renew_job_lease`) enforce `session_user`-only pool-to-job-type authorization atomically in PostgreSQL (with no `fluxora_rls_test` bypass or `SET ROLE` fallback), `BrokerAuthProtocol` binds `(organizationId, taskId, workloadType, permittedOperations)`, and `FLUXORA_TASK_TOKEN` is rejected everywhere.
- **Container Sandbox Adversarial Check:**
  > Run `pnpm --filter @fluxora/workers exec vitest run src/analyze/sandbox-pentest.test.ts` against `fluxora-analysis-sandbox:step81` in WSL Docker and confirm `10001:10001`, `--network=none`, `--read-only`, `noexec /tmp/analysis`, `--pids-limit`, zero inherited secrets, and zero leftover containers.
