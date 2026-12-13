# ADR-027: Production Architecture, Security Boundaries, Credit Budget & Launch Plan

- **Status:** `Proposed` (Owner review and explicit approval required before provisioning or Paid Plan activation; **Revised 2026-12-13** to finalize the **Pre-AWS Security Remediation Roadmap**: enforces the non-negotiable sequencing constraint that all **96 Global Steps** complete before any AWS provisioning or live AWS integration, elevates Remediations A/B/C as mandatory pre-production requirements with cloud-independent pre-Step-96 engineering vs. explicitly deferred post-Step-96 AWS validation, and preserves all 23 decisions as `Proposed`)
- **Date:** 2026-12-12
- **Global Step:** 79 (Phase 12 — Production Readiness & Launch)
- **Baseline:** `anu-priya-1999/fluxora` (`main` @ `dc7dc27` + uncommitted Global Step 78 DR changes)
- **Primary Cloud Candidate:** AWS (`us-east-1` / N. Virginia)
- **Actual Remaining AWS Credits:** **US$195.00** (Planned Validation Budget: **$156.00**; Protected Contingency Reserve: **$39.00**)

---

## 1. Executive Summary & Context

Fluxora has completed Global Steps 1–78, establishing a deterministic core, PostgreSQL `FORCE ROW LEVEL SECURITY` tenant isolation, least-privilege database runtime roles (`fluxora_app`, `fluxora_worker`, `fluxora_read_replica`, `fluxora_queue`), fail-closed Redis rate limiting, `EvidenceWriter` provenance enforcement (`pnpm lint:evidence`), OpenTelemetry SDK instrumentation, and an isolated local disaster-recovery drill (`pnpm dr:drill`).

However, [`docs/operations/production-readiness-assessment.md`](../operations/production-readiness-assessment.md) identified **seven P0 launch blockers** and **five P1 operational gaps**:
1. **P0-1:** `apps/workers/src/analyze/sandbox.ts` runs static analysis in a Node.js child process, not an OS-isolated container/microVM with `--network=none`, read-only rootfs, non-root UID, seccomp, and cgroups; all worker job types share one process (`apps/workers/src/handlers.ts`).
2. **P0-2:** No KMS client or AES-256-GCM DEK/KEK envelope encryption exists (`telemetry_sources.connection_config` only validates a regex); `SecretsManagerProvider` (`packages/infrastructure/src/secrets/aws-secrets-manager.ts`) is unused at startup.
3. **P0-3:** `packages/db/src/pool.ts`, `packages/infrastructure/src/redis/node-redis.ts`, and `packages/infrastructure/src/object-storage/s3.ts` do not enforce TLS verification or S3 `ServerSideEncryption` in production.
4. **P0-4:** Global Step 78 proved local recoverability on a 3-snapshot fixture (`4,948 ms` local RTO; **local RPO was not measured**), but automated PostgreSQL backups, WAL archiving/PITR, off-site immutable storage, and S3 Versioning/CRR are unconfigured.
5. **P0-5:** Zero `Dockerfile`s, zero IaC manifests, no `apps/web/next.config.*`, and no CD pipeline exist.
6. **P0-6:** `.observability/collector-config.yaml` uses a local `debug` exporter; alert evaluation, dashboards, dead-man's switch, and PagerDuty/Opsgenie paging are not live (`docs/operations/on-call-alerting.md`).
7. **P0-7:** `apps/api/src/http/server.ts` exposes `/healthz` (primary DB `SELECT 1` only) with no `/livez` vs `/readyz` separation, and `apps/api/src/server.ts` ignores `FluxoraWsServer` during `SIGINT`/`SIGTERM` shutdown.

**Recommendation:** Adopt **Option B — Balanced Recommended Production Architecture** on **AWS (`us-east-1`)** using **Amazon ECS on AWS Fargate** (AWS-managed per-task Firecracker microVM via `firecracker-containerd`; distinct from ECS Managed Instances Nitro Sandboxes), **separate worker pools** with a **brokered zero-`taskRoleArn` `analysis` pool** (restrictive egress-allowlisted security groups with default allow-all outbound removed, `readonlyRootFilesystem: true`, non-root UID, zero external secrets, and no `taskRoleArn` credentials), **Amazon RDS for PostgreSQL 18**, **Amazon ElastiCache for Valkey**, **Amazon S3** (Versioning + SSE-KMS + Object Lock backups + CRR), **AWS KMS**, **AWS Secrets Manager**, **Terraform IaC**, and **OTel Collector -> Grafana Cloud + PagerDuty/Opsgenie**.

### 1.1 Non-Negotiable Project Sequencing & Target vs. Implemented Controls

**Fluxora must complete all 96 Global Steps before beginning AWS provisioning or live AWS integration.**

- **Before Global Step 96 (Pre-AWS Engineering & Local Verification Only):**
  - **Prohibited:** No AWS infrastructure provisioning, no paid AWS resources, no live AWS KMS integration, no live ECS/Fargate deployment, no AWS-dependent production integration, and no AWS experiments that create billable resources (`$0.00` AWS spend).
  - **Permitted:** Cloud-independent application abstractions, security controls, local providers (e.g., deterministic local key/encryption test provider), deterministic tests, simulations, IaC/container definitions with static validation, and infrastructure-independent contracts.
- **After Global Step 96 (Deferred Post-Step-96 AWS Phase):**
  - Begin AWS account eligibility and pricing verification (`Owner verification required` items).
  - Provision AWS infrastructure (VPC, RDS, ElastiCache Valkey, S3, ECR, ALB, Route 53 Resolver DNS Firewall, VPC endpoints).
  - Integrate and validate real AWS KMS-backed envelope encryption and Secrets Manager startup.
  - Deploy and validate ECS/Fargate workload isolation, broker/task authentication, VPC networking, IAM, and operational/DR controls.

> **Target Architecture vs. Implemented Controls:** All 23 decisions in `ADR-027` describe the **target production architecture** and remain `Proposed`. Local unit, integration, and containerized tests prove application-level contracts and boundary enforcement only; they **do not** prove deployed OS-level Fargate microVM isolation, real AWS KMS integration, or production VPC/IAM controls. Three mandatory **Pre-Production Security Remediations (A, B, C)** are required before production launch.

---

## 2. AWS Account-Plan & Credit Eligibility Analysis

> **Pricing & Eligibility Access Date:** 2026-12-12 (Official AWS documentation).
>
> **Important:** The agent does **not** have access to the owner's AWS Billing console. Items requiring account inspection are marked **Requires Owner Verification**.

### 2.1 Free Plan vs. Paid Plan Restrictions
AWS's current onboarding credit model (up to $200 initial credits for new accounts: $100 sign-up + up to $100 via guided activities, lasting up to 6 months or until credits deplete) distinguishes between the **Free Account Plan** and **Paid Account Plan** ([AWS Free Tier](https://aws.amazon.com/free/), [AWS Account Plans](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-plan.html)):
- **Free Account Plan:** Hard-capped at $0 out-of-pocket spend for up to 6 months or until credits reach $0 (with a 90-day grace window to upgrade before account closure). Provides access to over 30 Always Free services and a specific list of supported services within credit limits and single-region boundaries, while **excluding** multi-region/cross-region features, **Savings Plans / Reserved Instances**, **EC2 Capacity Blocks**, **AWS Organizations / Control Tower** (which trigger automatic Paid Plan escalation), and select pay-as-you-go or Marketplace offerings.
- **Paid Account Plan:** Full, unrestricted access to all AWS services, multi-region/cross-region replication (S3 CRR, RDS cross-region snapshot copy), and commitment discounts under standard pay-as-you-go billing. Promotional credits apply automatically to eligible usage first, then standard billing applies once credits are exhausted or for excluded items.

### 2.2 Service-by-Service AWS Free Plan Eligibility Matrix
> **Verification Rule:** The agent cannot inspect the owner's AWS Billing Console. Eligibility is **not** inferred from general AWS availability or credit eligibility alone; any item depending on account-specific plan status, tier allowances, or feature enablement is marked **`Owner verification required`**.

| Service / Feature | Free Plan Status | Usage & Feature Constraints | Owner Verification Required |
|---|---|---|---|
| **Amazon ECS Control Plane** | **Supported under Free Plan** | Listed on the Free account plan supported-services list; $0 control-plane fee (single-region). | Confirm account plan status & credit balance. |
| **AWS Fargate Compute** | **`Owner verification required`** | No Always Free tier; billed per vCPU-hr & GB-hr. While ECS is listed under the Free Plan, Fargate task launch eligibility depends on account-specific plan status. | **Owner verification required:** Confirm Fargate launch eligibility in owner's AWS Console before Step 81. |
| **Amazon ECR** | **Supported under Free Plan** | Listed on the Free account plan supported-services list; consumes credits above any free-tier storage allowance ($0.10/GB-mo). | Confirm credit balance & storage usage. |
| **Amazon EC2 & ECS Managed Instances** | **EC2 Supported / Managed Instances: `Owner verification required`** | Amazon EC2 is listed under the Free Plan (excluding Capacity Blocks). **ECS Managed Instances** (`ISOLATED_SANDBOX`/`CONFIDENTIAL_SANDBOX` on Nitro-enabled Bottlerocket EC2) depends on account-specific plan status and Nitro instance availability. | **Owner verification required** if ECS Managed Instances is ever evaluated as a fallback. |
| **Amazon RDS Configurations** | **`Owner verification required`** (Single-AZ micro) / **Paid Plan** (Cross-region) | 12-month Free Tier covers Single-AZ `db.t3.micro`/`db.t4g.micro` (750 hrs/mo, 20 GB SSD) on eligible accounts; Multi-AZ, Read Replicas, and `db.t4g.small+` consume credits. **RDS Cross-Region Snapshot Copy (`us-west-2`) requires Paid Plan.** | **Owner verification required:** Confirm RDS PostgreSQL 18 availability & 12-month Free Tier status on owner's account. |
| **Amazon ElastiCache** | **Supported under Free Plan** / **`Owner verification required`** (12-mo Free Tier) | Listed on the Free account plan supported-services list; 12-month Free Tier covers single-node `cache.t2.micro`/`cache.t4g.micro` on eligible accounts, while Multi-AZ replication groups consume credits. | **Owner verification required:** Confirm 12-month Free Tier eligibility for `cache.t4g.micro`. |
| **Amazon S3 (Single-Region Standard vs. CRR)** | **Single-Region: Always Free / 12-mo Free Tier**; **CRR: Requires Paid Plan** | Single-region Standard is available within Always Free / 12-month allowances (5 GB, 20k GET, 2k PUT) and consumes credits above allowance. **S3 CRR (`us-east-1` -> `us-west-2`)** and cross-region transfer require **Paid Plan**. | Confirm credit balance & upgrade to Paid Plan before Step 87 CRR. |
| **AWS KMS** | **Always Free (20k reqs/mo)** / **CMKs: `Owner verification required`** | **Always Free:** 20,000 symmetric requests/month. **CMKs ($1.00/key/mo)** are not free and consume credits; CMK availability under the Free Plan depends on account-specific plan status. | **Owner verification required:** Confirm CMK creation permissions on owner's account before Step 83. |
| **AWS Secrets Manager** | **`Owner verification required`** | **No Always Free tier** ($0.40/secret/mo + $0.05/10k calls) and not listed on the Free Plan's foundational Always Free list; availability depends on account-specific plan status. | **Owner verification required:** Verify Secrets Manager API access in owner's AWS Console before Step 80. |
| **Networking & Observability (VPC, NAT GW, ALB, Route 53, WAF, CloudWatch, AMP)** | **CloudWatch/Logs/AMP: Supported**; **NAT GW/ALB/WAF/Route 53: `Owner verification required`** | **CloudWatch, CloudWatch Logs, and AMP** are listed on the Free Plan supported-services list. Core VPC/SGs/S3 Gateway Endpoint are $0. **NAT Gateway** ($0.045/hr + $0.045/GB) and **ALB** ($0.0225/hr + LCU) consume credits; **Route 53 domains, AWS WAF, and Support Plans** typically require Paid Plan or are excluded from credits. | **Owner verification required:** Avoid NAT GW in validation; verify ALB/Route 53/WAF eligibility & credit terms in Billing Console. |
| **Savings Plans / Reserved Instances / Organizations** | **Requires Paid Plan** | Explicitly excluded from Free Plan; Organizations/Control Tower trigger automatic Paid Plan escalation. | Do not enable during credit-only validation. |

