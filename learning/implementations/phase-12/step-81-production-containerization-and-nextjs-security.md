# Step 81: Production Containerization, Local Image Security & Next.js Security Configuration

**Phase:** 12 — Production Readiness & Launch (Global Step 81 / Phase 12 Step 3)

**Status:** `[x]` (All mandatory Step 81 criteria passed via Ubuntu 24.04.1 WSL Docker & Trivy; live multi-service API/Workers runtime boot, real Clerk auth, Step 82 runtime sandbox enforcement, and Post-Step-96 AWS ECR/ECS deployment remain explicitly deferred; `$0.00` AWS spend)

> [!NOTE]
> **Step 81 Documentation Set:**
> - **Notes:** [81. Production Containerization and Next.js Security.md](../../notes/81.%20Production%20Containerization%20and%20Next.js%20Security.md) (beginner-to-advanced Docker & containerization guide, 16 labs, 18 troubleshooting scenarios).
> - **Interviews:** [81. Step 81 Production Containerization and Next.js Security Interview CheatSheet.md](../../interviews/81.%20Step%2081%20Production%20Containerization%20and%20Next.js%20Security%20Interview%20CheatSheet.md) (125-question beginner-to-principal bank).
> - **Prompts:** [phase-12-step-81-archive.md](../../../prompts/cursor%20or%20gemini/phase-12/phase-12-step-81-archive.md) (original Step 81 specification and reusable engineering/audit/learning prompts).
> - **Implementation (this document):** Factual, evidence-based record of what was implemented, tested, built, and verified in Fluxora.

---

## 1. Objective and Scope

Global Step 81 packages Fluxora's four runtime workloads (`api`, `web`, `workers`, and `analysis-sandbox`) as reproducible, non-root multi-stage container images and hardens `apps/web` for standalone production serving with security response headers—strictly within a **`$0.00` AWS spend** local boundary.

- **In Scope:** Root `.dockerignore`, multi-stage `node:24-alpine` Dockerfiles (`apps/api/Dockerfile`, `apps/web/Dockerfile`, `apps/workers/Dockerfile`), `@fluxora/evidence` extraction and sandbox dependency decoupling, `apps/web/next.config.ts` (`output: "standalone"`) and `apps/web/src/security/headers.ts`, CVE-driven dependency upgrades (`next`, `sharp`, `tar`), local Docker builds, non-root `UID 10001` checks, local Trivy `HIGH,CRITICAL` and secret scans, and local Web/Sandbox smoke tests.
- **Explicit Non-Goals:** Pushing images to Amazon ECR, provisioning AWS infrastructure, deploying to ECS/Fargate, or running live multi-service production stacks against RDS/Valkey/S3/Clerk.

---

## 2. Architecture & Module-Boundary Changes

### 2.1 Why Dependency & Module-Boundary Changes Were Needed
Ingested customer repository code is untrusted input (`AGENTS.md §6`). Previously, Phase 3 static analysis (`apps/workers/src/analyze/sandbox-worker.ts`) and graph projection imported `@fluxora/db` to construct deterministic UUIDs and evidence payloads. Including `@fluxora/db` inside the `analysis-sandbox` container would have pulled `pg` and database repository modules into the untrusted parsing runtime—violating least privilege and causing module-resolution failures in a stripped sandbox image.

### 2.2 New `@fluxora/evidence` Package (`packages/evidence/`)
- Created `packages/evidence` (`@fluxora/evidence`), depending **only** on `@fluxora/shared-types` (zero `pg` or database dependencies).
- Extracted pure, database-independent `EvidenceBuilder` (deterministic SHA-256 UUID generation, evidence input construction, structural validation) and `EvidenceValidationError` / `EvidenceIntegrityError` out of `@fluxora/db`.
- **Circular import resolution:** Extracting `@fluxora/evidence` also broke an existing circular import between `packages/db/src/repositories/evidence-writer.ts` and `packages/db/src/repositories/graph.ts`, while preserving `EvidenceWriter`'s public API and `pnpm lint:evidence` compliance.

### 2.3 Graph Projection & Incremental-Analysis Separation
- **`apps/workers/src/builder/projection.ts`:** Pure `buildGraphProjection` and `generateDeterministicUuid` importing `@fluxora/evidence` instead of `@fluxora/db`.
- **`apps/workers/src/incremental/analysis.ts`:** Pure `runIncrementalPhase3Analysis` importing `buildGraphProjection` with zero `@fluxora/db` runtime imports.
- **`apps/workers/src/analyze/sandbox-worker.ts`:** Reads JSON requests from `stdin`, invokes `runIncrementalPhase3Analysis` with `cacheStorage: null`, and writes JSON responses to `stdout`.

