# Phase 12 — Step 83 Archive

- **Step:** Global Step 83 — Remediation C: Envelope Encryption Interface, Local Test Provider & Secrets Client Wiring (Pre-AWS)
- **Date:** 2026-12-29
- **AWS Spend:** `$0.00` (Pre-Step-96; no live AWS KMS or AWS Secrets Manager calls)
- **Summary of Changes:**
  - Created cloud-independent `packages/infrastructure/src/kms/` (`types.ts`, `aad.ts`, `envelope.ts`, `local-test-key-provider.ts`, `authorization.ts`, `rotation.ts`, `kms.test.ts`).
  - Added `bootstrap.ts`, `bootstrap.test.ts`, and `CachedSecretsClient.close()` in `packages/infrastructure/src/secrets/`.
  - Integrated `EnvelopeEncryptor`, `AuthorizedKeyProvider`, `rotateTelemetrySourceKeysForTenant`, `rotate-telemetry-keys.ts` CLI, and `recordCryptoAuditEvent` into `packages/db/src/repositories/telemetry.ts` and `audit-log.ts`.
  - Wired `SecretsClient` bootstrap and `NODE_ENV=production` `.env` skip into `apps/api` and `apps/workers` (excluding `analysis` pool and removing silent `ANTHROPIC_API_KEY` env fallback).
  - Updated `11-security-architecture.md`, `13-deployment-architecture.md`, `17-implementation-roadmap.md`, `docs/DESIGN.md`, and learning materials.