### 2.3 Credit Budget Guardrails ($195.00 Ceiling)
| Budget Category | Amount (USD) | Policy |
|---|---:|---|
| **Actual Remaining AWS Credits** | **$195.00** | Hard ceiling; never assume $200. |
| **Planned Validation & Implementation Budget (Steps 80–90)** | **$156.00** | Maximum planned spend for ephemeral staging validation. |
| **Protected Contingency Reserve** | **$39.00** | **Protected.** Requires explicit owner approval before any consumption. |
| **Absolute Credit Ceiling** | **$195.00** | No action may exceed $195.00 or create ongoing paid commitments without owner sign-off. |

---

## 3. Three Complete Architectures Compared

### Option A — Cost-Conscious Production Baseline
- **Topology:** Single-AZ ECS Fargate (`0.5 vCPU / 1 GiB` API, `0.5 vCPU / 1 GiB` Web, on-demand `1 vCPU / 2 GiB` Workers), Single-AZ `db.t4g.micro` RDS PostgreSQL (no read replica), Single-node `cache.t4g.micro` ElastiCache Valkey, S3 Standard + Versioning (no CRR), KMS CMK (1 key), Secrets Manager, CloudWatch Logs/Alarms + SNS email/webhook. No NAT Gateway (API/Web in public subnet behind ALB; Workers in public subnet with outbound-only SG or ephemeral Fargate tasks).
- **Security & Sandbox:** Real AWS Fargate microVM isolation, restrictive egress-allowlisted SG for `analysis` pool, KMS envelope encryption, TLS enforced, Secrets Manager IAM Task Roles.
- **Limitations:** Single-AZ DB and Redis mean AZ outage causes downtime; no read replica (`READ_REPLICA_DATABASE_URL` unused, `fluxora_read_replica` unexercised); `db.t4g.micro` (1 GiB RAM) constrains concurrent `persistGraphBuild` + API load; no cross-region S3 replication; basic CloudWatch alerting without full Prometheus/Grafana dashboards.

### Option B — Balanced Recommended Production Architecture (Recommended)
- **Topology:** Multi-AZ VPC (`us-east-1a`, `us-east-1b`) with private app/data subnets, S3 Gateway Endpoint ($0), 1 NAT Gateway (or Interface Endpoints for Secrets Manager/KMS/ECR in prod), ALB + ACM TLS + AWS WAF (basic managed rules).
  - **API & Web:** ECS Fargate (`2x` tasks across 2 AZs for API `0.5 vCPU / 1 GiB`; `2x` tasks for Next.js Web `0.5 vCPU / 1 GiB` or Vercel Pro/Hobby with CloudFront).
  - **Workers (Split Pools per `13-deployment-architecture.md §13.3`):** Dedicated ECS services/tasks for `ingest/impact/sim/ai` (`1 vCPU / 2 GiB`) and an isolated `analysis` pool (`2 vCPU / 4 GiB` Fargate tasks with restrictive egress-allowlisted SG, read-only rootfs, non-root UID, no secrets).
  - **Data Tier:** RDS PostgreSQL 18 (`db.t4g.small` Multi-AZ primary + `db.t4g.small` Read Replica for `READ_REPLICA_DATABASE_URL`), automated daily snapshots + 7–30 day PITR, S3 cross-region backup vault with Object Lock. ElastiCache for Valkey (`cache.t4g.micro` replication group, Multi-AZ, TLS + AUTH). S3 Standard with Versioning, SSE-KMS, Lifecycle rules, and CRR to `us-west-2` for immutable snapshots.
  - **Observability:** OTel Collector sidecar/ECS service -> Grafana Cloud (Free/Pro) or AMP + Managed Grafana + PagerDuty/Opsgenie + external dead-man's switch.
- **Why Recommended:** Closes all 7 P0 blockers and 5 P1 gaps with genuine Multi-AZ HA, real `fluxora_read_replica` routing, Firecracker/Nitro microVM sandbox isolation, and manageable operational overhead without EKS control-plane tax.

### Option C — Higher-Isolation, Higher-Resilience Architecture
- **Topology:** Dedicated EKS cluster with **Kata Containers / Firecracker bare-metal nodes (`c6i.metal` / `m6i.metal`)** or dedicated AWS Nitro Enclaves for `repository.analyze`, Aurora PostgreSQL Global Database (multi-region active-passive), ElastiCache Cluster Mode Enabled across 3 AZs, AWS Network Firewall + NAT Gateway per AZ, multi-region active-active API/Web behind Global Accelerator, and Datadog/Splunk Enterprise APM.
- **Why Higher Cost & When Justified:** Bare-metal Firecracker/Kata nodes alone cost ~$1,500–$3,000+/mo; Aurora Global + multi-AZ NAT + Enterprise APM pushes monthly cost to **$2,500–$5,000+/mo**. Justified only for regulated enterprise/FinTech tenants requiring dedicated single-tenant hypervisors, sub-minute cross-region RPO, and SOC 2/FedRAMP compliance. Overkill for Fluxora's current stage.

### Comparison Matrix
| Dimension | Option A (Cost-Conscious Baseline) | Option B (Balanced Recommended) | Option C (Higher-Isolation / Enterprise) |
|---|---|---|---|
| **Compute & Orchestration** | ECS Fargate (1x AZ, minimal tasks) | ECS Fargate (Multi-AZ, split worker pools) | EKS + Bare-Metal Kata/Firecracker + Multi-Region |
| **Sandbox Isolation** | Fargate microVM + restrictive egress-allowlisted SG + RO rootfs | Fargate microVM + restrictive egress-allowlisted SG + RO rootfs + dedicated pool | Custom Bare-Metal Firecracker / Nitro Enclaves |
| **PostgreSQL Durability** | Single-AZ RDS (`db.t4g.micro`), 7d PITR | Multi-AZ RDS (`db.t4g.small`) + Read Replica, 14–30d PITR | Aurora PostgreSQL Global Database (Multi-Region) |
| **Redis Availability** | Single-node ElastiCache Valkey (TLS) | Multi-AZ ElastiCache Valkey Replication Group (TLS) | ElastiCache Cluster Mode Enabled (3 AZs) |
| **Object Storage** | S3 Versioning + SSE-KMS | S3 Versioning + SSE-KMS + Object Lock + CRR (`us-west-2`) | S3 Multi-Region Access Points + Object Lock Compliance |
| **Failure Recovery (Target)** | RTO `<= 4h`, RPO `<= 15m` (Single-AZ risk) | RTO `<= 1h`, RPO `<= 5m` (Multi-AZ + PITR + CRR) | RTO `<= 5m`, RPO `< 1m` (Global failover) |
| **Operational Complexity** | Low | Low–Moderate | Very High (EKS + Metal + Global DB) |
| **Fluxora Integration Effort** | Minimal (uses existing `S3ObjectStorage`, `SecretsManagerProvider`, `pg.Pool`) | Low–Moderate (adds KMS, TLS, `/readyz`, split worker pools) | High (custom microVM orchestrator, multi-region routing) |
| **Vendor Lock-In** | Low–Moderate (OCI containers, Terraform, standard PG/Redis/S3) | Low–Moderate (OCI containers, Terraform, standard PG/Redis/S3) | Moderate–High (Aurora Global, EKS/Nitro specifics) |
| **Initial Validation Cost (Steps 80–90)** | ~$45–$75 (ephemeral) | **~$85–$130** (within $156 planned budget) | >$1,500+ (exceeds $195 credits) |
| **Eventual Monthly Prod Cost (Small)** | ~$75–$115 / mo | **~$210–$310 / mo** | ~$2,500–$5,000+ / mo |

---

## 4. Cloud Provider & Compute Evaluation

### 4.1 Cloud Provider Comparison
| Provider | Stack Equivalent | Strengths | Weaknesses / Decision |
|---|---|---|---|
| **AWS (Primary Candidate)** | ECS Fargate + RDS PG + ElastiCache Valkey + S3 + KMS + Secrets Manager | **$195 existing credits**; existing `@aws-sdk/client-s3` & `@aws-sdk/client-secrets-manager` in `packages/infrastructure`; Firecracker microVM isolation built into Fargate; S3 Object Lock & CRR. | NAT Gateway & ALB fixed hourly costs; Free Plan restricts Fargate/Secrets Manager. |
| **GCP** | Cloud Run + Cloud SQL PG + Memorystore + GCS + Cloud KMS + Secret Manager | Cloud Run scales to zero; gVisor sandbox in Cloud Run; lower idle cost for bursty APIs. | No existing GCP SDKs in repo; **cannot use $195 AWS credits**; Cloud Run 60-min request timeout & no persistent long-polling worker loop without Cloud Run Jobs/GCE. |
| **PaaS (Render / Fly.io + Neon + Upstash)** | Fly Machines (Firecracker) + Neon PG + Upstash Redis + R2 | Very low idle cost (~$30–$60/mo); Fly Machines use Firecracker. | **Cannot use $195 AWS credits**; weaker native KMS envelope/IAM boundary and VPC private-subnet isolation compared to AWS VPC + KMS + RDS. |

**Decision:** **AWS (`us-east-1`)** is selected (`Proposed`), leveraging existing AWS SDK integrations, Firecracker-backed Fargate isolation, and the $195 credit balance while keeping domain logic cloud-neutral behind `packages/infrastructure` interfaces.

### 4.2 AWS Compute Evaluation (API, Web, Workers, Sandbox)
- **Why ECS Fargate over ECS Managed Instances (`ISOLATED_SANDBOX` / `CONFIDENTIAL_SANDBOX`) or self-managed EC2 (gVisor/Firecracker):**
  - **Correction of Prior Draft:** Earlier Step 79 notes conflated **AWS Fargate's** AWS-managed per-task **Firecracker microVM** isolation (`firecracker-containerd`) with **Amazon ECS Managed Instances Nitro Sandboxes** (`ISOLATED_SANDBOX` / `CONFIDENTIAL_SANDBOX` via `trustedExecutionConfiguration`). Those are **two distinct AWS capabilities**:
    1. **ECS Fargate:** AWS-managed serverless compute where each task runs in its own dedicated Firecracker microVM (isolated kernel, CPU, memory, ENI, 20 GiB ephemeral storage) with **$0 control-plane fee** and zero EC2 host OS patching. Fargate does **not** expose `trustedExecutionConfiguration` (`ISOLATED_SANDBOX` / `CONFIDENTIAL_SANDBOX`), custom `dockerSecurityOptions` / custom host `seccomp` profiles, or `pidsLimit` in `linuxParameters`.
    2. **ECS Managed Instances (`ISOLATED_SANDBOX` / `CONFIDENTIAL_SANDBOX`):** Runs on ECS-managed Bottlerocket EC2 instances with `nitroEnclavesEnabled: true` on the capacity provider's `InstanceLaunchTemplate` (incompatible with `useLocalStorage`), `awsvpc` network mode, and `trustedExecutionConfiguration.isolationMode` in the task definition. `ISOLATED_SANDBOX` isolates tasks from each other in Nitro Sandbox VMs while trusting the parent EC2 instance (preserving `ecs exec` and logs); `CONFIDENTIAL_SANDBOX` additionally prevents the parent EC2 instance from inspecting sandbox CPU/memory and supports KMS cryptographic attestation. This adds EC2 instance bin-packing/idle-capacity management and Nitro-compatible instance constraints not needed for Fluxora's initial small-scale workload.
    3. **ECS EC2 with self-managed gVisor (`runsc`) or Firecracker/Kata Containers:** Provides full control over `pidsLimit`, custom `seccomp`/AppArmor profiles, and `--network=none`, or dedicated user-space syscall interception (`gVisor`) / bare-metal Kata microVMs, but requires self-managing host OS patching, runtime updates, and expensive bare-metal EC2 instances (`c6i.metal` / `m6i.metal`, ~$1,500–$3,000+/mo) for hardware virtualization.