### 2.4 Worker vs. Analysis-Sandbox Dependency Boundaries
`apps/workers/Dockerfile` defines two separate runtime targets from a shared `base` and `deps` (`pnpm install --frozen-lockfile --prod --filter @fluxora/workers...`) foundation:
1. **`analysis-sandbox`:** Uses an intermediate `sandbox-deps` stage that dereferences (`cp -RL`) **only 3 npm packages** (`typescript`, `web-tree-sitter`, `tree-sitter-wasms`) and symlinks `@fluxora/evidence` and `@fluxora/shared-types`, plus explicit allowlisted `COPY` statements for pure analysis directories (`src/analyze/sandbox-worker.ts`, `src/builder/projection.ts`, `src/incremental/{analysis,cache,types}.ts`, `src/{database,detect,events,modules,normalizer,routes,symbols,tree-sitter}`). Omits `@fluxora/db`, `@fluxora/infrastructure`, `@fluxora/observability`, `@anthropic-ai/sdk`, `tar`, `src/run.ts`, and `src/telemetry.ts`.
2. **`workers` (default target):** Keeps full production worker dependencies, `apps/workers/src`, and OpenTelemetry preload (`CMD ["node", "--experimental-strip-types", "--import", "./src/telemetry.ts", "src/run.ts"]`).

> [!IMPORTANT]
> **Image Hardening vs. Enforced Runtime Isolation:** Dependency stripping and `USER fluxora` (`UID 10001`) in `analysis-sandbox` provide **image-level** isolation only. They do **not** automatically enforce runtime controls such as `--network=none`, `--read-only`, `--cap-drop=ALL`, Seccomp tuning, or CPU/memory/PID limits—those must be enforced by the container runtime or orchestrator (Step 82 / ECS Fargate).

---

## 3. Container Build Configuration & Next.js Security

