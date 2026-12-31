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
- **Separate PostgreSQL runtime vs. migration identities:**
  - `DATABASE_URL`: API runtime, authenticated as `fluxora_app`.
  - `WORKER_<POOL>_DATABASE_URL` (`WORKER_INGEST_DATABASE_URL`, `WORKER_ANALYSIS_DATABASE_URL`, `WORKER_IMPACT_DATABASE_URL`, `WORKER_SIMULATION_DATABASE_URL`, `WORKER_AI_DATABASE_URL`) selected via `FLUXORA_WORKER_POOL` (`ingest`, `analysis`, `impact`, `simulation`, `ai`): dedicated least-privilege `LOGIN NOINHERIT` worker-pool identities (`fluxora_worker_ingest`, `fluxora_worker_analysis`, `fluxora_worker_impact`, `fluxora_worker_simulation`, `fluxora_worker_ai`) used by worker runtimes and lease-heartbeat threads (`verifyWorkerDatabaseIdentity` verifies `session_user = current_user = expectedRole` at startup).
  - `WORKER_DATABASE_URL` (retired): legacy shared `fluxora_worker` role is `NOLOGIN NOINHERIT` after Migration `0043` with `EXECUTE` revoked on job-claim, lifecycle, and broker-auth functions; retained only as an optional reference in isolated Step 72 benchmark tooling (`apps/workers/src/benchmarks/bench-db.ts`) and never accepted for worker-pool runtime startup.
  - `MIGRATOR_DATABASE_URL`: migration and reset operations (and disposable `fluxora_it_*` integration-test provisioning), authenticated as a suitably provisioned migration administrator. **Never** pass `MIGRATOR_DATABASE_URL` to API or worker runtime processes (`JobWorker` rejects it).
  - `READ_REPLICA_DATABASE_URL` (optional): read-replica runtime, authenticated as `fluxora_read_replica`.