- **Why ECS Fargate over EKS:** EKS charges **$0.10/hr ($73/mo)** just for the control plane, plus EC2 worker nodes, CNI/IAM/patching overhead, and Karpenter/cluster-autoscaler complexity. ECS Fargate has **$0 control-plane fee** and native per-task Firecracker microVM isolation.
- **Why ECS Fargate over Lambda for `repository.analyze`:** `apps/workers/src/analyze/sandbox.ts` runs `ts.createSourceFile` and `web-tree-sitter` WASM up to `180s–300s` (Step 72 benchmarks: `71.29s` on `nestjs/nest`, `771 MiB` across 2 workers, up to `100 MiB` extracted repos). Lambda's 15-min cap and `/tmp` limits work for short jobs, but Fargate provides consistent container images, `20 GB` ephemeral storage, up to `4–16 GiB` RAM, and unified worker deployment.
- **Next.js Web Hosting (`apps/web`):** Deploy on **ECS Fargate** (`output: "standalone"` in `apps/web/next.config.ts`) behind ALB/CloudFront for unified VPC/AWS billing under credits (or optionally Vercel for production if owner prefers).

---

## 5. Detailed Architecture Design

### 5.1 Repository-Analysis Security Sandbox (P0-1) & Credential Isolation
- **Threat Model:** Customer repository files are untrusted, potentially adversarial input (`AGENTS.md §6`). `apps/workers/src/analyze/sandbox.ts` currently spawns an ephemeral Node.js child process with `buildSanitizedSandboxEnv()`, `--max-old-space-size`, and `SIGKILL`, which is **process-level** only—a V8/WASM memory-corruption bug could escape to the parent worker process, which in `apps/workers/src/handlers.ts` currently holds `GITHUB_APP_PRIVATE_KEY`, `ANTHROPIC_API_KEY`, and S3 credentials.

#### 5.1.1 Sandbox Runtime Comparison Matrix (Actual Supported Controls)
| Control Dimension | ECS Fargate (Recommended Option B) | ECS Managed Instances (`ISOLATED_SANDBOX` / `CONFIDENTIAL_SANDBOX`) | ECS EC2 + Self-Managed gVisor (`runsc`) or Firecracker/Kata |
|---|---|---|---|
| **Isolation Boundary** | AWS-managed per-task **Firecracker microVM** (`firecracker-containerd`); dedicated guest kernel, CPU, RAM, ENI. | AWS **Nitro Sandbox VM** per task on shared Bottlerocket EC2 (`nitroEnclavesEnabled: true`); `CONFIDENTIAL_SANDBOX` blocks parent EC2 inspection + adds KMS attestation. | User-space kernel syscall interception (**gVisor**) or self-managed KVM/Firecracker microVM (**Kata**, requires `.metal` EC2). |
| **Networking** | `awsvpc` ENI per task + **restrictive egress-allowlisted Security Group** (default allow-all outbound removed; permits only Broker `8443` and scoped VPC endpoint `443`) + no-NAT/no-IGW routing + **Route 53 Resolver DNS Firewall** (filters `AmazonProvidedDNS`). Note: Docker `--network=none` is **not** a Fargate task-def flag; SG allowlisting + no-NAT routing + NACLs + DNS Firewall enforce egress isolation. | Requires `awsvpc` network mode + Security Groups (`host` mode unsupported). | Full support for Docker `networkMode: none` (`--network=none`), custom CNI, or `iptables` on host. |
| **Filesystem** | `readonlyRootFilesystem: true` + non-root `user` + bounded ephemeral/tmpfs scratch. (Note: `readonlyRootFilesystem` disables `ecs exec` unless writable paths are mounted.) | Bottlerocket host + task `readonlyRootFilesystem: true`; `useLocalStorage` **cannot** be enabled with Nitro Sandboxes. | `readonlyRootFilesystem: true`, custom bind/tmpfs mounts, overlayfs quotas. |
| **Privilege & Capabilities** | `--privileged` **disabled**; `CAP_SYS_ADMIN` / `CAP_NET_ADMIN` blocked; only `CAP_SYS_PTRACE` can be added (`capabilities.drop: ["ALL"]` supported). | Task runs inside Nitro VM; parent EC2 retains ops/logging in `ISOLATED_SANDBOX`, blocked in `CONFIDENTIAL_SANDBOX`. | Full `capabilities` drop, `no-new-privileges`, AppArmor/SELinux profiles. |
| **Process Limits** | **`pidsLimit` is NOT exposed** in Fargate `linuxParameters`; relies on `ulimits` (`nofile` default 65,535 hard) and container/OS defaults + Node `--max-old-space-size`. | Managed by Nitro Sandbox VM + Bottlerocket task limits. | Full `pidsLimit` (`--pids-limit`) and cgroup v2 `pids.max` enforcement. |
| **CPU & Memory** | Hard task-level `cpu` and `memory` cgroup limits; OOM kills container/task. | Task `cpu`/`memory` cgroups inside Nitro VM + EC2 instance capacity bounds. | Full cgroup v2 `cpu.max`, `memory.max`, `memory.swap.max=0`. |
| **Syscall Filtering** | **Custom `dockerSecurityOptions` / custom host `seccomp` profiles are NOT supported**; relies on AWS default Fargate seccomp + microVM kernel boundary (plus optional unprivileged in-process `PR_SET_NO_NEW_PRIVS` / `seccomp-BPF`). | Hardware Nitro VM kernel isolation per task. | Custom `seccomp-bpf` JSON profiles (Docker) or user-space syscall filter (gVisor). |
| **Ops & Cost Fit** | **$0 control-plane fee**, pay-per-second, zero host patching. | Requires managing EC2 Capacity Provider + Nitro-compatible instances; no `useLocalStorage`. | High ops burden; `.metal` EC2 for Kata costs ~$1,500–$3,000+/mo. |

#### 5.1.2 Credential Isolation & Zero-`taskRoleArn` Broker Boundary
To eliminate credential theft from a compromised `repository.analyze` task:
1. **Exact Distinction of Fargate Metadata & Credential Endpoints:**
   - **ECS Task Metadata Endpoint (`ECS_CONTAINER_METADATA_URI_V4` on `169.254.170.2`):** Automatically injected by the ECS/Fargate agent (e.g., `http://169.254.170.2/v4/<task-id>-<container-id>`, plus `/task`, `/stats`, `/task/stats`). **This metadata endpoint remains accessible inside a Fargate container even when `taskRoleArn` is omitted**, returning non-credential runtime metadata (task ARN, cluster name, container ID, image, ENI private IP, resource stats). Do **not** assume or claim that `169.254.170.2` metadata is inaccessible.
   - **ECS Container Credential Endpoint (`169.254.170.2$AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`):** Hosted on the same link-local agent address `169.254.170.2`, but served only at a task-specific relative path (e.g., `/v2/credentials/<uuid>`) when a `taskRoleArn` is configured.
   - **`AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`:** Environment variable injected by the ECS/Fargate container agent **only when `taskRoleArn` is set** on the task definition. When `taskRoleArn` is omitted, this variable is **unset**, and the container credential endpoint does **not** provision or serve any IAM/STS credentials.
   - **`taskRoleArn`:** The IAM role for application code inside the container. Omitting `taskRoleArn` on the `analysis` task definition ensures zero STS credentials are provisioned to the container.
   - **`executionRoleArn`:** The IAM role used **only** by the ECS/Fargate infrastructure agent outside the container to pull ECR images, push CloudWatch Logs, and resolve `secrets[]` at task startup. `executionRoleArn` credentials are **never** exposed to application code via `169.254.170.2`. Keeping `secrets: []` empty on the `analysis` task definition guarantees `executionRoleArn` never injects Secrets Manager or SSM Parameter Store values into the container environment.
   - **EC2 IMDS (`169.254.169.254`):** Fargate tasks do not run on customer-accessible EC2 hosts and do not route EC2 IMDS; removing the default allow-all outbound rule from the `analysis` Security Group also ensures no outbound allow rule permits `169.254.169.254`. (On any EC2/Managed Instances fallback, enforce IMDSv2 `HttpTokens: required`, `HttpPutResponseHopLimit: 1`, and `awsvpc` firewalling.)
2. **Zero-Credential `repository.analyze` Execution:**
   - **Untrusted `analysis` Task (ECS Fargate):** Launched with **NO `taskRoleArn` (`taskRoleArn` omitted)**, `secrets: []`, **zero** Secrets Manager/SSM parameters, **zero** `GITHUB_APP_PRIVATE_KEY`, **zero** `ANTHROPIC_API_KEY`, and **zero** `DATABASE_URL`/`WORKER_DATABASE_URL`. Because `taskRoleArn` is omitted, `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` is unset and no task-role STS credentials are provided (while `ECS_CONTAINER_METADATA_URI_V4` still serves non-secret task/container metadata).
   - *(Transitional note: If Step 82 initially deploys a separate `analysis` ECS service polling Postgres directly before moving to pure brokered `RunTask` dispatch, that transitional role must be strictly scoped to `fluxora_worker` + single-bucket read-only S3 prefix and zero GitHub/LLM/KMS/Secrets permissions—with full zero-`taskRoleArn` brokered execution as the target state.)*
3. **Fail-Closed Startup Guard:** In `NODE_ENV=production`, `sandbox.ts` must verify `FLUXORA_SANDBOX_OS_ISOLATION_VERIFIED=true`, `process.getuid() !== 0`, and read-only rootfs enforcement, refusing to execute `repository.analyze` if unverified.

#### 5.1.3 Brokered Data-Transfer Architecture (Zero-Credential Analysis Path)
Because the untrusted `analysis` Fargate task has **no `taskRoleArn`**, **no DB/Redis credentials**, and **no internet/AWS API egress**, all input and output transfer is mediated by the **Trusted Broker** (`ingest` / `orchestrator` worker pool):

1. **Transfer Mechanism Comparison (Fargate-Compatible):**
   - **Pre-signed S3 URLs fetched by `analysis` task:** Requires outbound HTTPS (`443`) egress to S3 (or S3 VPC endpoint) and DNS resolution inside the untrusted container, violating strict egress isolation and creating an SSRF/exfiltration path to external S3 buckets. **Rejected.**
   - **Direct PostgreSQL / Redis polling by `analysis` task:** Requires `WORKER_DATABASE_URL` or `REDIS_URL` credentials inside the untrusted container, violating zero-credential isolation. **Rejected.**
   - **Shared EFS Volume:** Requires EFS mount targets, per-tenant POSIX/access-point management, and adds cross-task persistence cleanup risk. **Rejected** for initial production.
   - **Private VPC Broker-Mediated Transfer over SG-to-SG TLS + Single-Use Task Token (Selected):** Compatible with ECS Fargate (`awsvpc`, `readonlyRootFilesystem: true`, zero `taskRoleArn`, zero internet/AWS data-plane egress). Because AWS Security Groups support allow rules only (not deny rules), the `analysis` Security Group has its default allow-all outbound rule removed and allows **only** TCP `8443` egress to the Broker's Security Group (plus narrowly scoped TCP `443` to required Fargate infrastructure VPC endpoints; see `§5.1.3.2`). Auditing every Security Group attached to the `analysis` task ENI and retaining no-NAT/no-internet-route isolation leaves no permissive egress path for `0.0.0.0/0`, public DNS `53`/`853`, RDS, Redis, or `169.254.169.254`.

