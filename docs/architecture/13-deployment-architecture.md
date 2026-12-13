# 13. Deployment Architecture

## 13.1 Environment strategy

| Environment | Purpose | Data |
|---|---|---|
| Local | Individual development | Dockerized Postgres/Redis, mocked/recorded GitHub + LLM calls |
| Preview (per-PR) | Ephemeral environment per pull request | Seeded synthetic data + one golden-fixture repo |
| Staging | Pre-prod validation, E2E suite runs here | Golden-fixture repos, non-production LLM key with budget caps |
| Production | Real customer data | Full isolation, production secrets, monitoring/alerting live |

## 13.2 Compute platform

**Decision: containerized services on a managed container platform** (e.g., AWS ECS Fargate / Google Cloud Run / Render / Fly.io — the specific provider is a cost/familiarity decision, not an architectural one) rather than raw VMs or a full Kubernetes cluster for MVP.

**Why not Kubernetes for MVP:** the operational overhead of running and securing a Kubernetes control plane is not justified until the service count and scaling sophistication genuinely need it (custom autoscaling policies beyond CPU/queue-depth, multi-region active-active, complex service mesh requirements). A managed container platform gives horizontal autoscaling, zero-downtime deploys, and health-check-based recovery without that overhead. Revisit if/when the team or the scaling requirements outgrow it (see `15-scaling-strategy.md`).

## 13.3 Service topology

```mermaid
flowchart TB
    subgraph Edge
        CDN[CDN - static assets, Next.js edge cache]
    end
    subgraph AppPlatform["Container Platform"]
        API[API service - N replicas, autoscaled on CPU + request latency]
        WSGateway[WebSocket Gateway - sticky-session or Redis pub/sub fanout across replicas]
        IngestWorkers[Ingestion Workers - autoscaled on queue depth]
        AnalysisWorkers[Analysis Workers - autoscaled on queue depth, higher CPU/mem allocation]
        ImpactWorkers[Impact Workers - autoscaled on queue depth]
        SimWorkers[Simulation Workers - autoscaled on queue depth]
        AIWorkers[AI Workers - autoscaled on queue depth, rate-limited against LLM provider quota]
    end
    subgraph Managed["Managed Data Services"]
        PG[(Postgres - primary + read replica)]
        Redis[(Redis)]
        S3[(Object storage)]
    end
    CDN --> API
    CDN --> WSGateway
    API --> PG
    API --> Redis
    IngestWorkers & AnalysisWorkers & ImpactWorkers & SimWorkers & AIWorkers --> PG
    IngestWorkers --> S3
    AnalysisWorkers --> S3
    AIWorkers -.-> ExternalLLM[Claude API]
    IngestWorkers -.-> ExternalGH[GitHub API]
```

Analysis Workers are deployed as a **separate pool from the API service and other workers**, sized with more CPU/memory per instance, because AST parsing is the most resource-intensive step in the pipeline — isolating it prevents a large-repo analysis spike from starving API request latency or lighter-weight job types.

## 13.4 CI/CD pipeline

```
PR opened
  → lint + typecheck
  → unit tests (parallelized by package)
  → integration tests (testcontainers Postgres/Redis)
  → contract tests
  → build container images
  → deploy preview environment
  → E2E suite against preview (golden-fixture repos)
  → AI eval suite against preview (budget-capped LLM key)
  → manual review + approval
merge to main
  → rebuild + deploy to staging
  → full E2E + AI eval suite against staging
  → manual promotion to production (or automatic for low-risk changes, e.g. frontend-only)
  → deploy production (rolling/blue-green)
  → post-deploy smoke tests
  → automatic rollback on smoke-test failure or elevated error rate (first N minutes post-deploy)
```

## 13.5 Database migrations & runtime identity separation

