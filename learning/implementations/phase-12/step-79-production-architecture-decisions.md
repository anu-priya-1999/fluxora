# Step 79: Production Architecture Decisions (ADR-027)

**Phase:** 12 — Production Readiness & Launch (Step 1)

**Status:** `Proposed` (Revised 2026-12-13; Pre-AWS Security Remediation Roadmap finalized; all 96 Global Steps must complete before any AWS provisioning or live AWS integration; `$0.00` AWS spend before Step 96)

## Summary

Evaluated Fluxora's seven P0 launch blockers and five P1 gaps from `docs/operations/production-readiness-assessment.md`, audited existing infrastructure integrations (`S3ObjectStorage`, `SecretsManagerProvider`, `RedisAdapter`, `pg.Pool`, `sandbox.ts`, `@fluxora/observability`), researched AWS Free Plan vs. Paid Plan credit eligibility, `us-east-1` vs. `ap-south-1` pricing, ECS Fargate vs. ECS Managed Instances vs. ECS EC2, and zero-`taskRoleArn` credential isolation, and finalized the **Pre-AWS Security Remediation Roadmap** in `docs/architecture/ADR-027-production-architecture.md` and `docs/architecture/17-implementation-roadmap.md`.

## Non-Negotiable Sequencing & Three Mandatory Remediations

- **Pre-Step-96 vs. Post-Step-96 Gate:** Fluxora must complete all **96 Global Steps** (Steps 79–91 Phase 12 pre-AWS engineering + Steps 92–96 Phase 13 portfolio/demo polish, `$0.00` AWS spend) **before** any AWS provisioning, paid AWS resources, live AWS KMS integration, or live ECS/Fargate deployment.
- **Remediation A — Secure Broker/Task Authentication (Mapped to Global Step 82):** Addresses plaintext `FLUXORA_TASK_TOKEN` exposure in ECS `containerOverrides` (`ecs:DescribeTasks` / CloudTrail) by designing a cloud-independent `BrokerAuthProtocol` mutual-auth bootstrap, eliminating reusable bearer secrets in env overrides, establishing initial task trust securely (without assuming mTLS alone solves bootstrap), binding identity to `(organizationId, taskId, workloadType, permittedOperations)`, enforcing short-lived credentials, atomic replay prevention, revocation, redaction, and local security tests (forged identity, cross-tenant, replay, expiry, revocation). Live ECS/CloudTrail validation is deferred to Post-Step-96.
- **Remediation B — Untrusted Analysis Workload Isolation (Mapped to Global Step 82):** Enforces an isolated `analysis` worker pool (`FLUXORA_WORKER_POOL=analysis`) with no shared boundary with trusted API/broker/workers, non-privileged execution, read-only base fs, bounded `/tmp/analysis`, CPU/memory/process/output/`<= 16 MiB`/time limits, strict egress policy contracts, zero inherited credentials, reliable termination/cleanup, and adversarial local/Docker tests (filesystem, process, network, resource exhaustion, cross-tenant). Local tests do **not** prove production Fargate isolation; live Fargate/Route 53 DNS Firewall validation is deferred to Post-Step-96.
- **Remediation C — Envelope Encryption (Mapped to Global Step 83):** Defines a cloud-independent `KeyProvider` / `EnvelopeEncryptor` interface (`AES-256-GCM`, `kms:v1:...`), DEK generation/wrapped-DEK storage contract, tenant/resource-bound AAD, key metadata, key rotation/re-encryption, least-privilege key-use authorization (excluding `analysis`), plaintext DEK zeroing, fail-closed error handling, and a deterministic `LocalTestKeyProvider` with tests for wrong-tenant context, incorrect keys, tampering, rotation, and access denial. `LocalTestKeyProvider` is never proof of AWS KMS; real KMS CMK provisioning and integration are deferred to Post-Step-96.
- **Dependencies:** Remediation B relies on Remediation A for zero-credential brokered execution; Remediations A and B coordinate with Remediation C to protect trusted broker/worker secrets while excluding `analysis` from `KeyProvider` access.

## Key Deliverables

- `docs/architecture/ADR-027-production-architecture.md` — Preserves all 23 decisions as `Proposed`, records non-negotiable pre-Step-96 vs. post-Step-96 sequencing, distinguishes target architecture from implemented controls, specifies Remediations A/B/C, Fargate vs. ECS Managed Instances distinction, `ECS_CONTAINER_METADATA_URI_V4` vs. `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` isolation, Route 53 Resolver DNS Firewall, Fargate 1.4+ VPC endpoints, Free Plan `Owner verification required` matrix, and post-Step-96 $195.00 credit validation budget ($156.00 ceiling / $39.00 reserve; $110.00 planned total).
- `docs/architecture/18-decision-log.md` — Updated `ADR-027` summary entry (`Proposed`, revised 2026-12-13).
- `docs/architecture/17-implementation-roadmap.md` — Strengthened Steps 80–91 for pre-AWS engineering & local verification (`$0.00` AWS spend), mapped Remediations A/B -> Step 82 and Remediation C -> Step 83, preserved Phase 13 (Steps 92–96), and added the explicitly deferred **Post-Step-96 AWS Phase**.
- `docs/operations/production-readiness-assessment.md` & `docs/DESIGN.md` — Added the 5-gate Pre-AWS vs. Post-Step-96 Gate Matrix with required completion evidence and updated Step 79 status.

## Key Constraints Preserved

- Zero AWS resources provisioned, zero Paid Plan upgrades, zero application code or migration edits.
- All uncommitted Step 78 Disaster Recovery work preserved intact.
- Step 78's `localRpoMeasured = false` and isolated local RTO (`4,948 ms`) distinction preserved.