### 3.1 Root `.dockerignore`
Excludes `.git`, `.github`, `.vscode`, `.idea`, `.agents`, `.observability`, `**/node_modules`, `.pnpm-store`, `**/.next`, `**/dist`, `**/build`, `**/coverage`, `*.tsbuildinfo`, `.env`, `.env.*` (re-including `!.env.example`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.log`, `.DS_Store`, `Thumbs.db`, `*.local`, `infra`, `docs`, `learning`, `prompts`, `fixtures`, `scripts`, `docker-compose.yml`, `README.md`, `**/*.test.ts`, `**/*.test.tsx`, `**/*.spec.ts`, `**/*.spec.tsx`, and `vitest.config.ts`. Preserves root/workspace `package.json` manifests, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.base.json`, and production source trees.

### 3.2 Multi-Stage Dockerfiles (`ARG NODE_VERSION=24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f`)
| Image | Dockerfile / Target | Stages | Entrypoint / CMD | Workdir & Writable Paths |
| --- | --- | --- | --- | --- |
| `fluxora-api:step81` | `apps/api/Dockerfile` | `base` -> `deps` (`--prod`) -> `runner` | `CMD ["node", "--experimental-strip-types", "--import", "./src/telemetry.ts", "src/server.ts"]` | `/app/apps/api`; `/app` `root:root` (`a+rX`) |
| `fluxora-web:step81` | `apps/web/Dockerfile` | `base` -> `deps` -> `builder` -> `runner` | `CMD ["node", "apps/web/server.js"]` | `/app`; `/app` `root:root` (`a+rX`), `/app/apps/web/.next/cache` `fluxora:fluxora` |
| `fluxora-workers:step81` | `apps/workers/Dockerfile` (`workers`) | `base` -> `deps` (`--prod`) -> `workers` | `CMD ["node", "--experimental-strip-types", "--import", "./src/telemetry.ts", "src/run.ts"]` | `/app/apps/workers`; `/app` `root:root` (`a+rX`) |
| `fluxora-analysis-sandbox:step81` | `apps/workers/Dockerfile` (`analysis-sandbox`) | `base` -> `deps` -> `sandbox-deps` -> `analysis-sandbox` | `ENTRYPOINT ["node", "--experimental-strip-types", "src/analyze/sandbox-worker.ts"]` | `/app/apps/workers`; `/app` `root:root` (`a+rX`) |

- **Package Manager Stripping & Yarn Caveat:** All four `runner`/`analysis-sandbox` stages delete `npm`, `npx`, and `corepack` (`rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack`) and create system user/group `fluxora` (`UID 10001`, `GID 10001`, `-H -s /sbin/nologin`). However, final image inspection confirmed that **Yarn `v1.22.22`** (`/opt/yarn-v1.22.22/package.json`) from the `node:24-alpine` base image remains present in the images. The `rm -rf` commands make `npm`, `npx`, and `corepack` unavailable in the final merged filesystem view, but they do not reclaim bytes from the inherited base-image layers; this should not be described as physically purging those files from the image's lower layers or as a base-image size reduction.
- **Shared Base-Image Digest Pinning:**
  - **Pinned Reference:** All three Dockerfiles (`apps/api/Dockerfile`, `apps/web/Dockerfile`, `apps/workers/Dockerfile`) set `ARG NODE_VERSION=24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f` and `FROM node:${NODE_VERSION} AS base`.
  - **Mutable Tag vs. Digest-Pinned Reference:** A tag like `node:24-alpine` is a mutable pointer that upstream maintainers update whenever a new Node.js 24.x patch or Alpine package update is published. A digest-pinned reference (`node:24-alpine@sha256:...`) is content-addressed and immutable, guaranteeing that every build resolves the exact same base manifest until the digest is intentionally bumped.
  - **Multi-Platform Index Digest vs. AMD64 Child Digest:** `sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f` is the multi-platform OCI image-index digest retrieved via `docker buildx imagetools inspect node:24-alpine` (whose `linux/amd64` child manifest is `sha256:315dfd2667ee8871f17e3ff68ceb3712a85c42f50356853103d1d341e7b5fb70`). Pinning the index digest preserves multi-architecture support (`linux/amd64` and `linux/arm64` developer/CI hosts) while still locking each architecture to an immutable child manifest.
  - **Three Dockerfiles, One Base Reference, Four Images:** All downstream stages in `apps/api/Dockerfile`, `apps/web/Dockerfile`, and `apps/workers/Dockerfile` inherit from `base` (`FROM base AS ...`). Because `apps/workers/Dockerfile` defines two separate final runtime targets (`workers` and `analysis-sandbox`), the three Dockerfiles share one pinned `node:24-alpine` base-image reference while producing four distinct application images (`fluxora-api:step81`, `fluxora-web:step81`, `fluxora-workers:step81`, and `fluxora-analysis-sandbox:step81`).

### 3.3 Next.js Standalone & Security Headers
- **`apps/web/next.config.ts`:** Sets `output: "standalone"` and `outputFileTracingRoot: path.resolve(import.meta.dirname, "../..")` so `@vercel/nft` traces `@fluxora/shared-types` and `pnpm` symlinks into `.next/standalone`. Wires `buildSecurityHeaders()` on `/:path*`.
- **`apps/web/src/security/headers.ts` & `headers.test.ts`:**
  - **CSP:** `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`, zero `'unsafe-eval'`. Extracts exact Clerk Frontend API origin from `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` or `NEXT_PUBLIC_CLERK_FRONTEND_API` (fallback `https://*.clerk.accounts.dev`), allows `https://challenges.cloudflare.com` and `https://img.clerk.com`, and scopes `connect-src` to `'self'`, Clerk, and configured API/WS origins. Retains `'unsafe-inline'` in `script-src` (Next.js App Router hydration) and `style-src` (`@xyflow/react`, Clerk inline styles).
  - **HSTS & `upgrade-insecure-requests`:** Gated on `isHttpsDeployment` (`NODE_ENV === "production"` with HTTPS origin or `FLUXORA_ENABLE_HSTS === "true"`), omitting `includeSubDomains` and `preload` until production domain topology is finalized, and preventing local HTTP breakage.
  - **Other Headers:** `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`.

### 3.4 Dependency Upgrades (`next`, `sharp`, `tar`)
- **`next` (`16.3.6` -> `16.5.2`) & `sharp` (`0.35.4` -> `0.35.6`):** Upgraded in `apps/web/package.json` / `pnpm-lock.yaml` to resolve `HIGH,CRITICAL` advisories flagged by earlier Trivy scans. Both upgraded versions were verified inside the built `fluxora-web:step81` image.
- **`tar` (`7.5.22` -> `^8.1.9`):** Upgraded in `apps/workers/package.json` / `pnpm-lock.yaml` to resolve `HIGH` advisories. `apps/workers/src/ingest/package-snapshot.ts` was updated because `tar.c()` in v8 returns a Web `ReadableStream<Uint8Array>` rather than a Node `minipass` stream; bridged via `Readable.fromWeb(...)` into `node:stream/promises` `pipeline(...)` while preserving deterministic gzip header normalization and size/timeout bounds.

---

## 4. Verification Evidence & Exact Scope

### 4.1 Commands Used
- **Workspace static checks & tests:** `pnpm build`, `pnpm lint`, `pnpm lint:evidence`, `pnpm typecheck`, `pnpm --filter @fluxora/web typecheck`, `pnpm --filter @fluxora/web test`.
- **Container builds (Ubuntu 24.04.1 WSL Docker Engine):**
  - `docker build -f apps/api/Dockerfile -t fluxora-api:step81 .`
  - `docker build -f apps/web/Dockerfile -t fluxora-web:step81 .`
  - `docker build -f apps/workers/Dockerfile -t fluxora-workers:step81 .`
  - `docker build -f apps/workers/Dockerfile --target analysis-sandbox -t fluxora-analysis-sandbox:step81 .`
- **Inspections & runtime smoke checks:**
  - Non-root UID check (`id -u` -> `10001`), `docker image inspect` (`NODE_ENV=production`, `PORT=3000`, `HOSTNAME=0.0.0.0`, `NEXT_TELEMETRY_DISABLED=1`), in-image `next@16.5.2` / `sharp@0.35.6` / `/opt/yarn-v1.22.22/package.json` inspection.
  - Web runtime check: `docker run --rm -p 127.0.0.1:3100:3000 -e NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=<dummy> -e CLERK_SECRET_KEY=<dummy> fluxora-web:step81`:
    - `GET /login` -> `HTTP/1.1 307 Temporary Redirect` with `location: /sign-in` (triggered by `apps/web/src/app/login/page.tsx` calling `redirect("/sign-in")`, while `clerkMiddleware()` in `apps/web/src/proxy.ts` sets `x-clerk-auth-status: signed-out` / `x-clerk-auth-reason: dev-browser-missing`) and full security headers (`Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`).
    - `GET /sign-in` -> `HTTP/1.1 200 OK` rendering the Next.js HTML document with the same security headers (`Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`).
    - *Auth boundary:* Using dummy Clerk credentials verifies middleware header/routing behavior and `/sign-in` page rendering only; it does **not** establish live Clerk authentication integration.
  - Sandbox import & representative smoke test: `sandbox-worker.ts` without `@fluxora/db` / `@fluxora/infrastructure` on synthetic TypeScript `stdin` -> `{"ok":true,"result":...}`.
- **Trivy scans:** `trivy image --severity HIGH,CRITICAL ...` and `trivy image --scanners secret --format json ...` across all four images.

### 4.2 Four-Tier Verification Classification

1. **Implemented and Verified:**
   - Workspace `pnpm build`, `pnpm lint`, `pnpm lint:evidence`, `pnpm typecheck`, and `@fluxora/web` Vitest suite (`21` files, `330` tests including `headers.test.ts`).
   - All four Docker images built cleanly in Ubuntu 24.04.1 WSL (`fluxora-api:step81`, `fluxora-web:step81`, `fluxora-workers:step81`, `fluxora-analysis-sandbox:step81`). *(Note: exact per-image `docker images` byte sizes were not recorded in the preserved build logs.)*
   - Non-root execution (`fluxora`, `UID 10001`) verified across all four images.
   - `fluxora-web:step81` inspected for `next@16.5.2`, `sharp@0.35.6`, and env config, and smoke-tested locally with dummy Clerk credentials (`GET /login` -> `HTTP/1.1 307 Temporary Redirect` to `/sign-in`; `GET /sign-in` -> `HTTP/1.1 200 OK` with CSP and security headers; does not establish live Clerk auth).
   - Trivy `--severity HIGH,CRITICAL` returned **0 findings** across all four built images; Trivy `--scanners secret` returned **0 findings** for `fluxora-api:step81`, `fluxora-workers:step81`, `fluxora-analysis-sandbox:step81`, and `fluxora-web:step81`.
     - *Scope caveat:* `0` HIGH/CRITICAL findings does **not** mean `0` LOW/MEDIUM vulnerabilities, and `0` Trivy secret findings is not mathematical proof that no unrecognized secret pattern exists.
     - *Package-manager caveat:* `npm`, `npx`, and `corepack` are removed, but Yarn `v1.22.22` remains in `/opt/yarn-v1.22.22/` from `node:24-alpine`.
2. **Implemented but Not Runtime-Verified:**
   - `fluxora-api:step81` and `fluxora-workers:step81` were built and verified for non-root UID and Trivy scans, **not** booted against live PostgreSQL, Redis/Valkey, S3/MinIO, or Clerk.
   - Runtime kernel/orchestrator isolation flags (`--network=none`, `--read-only`, `--cap-drop=ALL`, resource limits) are not enforced by the Dockerfiles themselves and remain for runtime/Step 82+ enforcement.
3. **Tested Only with a Representative Smoke Test:**
   - `fluxora-analysis-sandbox:step81` verified `@fluxora/db` / `@fluxora/infrastructure` absence and executed a synthetic TypeScript `stdin`/`stdout` payload. This does **not** prove all-language support (e.g., Python repositories are not extracted by current Phase 3 extractors).
4. **Planned or Deferred:**
   - Step 82 (`BrokerAuthProtocol` and enforced sandbox runtime isolation), Step 85 (`/livez`, `/readyz`, graceful `SIGTERM` drain), and Post-Step-96 AWS ECR push and ECS Fargate deployment (`$0.00` AWS spend maintained).

### 4.3 Base-Image Digest Pinning & `CVE-2026-124747` Remediation Re-Validation
After pinning `node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f` across `apps/api/Dockerfile`, `apps/web/Dockerfile`, and `apps/workers/Dockerfile`:
1. **Initial pinned-digest scan:** `docker buildx build --check` passed (`0` warnings), all four images built cleanly, `UID 10001` and smoke checks passed, and Trivy reported `0` `node-pkg` and `0` secret findings, but `3` `HIGH` / `0` `CRITICAL` OS findings (`CVE-2026-124747` in Alpine `3.25.1` `busybox`, `busybox-binsh`, `ssl_client` `1.38.0-r9`, fixed in `>= 1.38.0-r12`).
2. **Targeted BusyBox remediation (`1.38.0-r9` -> `1.38.0-r13`):** Because no newer official `node:24-alpine` digest was available, the pinned digest was retained and `RUN apk add --no-cache --upgrade busybox busybox-binsh ssl_client` was added to the shared `base` stage of all three Dockerfiles (introducing a build-time dependency on Alpine `v3.25/main` for only those three packages while keeping all other base packages pinned). Accordingly, the images have digest-pinned base-image identity and `pnpm-lock.yaml`-pinned application dependencies, whereas those three Alpine packages resolve dynamically at build time (so the builds are not full bit-for-bit reproducible, nor is bit-for-bit reproducibility required by Step 81).
3. **Final re-validation in Ubuntu WSL2 (independently verified in Step 81 final audit):**
   - **Image builds & sizes:** `fluxora-api:step81` (`364MB`), `fluxora-web:step81` (`299MB`), `fluxora-workers:step81` (`468MB`), `fluxora-analysis-sandbox:step81` (`332MB`).
   - **Non-root, BusyBox versions & stripped managers:** All four images verified `uid=10001(fluxora) gid=10001(fluxora)`, `busybox-1.38.0-r13`, `busybox-binsh-1.38.0-r13`, `ssl_client-1.38.0-r13`, zero `.env*` files under `/app`, and no `npm`/`npx`/`corepack` binaries (noting Yarn `v1.22.22` remains in `/opt/yarn-v1.22.22/` from `node:24-alpine`).
   - **Smoke checks:** `fluxora-web:step81` (with dummy Clerk env) returned `HTTP/1.1 307 Temporary Redirect` -> `/sign-in` on `/login` and `HTTP/1.1 200 OK` on `/sign-in` with CSP, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy`; `fluxora-analysis-sandbox:step81` (`--network=none`) returned `{"ok":true,"result":{"phase3":...}}` on a synthetic TypeScript `stdin` payload.
   - **Final Trivy (`0.77.0`, DB `2026-12-18`) scans:** `--severity HIGH,CRITICAL --scanners vuln --exit-code 1` returned **`0` findings** across all four images (`CVE-2026-124747` resolved); `--scanners secret --exit-code 1` returned **`0` findings** across all four images.

---

## 5. Problems Encountered & Resolutions

1. **Windows host missing Docker & Trivy:** Initially recorded as blocked on the Windows host; resolved by executing builds, runtime checks, and Trivy scans inside the local Ubuntu 24.04.1 WSL Docker Engine environment.
2. **Circular import & `@fluxora/db` coupling in sandbox:** Resolved by extracting `@fluxora/evidence` (`packages/evidence`), `projection.ts`, and `analysis.ts`.
3. **`tar` v7 -> v8 breaking stream API:** Resolved by adapting `apps/workers/src/ingest/package-snapshot.ts` to use `Readable.fromWeb(...)` with `pipeline(...)`.
4. **`next` and `sharp` Trivy CVEs:** Resolved by upgrading `next` (`16.5.2`) and `sharp` (`0.35.6`) and verifying inside the rebuilt `fluxora-web:step81` image.
