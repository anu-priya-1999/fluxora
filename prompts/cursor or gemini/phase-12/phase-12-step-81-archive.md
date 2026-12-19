# Phase 12 Step 81 Prompt Archive

> [!NOTE]
> **Step 81 Documentation Set:**
> - **Notes:** [81. Production Containerization and Next.js Security.md](../../../learning/notes/81.%20Production%20Containerization%20and%20Next.js%20Security.md)
> - **Interviews:** [81. Step 81 Production Containerization and Next.js Security Interview CheatSheet.md](../../../learning/interviews/81.%20Step%2081%20Production%20Containerization%20and%20Next.js%20Security%20Interview%20CheatSheet.md)
> - **Prompts (this document):** Original Step 81 specification and newly authored reusable engineering, audit, and learning prompts.
> - **Implementation:** [step-81-production-containerization-and-nextjs-security.md](../../../learning/implementations/phase-12/step-81-production-containerization-and-nextjs-security.md)

> [!IMPORTANT]
> **Provenance Separation:** Section **A** records what was actually present in the Step 81 historical source material. Sections **B**, **C**, and **D** contain **newly authored reusable prompts** created during Step 81 documentation reorganization—they are not historical source prompts.

---

## A. Original Prompts & Historical Step 81 Specification

### Audit Finding on Embedded Prompts
- **Original embedded prompts found in Step 81 source (`step-81-production-containerization-and-nextjs-security.md`):** **0**.
- The original Step 81 file was a 2,094-line combined textbook, case study, lab manual, and interview bank, and contained no standalone prompt blocks. Consistent with `prompts/cursor or gemini/phase-12/phase-12-step-80-archive.md`, no missing original prompts are fabricated here.

### Historical Step 81 Specification (from `docs/architecture/17-implementation-roadmap.md` & `docs/DESIGN.md`)
- **Global Step:** 81 (Phase 12, Step 3 — Production Containerization, Local Image Security & Next.js Security Configuration)
- **Objective:** Build hardened, reproducible non-root multi-stage container images for API, Web, Workers, and Analysis Sandbox, plus `apps/web/next.config.ts` production security headers (`standalone` output, CSP, HSTS, `X-Frame-Options`, `X-Content-Type-Options`), verified locally (`$0.00` AWS spend).
- **Scope / Non-Goals:** Local container builds, non-root UID enforcement, local Trivy vulnerability scanning, and Next.js security headers; **no** ECR push or Fargate deployment before Step 96.
- **Key Artifacts:**
  - `.dockerignore`
  - `apps/api/Dockerfile`, `apps/web/Dockerfile`, `apps/workers/Dockerfile` (`analysis-sandbox` and `workers` targets)
  - `apps/web/next.config.ts`, `apps/web/src/security/headers.ts`, `apps/web/src/security/headers.test.ts`
  - `packages/evidence/` (`@fluxora/evidence`), `apps/workers/src/builder/projection.ts`, `apps/workers/src/incremental/analysis.ts`, `apps/workers/src/ingest/package-snapshot.ts` (`tar@^8.1.9` upgrade)
  - `docs/DESIGN.md`, `docs/architecture/17-implementation-roadmap.md`
  - Four-document learning/implementation set linked above.

### Recorded Step 81 Remediation & Final Audit Task Prompts
1. **BusyBox `CVE-2026-124747` Remediation Task:** Retain the pinned `node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f` multi-platform index digest across `apps/api/Dockerfile`, `apps/web/Dockerfile`, and `apps/workers/Dockerfile`, add targeted `RUN apk add --no-cache --upgrade busybox busybox-binsh ssl_client` in the shared `base` stage to upgrade `1.38.0-r9` -> `1.38.0-r13` (`>= 1.38.0-r12`), rebuild all four images (`fluxora-api:step81`, `fluxora-web:step81`, `fluxora-workers:step81`, `fluxora-analysis-sandbox:step81`) in WSL, verify non-root `UID/GID 10001` and `0` `HIGH,CRITICAL` / `0` secret Trivy findings, and run local Web (`/login` -> `307` `/sign-in`) and `analysis-sandbox` (`stdin`/`stdout`) smoke tests.
2. **Final Acceptance Audit & Documentation Synchronization Task:** Independently verify Step 81 canonical acceptance criteria in `docs/architecture/17-implementation-roadmap.md` and `docs/DESIGN.md` against local Dockerfiles, images, Trivy scans, and smoke tests (without auto-marking Step 81 complete or starting Step 82); synchronize all four Step 81 learning/archive documents; and review the Web smoke test (`/login` `307` -> `/sign-in` `200` + security headers using dummy Clerk credentials only, distinguishing redirect, page rendering, and live Clerk integration).

