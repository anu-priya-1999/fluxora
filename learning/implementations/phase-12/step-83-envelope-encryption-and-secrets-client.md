# Step 83 — Remediation C: Envelope Encryption, LocalTestKeyProvider & SecretsClient Wiring

## Overview

Global Step 83 implements a cloud-independent envelope encryption layer, least-privilege key-use authorization, tenant-scoped telemetry credential encryption with cryptographic audit logging, key rotation, and `SecretsClient` bootstrap with `.env` production protection (`$0.00` AWS spend; live AWS KMS and AWS Secrets Manager calls remain deferred to Post-Step-96).

## Cryptographic Design

- **`KeyProvider` (`packages/infrastructure/src/kms/types.ts`):** Provider-neutral interface (`getCurrentKeyMetadata`, `generateDataKey`, `decryptDataKey`, `close`) with zero AWS SDK imports in the domain contract.
- **`EnvelopeEncryptor` (`packages/infrastructure/src/kms/envelope.ts`):**
  - Uses `node:crypto` AES-256-GCM (`aes-256-gcm`), 32-byte per-operation DEKs, and fresh 12-byte random IVs.
  - Serializes to `kms:v1:<base64url(header)>.<base64url(encryptedDek)>.<base64url(iv)>.<base64url(tag)>.<base64url(ciphertext)>`, matching `telemetry_sources.connection_config` constraint `^(enc|kms):v[0-9]+:[^\s]+$`.
  - Zeroes plaintext DEK buffers with `fill(0)` in `finally` blocks across both success and failure paths.
- **Canonical AAD (`packages/infrastructure/src/kms/aad.ts`):**
  - Binds `(organizationId, resourceType, purpose, keyVersion)` using `JSON.stringify(["fluxora:aad:v1", organizationId, resourceType, purpose, keyVersion])` so JS property ordering cannot alter authentication.
- **`LocalTestKeyProvider` (`packages/infrastructure/src/kms/local-test-key-provider.ts`):**
  - Requires explicitly supplied 256-bit test key material, wraps DEKs with AES-256-GCM, refuses construction and every key operation when `process.env.NODE_ENV === "production"` (`ProductionSecurityError`) with zero caller-supplied `nodeEnv` override, and never serves as proof of AWS KMS integration.

## Least-Privilege Authorization, Process-Service Identity & Analysis Pool Exclusion

- **`authorizeKeyOperation`, `AuthorizedKeyProvider` & Trusted Identity Boundary (`packages/infrastructure/src/kms/authorization.ts`, `bootstrap.ts`, `index.ts`, `package.json`):**
  - Default-deny policy using a frozen, unforgeable `TrustedKeyCallerIdentity` (`TRUSTED_ISSUER_SYMBOL`).
  - `issueTrustedKeyIdentity`, `createKeyIdentityAuthority`, and `bootstrapTrustedKeyIdentity` are NOT exported from `@fluxora/infrastructure`, and the `@fluxora/infrastructure/internal/kms-bootstrap` subpath export is removed (`package.json` exports only `"."`).
  - **Process-service identity (`FLUXORA_SERVICE_ROLE`) & composition-root establishment:**
    - `apps/api/src/server.ts` calls `establishApiServiceIdentity()` (`apps/api/src/runtime-identity.ts`) to bind `FLUXORA_SERVICE_ROLE="api"` (rejecting any `FLUXORA_WORKER_POOL` or conflicting role).
    - `packages/db/src/cli/rotate-telemetry-keys.ts` binds `FLUXORA_SERVICE_ROLE="rotation-cli"` strictly inside `main()` when executed as the CLI entrypoint (`isEntrypoint`), so importing the CLI library from API does not grant rotation identity.
    - `apps/workers/src/run.ts` calls `establishWorkerServiceIdentity(workerPool)` (`apps/workers/src/pools.ts`) to bind `FLUXORA_SERVICE_ROLE="worker-<pool>"`.
  - **Runtime separation, mandatory tenant context & fail-closed guarantees:** `createApiKeyIdentity`, `createIngestWorkerKeyIdentity`, and `createRotationCliKeyIdentity` read `process.env.FLUXORA_SERVICE_ROLE` and `process.env.FLUXORA_WORKER_POOL` directly (no caller-supplied `environment`, `workerPool`, or `serviceRole` overrides). API cannot obtain `rotation-cli` or `worker-ingest`; rotation CLI cannot obtain `api` or `worker-ingest`; `worker-ingest` cannot obtain `api` or `rotation-cli`; `analysis`, `impact`, `simulation`, and `ai` pools and missing/unknown roles fail closed. `organizationId` (tenant scope) is never equivalent to service identity, and any identity bound to an `organizationId` must supply an explicit matching `organizationId` on every tenant-sensitive key operation (`generate_data_key`, `decrypt_data_key`, `encrypt`, `decrypt`, `rotate`), while metadata-only `get_key_metadata` retains its exemption when no conflicting `organizationId` is passed.
  - **In-process RCE limitation:** Unforgeable Symbols, frozen identities, and composition-root role checks protect against forged application-level identities and cross-runtime escalation; they do not defend against arbitrary in-process RCE inside an already-authorized Node.js process because all modules in the process share memory and `process.env`. Untrusted analysis is therefore isolated in a separate OS container with zero `KeyProvider`/`SecretsClient`.
  - The `analysis` worker pool (`worker-analysis` / `workerPool === "analysis"`) is unconditionally denied all key-provider operations, GitHub credentials, and `SecretsClient` bootstrap (`KeyAccessDeniedError` / `SecretsAccessDeniedError`).