2. **Exact Trusted Data Path:**
   - **Snapshot Supply (Broker -> S3 -> Broker):** The Trusted Broker (holding `fluxora_worker` DB access and its own `taskRoleArn` for S3/KMS) fetches the immutable, KMS-encrypted repository tarball from `fluxora-{env}-snapshots`, verifies its SHA-256 digest against the ingestion record's `snapshot_sha256`, and holds it in a bounded, encrypted ephemeral staging buffer for the task.
   - **Task Launch & Scoped Input Delivery:** The Broker launches an ephemeral `analysis` Fargate task via `ecs:RunTask` (`taskRoleArn` omitted, `secrets: []`, `readonlyRootFilesystem: true`, non-root UID `10001`, bounded `/tmp/analysis` scratch) and injects only task-dispatch parameters via `containerOverrides.environment`: `FLUXORA_TASK_ID`, `FLUXORA_BROKER_ENDPOINT` (private VPC IP:port, avoiding DNS), `FLUXORA_SNAPSHOT_SHA256`, and a short-lived, single-use, task-bound `FLUXORA_TASK_TOKEN` (treated as sensitive control-plane information; see `§5.1.3.3`).
   - **Authorized Input Only:** The `analysis` task connects over TLS (pinned Broker certificate) to `GET /broker/v1/tasks/{taskId}/snapshot` with `Authorization: Bearer <FLUXORA_TASK_TOKEN>`. The Broker validates the token in constant time, verifies the caller's source IP matches the launched task's ENI private IP (`DescribeTasks`), atomically marks the fetch capability as consumed (single-use), and streams **only** that single authorized snapshot. The `analysis` task verifies the stream's SHA-256 against `FLUXORA_SNAPSHOT_SHA256` before extracting into `/tmp/analysis` (with zip-slip, symlink, and `100 MiB` / `10,000`-file archive guards).
   - **Result Return:** Upon completing deterministic AST/graph analysis, the `analysis` task `POST`s the bounded JSON result (`<= 16 MiB`) with `X-Fluxora-Result-SHA256` to `POST /broker/v1/tasks/{taskId}/result` using its single-use result capability and exits `0`.
   - **Broker Authentication & Validation:** The Broker authenticates `FLUXORA_TASK_TOKEN` + source ENI IP, enforces `Content-Length <= 16 MiB` and HTTP timeouts, verifies `X-Fluxora-Result-SHA256`, and runs `parseAndValidateSandboxOutput()` (strict schema validation). **Tenant `organizationId` is pinned from the Broker's authenticated DB job record—never trusted from task output**—before invoking `EvidenceWriter` (`createNodeEvidence` / `createEdgeEvidence`) and `persistGraphBuildTx` as `fluxora_worker`.
   - **Tenant & Task Boundaries:** One Fargate Firecracker microVM per `repository.analyze` job (zero cross-tenant container reuse); single-use tokens prevent replay; ENI IP pinning prevents lateral spoofing; Broker pins `organizationId`.
   - **Data Integrity, Payload Size, Timeouts & Cleanup:**
     - *Integrity:* End-to-end SHA-256 verification on both snapshot (`snapshot_sha256`) and result (`X-Fluxora-Result-SHA256`).
     - *Payload Size:* Input snapshot capped at `100 MiB` / `10,000` files; result JSON capped at `16 MiB` (HTTP `413` on overflow).
     - *Timeouts:* Analysis execution capped at `180s–300s` (`SIGKILL` + V8 `--max-old-space-size`), Broker HTTP transfer timeout `30s`, and Broker `ecs:StopTask` reaper at `360s`.
     - *Cleanup:* AWS destroys the Fargate microVM and its `20 GiB` ephemeral storage immediately on task exit/stop; Broker purges the staged snapshot buffer and revokes `FLUXORA_TASK_TOKEN` on completion, error, or timeout.
   - **Preventing Arbitrary Network Access & Exfiltration:** The `analysis` SG has its default allow-all outbound rule removed and permits **only** TCP `8443` to the Broker SG and narrowly scoped TCP `443` to the required Fargate infrastructure endpoints (`§5.1.3.2`). Every Security Group attached to the `analysis` task ENI is audited (because SG rules are aggregated across attached groups) so no broad outbound allow rule remains, and no-NAT/no-internet-route isolation is retained as an additional network boundary—leaving no egress path to `0.0.0.0/0`, external DNS `53`/`853`, `169.254.169.254`, RDS, Redis, KMS, or Secrets Manager. Because AWS Security Groups cannot filter `AmazonProvidedDNS` traffic, **Route 53 Resolver DNS Firewall** (`§5.1.3.1`) enforces DNS query filtering on `AmazonProvidedDNS`. Combined with zero `taskRoleArn` and `secrets: []`, a compromised `analysis` container cannot exfiltrate code or steal AWS/application credentials.

##### 5.1.3.1 DNS Filtering & Route 53 Resolver DNS Firewall
- **Correction of Prior Claim (AWS Security Groups Cannot Filter `AmazonProvidedDNS`):** Earlier drafts claimed that port `53` rules in the `analysis` task Security Group completely block DNS. **This is incorrect on AWS VPCs:** AWS Security Groups support **allow rules, not deny rules**, and **cannot** filter DNS traffic to or from **`AmazonProvidedDNS`** (the VPC+2 resolver / `169.254.169.253`). Relying solely on Security Group rules leaves an active DNS-tunneling exfiltration channel (`<hex-secret>.attacker.example`) via `AmazonProvidedDNS`.
- **Scope Boundary of DNS Firewall (Why Restrictive SG Egress Allowlisting & No-NAT Routing Are Also Mandatory):** **Route 53 Resolver DNS Firewall** inspects and filters only queries sent through the VPC Resolver (`AmazonProvidedDNS`); it does **not** block **direct-IP connections** (connecting to raw IPv4/IPv6 addresses without DNS) or **DNS-over-HTTPS (DoH)** connections (e.g., HTTPS queries to `1.1.1.1:443` or `8.8.8.8:443`) by itself. Because **AWS Security Groups support allow rules, not deny rules**, unauthorized external HTTPS/DoH and direct-IP connections must be prevented by the **absence of permissive egress paths** and the **network routing/firewall design**:
  - Remove the default allow-all (`0.0.0.0/0`) outbound rule from the `analysis` task Security Group.
  - Add only narrowly scoped outbound allow rules for the required private interface endpoints (TCP `443`), the AWS-managed S3 prefix list where appropriate (TCP `443`), and the approved private Broker destination (TCP `8443`).
  - Audit every Security Group attached to the `analysis` task ENI because AWS aggregates rules across all attached Security Groups—do not leave any broad outbound allow rule that defeats the restrictive policy.
  - Retain **no-NAT / no-internet-route** private subnet isolation (plus VPC Network ACLs if desired) as an additional network boundary.
- **Layered DNS Controls:**
  1. **Absence of Permissive Egress Paths (SG Allowlist + ENI Audit + No-NAT Routing):** Because no outbound allow rule and no internet/NAT route exist for `0.0.0.0/0`, external TCP `443` (DoH endpoints such as `1.1.1.1:443` / `8.8.8.8:443`), UDP/TCP `53`, TCP `853` (DNS-over-TLS), or arbitrary direct-IP destinations, those connections cannot leave the `analysis` task ENI.
  2. **Route 53 Resolver DNS Firewall for `AmazonProvidedDNS`:** Associate an **Amazon Route 53 Resolver DNS Firewall** rule group (with `fail-closed` behavior enabled) with the VPC/subnets hosting `analysis` tasks to inspect and filter all queries sent through `AmazonProvidedDNS`.
  3. **Approved Private DNS Resolution Requirements:**
     - **Preferred (`FLUXORA_BROKER_ENDPOINT` as Private VPC IP:port):** Because the Broker passes its private VPC IP (`10.x.x.x:8443`) with a pinned TLS certificate, **the `analysis` container itself requires zero DNS resolution**. Any domain queried from inside the `analysis` container is unauthorized.
     - **Infrastructure Agent Domains (If PrivateLink DNS is resolved via VPC):** If the Fargate infrastructure agent or an approved private Broker hostname (e.g., `broker.fluxora.internal` in a Route 53 Private Hosted Zone) uses VPC DNS, the DNS Firewall rule group **only `ALLOW`s** the exact approved private/PrivateLink service domains (`*.dkr.ecr.us-east-1.amazonaws.com`, `api.ecr.us-east-1.amazonaws.com`, `logs.us-east-1.amazonaws.com`, `s3.us-east-1.amazonaws.com`, and optionally `broker.fluxora.internal`) and **`BLOCK`s all other domains (`*`)** with `NXDOMAIN` (priority `100` `ALLOW` list -> priority `999` `BLOCK *`).
  4. **Exact Expected DNS Behavior from the `analysis` Task:**
     - Outbound queries to external resolvers (`8.8.8.8:53`, `1.1.1.1:53`), direct-IP targets, or external DoH endpoints (`1.1.1.1:443`) have no matching Security Group outbound allow rule and no NAT/internet route, so they **fail at the ENI** (packet drop / timeout).
     - Outbound queries to `AmazonProvidedDNS` (`VPC+2` / `169.254.169.253`) reach the VPC resolver and are **blocked by Route 53 Resolver DNS Firewall** (`NXDOMAIN` / `NODATA` + query log alert) for any arbitrary/external domain (e.g., `exfil.attacker.com`).

##### 5.1.3.2 Fargate 1.4+ Infrastructure Endpoint Connectivity (Zero-NAT Reconciliation)
For private-subnet **AWS Fargate platform `1.4.0` or later** tasks running without a NAT Gateway or Internet Gateway route, the ECS/Fargate infrastructure agent (using `executionRoleArn`) routes image pulls and log delivery over the task ENI. This requires **restricted AWS PrivateLink / Gateway VPC Endpoint connectivity**:
1. **Required VPC Endpoints:**
   - **ECR API Interface Endpoint (`com.amazonaws.us-east-1.ecr.api`):** Interface endpoint required by the Fargate agent for `ecr:GetAuthorizationToken`, `BatchGetImage`, and `GetDownloadUrlForLayer`.
   - **ECR Docker Interface Endpoint (`com.amazonaws.us-east-1.ecr.dkr`):** Interface endpoint required to pull container image manifests and layer metadata from ECR.
   - **S3 Gateway Endpoint (`com.amazonaws.us-east-1.s3`):** **Gateway Endpoint** (not an interface endpoint; has **no endpoint ENI and no endpoint Security Group**) required because ECR stores container image layers in the regional Amazon S3 Starport bucket (`prod-us-east-1-starport-layer-bucket`); **$0 hourly/data-processing fee**.
   - **CloudWatch Logs Interface Endpoint (`com.amazonaws.us-east-1.logs`):** Interface endpoint required **if** the task definition uses the `awslogs` log driver (recommended for Fargate `analysis` tasks so container stdout/stderr diagnostic logs are captured without exposing log credentials).
   - **Optional / Non-Analysis AWS Service Endpoints (Distinguished):**
     - `com.amazonaws.us-east-1.secretsmanager` and `com.amazonaws.us-east-1.kms` Interface Endpoints are **optional** for non-analysis private-subnet pools (`api`, `workers`) if operating without a NAT Gateway, and must **never** be permitted in the `analysis` task Security Group (`analysis` uses `secrets: []` and zero KMS/Secrets Manager access).
     - `com.amazonaws.us-east-1.ssmmessages` (required only for `ecs exec`) is **not** provisioned for `analysis` tasks (`readonlyRootFilesystem: true` and zero interactive shell access).