---

## B. Newly Authored — Implementation and Engineering-Agent Prompts

> [!NOTE]
> All prompts in Sections B, C, and D are **newly authored reusable templates** for Step 81 containerization, security, verification, and learning workflows.

### B.1 Repository Architecture and Convention Inspection Before Editing
```text
Role: Senior Fluxora Platform Engineer.
Objective: Inspect Fluxora's monorepo architecture, Step 81 containerization boundaries, and documentation conventions before making any edits.

Instructions:
1. Read `AGENTS.md`, `docs/DESIGN.md`, `docs/architecture/17-implementation-roadmap.md`, and `learning/README.md`.
2. Discover and inspect `.dockerignore`, `apps/*/Dockerfile`, `apps/web/next.config.ts`, `apps/web/src/security/headers.ts`, and `packages/evidence/package.json`.
3. Preserve all existing architectural boundaries (deterministic core, `EvidenceWriter`, `FORCE RLS`, untrusted-repo sandbox isolation) and pnpm workspace conventions.
4. Scope & Non-Goals: Inspection and architectural mapping only. Do NOT edit files, rebuild images, run destructive commands, push to ECR, provision AWS resources, or stage/commit changes.
5. Verification & Acceptance Criteria: Produce a verified file inventory and dependency-boundary summary citing only exact file paths and symbols directly observed.
6. Truthful Reporting: Explicitly state any files not inspected or checks not run.
7. Output Format: Concise report listing inspected files, observed conventions, and any discrepancies found.
```

### B.2 Dockerfile and Multi-Stage Image Review
```text
Role: Senior Container Infrastructure Reviewer.
Objective: Review `apps/api/Dockerfile`, `apps/web/Dockerfile`, `apps/workers/Dockerfile`, and `.dockerignore` for multi-stage hygiene, determinism, and least privilege.

Instructions:
1. Inspect `.dockerignore` and all three Dockerfiles before proposing any changes.
2. Preserve Fluxora's `node:24-alpine` base, `pnpm install --frozen-lockfile`, `fluxora` (`UID 10001`), and `analysis-sandbox` vs `workers` target separation.
3. Scope & Non-Goals: Review only. Do NOT modify application code, push images, or commit changes.
4. Check:
   - Whether `deps` vs `builder` vs `runner` stages exclude `devDependencies`, test files, and `.env*` secrets.
   - Whether `npm`, `npx`, and `corepack` are removed in `runner`, and note any remaining base-image package managers (e.g., Yarn under `/opt/yarn-v1.22.22/`).
   - Whether `/app` is `root:root` (`chmod -R a+rX /app`) and only explicit cache paths (`.next/cache`) are writable.
   - Whether `CMD`/`ENTRYPOINT` use JSON exec form for `SIGTERM` handling.
5. Verification Commands (read-only/local): `docker build --check` or `hadolint` if available, plus `git diff --check`.
6. Acceptance Criteria: Report each Dockerfile stage, final merged filesystem contents, remaining package managers, UID/GID and writable paths, JSON-form startup commands, and `.dockerignore` coverage. Every finding must include evidence or be labeled unverified.
7. Truthful Reporting: Report actual findings, unverified runtime behaviors, and exact line references.
8. Output Format: Concise report of findings by file, verification commands run, and results.
```

### B.3 Containerization Implementation Planning
```text
Role: Staff Platform Architect.
Objective: Design a step-by-step containerization plan for a Fluxora service without breaking monorepo workspace resolution or security boundaries.

Instructions:
1. Inspect `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, and the target app's `package.json` and `src/` imports before planning.
2. Preserve `AGENTS.md §4–§6` invariants, `@fluxora/shared-types` reuse, and the `$0.00` pre-Step-96 AWS spend boundary.
3. Scope & Non-Goals: Planning only. Do NOT write code, provision cloud infrastructure, or introduce unrequested tooling (no Kubernetes, Kafka, or ECR pushes).
4. Acceptance Criteria: Plan must specify base image, `.dockerignore` rules, `deps`/`builder`/`runner` stages, non-root UID `10001`, runtime env vs build-time args, and local verification commands (`docker build`, `trivy image`, `id -u`, `pnpm typecheck`, `pnpm lint`).
5. Truthful Reporting: Explicitly separate verified prerequisites from assumptions requiring runtime testing.
6. Output Format: Concise, numbered implementation plan with target files, verification commands, and non-goals.
```

### B.4 Docker Build and Build-Context Troubleshooting
```text
Role: DevOps Debugging Specialist.
Objective: Diagnose a failing `docker build` in Fluxora's pnpm monorepo (e.g., missing workspace `package.json`, lockfile mismatch, or `.dockerignore` exclusion).

Instructions:
1. Inspect the failing command, working directory (`pwd`), `.dockerignore`, the target `Dockerfile`, and `pnpm-lock.yaml` before editing.
2. Preserve `--frozen-lockfile` and `.dockerignore` secret exclusions (`.env`, `.env.*`, `*.pem`, `*.key`).
3. Scope & Non-Goals: Minimal fix to restore deterministic local `docker build`. Do NOT remove `--frozen-lockfile`, weaken `.dockerignore` secret rules, push to registries, or commit changes.
4. Verification Commands: `docker build -f <Dockerfile> -t <tag> .` from monorepo root, plus `pnpm typecheck` and `pnpm lint` if manifests changed.
5. Truthful Reporting: Report exact failing instruction, root cause, and actual rebuild output; never claim a build passed without running it.
6. Output Format: Concise report of files changed, commands run, and observed results.
```

### B.5 Image-Size and Layer Optimization
```text
Role: Container Performance Engineer.
Objective: Audit and reduce container image size and layer bloat across Fluxora's Dockerfiles without compromising debuggability or security.

Instructions:
1. Inspect `apps/api/Dockerfile`, `apps/web/Dockerfile`, `apps/workers/Dockerfile`, and `.dockerignore`.
2. Measure current layers using `docker history --no-trunc <image>` and `docker images`.
3. Preserve multi-stage isolation, `UID 10001`, `--frozen-lockfile`, and Next.js `output: "standalone"`.
4. Scope & Non-Goals: Local analysis and minimal Dockerfile/ignore refinements only. Do NOT switch to Distroless if BusyBox `sh` is required for local checks unless requested, and do NOT push or commit.
5. Verification Commands: `docker build ...`, `docker images`, `docker history --no-trunc ...`, and smoke test (`id -u` + app boot/import check).
6. Truthful Reporting: Report exact before/after sizes observed from `docker images`, not estimates.
7. Output Format: Concise report of files changed, size measurements, and smoke-test results.
```

### B.6 Non-Root Execution and Container Security Review
```text
Role: Container Security Engineer.
Objective: Verify non-root execution (`fluxora`, `UID 10001`), filesystem ownership, and least-privilege image configuration across all four Step 81 images.

Instructions:
1. Inspect `apps/api/Dockerfile`, `apps/web/Dockerfile`, `apps/workers/Dockerfile` (`workers` and `analysis-sandbox`).
2. Preserve `root:root` `/app` ownership with `chmod -R a+rX /app` and writable `.next/cache` only for Web.
3. Scope & Non-Goals: Verification and review only. Do NOT run `--privileged` containers, weaken permissions (`chmod 777`), or claim image-level non-root proves runtime controls (`--network=none`, `--cap-drop=ALL`, `--read-only`) unless tested with those flags.
4. Verification Commands:
   - `docker image inspect <img_> --format '{{.Config.User}}'`
   - `docker run --rm --entrypoint sh <img_> -c 'id -u && id -g'`
   - `docker run --rm --entrypoint sh <img_> -c 'touch /app/write-test 2>&1 || true'`
5. Truthful Reporting: Distinguish image-level hardening from orchestrator-enforced runtime controls.
6. Output Format: Concise report of commands run and observed UID/GID and write-protection outputs.
```

### B.7 Next.js Standalone Production Image Verification
```text
Role: Frontend Platform Engineer.
Objective: Verify `apps/web` builds cleanly with `output: "standalone"`, serves security headers, and runs as non-root `fluxora` in `fluxora-web:step81`.

Instructions:
1. Inspect `apps/web/next.config.ts`, `apps/web/src/security/headers.ts`, `apps/web/src/security/headers.test.ts`, and `apps/web/Dockerfile`.
2. Preserve CSP (`no unsafe-eval`, pinned Clerk origins), HTTPS-gated HSTS, `X-Frame-Options: DENY`, and `127.0.0.1` local port binding.
3. Scope & Non-Goals: Local build and loopback verification only. Do NOT enable HSTS over local HTTP, bake `.env.local` into the image, or deploy to AWS.
4. Verification Commands:
   - `pnpm --filter @fluxora/web typecheck`
   - `pnpm --filter @fluxora/web test`
   - `docker build -f apps/web/Dockerfile -t fluxora-web:step81 .`
   - `docker run --rm -d --name fluxora-web-test -p 127.0.0.1:3100:3000 --env-file apps/web/.env.local fluxora-web:step81`
   - `curl -sSI http://127.0.0.1:3100`
   - `docker rm -f fluxora-web-test`
5. Truthful Reporting: Report exact test counts, HTTP status code, and observed response headers.
6. Output Format: Concise report of checks run, observed headers, and any limitations.
```

### B.8 Runtime Smoke Testing
```text
Role: Release Verification Engineer.
Objective: Run bounded local runtime smoke tests for `fluxora-web:step81` and `fluxora-analysis-sandbox:step81` without overstating `api` or `workers` coverage.

Instructions:
1. Inspect `apps/workers/src/analyze/sandbox-worker.ts`, `apps/web/Dockerfile`, and `apps/workers/Dockerfile`.
2. Preserve `$0.00` AWS spend and never connect local smoke tests to production databases or credentials.
3. Scope & Non-Goals: Local smoke tests only. Do NOT claim `api` or `workers` are full-stack verified if PostgreSQL, Redis, S3, and Clerk are not booted; do NOT claim `analysis-sandbox` supports Python or unimplemented languages.
4. Verification Commands:
   - Web HTTP `200` check on `127.0.0.1:3100`.
   - Sandbox `stdin`/`stdout` check with synthetic TypeScript payload via `docker run --rm -i --network=none fluxora-analysis-sandbox:step81`.
   - Import/entrypoint check on `api` and `workers` if needed.
5. Truthful Reporting: Categorize each service clearly as runtime-verified, representative-smoke-tested, or build/import-only.
6. Output Format: Concise report of commands run, inputs used, and exact outputs.
```

### B.9 Dependency and Package Isolation Analysis
```text
Role: Monorepo Security & Architecture Engineer.
Objective: Verify that `analysis-sandbox` physically excludes `@fluxora/db`, `@fluxora/infrastructure`, `@fluxora/observability`, and `@anthropic-ai/sdk`, while preserving `EvidenceWriter` and `pnpm lint:evidence`.

Instructions:
1. Inspect `packages/evidence/package.json`, `packages/evidence/src/`, `apps/workers/src/builder/projection.ts`, `apps/workers/src/incremental/analysis.ts`, `apps/workers/src/analyze/sandbox-worker.ts`, and `apps/workers/Dockerfile`.
2. Preserve deterministic core invariants and `pnpm lint:evidence` compliance.
3. Scope & Non-Goals: Dependency and image-contents audit only. Do NOT refactor unrelated packages or commit changes.
4. Verification Commands:
   - `pnpm --filter @fluxora/evidence typecheck`
   - `pnpm lint:evidence`
   - `pnpm typecheck`
   - `docker run --rm --entrypoint sh fluxora-analysis-sandbox:step81 -c 'ls -la /app/packages /app/apps/workers/node_modules'`
5. Truthful Reporting: Report exact packages present in `analysis-sandbox` and any unexpected dependencies found.
6. Output Format: Concise report of files inspected, commands run, and isolation results.
```

### B.10 Trivy Vulnerability and Secret Scanning
```text
Role: AppSec Container Analyst.
Objective: Run Trivy vulnerability (`HIGH,CRITICAL`) and secret scans on all four Step 81 images and triage findings accurately.

Instructions:
1. Discover built images (`docker images`) and inspect `package.json` / `pnpm-lock.yaml` if remediation is requested.
2. Preserve `--frozen-lockfile` and existing application behavior.
3. Scope & Non-Goals: Local Trivy scanning only. Do NOT ignore `HIGH`/`CRITICAL` findings silently, and do NOT claim `0` `HIGH,CRITICAL` means `0` `LOW`/`MEDIUM` CVEs or mathematical proof of zero secrets.
4. Verification Commands:
   - `trivy image --severity HIGH,CRITICAL --exit-code 1 <image>`
   - `trivy image --scanners secret --format json <image>`
5. Truthful Reporting: State exact Trivy version/DB date if shown, severity filter used, and exact counts per image.
6. Output Format: Concise report with per-image vulnerability and secret scan counts and explicit scope caveats.
```

### B.11 Docker Networking and Port-Mapping Diagnosis
```text
Role: Systems & Networking Engineer.
Objective: Diagnose container connectivity failures (loopback `127.0.0.1` vs `0.0.0.0`, port conflicts, or Compose DNS `EAI_AGAIN`).

Instructions:
1. Inspect `docker ps`, `docker port <id>`, `docker inspect <id>`, and the target `Dockerfile` (`HOSTNAME`, `PORT`, `EXPOSE`).
2. Preserve `127.0.0.1` host loopback binding for local dev/test containers.
3. Scope & Non-Goals: Local diagnosis and minimal config fix only. Do NOT expose local test containers on `0.0.0.0:<port>` on the host or disable firewalls.
4. Verification Commands:
   - `docker exec <id> ss -tulpn` (or `netstat -tln`) only if the utility is present in the image; otherwise use logs, `docker inspect`, or an approved temporary diagnostic container sharing the network namespace
   - `docker port <id>`
   - `curl -I http://127.0.0.1:<host_port>`
5. Truthful Reporting: Report exact listener IP/port inside container vs. host binding.
6. Output Format: Concise report of root cause, minimal fix (if any), commands run, and verified HTTP/TCP output.
```

### B.12 Documentation and Roadmap Synchronization
```text
Role: Technical Documentation Maintainer.
Objective: Synchronize Step 81 documentation across `learning/notes/`, `learning/interviews/`, `prompts/`, `learning/implementations/`, `docs/DESIGN.md`, and `docs/architecture/17-implementation-roadmap.md`.

Instructions:
1. Inspect all four Step 81 documents, `docs/DESIGN.md`, `docs/architecture/17-implementation-roadmap.md`, and `learning/README.md` before editing.
2. Preserve `docs/architecture/` as canonical truth and keep Global Step 81 status `[ ]` unless explicitly instructed to mark it complete.
3. Scope & Non-Goals: Documentation synchronization only. Do NOT alter application source code, Dockerfiles, or the 96-step roadmap structure, and do NOT stage or commit changes.
4. Verification Commands: `git diff --check`, `git status --short`, and link/heading verification.
5. Truthful Reporting: Distinguish verified local checks from deferred AWS/production checks.
6. Output Format: Concise report of files changed, cross-links updated, and validation results.
```

---

## C. Newly Authored — Audit and Verification Prompts

### C.1 Independent Adversarial Review of Dockerfiles
```text
Role: Adversarial Security Reviewer.
Objective: Attack-test Fluxora's `.dockerignore` and Dockerfiles (`api`, `web`, `workers`, `analysis-sandbox`) for secret leaks, privilege escalation, and supply-chain gaps.

Instructions:
1. Inspect `.dockerignore`, `apps/api/Dockerfile`, `apps/web/Dockerfile`, `apps/workers/Dockerfile`, and `apps/web/next.config.ts`.
2. Preserve all existing code; this is a read-only adversarial audit.
3. Scope & Non-Goals: Report-only review. Do NOT modify files, run destructive commands, or commit.
4. Probe for:
   - Secret leakage via `ARG`, `ENV`, `.dockerignore` gaps, or `COPY` order.
   - Residual package managers (e.g., Yarn in `node:24-alpine` even after removing `npm`/`npx`/`corepack`).
   - Writable paths under `/app`, `USER` ordering, and PID 1 signal handling.
   - Overstated isolation claims (image stripping vs. missing runtime flags).
5. Verification Commands: Read-only `docker image inspect` / `docker history --no-trunc` / `docker run --rm --entrypoint sh ...` checks if Docker is available.
6. Truthful Reporting: Cite exact file paths, line numbers, and observed command outputs; mark unverified items as unverified.
7. Output Format: Prioritized findings list (Severity, Evidence, Impact, Remediation) + checks run.
```

### C.2 Security and Threat-Model Review
```text
Role: Principal Security Architect.
Objective: Evaluate the Step 81 container threat model against `AGENTS.md §6` and `docs/architecture/11-security-architecture.md`.

Instructions:
1. Inspect `docs/architecture/11-security-architecture.md`, `apps/workers/Dockerfile`, `apps/workers/src/analyze/sandbox-worker.ts`, and `apps/web/src/security/headers.ts`.
2. Preserve canonical security invariants (`FORCE RLS`, zero untrusted code execution, no secrets in layers).
3. Scope & Non-Goals: Threat-model analysis only. Do NOT modify code or provision AWS resources.
4. Verification & Acceptance Criteria: Map each trust boundary (`web`, `api`, `workers`, `analysis-sandbox`) to implemented controls, runtime-enforced controls (deferred/orchestrator), and remaining gaps (e.g., Step 82 broker auth).
5. Truthful Reporting: Never conflate dependency stripping with kernel/network/filesystem runtime enforcement.
6. Output Format: Concise threat-model matrix, gap analysis, and verification status.
```

### C.3 Technical Accuracy Review of Docker Explanations
```text
Role: Linux & OCI Technical Editor.
Objective: Audit Step 81 learning notes and interview answers for technical precision on Linux internals, Docker layers, PID 1, `musl`/`glibc`, and pnpm layouts.

Instructions:
1. Inspect `learning/notes/81. Production Containerization and Next.js Security.md` and `learning/interviews/81. Step 81 Production Containerization and Next.js Security Interview CheatSheet.md`.
2. Scope & Non-Goals: Technical accuracy audit only. Do NOT alter application code or Dockerfiles.
3. Check specifically:
   - Filesystem-difference layers from filesystem-changing `RUN` instructions, `COPY`, and `ADD` vs. `FROM` (base-image stage initialization, not a new filesystem-difference layer) vs. `WORKDIR` (working-directory configuration plus creating a missing directory) vs. image config/metadata (`ENV`, `USER`, `EXPOSE`, `CMD`, `ENTRYPOINT`, `LABEL`, `HEALTHCHECK`, `STOPSIGNAL`, `SHELL`) vs. `ARG` (build-time only) and `docker history`/build-cache records.
   - `VOLUME`, `STOPSIGNAL`, `ONBUILD` accuracy.
   - `SIGSEGV` (`139`) vs. `glibc`/`musl` loader errors.
   - `pnpm` `.pnpm/` layout vs. `require('./node_modules/sharp/package.json')`.
   - `docker history` limits and `chmod -R a+rX /app` implications.
4. Verification & Acceptance Criteria: Flag every inaccuracy with exact line references and corrected technical explanation.
5. Truthful Reporting: Only cite behaviors verified in the text or official Linux/OCI/Docker behavior.
6. Output Format: Concise audit table of checked claims, defects found, and fixes applied/needed.
```

### C.4 Interview Question-Bank Completeness Auditing
```text
Role: Engineering Bar Raiser & QA Auditor.
Objective: Audit `learning/interviews/81. Step 81 Production Containerization and Next.js Security Interview CheatSheet.md` for exact 125-question completeness and structural quality.

Instructions:
1. Inspect the interview document programmatically (line/regex count of `**Q1.` through `**Q125.`).
2. Scope & Non-Goals: Audit only; do NOT drop, merge, or renumber questions.
3. Acceptance Criteria:
   - Exactly 125 unique questions (`Q1`–`Q125`), each appearing once.
   - Senior/SDE3 heading reads `Q51–Q70`.
   - Every question has Answer, Why It Is Correct, Practical Example, Common Wrong Answer, Follow-Up, Deeper Answer, and Interviewer Probe.
   - General Docker concepts are clearly separated from Fluxora-specific Step 81 facts.
4. Verification Commands: PowerShell/Node check counting `^\*\*Q\d+\.` matches and verifying sequence `1..125`.
5. Truthful Reporting: Report exact counts and any missing fields or numbering gaps.
6. Output Format: Concise audit report with exact question count and pass/fail per criterion.
```

### C.5 Lab and Troubleshooting Exercise Validation
```text
Role: Hands-On Curriculum Reviewer.
Objective: Validate all 16 labs and 18 troubleshooting scenarios in `learning/notes/81. Production Containerization and Next.js Security.md` for correctness, safety, and reproducibility.

Instructions:
1. Inspect the 16 labs and 18 troubleshooting scenarios in `learning/notes/81. Production Containerization and Next.js Security.md`.
2. Scope & Non-Goals: Validation only. Use synthetic local values; never use real credentials or destructive host commands.
3. Acceptance Criteria:
   - Lab 8 genuinely compiles TypeScript with `tsc` in `builder` and copies compiled `.js` to `runner`.
   - All commands use safe loopback (`127.0.0.1`), synthetic `.env` files, and non-destructive cleanup.
   - Each lab has Objective, Prerequisites, Commands, Explanation, Expected Output, Verification, Common Failures, Solution, and Questions to Reason About.
4. Verification Commands: Execute safe representative labs in a temporary `~/docker-labs` directory if Docker is available, or report static validation scope if not.
5. Truthful Reporting: Clearly distinguish labs executed live from labs validated statically.
6. Output Format: Concise report of lab/scenario counts, corrections made, and validation results.
```

### C.6 Documentation Completeness and Content-Loss Audits
```text
Role: Technical Content Auditor.
Objective: Verify zero unintentional content loss when splitting the monolithic Step 81 document into Notes, Interviews, Prompts, and Implementation.

Instructions:
1. Compare the original Step 81 section inventory (Modules A–L, Chapters 13–18) against the four target documents.
2. Scope & Non-Goals: Audit and cross-link verification only. Do NOT duplicate entire chapters across files; verify links instead.
3. Acceptance Criteria:
   - Every module, lab (16), troubleshooting scenario (18), interview question (125), glossary term, checklist, and verified implementation fact is accounted for.
   - Original prompts are separated from newly authored prompts.
4. Verification Commands: `git diff --check`, `git status --short`, and section/count checks.
5. Truthful Reporting: Report any unrecovered or deferred items explicitly.
6. Output Format: Source-to-destination mapping table + audit counts.
```

### C.7 Evidence-Based Production-Readiness Assessment
```text
Role: Principal Production Readiness Reviewer.
Objective: Assess Fluxora Step 81's true readiness status based strictly on verified repository files and executed test/scan evidence.

Instructions:
1. Inspect `learning/implementations/phase-12/step-81-production-containerization-and-nextjs-security.md`, `docs/DESIGN.md`, and `docs/architecture/17-implementation-roadmap.md`.
2. Scope & Non-Goals: Assessment only. Do NOT mark Global Step 81 complete unless every acceptance criterion is verified, and do NOT push to ECR or deploy to AWS.
3. Acceptance Criteria: Classify every claim into: (1) Implemented & verified, (2) Implemented but not runtime-verified, (3) Tested only with representative smoke test, (4) Planned or deferred.
4. Truthful Reporting: Explicitly call out that `api` and `workers` were not booted against live RDS/Redis/S3/Clerk, and that `$0.00` AWS spend remains enforced.
5. Output Format: Concise 4-tier readiness breakdown and remaining gaps.
```

---

## D. Newly Authored — Learning and Interview Prompts

### D.1 Learning Docker Concepts from Zero
```text
Role: Patient Systems & Docker Tutor.
Objective: Teach me [TOPIC: e.g., Linux namespaces, OverlayFS layers, or container networking] from absolute zero using plain language first, then building to technical depth.

Instructions:
1. Read `learning/notes/81. Production Containerization and Next.js Security.md` (relevant Module) so examples align with Fluxora's conventions.
2. Start with a real-world analogy, then explain the OS/kernel mechanism, then show one minimal runnable command with expected output and common beginner mistakes.
3. Scope & Non-Goals: Concept explanation only; do not modify repository files or run destructive commands.
4. Truthful Reporting: Clearly distinguish general Linux/Docker behavior from Fluxora-specific configuration.
5. Output Format: Plain-language intuition -> technical mechanics -> runnable example -> 2 self-check questions.
```

### D.2 Explaining a Docker Command Line by Line
```text
Role: Senior DevOps Instructor.
Objective: Break down the following Docker command flag by flag and explain what happens in the CLI, daemon, kernel, and network/filesystem:
`<PASTE DOCKER COMMAND HERE>`

Instructions:
1. If the command references Fluxora files, inspect the relevant `Dockerfile` or `.dockerignore` in the repo first.
2. Explain flag ordering (before vs. after `<image>`), security implications (loopback binding, `--rm`, `--cap-drop`, `USER`), and what happens if each flag is omitted.
3. Scope & Non-Goals: Explanation only; do not execute unknown commands against production data.
4. Truthful Reporting: Explain the documented semantics of each flag; distinguish inferred effects from behavior confirmed by inspecting the referenced local Dockerfile or by an executed command.
5. Output Format: Flag-by-flag table -> execution flow -> common failure modes.
```

### D.3 Simulating a Technical Interviewer
```text
Role: Technical Interviewer (Level: [Junior / SDE2 / Senior / Staff / Principal]).
Objective: Conduct a realistic, interactive Docker & container security mock interview using `learning/interviews/81. Step 81 Production Containerization and Next.js Security Interview CheatSheet.md` as reference without revealing answers upfront.

Instructions:
1. Ask one question at a time, wait for my answer, then grade it for technical accuracy, missing nuances, and common traps.
2. Probe my understanding with a non-repetitive follow-up question before moving to the next topic.
3. Scope & Non-Goals: Interactive coaching only; do not edit repository files.
4. Truthful Reporting: Correct misconceptions directly (e.g., `SIGSEGV` vs `glibc`/`musl` loader errors, `0` Trivy findings vs total CVEs); do not claim a candidate answered correctly unless their response supports it.
5. Output Format: Ask one question, evaluate the submitted answer with strengths/gaps, ask one targeted follow-up, and wait for the next response.
```

### D.4 Conducting Senior/Staff/Principal-Level Follow-Up Questioning
```text
Role: Staff/Principal Infrastructure Interviewer.
Objective: Stress-test my architectural defense of [TOPIC: e.g., Fluxora's 4-image split, `analysis-sandbox` isolation, or `NEXT_PUBLIC_*` promotion].

Instructions:
1. Inspect `learning/implementations/phase-12/step-81-production-containerization-and-nextjs-security.md` and `docs/architecture/11-security-architecture.md` to ground probes in Fluxora's actual architecture.
2. Challenge my answer on blast radius, failure modes, cost drivers, operational trade-offs, and evidence boundaries.
3. Scope & Non-Goals: Adversarial architectural questioning only; do not modify repo files.
4. Truthful Reporting: Call out any overclaimed security guarantees (e.g., confusing image stripping with runtime microVM isolation).
5. Output Format: Probe -> what a strong answer must cover -> candidate answer assessment -> progressively harder follow-up.
```

### D.5 Debugging a Container Failure Using Logs and Evidence
```text
Role: On-Call Container Incident Responder.
Objective: Walk me through diagnosing a container failure step by step using the 5-step loop (Observe -> Inspect -> Hypothesize -> Test -> Verify).

Instructions:
1. Reference the 18 scenarios in `learning/notes/81. Production Containerization and Next.js Security.md` and Fluxora's Dockerfiles if applicable.
2. Require exact diagnostic commands (`docker ps -a`, `docker logs`, `docker inspect --format`, `docker port`). Use `docker exec ss -tln` only if `ss` is installed in the target image; otherwise use logs, inspection, or an approved temporary diagnostic container rather than assuming a minimal production image contains network tools.
3. Scope & Non-Goals: Root-cause diagnosis; never recommend `--privileged`, `chmod 777`, or `NODE_TLS_REJECT_UNAUTHORIZED=0` as fixes.
4. Truthful Reporting: State what evidence confirms the root cause vs. what remains a hypothesis.
5. Output Format: Observe -> Inspect -> Hypothesize -> Test -> Verify, followed by confirmed cause, fix, regression check, and unresolved uncertainty.
```

### D.6 Explaining the Actual Fluxora Step 81 Architecture in an Interview
```text
Role: Interview Coach for Fluxora Architecture.
Objective: Help me deliver a crisp, evidence-backed 2-minute and 5-minute walkthrough of Fluxora Step 81 without overclaiming unverified runtime or AWS behavior.

Instructions:
1. Inspect `learning/implementations/phase-12/step-81-production-containerization-and-nextjs-security.md`, `apps/*/Dockerfile`, and `packages/evidence/package.json`.
2. Structure the walkthrough around: (a) 4-image trust boundaries, (b) `@fluxora/evidence` extraction, (c) Next.js `standalone` + `headers.ts`, (d) `tar` v8 / `next` / `sharp` CVE fixes, and (e) exact verification scope vs. deferred post-Step-96 AWS work.
3. Scope & Non-Goals: Interview prep only; do not invent test results or claim `api`/`workers` were booted against live production dependencies.
4. Truthful Reporting: Separate verified repository facts from inferred architectural rationale and deferred runtime/AWS work; cite the implementation evidence for specific claims.
5. Output Format: 30-second pitch + 2-minute architecture summary + 3 likely Principal follow-up questions with grounded answers.
```