## Telemetry Encryption, Rotation & Audit Events

- **`packages/db/src/repositories/telemetry.ts`:** `createEncryptedTelemetrySource`, `updateEncryptedTelemetrySource`, `decryptTelemetrySourceConfig`, and `rotateTelemetrySourceKeysForTenant` (plus `packages/db/src/cli/rotate-telemetry-keys.ts`) preserve `FORCE ROW LEVEL SECURITY` via `withTenant` and keep `listTelemetrySources` / `getTelemetrySourceById` opaque.
- **`packages/db/src/repositories/audit-log.ts`:** `recordCryptoAuditEvent` / `recordCryptoAuditEventTx` record `crypto.encrypt`, `crypto.decrypt`, `crypto.key_access_denied`, and `crypto.key_rotation` events with safe metadata only.

## SecretsClient Bootstrap, Runtime Scoping & `.env` Production Protection

- **`packages/infrastructure/src/secrets/bootstrap.ts`, `scoped.ts`, `env.ts`:** `bootstrapSecretsClient` derives `NODE_ENV`, `FLUXORA_WORKER_POOL`, and `FLUXORA_SERVICE_ROLE` strictly from `process.env` (zero caller-supplied overrides), rejects `analysis`, `impact`, `simulation`, and unknown/conflicting runtimes (`SecretsAccessDeniedError`), forbids `EnvSecretsProvider` in `NODE_ENV=production`, enforces bounded-TTL caching (`CachedSecretsClient`, cleared on `close()`), wraps the client in a frozen `ScopedSecretsClient` enforcing per-runtime allowlists (`api`: Clerk + GitHub App/webhook secrets; `worker-ingest`: `GITHUB_APP_PRIVATE_KEY`; `worker-ai`: `ANTHROPIC_API_KEY`; `rotation-cli`: `[]`), selects `SecretsManagerProvider` in production without live AWS calls at construction, and fails closed via `resolveRequiredSecret`.
- **`apps/api/src/env.ts` & `apps/workers/src/env.ts`:** `loadRootEnv()` skips `.env` loading when `NODE_ENV=production`.
- **`apps/workers/src/ai/config.ts`:** Removes silent `process.env.ANTHROPIC_API_KEY` fallback on `SecretsClient` failure and requires an explicit `SecretsClient` in production.
- **GitHub App & Webhook `SecretsClient` Integration (`apps/api/src/github/config.ts`, `http/github-webhooks.ts`, `http/server.ts`, `server.ts`, `apps/workers/src/github/config.ts`, `ingest/handler.ts`, `pull-request/handler.ts`, `handlers.ts`, `run.ts`):**
  - `loadGithubAppConfigFromSecrets` and `loadGithubWebhookSecretFromSecrets` resolve `GITHUB_APP_PRIVATE_KEY` and `GITHUB_WEBHOOK_SECRET` / `GITHUB_APP_WEBHOOK_SECRET` via `SecretsClient` (with PEM normalization/validation and optional `GITHUB_APP_ID` startup preservation).
  - Production forbids `GITHUB_APP_PRIVATE_KEY_FILE`, synchronous `loadGithubAppConfig()`, and synchronous `loadGithubWebhookSecret()` env reads, failing closed without copying secrets into `process.env` or logging key material.
  - API injects `githubAppConfig` and webhook secret from `server.ts` into `createApiServer`; workers initialize `SecretsClient` only in `ingest` and `ai` pools (resolving GitHub credentials only in `ingest` and passing them through `createDefaultJobHandlers` -> `createProductionIngestDependencies` / `createProductionPullRequestDependencies`). Live AWS integration remains deferred until Step 96.

## Lease Heartbeat Startup Regression Fix

- **Confirmed Root Cause:** Step 83 expanded `@fluxora/db` (`packages/db/src/index.ts`) to re-export encrypted telemetry repositories (`telemetry.ts` -> `@fluxora/infrastructure` KMS/Secrets modules). Because `apps/workers/src/lease-heartbeat-worker.ts` imported `{ closePool, configurePool, JobLeaseLostError, renewJobLease }` from the `@fluxora/db` root barrel, every `worker_threads.Worker` spawn under `--experimental-strip-types` eagerly loaded all 25+ DB repositories and `@fluxora/infrastructure` (~7.6s standalone, >10s under Vitest cold start), exceeding `DEFAULT_HEARTBEAT_STARTUP_TIMEOUT_MS` (10,000ms). On a 10s lease, the startup timeout caused `executeJob` to invoke `retryFailedJob` after the PostgreSQL lease had already expired.
- **Lifecycle & Test Cleanup Defects Fixed:**
  - Added a minimal subpath export `@fluxora/db/lease-heartbeat` (`packages/db/src/lease-heartbeat.ts`, `packages/db/package.json`) exporting only `closePool`, `configurePool`, `JobLeaseLostError`, and `renewJobLease`, cutting cold-start import time from ~7.6s to ~0.5s while preserving worker-pool DB isolation and fail-closed startup semantics.
  - Updated `apps/workers/src/worker.ts` (`startThreadedHeartbeat` `stop()`) to `clearTimeout` its 2s shutdown fallback timer when the worker thread exits early.
  - Strengthened `apps/workers/src/lease-renewal.integration.test.ts`: ensured `thread.terminate()`, `clearTimeout`, and `completeJob` run in `finally` for the `JobLeaseLostError` shutdown test, and asserted exact `HeartbeatUnavailableError` connection/auth error messages (explicitly rejecting generic startup timeouts) in the negative-path tests.
