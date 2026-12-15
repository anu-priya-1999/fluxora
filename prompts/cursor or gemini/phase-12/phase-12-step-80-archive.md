# Phase 12 Step 80 Prompt Archive

- **Global Step:** 80 (Phase 12, Step 2 — Production IaC, IAM & Network Policy Definitions; Pre-AWS Static Validation Only)
- **Objective:** Author reproducible Terraform modules (`network`, `iam`, `ecr`, `database`, `cache`, `storage`, `edge`), separate `envs/staging` and `envs/production` compositions, and `scripts/teardown-staging.ps1` with `$0.00` AWS spend, running static validation only and preserving `ADR-027` `Proposed` statuses and the Post-Step-96 AWS boundary.
- **Key Artifacts:**
  - `infra/versions.tf`, `infra/README.md`
  - `infra/modules/{network,iam,ecr,database,cache,storage,edge}/`
  - `infra/envs/{staging,production}/`
  - `scripts/teardown-staging.ps1`
  - `docs/architecture/13-deployment-architecture.md`, `docs/architecture/17-implementation-roadmap.md`, `docs/DESIGN.md`
  - `learning/implementations/phase-12/step-80-production-iac-iam-network-policy-definitions.md`
  - `learning/notes/80. Production IaC, IAM & Network Policy Definitions.md`
  - `learning/interviews/80. Step 80 Production IaC, IAM & Network Policy Definitions Interview CheatSheet.md`
