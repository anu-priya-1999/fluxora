# PostgreSQL Runtime Identity Separation & Worker Permission Hardening

## 1. Authentication vs. PostgreSQL Role Switching (`SET ROLE`)

- **Role switching (`SET LOCAL ROLE`)** changes `current_user` inside a transaction that was initially authenticated as a higher-privileged connection (for example, `postgres` in local/CI tests via `FLUXORA_DATABASE_ROLE`). While `SET ROLE` is useful for testing RLS policies on a single connection, the underlying `session_user` remains the initial login role, and a compromised process could execute `RESET ROLE` outside `withTenant` if it holds a superuser connection.
- **Separate login authentication** gives each runtime plane its own PostgreSQL `LOGIN` role (`fluxora_app` for API, `fluxora_worker` for workers) with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`. Even if a process is compromised outside a `withTenant` block, `session_user` and `current_user` are both unprivileged, `RESET ROLE` cannot escalate privileges, and `FORCE ROW LEVEL SECURITY` cannot be bypassed.

## 2. Why API, Worker, and Migration Credentials Are Separated

- **`DATABASE_URL` (`fluxora_app`)**: Serves HTTP/WebSocket API requests, auth session/OAuth state management, and tenant-scoped reads/writes.
- **`WORKER_DATABASE_URL` (`fluxora_worker`)**: Serves background job execution, queue claiming/completion, graph projection writes, and telemetry enrichment. It is denied auth session functions (Migration 0025) and telemetry `DELETE` (Migration 0035).
- **`MIGRATOR_DATABASE_URL` (migration administrator)**: Runs DDL migrations (`db:migrate`), local resets (`db:reset`), and the migration phase of `db:seed` using dedicated `createPool()` connections so runtime pools never inherit DDL privileges.

## 3. How Heartbeat Threads Preserve Worker Identity

Node.js `worker_threads` run in an isolated V8 isolate with their own module state (`packages/db/src/pool.ts` has a fresh `pool` variable per thread). `JobWorker` resolves the active worker connection URL (`options.databaseUrl` -> `getConfiguredPoolUrl()` -> `getWorkerDatabaseUrl()`) and passes it in `LeaseHeartbeatWorkerData.databaseUrl`. On startup, `lease-heartbeat-worker.ts` validates that `data.databaseUrl` is non-empty (refusing to fall back to `DATABASE_URL`) and calls `configurePool(data.databaseUrl)` before `renewJobLease` executes any SQL.

## 4. Why Telemetry `DELETE` Permissions Were Removed

Worker handlers only `SELECT`, `INSERT`, and `UPDATE` `public.observations`, `public.telemetry_sources`, and `public.runtime_edge_enrichments`. Forward-only migration `0035_worker_telemetry_least_privilege.sql` revokes `DELETE` from `fluxora_worker` on those three tables while preserving `SELECT`, `INSERT`, `UPDATE`, `FORCE ROW LEVEL SECURITY`, queue/lease `EXECUTE` grants, and `fluxora_app` permissions.

## 5. Migration Provisioning Order & Conditional `GRANT`/`REVOKE`

Application migrations do not create privileged `LOGIN` roles or embed passwords. Instead, an administrator provisions `fluxora_app` and `fluxora_worker` (`LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`) and sets their passwords out-of-band **before** running migrations. Migrations wrap role grants/revokes in `IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ...)` so fresh/ephemeral clusters without those roles still migrate cleanly, while provisioned environments receive exact least-privilege grants.

## 6. Proving Effective Database Identities

- **Unit & CLI tests**: Verify `getDatabaseUrl()` ignores `WORKER_DATABASE_URL`/`MIGRATOR_DATABASE_URL`, `getWorkerDatabaseUrl()` fails in production when `WORKER_DATABASE_URL` is absent, `configurePool()` rejects URL changes after initialization without leaking passwords, and `JobWorker` propagates `WORKER_DATABASE_URL` to heartbeat threads.
- **PostgreSQL integration tests**: Connect using real separate non-superuser, non-bypassrls `LOGIN` roles (not `SET ROLE`) on a disposable test database and assert `session_user`, `current_user`, `rolsuper = false`, `rolbypassrls = false`, and `42501` (`permission denied`) on `DELETE` against the three telemetry tables.


## 7. Separation Between Test Provisioning Identity and Runtime Identity

Integration tests separate privileged database provisioning from runtime execution:

- **Provisioning, migrations, test-role setup, and cleanup (`MIGRATOR_DATABASE_URL`)**: Disposable test databases (`setupIsolatedTestDatabase`, `prepareBenchDatabase`) connect via `MIGRATOR_DATABASE_URL` using dedicated `createPool()` / `pg.Client` instances to drop/create disposable test databases, run `runMigrations(migratorPool)`, create/grant the unprivileged `fluxora_rls_test` role (`ensureRlsTestRole`), seed fixture organizations, and tear down test databases in `finally` / `afterAll` blocks. Missing or invalid `MIGRATOR_DATABASE_URL` fails closed before any provisioning runs.
- **Runtime execution (`DATABASE_URL` / `WORKER_DATABASE_URL` / `fluxora_rls_test`)**: `DATABASE_URL` (`fluxora_app`) is never globally overwritten with migrator credentials. API operations use `DATABASE_URL` (`fluxora_app`), worker queue/lease/heartbeat operations use `WORKER_DATABASE_URL` (`fluxora_worker`), and `JobWorker` explicitly rejects `MIGRATOR_DATABASE_URL` before spawning `lease-heartbeat-worker.ts`. Repository RLS integration tests execute tenant-scoped queries inside `withTenant` as the non-superuser, `NOBYPASSRLS` role `fluxora_rls_test` under `FORCE ROW LEVEL SECURITY`.