- Forward-only, additive-first migrations (add nullable column → backfill → make required in a later migration) to avoid deploy-time locking issues on large tables as data grows.
- Migrations run as a separate CI/CD step before new application code is deployed, with the constraint that application code must remain compatible with both the pre- and post-migration schema during the rollout window (classic expand/contract pattern).
- **Separate PostgreSQL runtime identities:**
  - `DATABASE_URL`: API runtime, authenticated as `fluxora_app`.
  - `WORKER_DATABASE_URL`: worker runtime and lease-heartbeat threads, authenticated as `fluxora_worker`.
  - `MIGRATOR_DATABASE_URL`: migration and reset operations, authenticated as a suitably provisioned migration administrator (with explicit backwards-compatible fallback to `DATABASE_URL` in CI/test setups where needed).
- **Administrator-provisioned service roles:** `fluxora_app` and `fluxora_worker` are provisioned out-of-band by a database administrator as `LOGIN` roles with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`. Ordinary application migrations never create privileged login roles; instead, migrations conditionally `GRANT`/`REVOKE` permissions when `fluxora_app` or `fluxora_worker` exist, so both roles must be provisioned **before** running migrations.
- **Password management:** Set and rotate role passwords out-of-band using `ALTER ROLE fluxora_app WITH PASSWORD '<secret>'` / `ALTER ROLE fluxora_worker WITH PASSWORD '<secret>'` (generated via a cryptographically random generator and stored in the deployment secrets manager, never committed to source control).

## 13.6 Secrets & configuration

- Per-environment secrets injected at deploy time from the secrets manager (`11-security-architecture.md §11.3`), never baked into container images.
- Configuration (feature flags, rule-table versions, prompt versions) is code-deployed, not runtime-mutable in production without going through the same CI/CD review path — this is a deliberate choice to keep the deterministic core's behavior fully reproducible from a given commit SHA.

## 13.7 Release strategy

- **Frontend/API:** rolling deploys with health-check gating.
- **Workers:** deployed independently from the API (different release cadence is fine since they communicate only via the job queue and database, not direct calls) — allows, e.g., shipping an AST-parser fix without redeploying the whole API.
- **Rule table / prompt version changes:** treated as their own release artifact with their own eval-gate (12.5), since a bad rule-table change or prompt regression is a correctness bug in the product's core value proposition, not a routine code change.

## 13.8 On-call, telemetry export & alerting prerequisites

- **Canonical policy & runbooks:** See [`docs/operations/on-call-alerting.md`](../operations/on-call-alerting.md) for the evidence-based metric inventory, severity model, provisional alert thresholds, critical incident runbooks, and observability coverage gaps.
- **Process telemetry export:** Both `@fluxora/api` (`apps/api/src/telemetry.ts`) and `@fluxora/workers` (`apps/workers/src/telemetry.ts`) preload the shared `@fluxora/observability` OpenTelemetry SDK (`OTEL_EXPORTER_OTLP_ENDPOINT`, defaulting to `http://localhost:4318`) and flush spans, metrics, and logs on `SIGINT`/`SIGTERM`.
- **Alert-delivery prerequisites:** Formalizing thresholds in documentation does **not** make production paging live. The checked-in `docker-compose.yml` provisions PostgreSQL, Redis, and MinIO only; deploying production alerting requires provisioning an external OpenTelemetry Collector, a metrics/alert evaluation backend, and an on-call notification/paging integration, followed by baseline calibration against real traffic.

## 13.9 Disaster recovery & outbox replay

- **Canonical runbook & drill:** See [`docs/operations/disaster-recovery.md`](../operations/disaster-recovery.md) for the recovery dependency order, `pg_dump`/`pg_restore` procedures, out-of-band role prerequisites (`fluxora_app`, `fluxora_worker`, `fluxora_read_replica`, `fluxora_queue`), snapshot object SHA-256 verification, controlled outbox replay (`outbox_replay_records`, Migration `0039`), and the isolated local DR drill (`pnpm dr:drill`).
- **Production DR prerequisites not yet configured:** Automated scheduled PostgreSQL backups, WAL archiving / PITR, off-site immutable backup storage, and S3 bucket versioning / cross-region replication are **not** provisioned by `docker-compose.yml` and remain production deployment prerequisites.