2. **Endpoint Security Groups, Route Tables, IAM Permissions & Endpoint Policies:**
   - **Interface Endpoint ENI Security Groups (`ecr.api`, `ecr.dkr`, `logs`):** Because `ecr.api`, `ecr.dkr`, and `logs` are **interface endpoints**, they have endpoint ENIs and can have endpoint ENI Security Groups allowing inbound TCP `443` from the `analysis` task Security Group (and `workers`/`api`/`web` task SGs), with no broad outbound rules.
   - **S3 Gateway Endpoint Controls (No Endpoint Security Group):** Because S3 is a **Gateway Endpoint**, it has **no endpoint Security Group**. Restrict the S3 Gateway Endpoint through **VPC route-table associations** (attaching it only to the intended private subnet route tables) and its **VPC endpoint policy**.
   - **`analysis` Task Security Group Egress:** Remove the default allow-all (`0.0.0.0/0`) outbound rule and audit every Security Group attached to the `analysis` task ENI. Permit **only** TCP `8443` to the Broker SG, TCP `443` to the `ecr.api`/`ecr.dkr`/`logs` interface endpoint ENI Security Groups, and—where appropriate for Fargate image-layer pulls—TCP `443` to the AWS-managed S3 prefix list (`pl-xxxxxxx`). Never leave any broad `0.0.0.0/0` outbound allow rule.
   - **IAM Identity Permissions (`executionRoleArn` Only) vs. VPC Endpoint Policies:** Preserve the distinction between **IAM identity permissions** (attached to `executionRoleArn` or non-analysis `taskRoleArn`, governing what actions a principal may perform) and **VPC endpoint policies** (attached to the endpoint resource, governing which principals, accounts, and target resources may be accessed through that endpoint). Both must allow a request for it to succeed, and because `analysis` tasks omit `taskRoleArn` and keep `secrets: []`, application code inside the `analysis` container has zero IAM identity credentials:
     - *`executionRoleArn` IAM Identity Policy:* Scoped strictly to `ecr:GetAuthorizationToken` (`*`, required by AWS), `ecr:BatchCheckLayerAvailability` / `ecr:GetDownloadUrlForLayer` / `ecr:BatchGetImage` on Fluxora's ECR repository ARN, and `logs:CreateLogStream` / `logs:PutLogEvents` on `/ecs/fluxora-*`. `taskRoleArn` remains **omitted**.
     - *S3 Gateway Endpoint Policy:* Restricts ECR Starport bucket access to the correct regional bucket (`arn:aws:s3:::prod-us-east-1-starport-layer-bucket/*`, `s3:GetObject` for `executionRoleArn` / Fluxora account principals) and scopes `fluxora-*-snapshots` / `fluxora-*-dr-backups` access to authorized non-analysis IAM principals, denying unapproved external buckets and cross-account access.
     - *ECR (`ecr.api` / `ecr.dkr`) Endpoint Policies:* Restrict `aws:PrincipalAccount` to Fluxora's AWS account and `Resource` to Fluxora's ECR repositories (`arn:aws:ecr:us-east-1:<account>:repository/fluxora-*`).
     - *CloudWatch Logs Endpoint Policy:* Restrict `aws:PrincipalAccount` to Fluxora's account and `Resource` to `arn:aws:logs:us-east-1:<account>:log-group:/ecs/fluxora-*`.
3. **Why Untrusted Analysis Code Does Not Gain General AWS Service Access:**
   - Although the `analysis` container's ENI has TCP `443` reachability to the three interface endpoints and the S3 prefix list, **application code inside the container has zero AWS IAM credentials (`taskRoleArn` omitted, `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` unset)**, `executionRoleArn` credentials are never exposed to the container, and **VPC Endpoint Policies** reject unauthenticated or cross-account/out-of-scope requests. Compromised analysis code cannot call general AWS APIs, list or read Fluxora's S3 buckets, or exfiltrate data to an attacker's S3 bucket or CloudWatch log group.
4. **Reconciliation with Zero-NAT & Restrictive Egress:**
   - **Zero-NAT Private Subnets:** Combining the `$0` S3 Gateway Endpoint with PrivateLink Interface Endpoints (`ecr.api`, `ecr.dkr`, `logs`) allows Fargate 1.4+ `analysis` tasks to boot, pull images, and emit logs in private subnets with **zero NAT Gateways** and **zero Internet Gateway routes**, preserving restrictive egress isolation.
   - **Validation Cost Note:** Interface Endpoints cost ~$0.01/hr (~$7.20/mo per endpoint per AZ if left running). During ephemeral validation (Steps 80–91), `teardown-staging.ps1` destroys Interface Endpoints between validation runs so endpoint charges stay minimal (~$1–$2 total within the debugging buffer).