- **Administrator-provisioned service roles & local password setup:** `fluxora_app`, `fluxora_read_replica`, and the five `fluxora_worker_<pool>` roles are `LOGIN` roles with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS` (and `NOINHERIT` for worker-pool roles). Ordinary application migrations never embed passwords or create privileged login roles. Locally, provision separate passwords interactively in `psql` via `\password <role>` after Migration `0043` and URI-encode any special characters in each URL in `.env`; in production, generate cryptographically random passwords and store them in the deployment secrets manager, rotating out-of-band via `ALTER ROLE <role> WITH PASSWORD '<secret>'`.

## 13.6 Secrets & configuration

- Per-environment secrets injected at deploy time from the secrets manager (`11-security-architecture.md §11.3`), never baked into container images.
- Both `@fluxora/api` (`apps/api/src/env.ts`) and `@fluxora/workers` (`apps/workers/src/env.ts`) skip repository-root `.env` loading completely when `NODE_ENV=production`, resolving runtime secrets through `bootstrapSecretsClient` (`packages/infrastructure/src/secrets/bootstrap.ts`) with bounded-TTL in-memory caching (`CachedSecretsClient`) cleared on graceful shutdown. The `analysis` worker pool is prohibited from bootstrapping `SecretsClient` or `KeyProvider`.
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

- **Canonical runbook & drill:** See [`docs/operations/disaster-recovery.md`](../operations/disaster-recovery.md) for the recovery dependency order, `pg_dump`/`pg_restore` procedures, out-of-band role prerequisites (`fluxora_app`, `fluxora_worker_ingest`, `fluxora_worker_analysis`, `fluxora_worker_impact`, `fluxora_worker_simulation`, `fluxora_worker_ai`, `fluxora_read_replica`, `fluxora_queue`, and retired `fluxora_worker`), snapshot object SHA-256 verification, controlled outbox replay (`outbox_replay_records`, Migration `0039`), and the isolated local DR drill (`pnpm dr:drill`).
- **Production DR prerequisites not yet configured:** Automated scheduled PostgreSQL backups, WAL archiving / PITR, off-site immutable backup storage, and S3 bucket versioning / cross-region replication are **not** provisioned by `docker-compose.yml` and remain production deployment prerequisites.

## 13.10 Pre-AWS Terraform IaC, IAM & Network Policy Definitions (Global Step 80)

- **Location & Structure:** `infra/` (`versions.tf`, `README.md`, shared modules `network`, `iam`, `ecr`, `database`, `cache`, `storage`, `edge`, separate roots `envs/staging` and `envs/production`, and machine-readable scanner evidence in `infra/evidence/`) plus `scripts/teardown-staging.ps1`.
- **Pre-Step-96 Boundary:** All definitions are **static-only** (`$0.00` AWS spend). No `terraform apply`, `terraform destroy`, or AWS API calls occur before all 96 Global Steps complete.
- **Network & Sandbox Egress:** Dedicated `public`, `app`, `analysis`, and `db` subnet tiers with isolated route tables (no NAT and no IGW on `analysis` or `db`), restrictive Security Groups (default allow-all egress removed; `analysis` egress restricted to Broker TCP `8443`, `ecr.api`/`ecr.dkr`/`logs` Interface Endpoints TCP `443`, and regional S3 prefix list TCP `443`; cross-module SG attachments verified for `alb`, `database`, `cache`, while `api`/`web`/`trusted_workers`/`broker`/`analysis` attach to ECS Fargate in Steps 81–82), S3 Gateway Endpoint with regional Starport bucket policy, and fail-closed Route 53 Resolver DNS Firewall (`AmazonProvidedDNS` filtering).
- **IAM & Zero-`taskRoleArn` Isolation:** Separate confused-deputy-protected execution and task roles (`api`, `trusted_workers`, `broker`) with `analysis` omitting `taskRoleArn` (`AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` unset) and using a dedicated `analysis_execution` role with zero Secrets Manager or KMS access; CloudWatch Logs policies (`trusted_execution`, `analysis_execution`, `flow_logs_permissions`, `logs_endpoint`) are narrowed to explicit Fluxora service/VPC log groups and `:log-stream:*` (`logs:DescribeLogStreams` scoped to `aws_cloudwatch_log_group.flow_logs.arn`, and `logs:DescribeLogGroups` isolated to `Resource: "*"` per the AWS CloudWatch Logs Service Authorization Reference). Broker `ecs:RunTask`, `ecs:StopTask` (task ARN + `ecs:cluster`), `ecs:DescribeTasks` (`arn:aws:ecs:<region>:<account>:task/<cluster>/*` + `ecs:cluster`), and `iam:PassRole` (scoped to `analysis_execution` only) prepare for Step 82 `BrokerAuthProtocol`. Only `ecr:GetAuthorizationToken` (per the AWS ECR Service Authorization Reference) and `logs:DescribeLogGroups` (per the AWS CloudWatch Logs Service Authorization Reference) retain `Resource: "*"`.
- **Data & Edge Environment Controls:** RDS PostgreSQL 18 (`18.7`, `rds.force_ssl = 1`, KMS CMK + Multi-AZ + deletion-protected read replica in prod; Enhanced Monitoring deferred to Step 86), ElastiCache Valkey (`8.1` on `valkey8`; `8.2` is a compatible `valkey8` minor upgrade; `9.1`/`valkey9` deferred pending app compatibility; TLS required + KMS + Multi-AZ failover in prod), private S3 buckets (CMK `aws:kms` in prod; versioning/CRR/lifecycle deferred to Step 87; access logs/notifications to Steps 86–87), and ALB (HTTP `301` -> HTTPS TLS 1.3; access logs deferred to Step 86) + Regional WAFv2 (`AWSManagedRulesKnownBadInputsRuleSet` + KMS-wired `waf_logs`).

---

## 13.11 Planned SaaS Billing Deployment & Operations Considerations (Phase 14 — Post-Step-96)

> **Status:** `Planned (Not Started)` — Scheduled after completion of all **96 Global Steps** (`17-implementation-roadmap.md`).
>
> **AWS Provisioning Guardrail Preserved:** Production AWS provisioning remains strictly blocked until all original Global Steps `1–96` are complete (`$0.00` AWS spend before Step 96). After Global Step 96, Phase 14 (`BILL-01`–`BILL-06`) may use local development and provider sandbox environments without requiring immediate live AWS deployment. Live customer charges remain gated on Phase 12 Production Launch Gates, merchant approval, security verification, and commercial launch approval.

- **Provider Secret Management:**
  - Provider API keys, merchant credentials, and webhook signing secrets (Razorpay, PayPal, or future providers) must be stored in the deployment secrets manager and accessed via `SecretsClient` (`§13.6`, `11-security-architecture.md §11.3`), never committed to source control, baked into container images, or logged.
  - Sandbox credentials (local/preview/staging) and live merchant credentials (production) must be strictly isolated per environment, with separate key rotation and revocation procedures.
- **Webhook Ingress & Security:**
  - Inbound webhook traffic (`POST /api/v1/billing/webhooks/:provider`) terminates TLS 1.3 at the edge/ALB behind WAFv2 and routes to the API service.
  - Signature verification runs against the exact raw request body before JSON parsing/mutation, failing closed on missing or invalid signatures, with `ProviderEvent` deduplication and replay protection.
- **Environment Separation & Sandbox Testing:**
  - **Local / Preview:** Uses provider sandbox/test credentials or deterministic local mocks; zero live payment requests.
  - **Staging:** Uses provider sandbox accounts only to validate UPI AutoPay mandate flows, PayPal sandbox (if eligible), webhook retries, and reconciliation jobs.
  - **Production:** Live credentials enabled only after `BILL-06` commercial launch readiness sign-off.
- **Billing Observability & Reconciliation Operations:**
  - Emit low-cardinality OpenTelemetry metrics and structured logs (never logging payment secrets, raw card data, or `organizationId` in metric labels) for webhook signature failures, webhook processing errors, recurring collection failures, and reconciliation drift.
  - Run periodic reconciliation jobs via the existing worker fleet (`apps/workers`) to detect and recover from missed or delayed provider events.
