# Fluxora Disaster Recovery Runbook & Operational Policy

**Status:** Local Isolated DR Drill Implemented & Verified (Global Step 78 — Phase 11, Step 7)

**Scope:** PostgreSQL system of record, immutable snapshot object storage, and controlled outbox replay.

> **Important Scope Distinction:** A successful isolated local recovery drill proves recoverability for the tested backup archive, snapshot objects, and deterministic fixture. It does **not** constitute proof of automated production backup coverage, off-site durability, or production RTO/RPO SLA compliance. See [§13 Production Prerequisites Not Currently Configured](#13-production-prerequisites-not-currently-configured).

---

## 1. System Recovery Architecture & Dependency Order

Fluxora's durable state is split across two authoritative stores, while Redis is ephemeral:

1. **PostgreSQL (Primary System of Record):** Stores tenants (`organizations`, `users`), repositories, immutable `repository_snapshots` metadata (including `sha256` and `storage_uri`), `events` outbox, `jobs` queue, `outbox_replay_records`, `analysis_runs`, `graph_nodes`, `graph_edges`, `evidence`, `pull_requests`, `impact_analyses`, `scenarios`, `simulations`, `ai_analyses`, `telemetry_sources`, `observations`, `audit_log`, and `schema_migrations`.
2. **Object Storage (S3-Compatible / Local Filesystem Adapter):** Stores immutable compressed repository snapshot archives (`<organizationId>/<repositoryId>/<snapshotId>/snapshot.tar.gz`) and Step 73 incremental analysis cache artifacts.
3. **Redis (Ephemeral):** Stores per-organization rate-limit counters and transient cache state. Redis is **not** backed up for DR; rate-limit windows reset naturally on recovery.

### Required Recovery Dependency Order

1. **Provision target PostgreSQL instance and runtime roles** (`fluxora_app`, `fluxora_worker`, `fluxora_read_replica`).
2. **Restore PostgreSQL database** from verified `pg_dump` custom-format archive into a fresh database.
3. **Restore object-storage snapshot archives** from backup into the target bucket/root.
4. **Verify snapshot integrity** by comparing restored object SHA-256 digests against `repository_snapshots.sha256`.
5. **Run controlled outbox replay** (`replayOutboxEventsForOrganization`) for supported recoverable event types.
6. **Start worker fleet** to drain recovered pending jobs, then **run post-recovery consistency and RLS checks** before restoring API traffic.

---

## 2. PostgreSQL Backup Procedure

Fluxora uses `pg_dump` in custom format (`--format=custom`) so archives are compressed, single-file, verifiable with `pg_restore --list`, and restorable into a fresh database. Never pass credential-bearing connection URLs in process arguments; pass explicit `--host`, `--port`, `--username`, and `--dbname` flags and authenticate via a temporary `PGPASSFILE` with restrictive permissions (removed in `finally`).

```powershell
$env:PGPASSFILE = "<RESTRICTED_PGPASS_FILE>"
try {
  pg_dump --format=custom --no-password --host "<PG_HOST>" --port "<PG_PORT>" --username "<PG_USER>" --dbname "<SOURCE_DB>" --file "<BACKUP_DIR>\fluxora_backup.dump"
} finally {
  Remove-Item Env:PGPASSFILE -ErrorAction SilentlyContinue
}
```

### Archive Verification

Always verify the backup table of contents and compute a SHA-256 checksum before storing or restoring:

```powershell
pg_restore --list "<BACKUP_DIR>\fluxora_backup.dump"
Get-FileHash "<BACKUP_DIR>\fluxora_backup.dump" -Algorithm SHA256
```

### What Is Included vs. Excluded

- **Included:** Schema DDL, table data, indexes, constraints, sequences, triggers (`events_notify_trigger`, `audit_log_append_only`, etc.), `SECURITY DEFINER` functions, `schema_migrations`, `ENABLE/FORCE ROW LEVEL SECURITY` policies, and object-level grants (`GRANT ... TO fluxora_app / fluxora_worker / fluxora_read_replica`).
- **Excluded (Cluster-Global):** PostgreSQL `LOGIN` roles (`fluxora_app`, `fluxora_worker`), `NOLOGIN` roles (`fluxora_read_replica`, `fluxora_queue`, etc.), and role passwords are **not** included in a single-database `pg_dump`.
- **Never Backed Up:** `.env` files, `CLERK_SECRET_KEY`, `GITHUB_APP_PRIVATE_KEY`, `ANTHROPIC_API_KEY`, and database passwords must **never** be dumped alongside database backups; they must be injected from the environment secrets manager at deploy/restore time.

---

## 3. PostgreSQL Restore Procedure

1. **Create a fresh, empty target database** (never restore over an existing database and never pass `pg_restore --clean` against a shared or active database):

```powershell
$env:PGPASSFILE = "<RESTRICTED_PGPASS_FILE>"
try {
  psql --no-password --host "<PG_HOST>" --port "<PG_PORT>" --username "<ADMIN_USER>" --dbname postgres -c "CREATE DATABASE fluxora_restored;"
} finally {
  Remove-Item Env:PGPASSFILE -ErrorAction SilentlyContinue
}
```

2. **Restore the custom-format archive** with `--exit-on-error`:

```powershell
$env:PGPASSFILE = "<RESTRICTED_PGPASS_FILE>"
try {
  pg_restore --host "<PG_HOST>" --port "<PG_PORT>" --username "<ADMIN_USER>" --dbname fluxora_restored --exit-on-error --no-password "<BACKUP_DIR>\fluxora_backup.dump"
} finally {
  Remove-Item Env:PGPASSFILE -ErrorAction SilentlyContinue
}
```

3. **Verify migration history:**

```powershell
$env:PGPASSFILE = "<RESTRICTED_PGPASS_FILE>"
try {
  psql --no-password --host "<PG_HOST>" --port "<PG_PORT>" --username "<ADMIN_USER>" --dbname fluxora_restored -c "SELECT count(*), max(name) FROM schema_migrations;"
} finally {
  Remove-Item Env:PGPASSFILE -ErrorAction SilentlyContinue
}
```

---

## 4. Required Database Roles & Privileges

Before running `pg_restore` (or migrations on a fresh cluster), an administrator must pre-provision the required roles out-of-band without superuser or RLS-bypass privileges:

| Role | Attributes | Purpose |
|---|---|---|
| `fluxora_app` | `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS` | API runtime (`DATABASE_URL`) |
| `fluxora_worker` | `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS` | Worker runtime & lease heartbeat (`WORKER_DATABASE_URL`) |
| `fluxora_read_replica` | `NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION` | Read-only graph queries (`READ_REPLICA_DATABASE_URL`) |
| `fluxora_queue` | `NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS` | Owner of `SECURITY DEFINER` job-queue functions (created by Migration `0020`) |

Never export or store production role passwords in backup artifacts. Rotate and set passwords out-of-band via `ALTER ROLE ... WITH PASSWORD '...'` from the secrets manager.

---

## 5. Object-Storage Backup & Restore Procedure

`ObjectStorageClient` (`packages/infrastructure/src/object-storage/client.ts`) exposes `put`, `get`, `exists`, `delete`, and `close` (it intentionally does not expose object enumeration).

- **Local DR Drill (`FilesystemObjectStorage`):** `scripts/disaster-recovery/object-storage-dr.ts` reads each snapshot key listed in `repository_snapshots` (`<orgId>/<repoId>/<snapshotId>/snapshot.tar.gz`), verifies its SHA-256 before archiving, writes `snapshot-objects-manifest.json`, and restores/re-verifies bytes into the target storage root.
- **Production S3-Compatible Storage:** Must use provider-native **Bucket Versioning**, **Cross-Region Replication (CRR)** or **Object Lock / Retention**, and point-in-time bucket recovery. Bucket policies must preserve per-organization prefix isolation (`<orgId>/...`).

---

## 6. Snapshot Checksum Verification

Every restored snapshot object must resolve from `repository_snapshots.storage_uri` and match `repository_snapshots.sha256`:

- Missing objects fail recovery explicitly (`Restored snapshot object missing for snapshot <id>`).
- Byte corruption fails recovery explicitly (`Restored snapshot SHA-256 mismatch`).
- `analyzeRepositorySnapshotJob` (`apps/workers/src/analyze/analyze.ts`) also re-verifies SHA-256 before extracting any archive.

---

## 7. Outbox Replay Procedure & Supported Event-to-Job Mapping

Fluxora does **not** blindly replay every historical row in `events`.

### Supported Recoverable Allowlist (`packages/db/src/repositories/outbox-replay.ts`)

| Event Type | Schema Version | Target Job Type | Target Job Idempotency Key |
|---|---|---|---|
| `repository.indexed` | `1` | `repository.analyze` | `repository.analyze:<repositoryId>:<snapshotId>` |

### Non-Recoverable / Excluded Events

- `graph.updated`, `analysis.completed`, `ai.analysis.completed`, and unknown event types are **not** converted into jobs. They are recorded in `outbox_replay_records` with `outcome = 'unsupported_event_type'`.

### Replay Validation Rules

1. Look up the authoritative persisted `events` row by `(organization_id, id)` inside a `withTenant` transaction—never trust caller-supplied event payloads or organization IDs.
2. Validate `schema_version === 1` and payload fields (`repositoryId`, `snapshotId`, `commitSha`) via `parseRepositoryIndexedPayload`.
3. Derive `organizationId` exclusively from the persisted `events.organization_id` column—never from payload fields.
4. Verify `repositories` and `repository_snapshots` exist in that same `organizationId` and `commit_sha` matches.
5. Check existing `jobs` for `(organization_id, idempotency_key)` and existing `completed` `analysis_runs` for `snapshot_id`.

---

## 8. Idempotency & Duplicate-Prevention Rules

- **Outbox Replay Ledger (`public.outbox_replay_records`, Migration `0039`):** Enforces `UNIQUE (organization_id, event_id, consumer_name)` under `FORCE ROW LEVEL SECURITY` and a `BEFORE INSERT OR UPDATE` trigger verifying `event_id` belongs to `organization_id` in `public.events`. `fluxora_app` is granted `SELECT` only; `fluxora_worker` holds `SELECT, INSERT`.
- **Job Queue Uniqueness (`public.jobs`):** Enforces `UNIQUE (organization_id, idempotency_key)` via `enqueueJobTx`.
- **Terminal & Active State Preservation:**
  - `completed` job or `completed` `analysis_run` -> `already_completed` (never rerun).
  - `pending` or `running` job -> `already_active` (never duplicated).
  - `failed` or `dead_letter` job -> `manual_review_required` (never overwritten or reset).
- **Resumable Pagination & Interrupted Replay Safety:** `replayOutboxEventsForOrganization` scans unrecorded events in chronological order (`created_at ASC, id ASC`) excluding events already in `outbox_replay_records` (`NOT EXISTS`), bounded by `limit` (default `500`, max `1000`) and optional `maxEventsToProcess` (max `1000`), returning `hasMore: boolean`. Each event's `enqueueJobTx` + `outbox_replay_records` insert commits in a single `withTenant` transaction so subsequent batches resume cleanly past recorded events.

---

## 9. Tenant / RLS Verification

Post-recovery verification must execute under non-superuser runtime roles (`fluxora_app`, `fluxora_worker`) with `app.current_org_id` set via `withTenant`:

- Setting `app.current_org_id` to Org A must return `0` rows for Org B across `repositories`, `repository_snapshots`, `events`, `jobs`, and `outbox_replay_records` (and vice versa).
- `FORCE ROW LEVEL SECURITY` must remain enabled on all tenant-scoped tables.

---

## 10. RTO / RPO Targets & Validation Status

Fluxora does not have pre-existing formal production SLA commitments in `docs/architecture/`. The table below separates **provisional targets** from **single isolated local-drill observations**:

| Metric | Provisional Target | Single Isolated Local Drill Observation | Production Status |
|---|---|---|---|
| **RTO** (Restore initiation -> verified consistency) | `<= 60,000 ms` (local drill) / `<= 4h` (provisional prod) | Previous measured local RTO: `4,948 ms` total (`2,872 ms` `pg_restore`; `39` migrations; `3` objects); Latest corrective local RTO: `4,861 ms` — both are isolated local fixture measurements on a 3-snapshot fixture, **not** production guarantees | **Unvalidated** (no live prod restore pipeline) |
| **RPO** (Recoverable data loss under failure) | `<= 24h` daily or `<= 5m` PITR (provisional prod; unconfigured) | **Not measured** (`0s` RPO not proven: static idle fixture with no concurrent writes and no pre-backup sentinel transaction verified post-restore; `1,545 ms` `backupTimestamp - latestSourceTx` measured elapsed backup/validation time, not data loss; 100% of static pre-backup fixture state and `3/3` snapshot objects restored) | **Unconfigured** (no scheduled backups or WAL/PITR) |

---

## 11. Failure Handling & Rollback of an Unsuccessful Restore

1. **Never overwrite or delete source backup archives** if `pg_restore` or consistency checks fail.
2. **Quarantine/drop only the failed target restore database** after capturing diagnostic logs (`pg_restore` stderr, `schema_migrations` count, consistency report).
3. **Never run `pg_restore --clean` or `packages/db/src/cli/reset.ts`** against any shared, staging, or production database.
4. **If outbox replay produces `manual_review_required` or `malformed_payload`**, leave those jobs/events untouched and escalate to an operator for manual inspection.

---

## 12. Recovery Checklist & Post-Recovery Sign-Off

- [ ] Target PostgreSQL roles (`fluxora_app`, `fluxora_worker`, `fluxora_read_replica`) pre-provisioned.
- [ ] `pg_restore --list` verified on backup archive; archive SHA-256 matches manifest.
- [ ] Fresh target database restored with `pg_restore --exit-on-error` (zero errors).
- [ ] `schema_migrations` count matches expected migration head.
- [ ] Object-storage snapshot archives restored and 100% SHA-256 verified against `repository_snapshots`.
- [ ] Controlled outbox replay executed; repeated replay produces `0` new jobs.
- [ ] Recovered jobs processed by workers; `0` invalid running leases.
- [ ] Cross-tenant RLS verified under `fluxora_app` and `fluxora_worker`.

---

## 13. Production Prerequisites Not Currently Configured

1. **Automated Scheduled PostgreSQL Backups & WAL Archiving / PITR:** `docker-compose.yml` has no automated `pg_dump` cron, `pgBackRest`, or managed RDS automated snapshot/PITR configuration.
2. **Off-Site / Immutable Backup Storage:** No encrypted off-site backup bucket or retention/immutability policy is provisioned.
3. **Production S3 Versioning & Cross-Region Replication:** `docker-compose.yml` (`minio-init`) creates `local/fluxora` without versioning or replication.
4. **Secrets Manager Recovery:** Production secrets (`DATABASE_URL`, `WORKER_DATABASE_URL`, `GITHUB_APP_PRIVATE_KEY`, `ANTHROPIC_API_KEY`, `CLERK_SECRET_KEY`) must be independently available from the deployment secrets manager.

---

## 14. Exact Command Examples for the Supported Local DR Drill

### Dry-Run (Prerequisite & Safety Validation Only)

```powershell
pnpm dr:drill --dry-run
```

### Execute Full Isolated Local DR Drill (Opt-In Required)

```powershell
$env:FLUXORA_DR_OPT_IN = "true"
pnpm dr:drill --execute
```

To keep the sanitized JSON report at a specific path:

```powershell
$env:FLUXORA_DR_OPT_IN = "true"
pnpm dr:drill --execute --report-path=C:\temp\fluxora-dr-report.json
```
