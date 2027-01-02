# Phase 12 — Step 84 Archive

- **Step:** Global Step 84 — TLS in Transit & Encryption-at-Rest Enforcement (Pre-AWS Application Guards)
- **Commit:** `209939e` — `feat(security): enforce tls and encryption at rest`
- **Date:** 2027-01-01
- **AWS Spend:** `$0.00` (Pre-Step-96; no live AWS RDS, ElastiCache, S3, KMS, or Secrets Manager provisioning)
- **Prompt Provenance:** **Reconstructed Implementation Prompt** (exact verbatim historical implementation prompt could not be recovered from this session; reconstructed from `docs/architecture/17-implementation-roadmap.md`, `docs/DESIGN.md`, and commit `209939e`).

---

## Reconstructed Implementation Prompt

### Objective

Enforce production TLS-in-transit and encryption-at-rest application guards across PostgreSQL, Redis, S3 object storage, GitHub API configuration, and OTLP telemetry export — with zero AWS provisioning (`$0.00` spend).

### Required Scope

1. **PostgreSQL TLS verification & CA configuration (`packages/db/src/config.ts`, `packages/db/src/pool.ts`):**
   - Reject unencrypted or non-verifying PostgreSQL connections in production (`NODE_ENV=production`).
   - Enforce certificate verification (`rejectUnauthorized: true`) and support configurable CA certificates for RDS/TLS bundles.
   - Apply TLS options consistently to both primary and read-replica pools.
2. **Redis `rediss://` enforcement & certificate validation (`packages/infrastructure/src/redis/node-redis.ts`):**
   - Require `rediss://` URLs in production and reject plaintext `redis://`.
   - Enforce TLS certificate validation and support custom CA configuration.
   - Propagate TLS policy to API rate-limiter Redis wiring (`apps/api/src/rate-limit/redis.ts`).
3. **S3 HTTPS & SSE-KMS enforcement (`packages/infrastructure/src/object-storage/s3.ts`):**
   - Require HTTPS endpoints in production (no plaintext HTTP endpoints).
   - Require SSE-KMS (`ServerSideEncryption: "aws:kms"`, `SSEKMSKeyId`) on object writes when configured/required in production.
4. **Filesystem storage prohibition in production (`apps/workers/src/ingest/storage-config.ts`, `packages/infrastructure/src/object-storage/filesystem.ts`):**
   - Reject local filesystem object storage when `NODE_ENV=production`.
5. **GitHub API & OTLP HTTPS enforcement (`apps/api/src/github/config.ts`, `apps/workers/src/github/config.ts`, `packages/observability/src/config.ts`):**
   - Enforce HTTPS for GitHub API endpoints and production OTLP collector URLs.
6. **Non-goals & `$0.00` AWS spend restriction:**
   - Do not provision live RDS, ElastiCache, S3 buckets, KMS keys, or ACM certificates.
   - Preserve all existing Step 83 envelope encryption, KeyProvider authorization, and RLS guarantees.

### Key Implementation References

- `packages/db/src/config.ts`
- `packages/db/src/pool.ts`
- `packages/db/src/tls.test.ts`
- `packages/infrastructure/src/tls.ts`
- `packages/infrastructure/src/redis/node-redis.ts`
- `packages/infrastructure/src/object-storage/s3.ts`
- `packages/infrastructure/src/object-storage/filesystem.ts`
- `packages/infrastructure/src/infrastructure.test.ts`
- `apps/workers/src/ingest/storage-config.ts`
- `apps/workers/src/ingest/storage-config.test.ts`
- `apps/api/src/github/config.ts`, `apps/api/src/github/github.test.ts`
- `apps/workers/src/github/config.ts`, `apps/workers/src/github/config.test.ts`
- `packages/observability/src/config.ts`, `packages/observability/src/config.test.ts`

### Acceptance Criteria

- Production configs fail closed on plaintext PostgreSQL, Redis, S3, GitHub API, or OTLP URLs.
- Production configs fail closed on `FilesystemObjectStorage`.
- Certificate validation (`rejectUnauthorized: true`) is enabled and cannot be silently disabled in production.
- S3 `PutObjectCommand` attaches `ServerSideEncryption: "aws:kms"` and `SSEKMSKeyId` when KMS encryption is configured.
- All unit tests, `pnpm typecheck`, `pnpm lint`, and `pnpm lint:evidence` pass.

### Verification Commands

```powershell
pnpm --filter @fluxora/db exec vitest run src/tls.test.ts
pnpm --filter @fluxora/infrastructure test
pnpm --filter @fluxora/observability test
pnpm --filter @fluxora/api exec vitest run src/github/github.test.ts src/rate-limit/rate-limit.test.ts
pnpm --filter @fluxora/workers exec vitest run src/ingest/storage-config.test.ts src/github/config.test.ts
pnpm typecheck
pnpm lint
pnpm lint:evidence
```

### Security Guarantees & Deferred Live Validation

- **Guaranteed locally:** Application-layer fail-closed TLS/HTTPS/SSE-KMS/filesystem guards across all client factories and configs.
- **Deferred until Post-Step-96:** Live AWS RDS TLS certificate chain validation, ElastiCache in-transit encryption, S3 bucket policy/default KMS key enforcement, and ACM certificate rotation.