##### 5.1.3.3 Remediation A — Secure Broker/Task Authentication (Replacing Plaintext `FLUXORA_TASK_TOKEN` Env Overrides)
- **Verified Risk (`ecs:DescribeTasks` & CloudTrail Exposure):** In AWS ECS, parameters passed via `runTask({ overrides: { containerOverrides: [{ environment: [...] }] } })`—including `FLUXORA_TASK_TOKEN`—are **returned in plaintext by `ecs:DescribeTasks`**. Additionally, **CloudTrail `RunTask` management event access and historical CloudTrail log retention** create an additional exposure surface beyond the live task lifetime. **Do not claim `FLUXORA_TASK_TOKEN` is inaccessible merely because the `analysis` task has no `taskRoleArn`:** omitting `taskRoleArn` prevents the container from obtaining *IAM STS credentials*, but it does **not** hide `containerOverrides.environment` from `ecs:DescribeTasks` callers, CloudTrail readers, or the `analysis` process itself.
- **Mandatory Pre-AWS Engineering Work (Global Step 82, Before Step 96):**
  1. **Eliminate Reusable Bearer Secrets in Env Overrides:** Design task-specific bootstrap authentication that removes dependence on reusable bearer secrets in `containerOverrides.environment` (e.g., Broker-initiated mTLS connection to the task's private ENI IP or ephemeral task-bound cryptographic challenge-response bootstrap where `containerOverrides` carries at most a non-secret `taskId` / public key fingerprint / one-time non-reusable challenge nonce).
  2. **Broker/Task Mutual-Authentication Protocol & Initial Trust:** Define a cloud-independent `BrokerAuthProtocol` interface supporting mutual authentication between the Trusted Broker and the `analysis` task. **Do not assume mTLS alone solves bootstrap:** explicitly specify how initial task identity and trust are established without baked-in shared secrets (e.g., Broker verifies ECS task ENI IP / runtime attestation metadata before completing bootstrap, or pushes ephemeral task-scoped credentials over an authenticated channel after verifying task identity).
  3. **Identity Binding & Least-Privilege Operations:** Bind task identity server-side to `(organizationId, taskId, workloadType='analysis', permittedOperations)` so a token/session authorizes **only** `GET /broker/v1/tasks/{taskId}/snapshot` (`<= 100 MiB`) and `POST /broker/v1/tasks/{taskId}/result` (`<= 16 MiB`, `organizationId` pinned from Broker DB record).
  4. **Short-Lived Credentials, Atomic Replay Prevention & Revocation:** Store credential/nonce digests (`SHA-256`) in an atomic state machine (`ISSUED -> SNAPSHOT_FETCHED -> RESULT_SUBMITTED -> REVOKED`) with atomic compare-and-set / `GETDEL`, short TTL (`<= 5m` fetch, `360s` max task lifetime), and immediate revocation on completion, hash/schema error, timeout, or task termination.
  5. **Credential Redaction & Logging Restrictions:** Never log bootstrap tokens, private keys, or `Authorization` headers in Broker logs, OTel spans/attributes, CloudWatch Logs, or error payloads; redact `containerOverrides` in all diagnostic output; transmit credentials only over TLS (never URL query strings).
  6. **Local Security Test Suite:** Define and execute deterministic local tests for **forged identity**, **cross-tenant access**, **replay**, **expiry**, and **revocation**.
- **Transitional Prototype Risk & Post-Step-96 AWS Validation:** Until the new bootstrap protocol is implemented and deployed, any transitional `FLUXORA_TASK_TOKEN` prototype in `containerOverrides` remains exposed to `ecs:DescribeTasks` and CloudTrail. Cloud-independent protocol design, interfaces, and local tests complete in **Global Step 82** (before Step 96); actual ECS `RunTask` / `DescribeTasks` / ENI-IP / CloudTrail / IAM validation executes **only after Global Step 96**.

##### 5.1.3.4 Remediation B — Untrusted Analysis Workload Isolation (Pre-AWS vs. Fargate Validation)
- **Pre-AWS Implementation Requirements (Global Step 82, Before Step 96):**
  1. **Isolated Execution Boundary:** Separate `repository.analyze` into a dedicated `analysis` worker pool (`FLUXORA_WORKER_POOL=analysis`); **no shared execution boundary** with trusted API, broker, or `ingest`/`ai`/`simulation` worker processes.
  2. **Non-Privileged & Read-Only Base Filesystem:** Enforce non-root UID (`10001`), no `--privileged` execution, dropped capabilities, and read-only base filesystem (`readonlyRootFilesystem: true`) where feasible, paired with bounded writable temporary storage (`/tmp/analysis`, `100 MiB` / `10,000`-file archive bounds).
  3. **Resource & Output Limits:** Enforce CPU, memory (`--max-old-space-size`, cgroup limits), process-count (`ulimits` / local process-count guards; noting Fargate does not expose `pidsLimit`), output size (`<= 16 MiB`), and execution-time (`180s–300s`) limits.
  4. **Strict Egress Policy Contracts & Zero Inherited Credentials:** Enforce strict egress policy contracts (`no-egress` / Broker-only allowlist) and zero inherited credentials (`GITHUB_APP_PRIVATE_KEY`, `ANTHROPIC_API_KEY`, `DATABASE_URL`, `AWS_*` STS creds stripped/omitted).
  5. **Reliable Termination & Cleanup:** Guarantee deterministic process/container termination (`SIGKILL` + reaper) and scratch cleanup after success, timeout, or failure.
  6. **Adversarial Local Test Suite:** Implement and run adversarial tests for **filesystem access** (rootfs writes, path traversal, symlink escape), **process isolation** (`setuid`, capability/ptrace), **network access** (outbound TCP/DNS/metadata), **resource exhaustion** (fork-bomb, heap OOM, decompression bomb), and **cross-tenant isolation**.
- **Explicit Scope Boundary:** Application-level subprocess/Docker tests run before Step 96 verify **application contracts and local container behavior only**; they **do not** prove deployed production workload isolation. Actual **AWS Fargate Firecracker microVM**, restrictive SG egress, no-NAT routing, and Route 53 Resolver DNS Firewall validation occurs **only after Global Step 96**.

#### 5.1.4 Threat Model & Adversarial Verification (Step 82)
| Threat Vector | Mitigation in Option B | Adversarial Test Requirement (Inside Real Fargate Container) |
|---|---|---|
| **V8 / Tree-sitter WASM RCE** | Dedicated Fargate Firecracker microVM + non-root UID (`10001`) + `readonlyRootFilesystem: true` + `cap_drop: ["ALL"]` | Attempt rootfs write (`/etc/passwd`, `/app`), `setuid`, and kernel-module/ptrace escape; assert `EACCES`/`EROFS`/`EPERM`. |
| **SSRF / Metadata & DNS Exfiltration** | Omit `taskRoleArn` (`AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` unset) + `secrets: []` + restrictive egress-allowlisted SG (default allow-all outbound removed; all ENI SGs audited; permits only TCP `8443` to Broker SG + narrowly scoped `443` to `ecr.api`/`ecr.dkr`/`logs` interface endpoint ENI SGs and S3 prefix list) + no-NAT/no-IGW routing + **Route 53 Resolver DNS Firewall** filtering `AmazonProvidedDNS` queries | Verify `ECS_CONTAINER_METADATA_URI_V4` returns non-secret task metadata only, `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` is unset (zero STS creds), and outbound `fetch`/`net.connect` to external IPs, public DNS (`8.8.8.8:53`), DoH (`1.1.1.1:443`), `AmazonProvidedDNS` external domains (`NXDOMAIN`), unapproved S3 buckets, and `169.254.169.254` all fail. |
| **Fork-Bomb / Memory Exhaustion DoS** | Task-level cgroup `cpu`/`memory` hard limits + `--max-old-space-size` + `SIGKILL` timeout | Spawn recursive child processes and allocate >heap limit; assert task/subprocess terminates cleanly without affecting sibling tasks. |
| **Output Poisoning / Graph Injection** | Trusted broker runs `parseAndValidateSandboxOutput()` (strict schema + `16 MiB` cap + pinned `organizationId`) before `EvidenceWriter` + `persistGraphBuildTx` | Inject malformed JSON, oversized AST payloads, and spoofed `organizationId`; assert rejection before DB write. |

### 5.2 Remediation C — Envelope Encryption & Key-Provider Contract (P0-2)
- **Pre-AWS Application Engineering Requirements (Global Step 83, Before Step 96):**
  1. **Cloud-Independent Key-Provider Interface:** Define a `KeyProvider` / `EnvelopeEncryptor` interface in `packages/infrastructure` decoupled from AWS SDK types so domain and repository code remain cloud-neutral.
  2. **Authenticated Encryption & DEK/KEK Hierarchy:** Generate a per-operation 256-bit Data Encryption Key (DEK), encrypt application data (`telemetry_sources.connection_config`, etc.) using **AES-256-GCM** (`crypto.createCipheriv("aes-256-gcm", ...)`), and persist the wrapped/encrypted DEK alongside ciphertext.
  3. **Envelope Format & Metadata:** Store as `kms:v1:<keyId>:<base64(encryptedDek)>:<base64(iv)>:<base64(authTag)>:<base64(ciphertext)>` (matching `telemetry_sources.connection_config` `^(enc|kms):v[0-9]+:[^\s]+$` in Migration `0029`), recording key identifier and encryption version metadata.
  4. **Tenant/Resource-Bound Encryption Context (AAD):** Bind **Additional Authenticated Data (AAD)** to `{ organizationId, resourceType, purpose, keyVersion }` so ciphertext cannot be replayed across tenants or resource types.
  5. **Key Rotation & Re-Encryption Strategy:** Support key versioning, automatic rotation compatibility, and a `re-encrypt` / DEK re-wrapping CLI/utility without plaintext persistence.
  6. **Least-Privilege Key-Use Authorization Contract:** Enforce explicit caller/workload authorization (`analysis` pool has **zero** access to `KeyProvider`; only authorized API/worker roles may encrypt/decrypt).
  7. **Plaintext Key Lifetime Minimization & Fail-Closed Error Handling:** Zero plaintext DEKs in memory immediately after encrypt/decrypt; fail closed (never fall back to plaintext or unauthenticated decryption) when providers are unavailable, decryption fails, or ciphertext/AAD is tampered.
  8. **Deterministic Local Test Provider & Security Tests:** Implement a deterministic local `LocalTestKeyProvider` for pre-Step-96 testing and verify **wrong-tenant context (AAD mismatch)**, **incorrect keys**, **tampered ciphertext/authTag**, **key rotation/re-wrapping**, and **access denial**.
- **Explicit Scope Boundary:** `LocalTestKeyProvider` enables deterministic pre-Step-96 verification **only** and must **never** be represented as proof of AWS KMS integration.
- **Post-Step-96 AWS KMS Integration (Target Production Architecture):**
  - **Root Key (KEK):** 1 AWS KMS Customer Managed Key (`alias/fluxora-{env}-master`, AES-256 symmetric) with automatic annual rotation (`EnableKeyRotation: true`, $1.00/mo + rotation), accessed via `kms:GenerateDataKey` and `kms:Decrypt`.
  - **KMS Key Policy & Revocation:** Restrict `kms:GenerateDataKey` and `kms:Decrypt` to specific API/Worker IAM Task Roles (never the `analysis` pool); disabling/scheduling deletion or rotating + re-wrapping DEKs blocks compromised keys.
  - **Provisioning & Live Validation:** Real AWS KMS CMK provisioning, IAM policy enforcement, and live KMS integration tests occur **only after Global Step 96**.

### 5.3 Secrets Management & Workload Identity (P0-4 / P0-2)
- **Workload Identity:** Use **ECS Task IAM Roles** (`ecsTaskExecutionRole` for ECR pull + Secrets Manager injection; `ecsTaskRole` per service pool for runtime S3/KMS/Secrets access). **Zero long-lived IAM access keys (`AWS_ACCESS_KEY_ID`)**.
- **Wiring `SecretsManagerProvider`:** Currently `packages/infrastructure/src/secrets/aws-secrets-manager.ts` is only optionally used in `apps/workers/src/ai/config.ts`. In Step 83:
  - Wire `CachedSecretsClient(new SecretsManagerProvider({ region }))` into `apps/api/src/server.ts` and `apps/workers/src/run.ts` bootstrap when `NODE_ENV === "production"`.
  - Guard `loadRootEnv()` (`apps/api/src/env.ts`, `apps/workers/src/env.ts`) to skip `.env` loading when `NODE_ENV === "production"`.
  - Fail closed on startup if required secrets (`DATABASE_URL`, `WORKER_DATABASE_URL`, `CLERK_SECRET_KEY`, `GITHUB_APP_PRIVATE_KEY`, `ANTHROPIC_API_KEY`, `REDIS_URL`) are missing.

### 5.4 TLS in Transit & Encryption at Rest (P0-3)
- **PostgreSQL (`packages/db/src/pool.ts`):** When `NODE_ENV === "production"`, enforce `ssl: { rejectUnauthorized: true, ca: <AWS RDS CA bundle> }` (rejecting `sslmode=disable` or unverified connections).
- **Redis (`packages/infrastructure/src/redis/node-redis.ts`):** When `NODE_ENV === "production"`, require `rediss://` URLs with TLS socket verification and AUTH token.
- **S3 (`packages/infrastructure/src/object-storage/s3.ts`):** Pass `ServerSideEncryption: "aws:kms"` and `SSEKMSKeyId` on `PutObjectCommand`, backed by an S3 Bucket Policy with `aws:SecureTransport: false` -> `Deny` and `s3:x-amz-server-side-encryption != aws:kms` -> `Deny`.
- **Ingress & Internal:** ALB terminates TLS 1.3 via ACM certificate; HTTP `:80` redirects `301` to HTTPS `:443`.

### 5.5 Database Architecture (PostgreSQL 18)
- **Service:** **Amazon RDS for PostgreSQL 18** (`gp3` encrypted with KMS).
  - **Staging/Validation:** Single-AZ `db.t4g.micro` (ephemeral, destroyed/stopped when idle).
  - **Production:** Multi-AZ `db.t4g.small` (or `db.t4g.medium` at moderate growth) + **1 Read Replica** (`READ_REPLICA_DATABASE_URL` using `fluxora_read_replica`).
- **Invariants Preserved:** Pre-provision `fluxora_app`, `fluxora_worker`, `fluxora_read_replica`, `fluxora_queue` out-of-band (`NOSUPERUSER NOBYPASSRLS`); `FORCE ROW LEVEL SECURITY` enforced on all tenant tables; `DATABASE_MAX_POOL_SIZE` made configurable in `packages/db/src/pool.ts` (Step 88) to prevent connection exhaustion across API + worker tasks.
- **Backups & PITR:** Automated daily snapshots (14–30 day retention) + continuous WAL archiving for **5-minute RPO PITR** + cross-region snapshot copy to `us-west-2`.

### 5.6 Redis Architecture (ElastiCache for Valkey)
- **Service:** **Amazon ElastiCache for Valkey** (~20% lower cost than legacy Redis OSS on AWS, wire-compatible with `redis` npm client v6.2.1).
  - **Staging/Validation:** Single-node `cache.t4g.micro` (TLS + AUTH enabled).
  - **Production:** Multi-AZ Replication Group (`cache.t4g.micro` primary + replica, automatic failover, TLS + AUTH).
- **Failure Behavior:** Redis remains ephemeral (not backed up for DR). Per `15-scaling-strategy.md §15.7`, API rate limiting fails closed with HTTP `503` if Redis is unreachable, triggering `RateLimiterRedisFailure` Critical alert.

### 5.7 Object Storage & Durability (Amazon S3)
- **Buckets:**
  1. `fluxora-{env}-snapshots`: Versioning enabled, SSE-KMS, Lifecycle rule (transition old non-current versions to Glacier Instant Retrieval after 30 days, expire after 90 days), CRR to `us-west-2` in production.
  2. `fluxora-{env}-dr-backups`: Encrypted off-site `pg_dump` / manifest vault with **S3 Object Lock (Governance/Compliance mode)** for immutable retention (30–90 days).
- **`ObjectStorageClient` Compatibility:** Existing `put`, `get`, `exists`, `delete`, `close` interface (`packages/infrastructure/src/object-storage/client.ts`) requires no breaking changes; `S3ObjectStorage` adds optional `sseKmsKeyId` and explicit timeout/retry bounds (Steps 83 & 88).

### 5.8 Observability, Alerting & Paging (P0-6, P1-1)
- **Pipeline:** API & Workers export OTLP/HTTP protobuf (`packages/observability/src/sdk.ts`) to an **OpenTelemetry Collector** sidecar/ECS service.
- **Backends:**
  - **Recommended:** **Grafana Cloud (Free tier for initial prod: 10k metrics series, 50 GB logs, 50 GB traces)** + **PagerDuty (Free/Starter)** or **Opsgenie** for paging, plus **Healthchecks.io / CloudWatch Synthetics** as an external dead-man's switch.
  - **AWS-Native Alternative:** CloudWatch Logs + Metrics + CloudWatch Alarms -> SNS -> PagerDuty/Slack (simpler IAM, but higher log ingestion cost at scale: ~$0.50/GB ingested + $0.03/GB/mo).
- **Closing `on-call-alerting.md §7` Gaps (Step 86):** Add low-cardinality instruments (never `organizationId` in metric labels) for HTTP 5xx route-group counts, job queue depth & oldest pending age, worker job outcome/lease-loss counters, periodic `checkReadReplicaHealth()` + WAL lag (`pg_last_xact_replay_timestamp()`), and S3/Redis error counters.

### 5.9 IaC, CI/CD & Health-Check Contract (P0-5, P0-7)
- **IaC:** **Terraform** (`infra/modules/` + `infra/envs/staging/` + `infra/envs/production/`) with S3 + DynamoDB/S3-lockfile remote state, `tfsec`/`checkov` CI scanning, and strict resource tagging (`Project=fluxora`, `Environment=staging|prod`, `ManagedBy=terraform`, `Step=<N>`).
- **Health Checks (Explicit Separation):**
  - **`GET /livez` (Liveness):** Returns `200 OK` if the Node.js event loop is responsive and process is not shutting down. **Does NOT check PostgreSQL, Redis, or S3**—preventing transient DB outages from triggering container restart loops.
  - **`GET /readyz` (Readiness):** Checks primary PostgreSQL (`SELECT 1`), Redis (`PING`), and S3 (`HeadBucket` / cached check) with bounded timeouts (e.g., 2s). Returns `503 Service Unavailable` if any required dependency is down (removing the instance from ALB target group). Replica lag is reported as **degraded dependency health** (warning), not a `/readyz` failure if primary fallback is healthy.
  - **Graceful Shutdown (`SIGINT`/`SIGTERM`):** Mark `/readyz` as `503` immediately (draining), stop accepting new HTTP requests, call `FluxoraWsServer.close()` (sending close frames `1001 Going Away`), wait up to a bounded drain timeout (e.g., `15s`), then close Redis, DB pools, and flush OTel (`shutdownTelemetry()`).

---

## 6. Workload Assumptions & Cost Models

### 6.1 Planning Workload Scenarios
| Parameter | Small Initial Production | Moderate Growth | Larger-Scale Deployment |
|---|---|---|---|
| **Organizations / Active Users** | 5–15 orgs / 25–75 users | 50–100 orgs / 300–600 users | 250–500 orgs / 2,000+ users |
| **Repo Analyses / Month** | ~150 runs | ~1,500 runs | ~10,000 runs |
| **Avg Repo Size / Files** | 1,000 files / 5 MiB | 2,500 files / 15 MiB | 5,000 files / 40 MiB |
| **PostgreSQL Storage** | 20 GiB | 80 GiB | 300 GiB |
| **S3 Snapshot + Backup Storage** | 25 GiB | 150 GiB | 1,000 GiB (1 TB) |
| **OTel Logs / Traces / Metrics** | 5 GB/mo | 25 GB/mo | 100 GB/mo |
| **Target Production RTO / RPO** | RTO `<= 1h` / RPO `<= 5m` | RTO `<= 1h` / RPO `<= 5m` | RTO `<= 30m` / RPO `<= 5m` |

### 6.2 Published AWS Pricing Sources (`us-east-1` vs. `ap-south-1`, Accessed 2026-12-12)
Official AWS Pricing Pages:
- ECS Fargate: `https://aws.amazon.com/fargate/pricing/`
- RDS PostgreSQL: `https://aws.amazon.com/rds/postgresql/pricing/`
- ElastiCache: `https://aws.amazon.com/elasticache/pricing/`
- ECR: `https://aws.amazon.com/ecr/pricing/`
- KMS & Secrets Manager: `https://aws.amazon.com/kms/pricing/` and `https://aws.amazon.com/secrets-manager/pricing/`
- ALB & VPC (NAT Gateway): `https://aws.amazon.com/elasticloadbalancing/pricing/` and `https://aws.amazon.com/vpc/pricing/`
- S3 & CloudWatch: `https://aws.amazon.com/s3/pricing/` and `https://aws.amazon.com/cloudwatch/pricing/`

| Service / Unit | `us-east-1` (N. Virginia) | `ap-south-1` (Mumbai) | Notes |
|---|---|---|---|
| **ECS Fargate (ARM/Graviton)** | **$0.03238**/vCPU-hr + **$0.00356**/GB-hr | ~5% higher (~$0.03405/vCPU-hr + ~$0.00372/GB-hr) | 20 GB ephemeral free; 1-min min |
| **ECS Fargate (Linux x86_64)** | **$0.04048**/vCPU-hr + **$0.004445**/GB-hr | **$0.04256**/vCPU-hr + **$0.004655**/GB-hr | ~5.1% higher in `ap-south-1` |
| **RDS PG `db.t4g.micro` (Single-AZ)** | **$0.016**/hr ($11.68/mo @ 730h) | **$0.021**/hr ($15.33/mo @ 730h) | +31.3% higher in `ap-south-1` |
| **RDS PG `db.t4g.small` (Single-AZ / Multi-AZ)** | **$0.032**/hr ($23.36/mo) / **$0.064**/hr ($46.72/mo) | **$0.042**/hr ($30.66/mo) / **$0.084**/hr ($61.32/mo) | +31.3% higher in `ap-south-1` |
| **RDS `gp3` Storage (Single-AZ / Multi-AZ)** | **$0.115**/GB-mo / **$0.230**/GB-mo | **$0.131**/GB-mo / **$0.262**/GB-mo | Multi-AZ doubles storage rate |
| **RDS Extra Backup Storage (>100% DB)** | **$0.095**/GB-mo | ~$0.095/GB-mo | Automated backup <= 100% DB is free |
| **ElastiCache Valkey `cache.t4g.micro`** | **$0.0128**/hr ($9.34/mo per node) | **$0.0128**/hr ($9.34/mo per node) | Same hourly tier |
| **Amazon ECR Storage** | **$0.10**/GB-mo | **$0.10**/GB-mo | Same-region pull to ECS = $0 |
| **AWS KMS** | **$1.00**/CMK-mo + **$0.03**/10k reqs | **$1.00**/CMK-mo + **$0.03**/10k reqs | 20,000 symmetric reqs/mo Always Free |
| **AWS Secrets Manager** | **$0.40**/secret-mo + **$0.05**/10k calls | **$0.40**/secret-mo + **$0.05**/10k calls | No Always Free tier |
| **ALB** | **$0.0225**/hr ($16.43/mo) + **$0.008**/LCU-hr | **$0.0239**/hr ($17.45/mo) + **$0.008**/LCU-hr | +6.2% hourly in `ap-south-1` |
| **NAT Gateway** | **$0.045**/hr ($32.85/mo) + **$0.045**/GB | **$0.056**/hr ($40.88/mo) + **$0.056**/GB | +24.4% higher in `ap-south-1` |
| **S3 Standard** | **$0.023**/GB-mo (PUT $0.005/1k, GET $0.0004/1k) | **$0.025**/GB-mo (PUT $0.0053/1k, GET $0.0004/1k) | CRR inter-region transfer ~$0.02/GB |
| **CloudWatch Logs Ingestion** | **$0.50**/GB | **$0.67**/GB | +34% higher in `ap-south-1` |

### 6.3 Model A — Post-Step-96 AWS Validation Budget (Deferred Until After Global Step 96)
> **Sequencing Gate:** **Global Steps 80–96 incur `$0.00` AWS spend** (no AWS provisioning, no paid AWS resources, no live KMS/ECS). The budget below governs the **explicitly deferred Post-Step-96 AWS Provisioning & Validation Phase** once all 96 Global Steps are complete.

**Goal:** Validate every security and durability control on real AWS after Step 96 while staying well under the **$156.00** planned budget and protecting the **$39.00** reserve.

**Cost-Control Rules for Validation:**
1. **Local-first iteration:** Build and test Dockerfiles, `sandbox.ts` container tests, TLS/KMS unit tests (with KMS emulator/mock), and CI security gates locally or in GitHub Actions ($0 AWS spend).
2. **Ephemeral AWS Staging:** Provision Staging in Step 80 using Single-AZ `db.t4g.micro`, `cache.t4g.micro`, **zero NAT Gateways** (use public subnets with strict SGs + S3 Gateway Endpoint for validation), and **destroy or stop RDS/ECS immediately after each validation milestone** (`terraform destroy` / `aws rds stop-db-instance`).
3. **Pre-provisioning cost check:** Recalculate cumulative spend before every step (80–91).

| Global Step | Scope | Projected Active Service Spend (`us-east-1` Ephemeral Formulas) | Est. Active Spend |
|---|---|---|---:|
| **80** | IaC, IAM, Networking | `db.t4g.micro` (72h × $0.016 = $1.15) + `cache.t4g.micro` (72h × $0.0128 = $0.92) + ALB (72h × $0.0225 = $1.62) + 20 GiB `gp3` prorated ($0.23) + Route53/misc ($1.00) | **$5.00** |
| **81** | Containers & ECR | ECR 2 GiB ($0.20) + 2x Fargate ARM smoke (4h × $0.0395 = $0.16) + ALB (8h = $0.18) | **$1.00** |
| **82** | Sandbox & Worker Split | Fargate ARM `analysis` tasks (2 vCPU/4 GiB = $0.079/hr × 10h = $0.79) + Staging DB/ALB/Valkey (24h = $1.23) | **$2.50** |
| **83** | KMS & Secrets Manager | 2 CMKs ($2.00) + 6 secrets ($2.40) + KMS/Secrets API calls (<$0.20) + Fargate/DB smoke (12h = $0.80) | **$5.40** |
| **84** | TLS & Encryption at Rest | Staging RDS/Valkey/S3 KMS verification (12h = $0.80) + S3 PUT/GET (<$0.20) | **$1.00** |
| **85** | `/livez`, `/readyz`, Drain | ALB + 2x Fargate API/Web rolling-drain test (16h = $1.20) | **$1.50** |
| **86** | OTel, Alerts & Paging | OTel Collector Fargate (24h = $0.35) + CloudWatch Logs 2 GB ($1.00) + Alarms/SNS ($1.00) + Staging (24h = $1.23) | **$3.60** |
| **87** | Backups, PITR & CRR Drill | Temporary PITR restore `db.t4g.micro` (12h = $0.19) + S3 CRR (`us-west-2`) + Object Lock + cross-region RDS snapshot copy (~20 GiB = $1.90) + Staging (48h = $2.46) | **$5.50** |
| **88** | Concurrency & Resilience | Staging RDS/Valkey/Fargate timeout & pool tests (24h = $1.60) | **$1.60** |
| **89** | CI/CD & Rollback | Staging CD deploy + rollback rehearsal (24h = $1.60) + ECR ($0.20) | **$1.80** |
| **90** | Load, Soak & Chaos (6h) | Scaled Staging: 4x API/Web + 4x Workers (6h × $0.25/hr = $1.50) + `db.t4g.small` Multi-AZ (12h = $0.77) + Valkey (12h = $0.15) + ALB + LCU ($1.50) + 10k-file S3/CW logs ($2.00) | **$6.00** |
| **91** | Final Readiness Smoke | Brief Staging smoke check (12h = $0.80) | **$1.00** |
| **Subtotal** | **Projected Active Service Spend** | **Sum of line-item ephemeral validation formulas (Steps 80–91)** | **$35.90** |
| **Realistic Overhead** | **Multi-day idle / re-runs** | **If Staging remains up ~10–14 days total across Steps 80–91 instead of immediate teardown (+$30–$50)** | **+$45.00** |
| **Debugging Buffer** | **Contingency for re-runs (~25–30%)** | **Failed drills, extra PITR/soak runs, WAF/endpoint tests** | **+$29.10** |
| **TOTAL PLANNED** | **Steps 80–91 Validation** | **Active ($35.90) + Realistic Idle ($45.00) + Buffer ($29.10)** | **$110.00** |

- **Credibility Reassessment of the $110.00 Validation Estimate:**
  - The **$110.00** estimate is **credible and conservative**, provided **zero NAT Gateways** are used during validation and `teardown-staging.ps1` runs between multi-day gaps. Even if Staging were left running continuously for a full 30 days (Single-AZ `db.t4g.micro` $11.68 + `cache.t4g.micro` $9.34 + ALB $16.43 + 2x Fargate ARM $14.42 + KMS/Secrets $4.40 + CW/S3 $3.00 = **~$59.27/mo**), 6 weeks of continuous Staging plus Step 87/90 bursts would still total **~$100–$120**.
  - **Budget Separation (`$195.00` Actual Balance):**
    - **Projected Active Service Spend (strict ephemeral):** `$35.90`
    - **Realistic Idle + Debugging Buffer:** `$74.10` (bringing planned total to **`$110.00`**)
    - **Unused Budget Headroom within `$156.00` Ceiling:** **`$46.00`** (`$156.00 - $110.00`)
    - **Protected Contingency Reserve:** **`$39.00`** (untouched without explicit owner approval)
    - **Projected Remaining Credits after Steps 80–91:** **`$85.00`** (`$195.00 - $110.00`)
- **Mandatory Spending Safeguards:**
  1. AWS Budgets alert at **50% ($78)**, **80% ($125)**, and **100% ($156)** of planned budget.
  2. Tag every resource with `Project=fluxora`, `Environment=staging`, `AutoCleanup=true`.
  3. Automated `infra/scripts/teardown-staging.ps1` + resource inventory check after every validation step to prevent orphaned ALBs, NAT Gateways, EBS snapshots, or running ECS tasks.

### 6.4 Model B — Eventual Monthly Production Operating Cost (Option B Line-Item Reassessment)
> **Note:** Promotional credits ($195) are for initial validation only and **cannot** sustainably fund ongoing production infrastructure.

Line-item calculation for **Small Initial Production** (730 hrs/month, ARM/Graviton Fargate where supported, Grafana Cloud Free + PagerDuty Free):

| Service / Component | Formula / Configuration (Small Initial Prod) | `us-east-1` ($/mo) | `ap-south-1` ($/mo) |
|---|---|---:|---:|
| **API + Web (ECS Fargate ARM)** | 2x API (`0.25 vCPU/0.5 GiB`) + 2x Web (`0.25 vCPU/0.5 GiB`) = `1 vCPU, 2 GiB` × 730h (`$0.0395/hr` `us-east-1`) | **$28.84** | **$30.28** |
| **Workers + Sandbox (Fargate ARM)** | 1x core worker (`0.5 vCPU/1 GiB` × 730h = `$14.42`) + ~150 on-demand `analysis` runs (`2 vCPU/4 GiB` × 7.5h = `$0.59`) + AI/ingest bursts | **$16.00** | **$16.80** |
| **RDS PostgreSQL 18 (Multi-AZ + Replica)** | `db.t4g.small` Multi-AZ (`$46.72` US / `$61.32` IN) + 1x `db.t4g.small` Replica (`$23.36` US / `$30.66` IN) + 20 GiB `gp3` Multi-AZ (`$4.60` / `$5.24`) + 20 GiB Replica `gp3` (`$2.30` / `$2.62`) + 20 GiB extra backup (`$1.90`) | **$78.88** | **$101.74** |
| **ElastiCache Valkey (Multi-AZ)** | 2x `cache.t4g.micro` (`2 × $0.0128/hr × 730h`) | **$18.69** | **$18.69** |
| **Amazon ECR** | ~3 GiB container images × `$0.10/GB-mo` (same-region pull $0) | **$0.30** | **$0.30** |
| **S3 + Versioning + CRR + Object Lock** | 25 GiB primary + 25 GiB CRR (`us-west-2`) + 25 GB CRR transfer (`$0.02/GB`) + requests | **$2.16** | **$2.26** |
| **KMS + Secrets Manager** | 2 CMKs (`$2.00`) + 8 secrets (`$3.20`) + API calls (`~$0.50`) | **$5.70** | **$5.70** |
| **ALB + WAF + Route 53** | ALB 730h (`$16.43` US / `$17.45` IN) + 0.5 LCU (`$2.92`) + WAF (`$5` ACL + `$2` rules) + Route 53 (`$0.50`) | **$26.85** | **$27.87** |
| **Networking (1x NAT GW + Egress)** | 1x NAT Gateway (`$32.85` US / `$40.88` IN) + 50 GB processed (`$2.25` US / `$2.80` IN); S3 via $0 Gateway Endpoint | **$35.10** | **$43.68** |
| **Observability & Paging** | OTel Collector Fargate (`0.25 vCPU/0.5 GiB` = `$7.21` US / `$7.57` IN) + CW Logs 5 GB (`$2.50` US / `$3.35` IN) + CW Alarms (`$2.50`) + Grafana Cloud Free / PagerDuty Free (`$0`) | **$12.21** | **$13.42** |
| **TOTAL SMALL INITIAL PROD** | **Line-item sum (excludes Anthropic LLM API, Clerk, GitHub, and paid PagerDuty/Grafana tiers)** | **$224.73 / mo** | **$260.74 / mo** |

- **Reassessment of Previous `$234.50/mo` Figure:** The earlier `~$234.50/mo` estimate was within **~4%** of the exact `us-east-1` line-item sum (**$224.73/mo** ARM Fargate; **$231.93/mo** if x86 Fargate is used), but omitted explicit formulas for Multi-AZ `gp3` storage doubling and the OTel Collector Fargate task. **`ap-south-1` (Mumbai)** is **~$36.01/mo (+16.0%) higher** (**$260.74/mo**), driven primarily by RDS `db.t4g.small` (+31%) and NAT Gateway (+24%).
- **Scaling Tiers (`us-east-1`):** Small Initial Prod: **~$225–$235/mo** (ARM–x86); Moderate Growth (50–100 orgs, `db.t4g.medium` Multi-AZ + Replica, higher Fargate/NAT/Grafana Pro): **~$470/mo**; Larger-Scale (250–500 orgs): **~$1,270/mo**.

---

## 7. ADR-027 Decision Register

| # | Decision Area | Proposed Choice | Alternatives Considered | Status | Owner Approval Required |
|---|---|---|---|---|---|
| 1 | Cloud Provider & Region | **AWS (`us-east-1`)** | GCP (`us-central1`), Fly.io/Render | `Proposed` | Confirm region & Paid Plan upgrade |
| 2 | API Compute | **ECS Fargate (ARM/x86)** | EKS, EC2, Lambda | `Proposed` | Approve Fargate |
| 3 | Web Hosting | **ECS Fargate (`next.config.ts` standalone)** | Vercel, CloudFront+S3 | `Proposed` | Confirm ECS vs Vercel |
| 4 | Worker Compute | **ECS Fargate (Split Pools)** | Monolithic worker, Lambda | `Proposed` | Approve split pools |
| 5 | Sandbox Runtime | **Fargate Firecracker microVM + restrictive egress-allowlisted SG + RO rootfs + non-root + zero `taskRoleArn` broker boundary** | ECS Managed Instances (`ISOLATED_SANDBOX`/`CONFIDENTIAL_SANDBOX`), ECS EC2 (gVisor/Kata) | `Proposed` | Approve threat model |
| 6 | Container Registry & Orchestration | **Amazon ECR + ECS** | GHCR + EKS | `Proposed` | Approve ECR + ECS |
| 7 | PostgreSQL Service & Topology | **RDS PostgreSQL 18 (Multi-AZ + 1 Read Replica)** | Aurora PG, Single-AZ RDS | `Proposed` | Approve RDS Multi-AZ |
| 8 | Redis Service | **ElastiCache for Valkey (Multi-AZ, TLS+AUTH)** | ElastiCache Redis OSS, Upstash | `Proposed` | Approve Valkey |
| 9 | Object Storage | **Amazon S3 (Versioning, SSE-KMS, Object Lock, CRR)** | S3 without CRR, Cloudflare R2 | `Proposed` | Approve S3 + CRR region (`us-west-2`) |
| 10 | KMS & Envelope Encryption | **AWS KMS CMK + AES-256-GCM DEK with tenant AAD** | HashiCorp Vault, AWS-managed keys | `Proposed` | Approve CMK policy |
| 11 | Secrets Manager & Identity | **AWS Secrets Manager + ECS IAM Task Roles** | SSM Parameter Store, env vars | `Proposed` | Approve Secrets Manager |
| 12 | TLS & Encryption at Rest | **Enforced TLS (`verify-full`/`rediss://`) + S3 SSE-KMS** | URL-param-only TLS | `Proposed` | Approve fail-closed TLS |
| 13 | IaC Tooling | **Terraform (separate staging/prod states)** | AWS CDK, Pulumi | `Proposed` | Approve Terraform |
| 14 | Networking & Env Separation | **Separate VPCs/accounts or strict VPC separation; S3 GW Endpoint** | Shared VPC | `Proposed` | Approve env topology |
| 15 | OpenTelemetry Collection | **OTel Collector ECS sidecar/service (OTLP/HTTP)** | Direct vendor SDK | `Proposed` | Approve OTel Collector |
| 16 | Metrics & Log Storage | **Grafana Cloud (Free/Pro) + CloudWatch fallback** | Self-hosted Prometheus/Loki, Datadog | `Proposed` | Approve observability vendor |
| 17 | Dashboards & Paging | **Grafana Dashboards + PagerDuty/Opsgenie + Dead-Man's Switch** | Slack-only webhooks | `Proposed` | Approve paging vendor |
| 18 | Backup Retention & PITR | **RDS 14–30d PITR + 90d immutable S3 Object Lock backups** | Daily `pg_dump` only | `Proposed` | Approve retention window |
| 19 | Cross-Region Recovery | **S3 CRR + RDS cross-region snapshot copy (`us-west-2`)** | Single-region only | `Proposed` | Approve `us-west-2` DR |
| 20 | Production RTO / RPO Targets | **RTO `<= 1 hour`, RPO `<= 5 minutes` (PITR)** | RTO `<= 4h` / RPO `<= 24h` | `Proposed` | Sign off SLA targets |
| 21 | Initial Workload & Capacity | **Small Initial Prod (5–15 orgs, ~150 analyses/mo)** | Moderate Growth sizing | `Proposed` | Confirm launch capacity |
| 22 | Credit-Conscious Validation | **Ephemeral Staging, no NAT GW in validation, <= $156 spend** | Always-on Staging | `Proposed` | Approve $156 budget & $39 reserve |
| 23 | Eventual Monthly Prod Cost | **~$224.73/mo ARM (~$231.93 x86) in `us-east-1`; ~$260.74/mo in `ap-south-1`** | Option A (~$95/mo) or Option C ($2.5k+) | `Proposed` | Acknowledge post-credit budget |

---

## 8. Measurable Production Launch Gates & Pre-AWS vs. Post-Step-96 Split

Fluxora **must not** be declared production-ready based solely on unit tests, local providers, or documentation. **Steps 80–96** deliver cloud-independent application controls, IaC/container definitions, and local/adversarial tests (`$0.00` AWS spend). **AWS deployment and live infrastructure validation start only after Global Step 96**, and all five gates below require observed operational evidence in Staging/Production:
1. **Gate 1 — Security & Tenant Isolation:** Containerized `repository.analyze` passes `--network=none`/restrictive egress-allowlisted SG (plus no-NAT isolation), RO rootfs, non-root UID, and cgroup limits; KMS encrypt/decrypt + rotation + cross-tenant AAD tamper test pass; TLS/SSE enforced; CI security scans (`pnpm audit`, SAST, secret scan, Trivy) pass with 0 critical/high findings.
2. **Gate 2 — Data Durability & DR:** Automated RDS backups + WAL/PITR + S3 Versioning/CRR/Object Lock active; **Staging PITR + outbox replay drill under concurrent write traffic** measures actual RTO (`<= 1h`) and RPO (`<= 5m`) with 0 duplicate jobs or RLS regressions (preserving Step 78's note that local RPO was not measured and local RTO was an isolated fixture drill).
3. **Gate 3 — Observability & Incident Response:** Live OTel Collector, dashboards, alert evaluation, dead-man's switch, and PagerDuty/Opsgenie paging verified via a live test page.
4. **Gate 4 — Reliability & Scale:** Workload-specific Staging load/soak test (100+ concurrent API req/s, 10k-file/100 MiB repo analysis, multi-hour RSS stability, p95/p99 latency & error budgets) + chaos drills (RDS failover, Redis outage -> `503` recovery, worker `SIGKILL` lease recovery).
5. **Gate 5 — Release Safety:** Automated CD pipeline passes `/livez`, `/readyz`, expand/contract migrations, smoke tests, Playwright E2E, and a rehearsed rollback in Staging.
