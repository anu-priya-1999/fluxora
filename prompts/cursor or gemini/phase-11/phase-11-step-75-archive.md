# Phase 11, Step 75 Prompt Archive — Full Security Review & Sandbox Penetration Testing

## Objective
Conduct a production-grade security review against `docs/architecture/11-security-architecture.md` (§11.1–§11.10), penetration-test archive extraction and static-analysis execution, fix verified Critical/High gaps, add regression tests, and document remaining production blockers honestly.

## Key Artifacts Created/Updated
- `apps/workers/src/analyze/sandbox.ts` & `sandbox-worker.ts` (isolated, secret-stripped, `--max-old-space-size`, `SIGKILL`-terminable Phase 3 analysis subprocess with abort/cleanup race fixes, config bounds, and runtime untrusted-output schema validation)
- `apps/workers/src/ingest/archive.ts` (pre-strip path validation on `rawName`/`prefix`, single-backslash/UNC/drive-letter rejection, compressed `maxArchiveBytes` limit, 1 MiB PAX/longname cap, duplicate path & collision rejection)
- `apps/workers/src/tree-sitter/parser.ts` (cwd-independent WASM resolution, iterative AST traversal)
- `apps/api/src/auth/rbac.ts` + separated `READ_ROLES`/`MUTATION_ROLES`/`ADMIN_ROLES` checks across `repositories.ts`, `github-installations.ts`, `impact-analysis.ts`, `simulation.ts`, `chat-query.ts`, `telemetry-ingest.ts`, and auth on `/api/v1/telemetry/dummy`
- `packages/db/migrations/0038_audit_log.sql` & `packages/db/src/repositories/audit-log.ts` (explicit role prerequisite check, transactional `recordAuditLogTx` in repository connect and GitHub installation completion)
- Penetration & regression suites: `archive-pentest.test.ts`, `sandbox-pentest.test.ts`, `rbac-security.test.ts`, `audit-log.test.ts`, `redact.test.ts`
