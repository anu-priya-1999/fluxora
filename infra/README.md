# Fluxora Infrastructure as Code (Terraform)

> **Pre-AWS Boundary (Global Step 80):** All definitions in `infra/` are **statically validated only** until all **96 Global Steps** complete. Do **not** run `terraform apply`, `terraform destroy`, or any AWS provisioning before the Post-Step-96 AWS Phase (`$0.00` AWS spend).

## Structure

- `versions.tf` — Root Terraform and AWS provider constraints (`>= 1.9.0`, `hashicorp/aws ~> 5.80`).
- `modules/network/` — Multi-tier VPC (`public`, `app`, `analysis`, `db`), isolated route tables (no NAT/IGW on `analysis` or `db`), restrictive Security Groups, S3 Gateway Endpoint, `ecr.api`/`ecr.dkr`/`logs` Interface Endpoints, VPC Flow Logs, and fail-closed Route 53 Resolver DNS Firewall.
- `modules/iam/` — Confused-deputy-protected ECS execution and task roles (`api`, `trusted_workers`, `broker`) with zero `taskRoleArn` for `analysis` and scoped `ecs:RunTask` / `ecs:StopTask` / `ecs:DescribeTasks` / `iam:PassRole` on the Trusted Broker.
- `modules/ecr/` — Private ECR repositories (`IMMUTABLE` tags, `scan_on_push = true`, lifecycle policies, account-scoped pull policies).
- `modules/database/` — RDS PostgreSQL 18 (`gp3`, `rds.force_ssl = 1`, `publicly_accessible = false`, KMS encryption, AWS-managed master secret, Multi-AZ + read replica in production).
- `modules/cache/` — ElastiCache Valkey (`transit_encryption_enabled = true`, `at_rest_encryption_enabled = true`, Multi-AZ failover in production).
- `modules/storage/` — Private S3 buckets (`snapshots`, `dr_backups`) with Public Access Block, `BucketOwnerEnforced`, TLS-only and SSE-KMS bucket policies (Versioning, Object Lock, and CRR deferred to Step 87).
- `modules/edge/` — Internet-facing ALB (HTTP `301` -> HTTPS TLS 1.3) and Regional WAFv2 Web ACL (rate-based rule + AWS Managed Rule Groups).
- `envs/staging/` — Ephemeral staging composition (`db.t4g.micro`, Single-AZ, no NAT Gateway).
- `envs/production/` — Production composition (`db.t4g.small` Multi-AZ + read replica, Valkey Multi-AZ, NAT Gateway for `app` subnets only, required KMS CMK ARN).

## Static Validation (Local Only)

```powershell
terraform fmt -check -recursive infra/
terraform -chdir=infra/envs/staging init -backend=false -input=false
terraform -chdir=infra/envs/staging validate
terraform -chdir=infra/envs/production init -backend=false -input=false
terraform -chdir=infra/envs/production validate
```
