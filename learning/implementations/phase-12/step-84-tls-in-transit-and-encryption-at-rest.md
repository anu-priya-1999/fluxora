# Step 84 — TLS in Transit & Encryption-at-Rest Enforcement (Pre-AWS Application Guards)

## Overview

Global Step 84 enforces fail-closed TLS in transit and encryption-at-rest guards across all application runtime boundaries before any live AWS infrastructure is provisioned (`$0.00` AWS spend; live Staging RDS/Valkey TLS handshakes and S3 `HeadObject` KMS bucket checks remain deferred to Post-Step-96).

## Transport & Bootstrap Guards

- **Shared Node.js Global TLS Guard (`packages/infrastructure/src/tls.ts`, `index.ts`, `secrets/bootstrap.ts`, `apps/api/src/runtime-identity.ts`, `apps/workers/src/pools.ts`, `packages/observability/src/config.ts`):**
  - `assertProductionTlsEnabled` rejects `NODE_TLS_REJECT_UNAUTHORIZED=0` when `NODE_ENV=production` (`ProductionSecurityError`).
  - Wired at all shared runtime bootstrap boundaries before any network client initializes: `loadObservabilityConfig` (executed at module import in `apps/api/src/telemetry.ts` and `apps/workers/src/telemetry.ts` before OTel exporters start), `establishApiServiceIdentity` (`apps/api/src/server.ts`), `establishWorkerServiceIdentity` (`apps/workers/src/run.ts`), and `bootstrapSecretsClient`.
  - Adapter-level checks in `resolvePostgresSslOptions`, `validateRedisConnectionUrl`, and `S3ObjectStorage` also remain enforced as defense-in-depth.
- **PostgreSQL TLS (`packages/db/src/config.ts`, `pool.ts`, `tls.test.ts`):**
  - `resolvePostgresSslOptions` enforces `rejectUnauthorized: true`, explicit TLS `sslmode` (`require`, `verify-ca`, `verify-full`), and optional CA bundles (`DATABASE_SSL_CA`, `DATABASE_SSL_CA_PATH`, `PGSSLROOTCERT`) in `NODE_ENV=production`.
  - Rejects `sslmode=disable|allow|prefer|no-verify`, `ssl=false`, `sslrejectunauthorized=false`, and `PGSSLMODE=disable` without leaking URLs or credentials.
- **Redis TLS (`packages/infrastructure/src/redis/node-redis.ts`, `apps/api/src/rate-limit/redis.ts`):**
  - `validateRedisConnectionUrl` and `RedisAdapter` require `rediss://`, `socket: { tls: true, rejectUnauthorized: true }`, and optional CA (`REDIS_TLS_CA`, `REDIS_TLS_CA_PATH`) in `NODE_ENV=production` or when `requireTls: true`.
  - Redacts URL/credential details in error logs (`{ errorName, errorCode }`).
- **OTLP Endpoint Enforcement (`packages/observability/src/config.ts`, `config.test.ts`):**
  - `loadObservabilityConfig` validates `OTEL_EXPORTER_OTLP_ENDPOINT` and signal-specific overrides (`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`, `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`).
  - Rejects embedded credentials, invalid URLs, and non-HTTP(S) schemes.
  - In `NODE_ENV=production`, requires `https://` for all remote endpoints while permitting `http://` only for explicit localhost/loopback sidecar hosts (`localhost`, `127.0.0.1`, `[::1]`).
- **GitHub API TLS (`apps/api/src/github/config.ts`, `apps/workers/src/github/config.ts`, `apps/api/src/github/github.test.ts`, `apps/workers/src/github/config.test.ts`):**
  - `githubApiBaseUrl` requires `https://` in `NODE_ENV=production` (rejecting both loopback and arbitrary non-loopback `http://` URLs) while preserving valid GitHub Enterprise HTTPS origins.

## S3 SSE-KMS & Sensitive Persistence Mapping

| Persistence Path | Actual Mechanism | Scope / Notes |
| --- | --- | --- |
| `telemetry_sources.connection_config` (`packages/db/src/repositories/telemetry.ts`) | **Application-level envelope encryption** (`EnvelopeEncryptor`, AES-256-GCM, `kms:v1:...` with per-operation 32-byte DEK, 12-byte IV, canonical AAD) | Implemented in Step 83; verified locally with `LocalTestKeyProvider` (live AWS KMS deferred to Post-Step-96). |
| Repository snapshots (`packages/infrastructure/src/object-storage/s3.ts`, `apps/workers/src/ingest/storage-config.ts`) | **S3 server-side encryption (`aws:kms`)** (`ServerSideEncryption: "aws:kms"` + `SSEKMSKeyId` on `PutObjectCommand`) | Not application-level envelope encryption. `S3ObjectStorage` and `loadObjectStorageConfig` require `kmsKeyId` and `https://` endpoints in production; `FilesystemObjectStorage` and `filesystem` driver are prohibited in production. |
| `refresh_sessions.token_hash` (`packages/db/migrations/0002_auth_sessions.sql`) | **One-way SHA-256 hex digest** (`^[0-9a-f]{64}$`) | Raw refresh tokens are never persisted. |
| GitHub App private key & installation tokens (`apps/api/src/github/config.ts`, `apps/workers/src/github/config.ts`) | **Secrets Manager (`SecretsClient`)**; installation tokens are short-lived (1h) and never persisted | No PostgreSQL persistence of private keys or installation tokens. |
| PostgreSQL (RDS) & Valkey (ElastiCache) storage at rest | **Infrastructure-level KMS encryption** (`infra/modules/database`, `infra/modules/cache` from Step 80) | Not application-level envelope encryption; AWS provisioning deferred to Post-Step-96. |

## Verification & Pre-AWS Boundary

- `@fluxora/observability`: `1` file, `7/7` passed
- `@fluxora/infrastructure`: `3` files, `32/32` passed
- `@fluxora/api`: `22` files, `269/269` passed
- `@fluxora/db`: `43/44` files (`569/572`) passed in parallel run (`src/testing/test-database.test.ts` hit 3 contention timeouts); `src/testing/test-database.test.ts` passed `17/17` when run without concurrent DB contention
- `@fluxora/workers`: `62/63` files (`726/727`) passed; the single failure is `src/analyze/sandbox-pentest.test.ts` (`Docker adversarial verification against fluxora-analysis-sandbox:step81`) because WSL/local Docker with that image is unavailable in this environment
- `pnpm typecheck`, `pnpm lint`, `pnpm lint:evidence`, and `git diff --check`: passed (`0` errors)
