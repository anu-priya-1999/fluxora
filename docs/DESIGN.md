**\*\*# Fluxora — DESIGN.md\*\***







**\*\*## 1. Purpose\*\***







Fluxora is an AI-powered software digital twin.







It builds a deterministic, queryable, evidence-backed model of a software system from source code, repository history, dependencies, APIs, infrastructure metadata, and later runtime telemetry.







Fluxora provides:







\\- Architecture Explorer







\\- Change-impact / blast-radius analysis







\\- Deterministic scenario simulation







\\- Evidence-backed AI explanations







\\- Architecture Q&A grounded in the software model







Fluxora is deliberately not:







\\- a generic chatbot over GitHub







\\- an AI code-review wrapper







\\- a linter







\\- an APM replacement







The central product principle is:







\\\\> Build a deterministic, evidence-backed software model first. Use AI to explain and reason over verified evidence; never use the LLM as the source of truth.







\\---







**\*\*## 2. Source of Truth\*\***







The detailed architecture package under:







\\\`\\\`\\\`text







docs/architecture/







\\\`\\\`\\\`







is the canonical architectural source of truth.







Canonical documents:







\\\`\\\`\\\`text







00-README.md







01-executive-summary.md







02-product-scope.md







03-architecture-principles.md







04-system-architecture-diagrams.md







05-component-responsibilities.md







06-database-schema.md







07-api-architecture.md







08-event-schema.md







09-ai-architecture.md







10-frontend-architecture.md







11-security-architecture.md







12-testing-strategy.md







13-deployment-architecture.md







14-local-development.md







15-scaling-strategy.md







16-cost-model.md







17-implementation-roadmap.md







18-decision-log.md







19-risks-and-mitigations.md







20-interview-questions.md







21-demo-script.md







22-definition-of-done.md







\\\`\\\`\\\`







\\\`DESIGN.md\\\` is only the compact, living implementation snapshot.







It records:







\\- current implementation state







\\- active engineering constraints







\\- current technology decisions







\\- current development environment







\\- current implementation phase







\\- current next step







When \\\`DESIGN.md\\\` and the canonical architecture package appear to conflict, review the architecture package before changing the design.







\\---







**\*\*## 3. Product Definition\*\***







Fluxora models software relationships such as:







\\\`\\\`\\\`text







Repository







    ↓







Application







    ↓







Package







    ↓







Module







    ↓







Symbol







    ↓







API / Event / Database







    ↓







Consumer







\\\`\\\`\\\`







The model is deterministic, evidence-backed, and queryable.







Fluxora is intended to answer questions such as:







\\- What depends on this function?







\\- What could break if this PR is merged?







\\- What is the blast radius of this change?







\\- What happens if a dependency becomes unavailable?







\\- Why is this component affected?







\\- What evidence supports this conclusion?







\\---







**\*\*## 4. Core Architectural Invariants\*\***







**\*\*### 4.1 Deterministic core\*\***







The following must never depend on an LLM:







\\- dependency graph construction







\\- dependency relationship discovery







\\- graph traversal







\\- blast-radius calculation







\\- simulation propagation







\\- evidence provenance







\\- authorization







\\- tenant isolation







For identical input, deterministic analysis should produce reproducible results.







The deterministic core must remain independently testable without an LLM.







**\*\*### 4.2 AI boundary\*\***







The AI layer may:







\\- explain deterministic findings







\\- narrate impact analysis







\\- narrate simulation results







\\- answer architecture questions using verified context







\\- summarize evidence







\\- provide explicitly labeled suggestions







The AI layer must not:







\\- discover graph truth







\\- decide what depends on what







\\- calculate blast radius







\\- determine simulation propagation







\\- determine authorization







\\- fabricate evidence







\\- mutate the deterministic graph as an authoritative source







The LLM is an explanatory/reasoning layer over verified system facts.







\\---







**\*\*## 5. Evidence Model\*\***







Evidence is a cross-cutting concept.







Relevant user-facing claims should be traceable through:







\\\`\\\`\\\`text







source file







    ↓







symbol







    ↓







relationship







    ↓







analysis run







    ↓







confidence / provenance







\\\`\\\`\\\`







If a deterministic claim cannot be supported by evidence, it should not be presented as a deterministic fact.







\\---







**\*\*## 6. Confidence and Provenance\*\***







Static analysis of JavaScript and TypeScript is inherently incomplete.







Examples include:







\\- dynamic imports







\\- dynamically constructed values







\\- reflection-like patterns







\\- unusual framework behavior







\\- unsupported syntax







Known provenance categories include:







\\\`\\\`\\\`text







static-analysis







inferred







ai-hypothesis







runtime-observed







\\\`\\\`\\\`







These categories must remain distinguishable.







AI hypotheses must not become visually or semantically equivalent to statically established facts.







\\---







**\*\*## 7. Current Implementation Phase\*\***







**\*\*### Phase 1 — Foundation\*\***







The goal of Phase 1 is to establish a deployable software foundation before product-specific code intelligence.







Current progress:







\\\`\\\`\\\`text







Step 1 — Monorepo foundation                         ✅ COMPLETE







Step 2 — PostgreSQL + Organization/User + RLS        ✅ COMPLETE







Step 3 — Clerk authentication + identity mapping     ✅ COMPLETE







Step 4 — Next.js + Clerk auth UI/dashboard            ✅ COMPLETE







Step 5 — Redis + object storage + secrets abstraction ✅ COMPLETE







Step 6 — PostgreSQL job queue + worker harness        ✅ COMPLETE







Step 7 — OpenTelemetry                                ✅ COMPLETE







Step 8 — CI/CD                                        ✅ COMPLETE







Step 9 — Local-dev compose/seed skeleton             ✅ COMPLETE







\\\`\\\`\\\`







Phase 2 progress:







\\\`\\\`\\\`text







Step 10 — GitHub App installation + setup flow       IMPLEMENTED







Step 11 — Repository, RepositorySnapshot, Commit     IMPLEMENTED







Step 12 — Repository ingestion worker                IMPLEMENTED



Step 13 — Repository snapshot storage                ✅ COMPLETE







\\\`\\\`\\\`







Phase 1 includes:







\\- monorepo







\\- PostgreSQL







\\- database migrations







\\- organization/user tenancy foundation







\\- managed authentication boundary







\\- PostgreSQL RLS







\\- Redis abstraction







\\- object storage abstraction







\\- secrets abstraction







\\- job queue







\\- worker harness







\\- observability







\\- CI/CD foundation







\\- local development foundation







Phase 1 does not yet include:







\\- GitHub repository ingestion







\\- AST analysis







\\- dependency graph construction







\\- impact analysis







\\- simulation engine







\\- AI reasoning







\\- runtime telemetry







The implementation roadmap remains the authority for phase boundaries.



Step 10 implementation note: the final GitHub setup completion is a browser-side POST from the Vercel web origin to the Render API. The browser obtains the Clerk session token with \`useAuth().getToken()\`. Because the API is cross-origin from the web host, the GitHub installation endpoint handles \`OPTIONS\` preflight and scoped CORS using the same exact origins listed in \`CLERK_AUTHORIZED_PARTIES\`.



Step 11 implementation note: Fluxora now stores tenant-owned \`repositories\` plus immutable \`repository_snapshots\` and \`commits\` under each repository. Child tables do not carry \`organization_id\`; RLS walks \`Repository → Organization\`. This step does not ingest GitHub trees, mint installation tokens, upload object storage, or add a connect API.



Step 12 implementation note: the worker handles \`repository.ingest\`. It validates \`job.organization_id\` against the repository, mints a short-lived GitHub App installation token from the Step 10 installation row, fetches the GitHub tarball at the resolved commit, and extracts into an isolated temp directory with size, file-count, timeout, path-traversal, and symlink guards. It does not upload to object storage, persist \`RepositorySnapshot\`/\`Commit\` rows, expose a connect API, or push WebSocket progress.



Step 13 implementation note: the worker deterministically packages the Step 12 extracted repository tree as one \`snapshot.tar.gz\`, computes SHA-256 over the final archive bytes, uploads the archive through the existing object-storage abstraction, and persists immutable tenant-scoped \`RepositorySnapshot\` metadata in PostgreSQL. The object key is \`{organizationId}/{repositoryId}/{snapshotId}/snapshot.tar.gz\`. If database persistence fails after object upload, the uploaded object is deleted; partial local archives are also removed. Step 13 does not add the repository connect API, WebSocket progress, AST analysis, graph construction, or AI reasoning.









**\*\*## 8. Current Repository Shape\*\***







\\\`\\\`\\\`text







fluxora/







├── apps/







│   ├── api/







│   ├── web/







│   └── workers/







│







├── packages/







│   ├── db/







│   ├── evidence/







│   ├── infrastructure/







│   ├── observability/







│   └── shared-types/







│







├── docs/







│   └── architecture/







│







├── learning/







├── prompts/







├── .cursor/







├── .observability/







└── package.json







\\\`\\\`\\\`







Mental model:







\\\`\\\`\\\`text







apps     = applications/services that run







packages = reusable internal building blocks







\\\`\\\`\\\`







\\---







**\*\*## 9. Application Boundaries\*\***







**\*\*### \\\`apps/web\\\`\*\***







Responsibilities:







\\- Next.js application







\\- authentication UI







\\- organization dashboard







\\- repository UI







\\- Architecture Explorer







\\- node inspection







\\- PR impact reports







\\- simulation views







\\- architecture Q&A







\\- organization settings







The frontend consumes server state through the API rather than owning backend business rules.







**\*\*### \\\`apps/api\\\`\*\***







Responsibilities:







\\- HTTP API







\\- Clerk authentication boundary







\\- Fluxora authorization / tenant-role checks







\\- resource CRUD







\\- job orchestration







\\- graph reads







\\- impact/simulation result reads







\\- API contracts







The API must not perform heavy repository analysis synchronously.







**\*\*### \\\`apps/workers\\\`\*\***







Responsibilities:







\\- asynchronous jobs







\\- repository ingestion







\\- static analysis







\\- graph construction







\\- impact analysis







\\- simulation







\\- AI reasoning







Workers are designed for retryability and idempotency.







Production may split worker types into separate scalable pools.







Local development may run worker types in a single process.







**\*\*### \\\`packages/db\\\`\*\***







Responsibilities:







\\- database schema







\\- migrations







\\- database access







\\- persistence utilities







\\- transaction helpers







**\*\*### \\\`packages/shared-types\\\`\*\***







Responsibilities:







\\- shared TypeScript types







\\- domain contracts







\\- API contracts







\\- event payload types







\\- schemas shared between applications







**\*\*### \\\`packages/infrastructure\\\`\*\***







Responsibilities:







\\- Redis abstractions and adapters







\\- object-storage abstractions and adapters







\\- secrets abstractions and providers







\\- environment-specific infrastructure boundaries







**\*\*### \\\`packages/observability\\\`\*\***







Responsibilities:







\\- OpenTelemetry SDK configuration







\\- trace, metric, and log signal helpers







\\- OTLP exporter configuration







\\- shared instrumentation boundaries for API and workers







\\- service/resource identity configuration







\\---







**\*\*## 10. Database Strategy\*\***







**\*\*### MVP system of record\*\***







PostgreSQL is the system of record.







PostgreSQL stores:







\\- tenancy data







\\- users







\\- repositories







\\- analysis runs







\\- graph nodes







\\- graph edges







\\- evidence







\\- jobs







\\- impact results







\\- simulation results







\\- AI analysis records







\\- audit data







The dependency graph is modeled in PostgreSQL using relational adjacency structures and bounded-depth traversal.







A dedicated graph database is not part of the MVP architecture.







\\---







**\*\*## 11. Authentication and Tenancy\*\***







Fluxora uses Clerk as the managed authentication provider.







Current responsibility split:







\\\`\\\`\\\`text







GitHub







  ↓







Clerk







  ↓







Authenticated identity







  ↓







Fluxora User + Organization + Role







  ↓







PostgreSQL RLS







\\\`\\\`\\\`







Clerk handles authentication.







Fluxora owns:







\\- Organization







\\- User







\\- roles







\\- organization membership







\\- tenant authorization







PostgreSQL RLS remains the database-level tenant boundary.







Fluxora intentionally does not use Clerk Organizations as the product tenant authority.







\\---







**\*\*## 12. Local / Production Separation\*\***







Local development is optimized for the available hardware.







Production architecture is optimized for:







\\- correctness







\\- isolation







\\- scaling







\\- resilience







\\- deployment







The implementation intentionally supports both local and production adapters without changing application-level contracts.







**\*\*### Redis\*\***







\\\`\\\`\\\`text







Local







→ InMemoryRedisAdapter







Production







→ RedisAdapter







→ real/managed Redis







\\\`\\\`\\\`







**\*\*### Object storage\*\***







\\\`\\\`\\\`text







Local







→ FilesystemObjectStorage







Production







→ S3ObjectStorage







→ AWS S3 / S3-compatible storage







\\\`\\\`\\\`







**\*\*### Secrets\*\***







\\\`\\\`\\\`text







Local







→ EnvSecretsProvider







Production







→ SecretsManagerProvider







→ managed secrets service







\\\`\\\`\\\`







Production adapters are implemented, but production infrastructure is not required to run locally.







\\---







**\*\*## 13. Current Local Development Environment\*\***







Machine constraints:







\\\`\\\`\\\`text







Host OS: Windows 10 Home (64-bit)







Host RAM: 12 GB







Linux environment: Ubuntu 24.04.1 LTS through WSL2







Container runtime: Docker Engine installed inside Ubuntu WSL2







Docker Desktop: Not installed and not required







\\\`\\\`\\\`







Current tooling/environment:







\\\`\\\`\\\`text







Node.js 24.18.0







pnpm 10.34.5







Git







PostgreSQL 18.6







Docker Engine: 29.10.2







Docker Buildx: 0.39.1







Trivy: 0.77.0







\\\`\\\`\\\`







Current PostgreSQL:







\\\`\\\`\\\`text







Host: localhost







Port: 5432







Database: fluxora_dev







\\\`\\\`\\\`







PostgreSQL is currently the required persistent local infrastructure service. Docker Engine and Trivy are available locally inside Ubuntu 24.04.1 LTS (WSL2) without Docker Desktop; the Docker daemon is managed inside WSL2 (and may be started with \`sudo systemctl start docker\` when stopped, rather than running continuously), and Docker CLI commands and Trivy scans are executed from Ubuntu WSL.







Deferred as running local services:







\\\`\\\`\\\`text







Redis server







MinIO / S3-compatible server







MailHog







\\\`\\\`\\\`







The code for production adapters exists without requiring those services to be running locally.







**\*\*### Step 9 local-development bootstrap\*\***







The repository now defines a reproducible local infrastructure recipe plus deterministic database lifecycle commands.







Compose services:







\\\`\\\`\\\`text



postgres



redis



minio



minio-init



\\\`\\\`\\\`







The Compose PostgreSQL service maps:







\\\`\\\`\\\`text



host 5433 → container 5432



\\\`\\\`\\\`







so it can coexist with the native PostgreSQL instance already using \\\`localhost:5432\\\`.







Local database lifecycle commands are:







\\\`\\\`\\\`text



pnpm db:migrate



pnpm db:seed



pnpm db:reset



\\\`\\\`\\\`







\\\`db:seed\\\` creates deterministic local organization/user state through the existing database provisioning path and is safe to rerun.







\\\`db:reset\\\` is destructive and validates that the configured target is clearly the local \\\`fluxora_dev\\\` development database before clearing tenant data.







Step 9 does not add a new SQL migration because the schema remains unchanged.







**\*\*### Step 9 CLI/module lifecycle lesson\*\***







The reset acceptance test initially exposed a runtime bug: \\\`seed.ts\\\` contained a top-level \\\`main()\\\` call. When \\\`reset.ts\\\` imported the reusable seed function, ES module evaluation also executed that top-level call, creating an unexpected second CLI path and resulting in:







\\\`\\\`\\\`text



Called end on pool more than once



\\\`\\\`\\\`







The reusable seed logic and direct CLI entrypoint were separated so \\\`main()\\\` only runs when \\\`seed.ts\\\` is directly executed.







The incident is recorded as a learning/debugging item because it demonstrates module evaluation, top-level side effects, and explicit resource ownership.











\\---







**\*\*## 14. Step 5 Infrastructure Boundary\*\***







The infrastructure package currently contains:







\\\`\\\`\\\`text







packages/infrastructure/







├── src/







│   ├── index.ts







│   │







│   ├── redis/







│   │   ├── client.ts







│   │   ├── in-memory.ts







│   │   ├── node-redis.ts







│   │   └── keys.ts







│   │







│   ├── object-storage/







│   │   ├── client.ts







│   │   ├── filesystem.ts







│   │   ├── s3.ts







│   │   └── paths.ts







│   │







│   └── secrets/







│       ├── client.ts







│       ├── env.ts







│       ├── cached.ts







│       └── aws-secrets-manager.ts







\\\`\\\`\\\`







**\*\*### Redis\*\***







Tenant-scoped key helpers include:







\\\`\\\`\\\`text







organizationRedisKey()







cacheKey()







lockKey()







rateLimitKey()







\\\`\\\`\\\`







Example:







\\\`\\\`\\\`text







org:{organizationId}\\\\:cache:{key}







\\\`\\\`\\\`







**\*\*### Object storage\*\***







Tenant-safe snapshot keys follow:







\\\`\\\`\\\`text







{organizationId}/{repositoryId}/{snapshotId}/{objectName}







\\\`\\\`\\\`







Example:







\\\`\\\`\\\`text







org-123/repo-456/snapshot-789/source/index.ts







\\\`\\\`\\\`







Invalid traversal/path patterns are rejected.







**\*\*### Secrets\*\***







The secrets boundary contains:







\\\`\\\`\\\`text







SecretsClient







EnvSecretsProvider







SecretsManagerProvider







CachedSecretsClient







\\\`\\\`\\\`







Secret caching is short-lived and in memory.







Secrets are never intentionally persisted to disk by the infrastructure package.







\\---







**\*\*## 15. Node 24 Native TypeScript Execution\*\***







Fluxora currently uses two distinct mechanisms:







**\*\*### Type validation\*\***







\\\`\\\`\\\`powershell







tsc --noEmit







\\\`\\\`\\\`







**\*\*### Infrastructure test execution\*\***







\\\`\\\`\\\`powershell







node --experimental-strip-types --test







\\\`\\\`\\\`







Node's strip-only execution supports erasable TypeScript syntax but does not support constructs requiring JavaScript transformation, such as TypeScript parameter properties.







Therefore runtime-tested classes use explicit fields and assignments instead of parameter properties.







This is a runtime execution constraint, not an architectural constraint.







\\---

### Test Runner Migration (node:test to Vitest)

Fluxora workspace test execution was migrated from Node.js built-in `node:test` (`node --experimental-strip-types --test`) to Vitest (`vitest run`).
- Architecture Invariant: The migration is strictly behavioral and test-intent preserving. No production behaviors, database schemas, graph models, WebSocket contracts, or RLS policies were modified.
- Configuration: Standardized root `vitest.config.ts` and per-package configurations with `environment: "node"`, `fileParallelism: false` (to prevent parallel fork worker exhaustion on Windows), and custom timeouts for heavy static analysis runs (`apps/workers`).
- Command: Package test scripts execute `vitest run`, with root `pnpm test` invoking tests across the workspace.

---






**\*\*## 16. Testing Philosophy\*\***







Testing should verify architectural invariants, not merely line coverage.







Important distributed-system tests include:







\\- idempotency







\\- retries







\\- crash recovery







\\- job claiming







\\- lease expiry / stale-worker recovery







\\- duplicate job submission







\\- tenant-scoped behavior







Step 5 local runtime tests cover:







\\- Redis key helpers







\\- Redis set-if-absent







\\- Redis increment







\\- Redis delete







\\- Redis ping







\\- filesystem object storage







\\- object write/read







\\- existence/deletion







\\- path traversal rejection







\\- environment secret lookup







\\- missing-secret handling







\\- secret caching







\\- cache invalidation







Step 6 runtime tests cover:







\\- basic job enqueue/claim







\\- \\\`FOR UPDATE SKIP LOCKED\\\` claim behavior







\\- lease expiry and reclaim







\\- worker ownership validation







\\- successful completion







\\- failure/retry







\\- dead-letter behavior







\\- worker harness success path







\\- worker harness failure path







\\- same-tenant idempotency







\\- cross-tenant idempotency isolation







Real production services are not required for these local tests.







**\*\*## 17. Current Verification\*\***







Step 5 verification completed:







\\\`\\\`\\\`text







pnpm --filter @fluxora/infrastructure typecheck ✅







pnpm --filter @fluxora/infrastructure test       ✅







pnpm typecheck                                   ✅







\\\`\\\`\\\`







Step 6 verification completed:







\\\`\\\`\\\`text







pnpm --filter @fluxora/db typecheck       ✅







pnpm --filter @fluxora/workers typecheck  ✅







pnpm typecheck                            ✅







\\\`\\\`\\\`







Step 6 runtime verification also completed for:







\\\`\\\`\\\`text







basic claim                              ✅







lease expiry / reclaim                   ✅







completion ownership                     ✅







failure / retry / dead-letter            ✅







worker success integration               ✅







worker failure integration               ✅







idempotency within tenant                ✅







idempotency across tenants               ✅







\\\`\\\`\\\`







Step 5 production adapters and Step 6 production deployment behavior have not been exercised against live production infrastructure locally.







Step 7 verification completed:







\\\`\\\`\\\`text







pnpm --filter @fluxora/observability typecheck ✅







pnpm --filter @fluxora/api typecheck            ✅







pnpm --filter @fluxora/workers typecheck       ✅







pnpm typecheck                                  ✅







\\\`\\\`\\\`







Step 7 end-to-end telemetry verification completed with a local OpenTelemetry Collector:







\\\`\\\`\\\`text







Collector OTLP/HTTP receiver on :4318       ✅







Fluxora API startup with OTel               ✅







Dummy endpoint HTTP 200                     ✅







Traces received                             ✅







Metrics received                            ✅







Logs received                               ✅







service.name = @fluxora/api                 ✅







fluxora.telemetry.dummy span                ✅







fluxora.telemetry.dummy.request log         ✅







HTTP request duration metric                ✅







\\\`\\\`\\\`







The local Collector uses the debug exporter for verification. This proves the application-to-Collector telemetry path; a production observability backend is not required for this local acceptance test.







Step 8 local quality verification completed:







\\\`\\\`\\\`text







pnpm lint                                      ✅







pnpm typecheck                                 ✅







pnpm test                                      ✅







7 tests passed, 0 failed                      ✅







pnpm build                                     ✅







Next.js production build                       ✅







\\\`\\\`\\\`







The CI workflow was executed successfully on \\\`main\\\` for both the CI foundation commit and the hosted-runtime commit:







\\\`\\\`\\\`text







CI #1 — 741de67 — passed ✅







CI #2 — 83b6602 — passed ✅







\\\`\\\`\\\`







The deployed frontend was manually smoke-tested on Vercel:







\\\`\\\`\\\`text







homepage renders                              ✅







/sign-in loads                                ✅







Continue with GitHub                          ✅







authenticated landing page                   ✅







/dashboard protected route                   ✅







\\\`\\\`\\\`







The API was prepared for a hosted runtime and verified locally with a Render-like \\\`PORT\\\`:







\\\`\\\`\\\`text







PORT=4100                                       ✅







server binds to 0.0.0.0                         ✅







GET /healthz                                   200 ✅







health response status = ok                    ✅







\\\`\\\`\\\`







Render deployment verification completed:







\\\`\\\`\\\`text







Render service: fluxora-api                   ✅ LIVE







Branch: main                                   ✅







Plan: Free                                     ✅







Region: Singapore                              ✅







Health check: /healthz                         ✅







Auto-deploy: On Commit                         ✅







Hosted PostgreSQL                              ✅







Production environment variables configured   ✅







Hosted /healthz request verified               ✅







\\\`\\\`\\\`







The hosted \\\`/healthz\\\` endpoint performs \\\`SELECT 1\\\`, so the successful response verified both API reachability and API-to-hosted-PostgreSQL connectivity.







Step 8 therefore meets the current implementation acceptance criteria for the CI/CD foundation and hosted frontend/API baseline. Full staging promotion, automated E2E gates, production smoke-test automation, and rollback orchestration remain future hardening work rather than claims of completion in Step 8.







**\*\*## 17.1 Step 9 Verification\*\***







Step 9 local-development verification completed after the reset/seed lifecycle bug was fixed:







\\\`\\\`\\\`text



pnpm db:migrate       ✅ No pending migrations



pnpm db:seed          ✅



pnpm db:seed          ✅ Idempotent / same logical local identity



pnpm db:reset         ✅



pnpm db:seed          ✅ Reset/reseed restored known state



pnpm typecheck        ✅



pnpm lint             ✅



pnpm test             ✅ 7 passed, 0 failed



pnpm build            ✅



\\\`\\\`\\\`







The acceptance test is intentionally broader than typechecking because the Step 9 failure was behavioral rather than type-level: the original implementation was valid TypeScript but had an unintended top-level module side effect during CLI import.







\*\*## 17.2 Step 10 Verification



Step 10 local verification completed after the GitHub App implementation, browser Clerk-token handoff, scoped CORS support, and the associated fixes were completed:



\`\`\`text



pnpm db:migrate       ✅ Applied migration 0008_github_installations.sql



pnpm typecheck        ✅



pnpm lint             ✅



pnpm test             ✅ 30 passed, 0 failed



pnpm build            ✅



\`\`\`



The build output includes:



\`\`\`text



/github/setup        ✅



\`\`\`



Focused Step 10 coverage includes:



\`\`\`text



Web GitHub setup/browser-token tests        ✅

DB installation planning tests              ✅ 4 passed

API GitHub/JWT/security/CORS tests          ✅ 15 passed

Infrastructure existing tests               ✅ 7 passed

\`\`\`



Step 10 is locally verified but is not yet marked fully production-complete. One live hosted smoke test remains:



\`\`\`text



Vercel dashboard

    ↓

GitHub App installation on anu-priya-1999/fluxora

    ↓

/github/setup?installation_id=...&setup_action=install

    ↓

browser Clerk useAuth().getToken()

    ↓

OPTIONS preflight + POST to Render API

    ↓

Clerk verification

    ↓

GitHub installation verification

    ↓

Render PostgreSQL persistence



\`\`\`



The production acceptance test must confirm that the exact Vercel origin is present in the API's \`CLERK_AUTHORIZED_PARTIES\`, CORS allows that origin only, and the installation row is created or replayed idempotently in the hosted PostgreSQL database.



\*\*## 17.3 Step 11 Verification



Step 11 local verification of the Repository / RepositorySnapshot / Commit data model:



\`\`\`text



pnpm db:migrate       ✅ Applied 0010_grant_bootstrap_function_execute.sql and 0011_repositories_snapshots_commits.sql



pnpm typecheck        ✅



pnpm lint             ✅



pnpm test             ✅ 46 passed, 0 failed



pnpm build            ✅



\`\`\`



Local PostgreSQL catalog check confirmed \`repositories\`, \`repository_snapshots\`, and \`commits\` exist with FORCE RLS, expected uniques/FKs/indexes, no \`organization_id\` on child tables, and no UPDATE policy on snapshots or commits.



Focused Step 11 coverage includes:



\`\`\`text



Static 0011 migration contract tests                 ✅

Repository validation unit tests                    ✅

PostgreSQL repository / snapshot / commit / RLS     ✅ (via non-bypass fluxora_rls_test role)



\`\`\`



Step 11 does not ingest repositories. Step 12 is the \`repository.ingest\` worker: load tenant repository and GitHub installation, mint a short-lived installation token, fetch the tree at a ref, and materialize it into an isolated working directory. Object-storage upload, final \`RepositorySnapshot\` persistence, \`POST /api/v1/repositories/connect\`, and WebSocket progress remain Step 13+.



\*\*## 17.4 Step 12 Verification



Step 12 local verification of the repository ingestion worker:



\`\`\`text



pnpm typecheck        ✅



pnpm lint             ✅



pnpm test             ✅ 66 passed, 0 failed (20 of them Step 12 worker tests)



pnpm build            ✅



\`\`\`



Focused Step 12 coverage includes:



\`\`\`text



repository.ingest payload and handler registration   ✅

mocked GitHub token, ref, tarball ingest             ✅

tenant mismatch, needs_reauth, rate-limit, invalid ref ✅

archive path traversal, symlink, size limits, cleanup ✅

JobWorker permanent vs retryable failure             ✅



\`\`\`



Step 12 does not upload snapshots or add a connect API. Those remain Step 13+.



**## 17.5 Step 13 Verification



Step 13 local verification of deterministic snapshot packaging, object-storage persistence, and immutable snapshot metadata:



\`\`\`text



pnpm --filter @fluxora/workers test   ✅ 24 passed, 0 failed



pnpm typecheck                        ✅



pnpm lint                             ✅



pnpm test                             ✅



\`\`\`



Focused Step 13 coverage includes:



\`\`\`text



deterministic snapshot checksum/file contents        ✅
compressed archive-size enforcement + cleanup        ✅
filesystem/S3 storage configuration                  ✅
immutable RepositorySnapshot persistence             ✅
idempotent re-ingestion                              ✅
partial object cleanup on DB persistence failure    ✅



\`\`\`



The final Step 13 artifact is one deterministic \`snapshot.tar.gz\` in object storage plus immutable \`RepositorySnapshot\` metadata in PostgreSQL. The temporary extracted repository remains ephemeral and is cleaned up after processing.




**## 18. Job Architecture — Implemented\*\***







The MVP uses a PostgreSQL-backed job queue and transactional outbox-compatible worker foundation.







Jobs are:







\\- idempotent







\\- retryable







\\- observable







\\- tenant-aware







Every job carries organization context.







Implemented queue capabilities:







\\\`\\\`\\\`text







enqueue







claim







complete







fail







retry







dead-letter







idempotency enforcement







lease-based crash recovery







\\\`\\\`\\\`







The MVP claim mechanism uses PostgreSQL row locking with:







\\\`\\\`\\\`sql







SELECT ... FOR UPDATE SKIP LOCKED







\\\`\\\`\\\`







Worker crashes allow jobs to become claimable again after lease expiry.







Repeated failures eventually route to \\\`dead_letter\\\` rather than retrying forever.







The worker harness dispatches jobs through a typed handler registry and handles success, retryable failure, and dead-letter transitions.







**\*\*## 19. Current Next Implementation Target\*\***







**\*\*### Phase 1 — Step 9 — COMPLETE\*\***







Step 9 established the repeatable local-development foundation.







Implemented:







\\- Docker Compose local-infrastructure recipe for PostgreSQL, Redis, MinIO, and MinIO bucket initialization



\\- deterministic local seed command



\\- guarded destructive reset command



\\- shared environment-loading/local-database validation helper



\\- root-level \\\`db:migrate\\\`, \\\`db:seed\\\`, and \\\`db:reset\\\` scripts







Current low-RAM development mode remains:







\\\`\\\`\\\`text



PostgreSQL → native PostgreSQL 18.6



Redis → in-memory adapter



Object storage → filesystem adapter



API/workers/web → native Node processes



Docker Desktop → not required



\\\`\\\`\\\`







Compose remains the reproducible multi-service environment definition for stronger machines and CI.







Step 9 verification completed:







\\\`\\\`\\\`text



pnpm db:migrate       ✅



pnpm db:seed          ✅



pnpm db:seed          ✅



pnpm db:reset         ✅



pnpm db:seed          ✅



pnpm typecheck        ✅



pnpm lint             ✅



pnpm test             ✅



pnpm build            ✅



\\\`\\\`\\\`







The seed was verified as idempotent because repeated seeding returned the same logical local organization/user.







The reset path initially exposed a PostgreSQL pool lifecycle bug caused by \\\`seed.ts\\\` executing a top-level CLI \\\`main()\\\` when the module was imported by \\\`reset.ts\\\`. The reusable seed logic was separated from direct CLI execution so importing \\\`seed.ts\\\` no longer starts its CLI entrypoint. Reset/reseed then passed cleanly, and the full quality gate was rerun successfully.







\*\*### Post-Step-9 target



The planned AWS production infrastructure migration is intentionally deferred until the core Fluxora implementation is substantially complete. This keeps the current development loop fast and avoids consuming production infrastructure resources before the later production-alignment point.



Step 10 is the GitHub App installation and setup flow. Repository ingestion, snapshots, workers, and webhooks remain later roadmap work.



The next engineering activity is the next canonical Phase 2 roadmap step. AWS production migration is a later deployment-alignment activity, not a prerequisite for continuing the implementation roadmap.



Step 11 adds the \`Repository\`, \`RepositorySnapshot\`, and \`Commit\` tables and tenant-safe data-access modules only. GitHub repository fetching, installation access tokens, and the ingestion worker are Step 12. S3 upload, \`POST /api/v1/repositories/connect\`, and WebSocket progress remain Step 13+.



Step 9 does not introduce a new SQL migration because it does not change database schema; it adds local environment/bootstrap and data-lifecycle tooling.



### Current Phase 2 status



The implementation through Step 13 is now:



\`\`\`text



Step 10 — GitHub App installation + setup flow        IMPLEMENTED

Step 11 — Repository, RepositorySnapshot, Commit      IMPLEMENTED

Step 12 — Repository ingestion worker                 IMPLEMENTED

Step 13 — Repository snapshot storage                 ✅ COMPLETE

Step 14 — Repository connect API/orchestration        ✅ COMPLETE

\`\`\`



Step 13 is verified. The next global implementation target is **Step 14 — repository connect API/orchestration**. AWS production migration remains a later deployment-alignment activity and is not a prerequisite for continuing the roadmap.




**## 20. Security Model\*\***







Repository source code is sensitive and potentially adversarial.







Rules:







\\- never execute customer repository code during static analysis







\\- never treat repository content as trusted instructions







\\- treat repository content reaching the AI layer as untrusted data







\\- never commit secrets







\\- never log secrets







\\- never persist secrets in source files







\\- enforce tenant isolation at multiple layers







Tenant isolation includes:







\\\`\\\`\\\`text







application authorization







        +







PostgreSQL RLS







        +







tenant-scoped jobs







        +







tenant-scoped object-storage paths







        +







tenant-scoped Redis keys







\\\`\\\`\\\`







\\---







**\*\*## 21. Observability — Implemented\*\***







OpenTelemetry is now part of the Phase 1 foundation.







Implemented architecture:







\\\`\\\`\\\`text







API + Workers







     ↓







@fluxora/observability







     ↓







OpenTelemetry SDK







     ↓







Traces / Metrics / Logs







     ↓







OTLP/HTTP







     ↓







OpenTelemetry Collector







\\\`\\\`\\\`







Implemented components include:







\\- shared \\\`@fluxora/observability\\\` package







\\- OTLP trace exporter







\\- OTLP metric exporter







\\- OTLP log exporter







\\- OpenTelemetry HTTP instrumentation







\\- API bootstrap-time telemetry initialization







\\- worker job-processing spans







\\- dummy telemetry endpoint







\\- local Collector configuration for verification







Verified API telemetry includes:







\\\`\\\`\\\`text







fluxora.telemetry.dummy







fluxora.telemetry.dummy.request







http.server.request.duration







\\\`\\\`\\\`







Verified service resource identity:







\\\`\\\`\\\`text







service.name = @fluxora/api







service.version = 0.0.0







deployment.environment.name = development







\\\`\\\`\\\`







Target production observability areas remain:







\\- API latency







\\- ingestion latency







\\- analysis duration







\\- graph size







\\- AI cost/token usage







\\- job failure rate







\\- queue backlog







\\---







**\*\*## 22. CI/CD — Implemented Foundation\*\***







Step 8 established a working CI/CD and hosted-deployment foundation.







**\*\*### 22.1 Continuous Integration\*\***







GitHub Actions workflow:







\\\`\\\`\\\`text







.github/workflows/ci.yml







\\\`\\\`\\\`







Triggers:







\\\`\\\`\\\`yaml







on:







  pull_request:







  push:







    branches: [main]







\\\`\\\`\\\`







Current quality-gate sequence:







\\\`\\\`\\\`text







checkout







  ↓







pnpm 10.34.5







  ↓







Node 24







  ↓







pnpm install --frozen-lockfile







  ↓







pnpm lint







  ↓







pnpm typecheck







  ↓







pnpm test







  ↓







pnpm build







\\\`\\\`\\\`







The CI workflow is intentionally repository-root based because Fluxora is a pnpm workspace and the API/frontend depend on internal workspace packages.







The workflow uses:







\\\`\\\`\\\`text







pnpm/action-setup\\@v4







setup-node\\@v7







\\\`\\\`\\\`







with dependency caching through pnpm.







**\*\*### 22.2 Frontend delivery\*\***







\\\`\\\`\\\`text







GitHub main







   ↓







Vercel







   ↓







apps/web







\\\`\\\`\\\`







The Vercel project uses \\\`apps/web\\\` as its project root. Clerk environment variables are configured in Vercel for the hosted web application.







Hosted smoke verification established that authentication and the protected dashboard work on the deployed frontend.







**\*\*### 22.3 API delivery\*\***







\\\`\\\`\\\`text







GitHub main







   ↓







Render Web Service







   ↓







apps/api







\\\`\\\`\\\`







Current Render configuration:







\\\`\\\`\\\`text







service: fluxora-api







branch: main







runtime: Node







root directory: repository root







region: Singapore







plan: Free







auto-deploy: On Commit







health check: /healthz







\\\`\\\`\\\`







The API intentionally does not have a \\\`build\\\` script in \\\`apps/api/package.json\\\`. It currently executes TypeScript directly with Node's native strip-types runtime.







Therefore the hosted build command is:







\\\`\\\`\\\`text







pnpm install --frozen-lockfile && pnpm db\\\\:migrate && pnpm --filter @fluxora/api typecheck







\\\`\\\`\\\`







and the start command is:







\\\`\\\`\\\`text







pnpm --filter @fluxora/api start







\\\`\\\`\\\`







This keeps database migration, type validation, and runtime startup explicit instead of inventing a compiled \\\`dist/\\\` build that the API does not currently use.







**\*\*### 22.4 Runtime and health model\*\***







The API reads \\\`PORT\\\` with fallback to the local \\\`API_PORT\\\` default and binds to:







\\\`\\\`\\\`text







0.0.0.0







\\\`\\\`\\\`







This is required for the hosted service to receive traffic.







The \\\`/healthz\\\` route is intentionally unauthenticated and performs:







\\\`\\\`\\\`sql







SELECT 1







\\\`\\\`\\\`







before returning:







\\\`\\\`\\\`json







{







  "status": "ok",







  "service": "fluxora-api"







}







\\\`\\\`\\\`







This makes the health check an application-level readiness check rather than a process-only check.







\*\*### 22.5 Production configuration boundary



Local and hosted runtime configuration remain separate:



\`\`\`text



local .env



NODE_ENV=development



Render environment



NODE_ENV=production



\`\`\`



Hosted secrets/configuration are stored in Render environment variables rather than committed to Git.



Current API runtime variables include:



\`\`\`text



DATABASE_URL



CLERK_SECRET_KEY



CLERK_AUTHORIZED_PARTIES



NODE_ENV



\`\`\`



Step 10 adds GitHub App settings. The API host (Render) receives the App id and private key. The web host (Vercel) receives the public App slug, the API origin, and the web origin. Installation ids are not environment variables.



\`\`\`text



GITHUB_APP_ID



GITHUB_APP_PRIVATE_KEY



GITHUB_APP_SLUG



FLUXORA_API_URL



NEXT_PUBLIC_APP_URL



\`\`\`



Current hosted split during Step 10 is:



\`\`\`text



Vercel web

https\://fluxora-rho-cyan.vercel.app



Render API

https\://fluxora-api-6rrz.onrender.com



Render PostgreSQL

hosted database used by the Render API



\`\`\`



Vercel Production web variables are:



\`\`\`text



GITHUB_APP_SLUG=fluxora-software-intelligence



FLUXORA_API_URL=https\://fluxora-api-6rrz.onrender.com



NEXT_PUBLIC_APP_URL=https\://fluxora-rho-cyan.vercel.app



\`\`\`



Render API variables include:



\`\`\`text



DATABASE_URL=\<Render internal PostgreSQL URL>



GITHUB_APP_ID=\<GitHub App ID>



GITHUB_APP_PRIVATE_KEY=\<GitHub App private key>



GITHUB_APP_SLUG=fluxora-software-intelligence



CLERK_AUTHORIZED_PARTIES=https\://fluxora-rho-cyan.vercel.app



\`\`\`



\`CLERK_AUTHORIZED_PARTIES\` is used both by Clerk's \`authorizedParties\` check and by the scoped CORS allowlist for the browser-called GitHub installation endpoint. The exact Vercel origin is required; \`\*\` is not used.



The GitHub App private key is never configured on Vercel.



\`PORT\` is provided by the hosted runtime and is not hard-coded as a production constant.



**### 22.6 Database delivery\*\***







The hosted API uses a hosted PostgreSQL instance rather than the developer's local PostgreSQL at \\\`localhost:5432\\\`.







The local database remains:







\\\`\\\`\\\`text







localhost:5432/fluxora_dev







\\\`\\\`\\\`







The hosted deployment uses the hosted database connection URL through \\\`DATABASE_URL\\\`.







This separation is deliberate:







\\\`\\\`\\\`text







local machine







    ↓







local PostgreSQL







Render







    ↓







hosted PostgreSQL







\\\`\\\`\\\`







A local \\\`localhost\\\` database must not be treated as a production database endpoint.







**\*\*### 22.7 Deployment behavior\*\***







The current Step 8 baseline is:







\\\`\\\`\\\`text







commit to main







     ↓







GitHub Actions quality gates







     ↓







Vercel / Render deployment mechanisms







     ↓







health / smoke verification







\\\`\\\`\\\`







This is a real deployment foundation, but it is not yet the final enterprise promotion system.







Future hardening can add:







\\\`\\\`\\\`text







PR preview E2E gates







staging environment







manual promotion







production smoke tests







automated rollback policy







migration safety gates







worker deployment pipeline







\\\`\\\`\\\`







Those are explicitly future work unless implemented by a later roadmap step.







**\*\*## 23. Learning-First Development\*\***







Fluxora is also a learning and interview project.







The developer should understand:







\\- why the architecture is structured this way







\\- why each storage decision was made







\\- how graph traversal works







\\- how evidence is generated







\\- how idempotency works







\\- how worker failures are handled







\\- how AI is prevented from becoming the source of truth







\\- how trade-offs change at larger scale







Learning notes are maintained separately from the canonical architecture.







The Step 9 learning package includes:







\\\`\\\`\\\`text



learning/notes/8. Personal Learning - Step 9.md



learning/phase-01/step-09-local-dev-compose-seed.md



interviews/2. Step 9 Interview CheatSheet.md



\\\`\\\`\\\`







The Step 10 learning package includes:







\\\`\\\`\\\`text



learning/notes/10. Github App Installation.md



learning/phase-02/step-10-github-app-installation.md



interviews/3. Github App Installation Interview CheatSheet.md



\\\`\\\`\\\`







The Step 11 learning package includes:







\\\`\\\`\\\`text



learning/notes/11. Repository Snapshot Commit Data Model.md



learning/phase-02/step-11-repository-snapshot-commit.md



learning/interviews/4. Step 11 Repository Snapshot Commit Interview CheatSheet.md



\\\`\\\`\\\`







The Step 12 learning package includes:







\\\`\\\`\\\`text



learning/notes/12. Repository Ingestion Worker.md



learning/implementations/phase-02/step-12-repository-ingestion.md



learning/interviews/5. Step 12 Repository Ingestion Worker Interview CheatSheet.md



\\\`\\\`\\\`



The Step 13 learning package includes:



\`\`\`text



learning/notes/13. Repository Snapshot Storage.md



learning/implementations/phase-02/step-13-repository-snapshot-storage.md



learning/interviews/6. Step 13 Repository Snapshot Storage Interview CheatSheet.md



\`\`\`



The master interview guide covering every completed global step through Step 13 is:



\`\`\`text



learning/interviews/0. Fluxora Steps 1-13 Master Interview Guide.md



\`\`\`








The personal learning note covers repeatable local development, migration-vs-seed boundaries, idempotency, reset safety, ES module evaluation, top-level calls, CLI/library separation, PostgreSQL pool ownership, and the debugging incident found during reset verification.







Current private learning structure:







\\\`\\\`\\\`text







learning/







├── concepts/







├── decisions/







├── interviews/







│   └── 4. Step 11 Repository Snapshot Commit Interview CheatSheet.md







│   └── 5. Step 12 Repository Ingestion Worker Interview CheatSheet.md







├── notes/







│   ├── 1. Monorepo & Foundation.md







│   ├── 2. Backend Foundation.md







│   ├── 3. PostgreSQL & DB.md







│   ├── 4. Infrastructure Foundation.md







\\|   ├── 5. PostgreSQL Job Queue, Distributed Workers & Failure&#x20;







\\|   |      Handling







│   ├── 6. OpenTelemetry Observability.md







│   ├── 8. CI-CD and Production Deployment.md



│   └── 8. Personal Learning - Step 9.md







├── 10. Github App Installation.md



├── 11. Repository Snapshot Commit Data Model.md







├── notes/12. Repository Ingestion Worker.md



├── notes/13. Repository Snapshot Storage.md







├── implementations/phase-02/step-12-repository-ingestion.md







├── phase-01/







    ├── step-01-monorepo.md







    ├── step-02-database.md







    ├── step-03-auth.md







    ├── step-04-nextjs-clerk.md







    ├── step-05-infrastructure.md







    ├── step-06-job-queue-worker-harness.md







    ├── step-07-opentelemetry.md







    ├── step-08-ci-cd.md







    └── step-09-local-dev-compose-seed.md







└── phase-02/







    ├── step-10-github-app-installation.md



    └── step-11-repository-snapshot-commit.md







\\\`\\\`\\\`







\\---







**\*\*## 24. Prompt Workflow\*\***







\\\`prompts/\\\` is a private prompt library.







It may contain:







\\- Cursor implementation prompts







\\- debugging prompts







\\- architecture prompts







\\- review prompts







Cursor is an implementation aid, not the architectural owner.







For routine fixes, verification, or straightforward coding, prefer direct implementation rather than spending Cursor tokens unnecessarily.







\\---







**\*\*## 25. Cursor Operating Model\*\***







For meaningful implementation tasks:







1\\\\. Inspect the current repository.







2\\\\. Read the relevant canonical architecture documents.







3\\\\. Plan the smallest coherent change.







4\\\\. Implement.







5\\\\. Verify with appropriate tests/typecheck/build/lint.







6\\\\. Review for unintended changes and architecture violations.







7\\\\. Record the actual result.







Never claim verification that was not actually run.







\\---







**\*\*## 26. Scope Discipline\*\***







When uncertain:







1\\\\. Prefer the canonical architecture package.







2\\\\. Prefer the smallest coherent change.







3\\\\. Prefer deterministic behavior.







4\\\\. Prefer explicit evidence.







5\\\\. Prefer simple infrastructure at MVP scale.







6\\\\. Do not invent requirements.







7\\\\. Do not silently expand scope.







8\\\\. Do not hide uncertainty.







9\\\\. Do not claim tests passed unless they actually passed.







\\---







**\*\*## 27. Step 10 — GitHub App Installation\*\***







Step 10 connects a GitHub App installation to the signed-in Fluxora organization. It does not ingest repositories.







**\*\*### Responsibility split\*\***







Clerk authenticates the person and exposes the GitHub account id from the linked external account.







The GitHub App is a separate credential. Its App ID and private key prove that Fluxora is that App. They do not identify the user.







The installation id identifies one install of that App on one GitHub account. It arrives on the Setup URL query string. It is never hard-coded and it is not an environment variable.







\*\*### Request path



\`\`\`text



Dashboard "Connect GitHub"

        ↓

https\://github.com/apps/{slug}/installations/new

        ↓

GitHub redirects the browser to /github/setup?installation_id=...&setup_action=install|update

        ↓

Next.js server checks Clerk session + validates installation_id/setup_action

        ↓

Client component calls Clerk useAuth().getToken()

        ↓

Browser OPTIONS preflight when Vercel and API are cross-origin

        ↓

Browser POST /api/v1/github/installations

        ↓

Authorization: Bearer \<Clerk session token>

        ↓

API verifies Clerk JWT + linked GitHub providerUserId

        ↓

App JWT (RS256, iss = App ID) → GET /app/installations/{id}

        ↓

account.id must equal the Clerk GitHub user id, and account.type must be User

        ↓

github_installations row under the caller's organization, with RLS



\`\`\`



\`github_installation_id\` is accepted only as a decimal string. A JSON number is rejected so the id is not rounded through \`Number\` before it is stored in PostgreSQL \`bigint\`. Responses keep the same ids as strings. The SQL casts those strings with \`::bigint\` and reads them back with \`::text\`.



**### Persistence and idempotency\*\***







\\\`github_installations\\\` has one row per organization and a globally unique \\\`github_installation_id\\\`. Repeating the same completion returns the existing row with \\\`created: false\\\`. A later install for the same GitHub account refreshes the installation id. A different GitHub account is rejected. Installation access tokens are not created or stored.







RLS policies match the existing tenant tables: \\\`organization_id = fluxora_current_org_id()\\\`, with \\\`ENABLE\\\` and \\\`FORCE ROW LEVEL SECURITY\\\`. Because RLS hides another tenant's row, the global unique index is what stops a second organization from claiming the same installation. A unique violation aborts the current PostgreSQL transaction, so the write runs inside a savepoint, rolls back to that savepoint, and then re-reads the caller's row.







\\\`TRUNCATE organizations CASCADE\\\` in the local reset already removes these rows through the foreign key. No seed installation is created.







**\*\*### Security choices\*\***







The dashboard link only contains the public App slug. The Next.js process loads \\\`GITHUB_APP_SLUG\\\` and \\\`FLUXORA_API_URL\\\` from the environment and does not load the private key. The API signs the JWT and calls GitHub. Logs pass through redaction for PEM blocks, bearer tokens, and JWTs.







The Setup URL is a GET because that is how GitHub redirects the browser. Completion is safe to repeat. The browser session is not trusted to pick an arbitrary installation: the API fetches the installation with the App JWT and requires the installation account to be the same personal GitHub user Clerk already linked. An organization installation is rejected in this step because its account id is the org id, and the App JWT alone does not prove the signed-in user administers that org.







Only organization owners and admins can complete installation.







The web server posts the Clerk session token only to a \\\`FLUXORA_API_URL\\\` that is https, or http on localhost, and that URL must not contain credentials.







**\*\*### Verification status\*\***







Step 10 code and focused tests were added. \\\`pnpm typecheck\\\`, \\\`pnpm lint\\\`, \\\`pnpm test\\\`, \\\`pnpm build\\\`, and \\\`pnpm db:migrate\\\` were not run as part of this change.







**\*\*## 28. Step 11 — Repository, RepositorySnapshot, and Commit\*\***







Step 11 adds the tenant-owned repository metadata model. It does not ingest repository contents.







A \\\`Repository\\\` belongs to an \\\`Organization\\\`. \\\`github_repo_id\\\` is unique per organization so two Fluxora tenants may connect the same public GitHub repository. \\\`connection_status\\\` is \\\`pending | active | needs_reauth | error\\\`.







\\\`RepositorySnapshot\\\` and \\\`Commit\\\` belong to \\\`Repository\\\`. They do not duplicate \\\`organization_id\\\`. Tenant access is enforced by RLS that exists through the parent repository (\\\`fluxora_repository_in_current_tenant\\\`).







A snapshot is not a commit. A commit is git object metadata (sha, author, message, parents). A snapshot is an immutable packaged tree for one commit (\\\`commit_sha\\\`, \\\`ref\\\`, \\\`storage_uri\\\`, file/size stats). File bytes are not stored in PostgreSQL; \\\`storage_uri\\\` is the later object-storage pointer.



Step 13 now materializes that pointer by packaging the extracted repository tree as \\\`snapshot.tar.gz\\\`, storing the archive in object storage, and persisting the final immutable snapshot metadata.







Snapshots are insert-only: unique \\\`(repository_id, commit_sha)\\\`, no UPDATE RLS policy under FORCE RLS, identical replay returns the existing row, a different payload is rejected. Commits are similarly unique on \\\`(repository_id, sha)\\\` and have no UPDATE policy.







Foreign keys use \\\`ON DELETE CASCADE\\\`. Foreign keys do not replace RLS: PostgreSQL FK checks bypass RLS, so child INSERT policies still require the parent repository to be in the current tenant.







Data access lives in \\\`packages/db\\\` (\\\`repository.ts\\\`, \\\`repository-snapshot.ts\\\`, \\\`commit.ts\\\`) using existing \\\`withTenant\\\` session configuration. Local integration tests set \\\`FLUXORA_DATABASE_ROLE=fluxora_rls_test\\\` so \\\`withTenant\\\` runs \\\`SET LOCAL ROLE\\\` as a \\\`NOBYPASSRLS\\\` role; a local superuser would otherwise bypass FORCE RLS. Step 10 GitHub installation code is unchanged.







**\*\*## 29. Step 12 — Repository Ingestion Worker\*\***







Step 12 implements the \\\`repository.ingest\\\` job handler on the existing PostgreSQL job queue and \\\`JobWorker\\\`. It does not add a new queue, object storage upload, snapshot persistence, or a connect API.







The payload is \\\`{ repositoryId, ref, commitSha? }\\\`. \\\`organization_id\\\` stays on the Job. The worker loads the repository with that tenant id before any GitHub call. \\\`commitSha\\\` is optional and is resolved from GitHub for \\\`ref\\\`; when supplied it must match the resolved SHA. Idempotency uses the existing jobs unique \\\`(organization_id, idempotency_key)\\\` with key \\\`repository.ingest:{repositoryId}:{commitSha}\\\`. Retry re-fetches into a new temp directory and does not insert snapshot rows.







GitHub App authentication reuses the Step 10 installation row. The worker mints a GitHub App JWT, then a short-lived installation access token for that operation only. Tokens are not stored. Clerk session tokens are not used. Archive download follows GitHub's tarball redirect without forwarding the installation token to \\\`codeload.github.com\\\`.







Contents are extracted into \\\`os.tmpdir()/fluxora-ingest-\*\\\`. Extraction is bounded (file count, uncompressed bytes, compressed bytes, wall-clock timeout). Path traversal, absolute paths, symlinks, hard links, and device files are permanent security failures. Repository files are never executed, evaluated, or imported.







Failure classification:







\\- GitHub 401/403 (non-rate-limit) or missing installation → \\\`connection_status = needs_reauth\\\`, permanent job failure (no \\\`retryFailedJob\\\`)







\\- rate limit / 5xx / network → retryable via existing \\\`failJob\\\` + \\\`retryFailedJob\\\`







\\- invalid ref / commitSha mismatch / too large / unsafe archive → \\\`connection_status = error\\\`, permanent







\\- unexpected errors → existing JobWorker retry path







Successful Step 12 materialization sets \\\`connection_status = active\\\`. \\\`last_indexed_at\\\` is unchanged. The in-memory result (\\\`workDir\\\`, \\\`commitSha\\\`, file/size stats) is what Step 13 will upload; the handler deletes the temp directory in \\\`finally\\\`.







The worker process entrypoint is \\\`apps/workers/src/run.ts\\\` (\\\`pnpm --filter @fluxora/workers start\\\`). No new deployment topology was added.



Step 13 consumes the successful materialization result and turns it into a durable snapshot. The worker packages the `workDir` deterministically, computes SHA-256, uploads `snapshot.tar.gz` through the object-storage abstraction, persists the immutable `RepositorySnapshot` metadata, and cleans up temporary artifacts. No new queue or retry mechanism is introduced.




---

**\*\*## 30. Step 13 — Repository Snapshot Storage\*\***



Step 13 is the durability boundary between repository ingestion and later code intelligence.



### Purpose



Step 12 produces a temporary extracted repository tree. Step 13 freezes that tree into a reproducible, immutable repository snapshot.



\`\`\`text



Step 12

GitHub

  ↓

safe extraction

  ↓

temporary workDir



Step 13

workDir

  ↓

deterministic packaging

  ↓

snapshot.tar.gz

  ↓

SHA-256

  ↓

object storage

  ↓

RepositorySnapshot metadata in PostgreSQL

  ↓

cleanup



\`\`\`



### Snapshot representation



The current implementation stores **one deterministic \`snapshot.tar.gz\` archive**, not one object per source file.



The archive contains the repository tree. Object storage contains those bytes.



PostgreSQL stores:



\`\`\`text



id

repositoryId

commitSha

ref

storageUri

sha256

fileCount

sizeBytes

createdAt



\`\`\`



### Deterministic packaging



The packaging path:



\- walks the extracted work directory;



\- skips symbolic links;



\- sorts normalized relative paths;



\- enforces file-count limits;



\- creates a portable tar stream;



\- gzip-compresses the stream;



\- normalizes gzip header metadata;



\- enforces the compressed archive-size limit;



\- writes \`snapshot.tar.gz\`;



\- calculates SHA-256 over the exact final archive bytes.



For identical repository contents, the goal is identical snapshot bytes and therefore an identical checksum.



### Object storage boundary



Step 13 reuses the existing object-storage abstraction.



\`\`\`text



Local

  ↓

FilesystemObjectStorage



Production

  ↓

S3ObjectStorage



\`\`\`



The tenant-scoped object key is:



\`\`\`text



{organizationId}/{repositoryId}/{snapshotId}/snapshot.tar.gz



\`\`\`



The database stores the \`storageUri\`; it does not store the archive bytes.



### Immutability and idempotency



Snapshot identity remains governed by the existing \\\`(repository_id, commit_sha)\\\` uniqueness rule.



A successful replay must not replace the existing immutable snapshot object.



If a redundant object is uploaded during an idempotent replay path and the existing immutable row wins, the redundant object is cleaned up.



### Partial-failure handling



Object storage and PostgreSQL do not share one database transaction.



Therefore:



\`\`\`text



object upload succeeds

        ↓

database persistence fails

        ↓

delete uploaded object



\`\`\`



Packaging failures also remove partial archives.



The generated temporary archive is removed after persistence processing.



### Security and trust boundary



Repository content remains untrusted data.



Step 13 does not:

\- execute repository code;

\- import repository modules;

\- run package scripts;

\- invoke an LLM;



It only reads and packages the extracted tree.



Tenant isolation remains defense in depth:



\`\`\`text



Fluxora authorization

        +

tenant-scoped job

        +

PostgreSQL RLS

        +

tenant-scoped object key



\`\`\`



### Verification



Step 13 verification completed with:



\`\`\`text



pnpm --filter @fluxora/workers test   ✅ 24 passed, 0 failed

pnpm typecheck                        ✅

pnpm lint                             ✅

pnpm test                             ✅



\`\`\`



Focused packaging tests verify deterministic checksum/file contents and compressed-size enforcement with cleanup.



### Node 24 implementation lesson



The runtime test command uses Node 24's strip-only TypeScript execution.



Step 13 verification exposed:



\- TypeScript parameter-property syntax that strip-only mode does not transform;



\- an invalid \`pipeline()\` call caused by passing \`undefined\` as an extra stream/options argument.



The final implementation uses explicit class fields and conditional pipeline options.



### Scope boundary



Step 13 does **not** add:



\- \`POST /api/v1/repositories/connect\`;

\- WebSocket ingestion progress;

\- AST or symbol extraction;

\- dependency graph construction;

\- impact analysis;

\- AI reasoning.



Those belong to later roadmap steps.



### Learning and interview references



\`\`\`text



learning/notes/13. Repository Snapshot Storage.md

learning/implementations/phase-02/step-13-repository-snapshot-storage.md

learning/interviews/6. Step 13 Repository Snapshot Storage Interview CheatSheet.md

learning/interviews/0. Fluxora Steps 1-13 Master Interview Guide.md



\`\`\`



The next global implementation target is **Step 14 — repository connect API/orchestration**, which should enqueue the existing \`repository.ingest\` job rather than perform heavy ingestion synchronously.
---

**\*\*## 31. Step 14 — Repository Connect API and Orchestration\*\***

Step 14 adds the synchronous API boundary that starts repository ingestion without performing heavy ingestion inside the HTTP request.

### Endpoint

```text
POST /api/v1/repositories/connect
```

Request:

```json
{
  "github_installation_id": "12345678",
  "repo_full_name": "acme-corp/checkout-service",
  "branch": "main"
}
```

Accepted response:

```text
202 Accepted
```

with:

```json
{
  "repository_id": "...",
  "status": "pending",
  "job_id": "...",
  "ref": "main",
  "commit_sha": "..."
}
```

### Request/HTTP boundary

`apps/api/src/http/repositories.ts` is responsible for:

- request headers and content type;
- Clerk authentication;
- linked GitHub identity resolution;
- tenant/user loading;
- request-body reading;
- stable HTTP error mapping;
- returning the `202` response.

Pure request validation is separated into:

```text
apps/api/src/http/repository-request.ts
```

It owns:

- `REPOSITORY_CONNECT_PATH`;
- route recognition;
- `parseConnectBody`;
- `RequestValidationError`.

This prevents pure request-validation tests from importing the Clerk-dependent HTTP module.

### Repository orchestration

`apps/api/src/repositories/connect.ts` owns the repository connection workflow:

```text
authenticated organization
        ↓
stored GitHub installation
        ↓
installation-id ownership check
        ↓
GitHub repository metadata
        ↓
ref → commit SHA
        ↓
find/create Repository
        ↓
connectionStatus = pending
        ↓
repository.ingest job
```

A requested installation ID is never trusted solely because it arrived in the HTTP body. It must match the installation stored for the authenticated organization.

### GitHub repository client

`apps/api/src/github/repository-client.ts`:

1. creates a short-lived GitHub App JWT;
2. requests a short-lived installation access token;
3. fetches repository metadata;
4. resolves the requested ref to a full commit SHA;
5. classifies GitHub/network failures without exposing raw response bodies.

Repository IDs are preserved as canonical decimal strings so large GitHub IDs are not rounded by JavaScript number conversion before PostgreSQL persistence.

### Repository creation and race handling

Repositories are tenant-scoped by the existing database layer.

The flow is:

```text
get repository by organization + githubRepoId
        ↓
not found
        ↓
create repository
        ↓
unique race?
   ┌────┴────┐
   no        yes
   ↓          ↓
continue   re-read row
```

Existing repositories are reconciled to pending when their metadata or status needs updating before ingestion.

### Job enqueue and idempotency

Step 14 reuses the existing PostgreSQL job queue.

Job type:

```text
repository.ingest
```

Payload:

```json
{
  "repositoryId": "...",
  "ref": "main",
  "commitSha": "..."
}
```

Idempotency key:

```text
repository.ingest:{repositoryId}:{commitSha}
```

The endpoint therefore initiates ingestion for one specific repository state rather than for an unpinned moving branch.

### Error mapping

Stable API mappings include:

```text
github_app_not_configured  → 503
invalid_session            → 401
github_account_required    → 403
github_installation_required → 409
github_installation_mismatch → 403
repository_not_accessible  → 404
invalid_ref                → 422
github_reauth_required     → 409
github_rate_limited        → 503
github_app_misconfigured   → 503
github_unavailable         → 503
```

Raw GitHub error bodies are not returned to the client.

### Scope boundary

Step 14 does not:

- download the repository;
- safely extract GitHub archives;
- package snapshots;
- upload object storage;
- build AST/symbol graphs;
- calculate impact;
- invoke an LLM.

Those responsibilities remain in the asynchronous pipeline established by Steps 12 and 13.

### Commit status

```text
8bc047f feat: add repository connect API
```

Step 14 is complete. The next roadmap work should build on the accepted `repository.ingest` job and preserved repository/snapshot boundary rather than moving ingestion into the HTTP request.

---

**## 32. Step 15 - Repository Indexed Event and WebSocket Push**

Step 15 bridges the asynchronous worker ingestion pipeline with the real-time client experience using a durable outbox event and an authenticated WebSocket push endpoint.

### Event Definition & Outbox

When a repository ingestion run completes successfully (Step 12-14), the worker updates the connection status to `active` and durably emits the `repository.indexed` event:

```text
Event Type: repository.indexed
Schema Version: 1
Idempotency Key: repository.indexed:<repositoryId>:<commitSha>
```

#### Payload Shape
```json
{
  "repositoryId": "<uuid>",
  "snapshotId": "<uuid>",
  "commitSha": "<40-char-sha>",
  "ref": "refs/heads/main"
}
```

The event is persisted to the PostgreSQL `events` table with:
- Row-Level Security (RLS) scoped to `organization_id`;
- Unique constraint `(organization_id, idempotency_key)` preventing duplicate emissions on worker retries;
- PostgreSQL trigger `events_notify_trigger` executing `PERFORM pg_notify('fluxora_events', envelope_json)`.

### API WebSocket Gateway & Listener

`apps/api` listens on the database channel and manages client connections:
- Endpoint: `GET /api/v1/ws` (WebSocket Upgrade);
- Authentication: Clerk session tokens extracted from `Authorization` header, `?token=` query param, or `Sec-WebSocket-Protocol`;
- Connection Registry: `WebSocketHub` groups active connections by `organizationId`;
- Event Dispatch: PostgreSQL notifications on `fluxora_events` are parsed and dispatched strictly to connections belonging to the matching `organization_id`.

### Frontend Handling

The Next.js frontend (`apps/web`):
- Connects to `/api/v1/ws` using the Clerk session token;
- Parses and validates `repository.indexed` envelopes (`handleRepositoryIndexedMessage`);
- Updates the organization dashboard feed in real time.

### Scope Boundary

Step 15 does not:
- introduce Kafka, Redis Pub/Sub, or external message brokers;
- implement failure paths or retry policies (Step 16);
- emit graph or AST analysis events;
- invoke an LLM.

---

**## 33. Step 16 - Ingestion Failure-Path Hardening**

Step 16 hardens the asynchronous ingestion worker pipeline against GitHub API, network, file size, archive corruption, and storage failures by strictly differentiating between permanent failures and retryable transient failures, with bounded exponential backoff.

### Failure Classification & Repository State

1. **Permanent Failures (`retryable = false`)**:
   - **Revoked / Inaccessible GitHub Access**:
     - Codes: `github_auth`
     - Condition: GitHub HTTP 401/403, missing installation, or HTTP 404 on repository lookup.
     - Action: repository status transitioned to `needs_reauth`.
     - Queue: Job is marked `failed` or `dead_letter` without calling `retryFailedJob`.
   - **Invalid Ref**:
     - Code: `invalid_ref`
     - Condition: GitHub HTTP 404 on commit resolution, malformed commit SHA, or payload SHA mismatch.
     - Action: repository status transitioned to `error`.
     - Queue: Job is marked `failed` without calling `retryFailedJob`.
   - **Oversized Repository / Archive**:
     - Code: `repository_too_large`
     - Condition: declared `Content-Length` or actual stream exceeds `maxArchiveBytes`, uncompressed bytes exceed `maxTotalBytes`, or file count exceeds `maxFileCount`.
     - Action: repository status transitioned to `error`.
     - Queue: Job is marked `failed` without calling `retryFailedJob`.
   - **Unsafe Archive & Snapshot Conflict**:
     - Codes: `unsafe_archive`, `snapshot_conflict`
     - Condition: Path traversal (`..`), symlinks/hard links, corrupted headers, or attempted overwrite of immutable snapshot with divergent checksum/metadata.
     - Action: repository status transitioned to `error`.
     - Queue: Job is marked `failed` without calling `retryFailedJob`.

2. **Retryable Failures (`retryable = true`)**:
   - **GitHub Rate Limit**:
     - Code: `github_rate_limit` (HTTP 429 or HTTP 403 with `x-ratelimit-remaining: 0` or `retry-after`).
     - Action: Repository status remains unchanged (e.g. `pending`).
     - Queue: Enqueued for retry via `retryFailedJob`.
   - **Temporary GitHub Outage & Timeouts**:
     - Codes: `github_unavailable`, `timeout` (HTTP >= 500, network errors, fetch abort / execution timeouts).
     - Action: Repository status remains unchanged.
     - Queue: Enqueued for retry via `retryFailedJob`.
   - **Temporary Object Storage Failure**:
     - Code: `object_storage` (Transient S3/filesystem upload or persistence error).
     - Action: Repository status remains unchanged.
     - Queue: Enqueued for retry via `retryFailedJob`.

### Deterministic Exponential Backoff

When retrying failed jobs in `JobWorker`:
- Delay formula:
  $$\text{delay} = \min(\text{baseDelay} \times 2^{\text{attemptCount} - 1}, 300\text{ seconds})$$
- Default base of 5s yields:
  $$5\text{s} \to 10\text{s} \to 20\text{s} \to 40\text{s} \to 80\text{s} \to 160\text{s} \to 300\text{s}$$
- Bounded at 300 seconds (5 minutes).
- Respects existing `maxAttempts` and database dead-letter semantics.

### Scope Boundary

Step 16 does not:
- modify PostgreSQL schema or migrations;
- alter tenant isolation or RLS policies;
- alter Step 15 `repository.indexed` outbox event emission;
- implement AST parsing or symbol extraction (Phase 3);
- invoke an LLM.

---

**## 34. Step 17 - Golden Fixture Repository**

Step 17 establishes ONE real-world open-source repository as Fluxora's canonical golden fixture for deterministic testing, demo preparation, and manual verification across subsequent code-intelligence phases.

### Golden Repository Selection & Pinned Identity

- **Repository Full Name**: `shadcn-ui/taxonomy`
- **Repository URL**: `https://github.com/shadcn-ui/taxonomy`
- **Pinned Commit SHA**: `298a8857c7128a0d121e7f699dfd729f23b3966d`
- **Source Branch**: `refs/heads/main`
- **Fixture Identifier**: `golden-taxonomy-v1`
- **Description**: Open-source Next.js 13+ App Router, React Server Components, and TypeScript reference SaaS application.

### Selection Rationale

1. **Next.js & TypeScript Architecture**: Employs App Router file-based routing (`app/(auth)`, `app/(dashboard)`, `app/(marketing)`, `app/api`), React Server Components, Client Components, and route handlers.
2. **Realistic SaaS Complexity**: Includes Prisma ORM models (`prisma/schema.prisma`), NextAuth.js authentication, Stripe webhook handling, MDX documentation, and custom Tailwind components.
3. **TypeScript Configuration**: Defines `tsconfig.json` with path mapping (`@/*`) and barrel-file exports (`components/ui/*`).
4. **Moderate Size & Determinism**: Comprises 177 files totaling ~2.16 MB uncompressed (~1.15 MB tarball), fitting within Fluxora's ingestion limits (`100MB`) while enabling fast, offline test execution without requiring live GitHub network calls.
5. **Architectural Permanence**: As an archived open-source reference project, the pinned commit `298a8857c7128a0d121e7f699dfd729f23b3966d` will not experience branch movement or upstream history rewrites.

### Storage & Reproducibility

- The fixture source tree resides at `fixtures/golden/taxonomy/` accompanied by `fixtures/golden/manifest.json`.
- The manifest records repository metadata, framework characteristics, file sizes, and SHA-256 digests for every file.
- Excluded from the fixture: `node_modules`, `.next`, `.git`, build caches, and credentials.
- Tests verify fixture integrity, hash matching, and path traversal protection entirely offline.

### Product Scope Clarification

This golden fixture is an internal testing and benchmarking asset. Real Fluxora users will connect and analyze arbitrary GitHub repositories; the golden fixture does not restrict the product's runtime capabilities.

### Scope Boundary

Step 17 does not:
- implement language/framework detection algorithms (Step 18);
- integrate ts-morph or TypeScript Compiler API (Step 19);
- implement import/export dependency extraction (Step 20);
- implement route detection (Step 21);
- implement event pattern or DB-reference detection (Steps 22–23);
- implement tree-sitter or normalizers (Steps 24–25);
- build graph nodes, edges, or evidence rows;
- invoke an LLM.

---

**## 35. Step 18 - Language and Framework Detection**

Step 18 implements deterministic Language and Framework Detection (`docs/architecture/05-component-responsibilities.md §5.2`, `docs/architecture/17-implementation-roadmap.md §Phase 3 Step 1`).

### Purpose and Responsibilities

Given an immutable repository snapshot produced by Fluxora ingestion, the detector statically evaluates file paths, file extensions, and manifest contents to classify:
1. All programming, styling, and markup languages present in the repository (`TypeScript`, `JavaScript`, `JSON`, `CSS`, `HTML`, `Markdown`).
2. Frameworks and runtime tooling present (`Next.js`, `React`, `Node.js`).
3. Primary language and primary framework when determinable.
4. Structured provenance evidence explaining the detection rationale.

### Deterministic Architecture & Safe Invariant

- **Pure Static Analysis**: Operates over snapshot metadata and configuration file text. Does not execute repository code (`eval`, `import()`, or subprocesses) or make network requests.
- **No LLM in Core**: Fulfills Fluxora's invariant of a deterministic core and probabilistic AI edge. Classifications are reproducible and testable.
- **File Normalization**: Maps modern TypeScript/JavaScript dialects (`.mts`, `.cts`, `.tsx`, `.mjs`, `.cjs`, `.jsx`) to canonical language types.
- **Directory Exclusion**: Strictly filters out build outputs, dependencies, and caches (`node_modules`, `.git`, `.next`, `build`, `dist`, `out`, `.turbo`, `.cache`, `coverage`).
- **False-Positive Prevention**: Frameworks require verified package manifests (`package.json`), recognized config files (`next.config.mjs`), or standard project layout structures. Unrelated file names containing keywords do not trigger framework detections.

### Golden Fixture Verification

When evaluated against `shadcn-ui/taxonomy` (the canonical golden fixture), the detector produces:
- Primary Language: `TypeScript`
- Languages: `["CSS", "HTML", "JSON", "JavaScript", "Markdown", "TypeScript"]`
- Primary Framework: `Next.js`
- Frameworks: `["Next.js", "Node.js", "React"]`
- Evidence: Captured package dependencies for `next` and `react`, `next.config.mjs`, and App Router directory structures.

### Scope Boundary

Step 18 does not:
- perform AST parsing or symbol extraction (Step 19);
- integrate ts-morph or the TypeScript Compiler API;
- extract import/export dependency graphs (Step 20);
- detect API routes or Express routers (Step 21);
- detect event publishers or database queries (Steps 22–23);
- run tree-sitter or graph normalizers (Steps 24–25);
- persist GraphNode, GraphEdge, or Evidence database rows (Phase 4);
- invoke an LLM.

---

**## 36. Step 19 - Per-File Symbol Extraction**

Step 19 implements deterministic per-file symbol extraction (`docs/architecture/05-component-responsibilities.md §5.3`, `docs/architecture/17-implementation-roadmap.md §Phase 3 Step 2`).

### Purpose and Responsibilities

Given a repository snapshot, the symbol extractor deterministically discovers all code entities defined within each supported source file (`.ts`, `.tsx`, `.js`, `.jsx`, `.mts`, `.cts`, `.mjs`, `.cjs`):
1. **Functions**: Function declarations (`function foo() {}`) and variable-assigned functions / arrow functions (`const foo = () => {}`).
2. **Classes**: Class declarations (`class Foo {}`) and class expressions (`export default class {}`).
3. **Class Methods**: Methods within classes with parent relationship links (`Foo.bar`), accessibility, and modifiers.
4. **Interfaces**: TypeScript interface declarations (`interface User {}`).
5. **Type Aliases**: TypeScript type aliases (`type Result<T> = ...`).
6. **Enums**: Standard and const enums (`enum Status {}`).
7. **Variables**: Mutable variable declarations (`let`, `var`, and destructuring).
8. **Constants**: Constant declarations (`const` and destructuring bindings).
9. **Export Metadata**: Deterministic export markings (`isExported`, `isDefaultExport`, `exportName`) including separate export clauses (`export { foo }`).

### Deterministic Architecture & Safe Invariants

- **AST Static Analysis**: Employs the TypeScript Compiler API (`ts.createSourceFile`) to parse source files into ASTs without executing customer code.
- **Untrusted Input Guarantee**: Never dynamically imports or evaluates repository code.
- **Fault-Tolerant Parsing**: Syntax errors are captured as structured `RepositorySymbolDiagnostic` records rather than failing or crashing analysis runs.
- **Precise Source Locations**: Tracks 1-based line/column numbers alongside 0-based character offsets for deterministic evidence linking.
- **Strict Directory & File Filtering**: Honors standard ignored directories (`node_modules`, `.git`, `.next`, `build`, `dist`, `out`, `.turbo`, `.cache`, `coverage`) and skips non-code files.

### Scope Boundary

Step 19 does not:
- extract import/export dependency graphs (Step 20);
- resolve module targets or `tsconfig.json` path aliases (Step 20);
- detect Next.js API routes or Express routers (Step 21);
- detect event publishers/subscribers or ORM/database references (Steps 22–23);
- implement tree-sitter fallback parsers (Step 24);
- implement symbol normalizers or barrel-file collapses (Step 25);
- persist GraphNode, GraphEdge, or Evidence database rows (Phase 4);
- invoke an LLM.

---

**## 37. Step 20 - Import/Export Graph Extraction and TypeScript Path-Alias Resolution**

Step 20 implements deterministic import/export graph extraction and TypeScript path-alias resolution (`docs/architecture/05-component-responsibilities.md §5.3`, `docs/architecture/17-implementation-roadmap.md §Phase 3 Step 3`).

### Purpose and Responsibilities

Given an immutable repository snapshot, the module graph extractor deterministically traces inter-module connections across all supported TypeScript/JavaScript source files (`.ts`, `.tsx`, `.js`, `.jsx`, `.mts`, `.cts`, `.mjs`, `.cjs`):
1. **Named Imports**: Extracts named import clauses and specifiers (`import { foo, bar as baz } from "./utils"`).
2. **Default Imports**: Extracts default imports (`import Foo from "./Foo"`).
3. **Namespace Imports**: Extracts wildcard imports (`import * as Utils from "./utils"`).
4. **Side-Effect Imports**: Extracts bare module statements (`import "./setup"`).
5. **Dynamic Imports**: Statically extracts `import("./foo")` and flags computed calls (`import(fn())`) as `unsupported_dynamic`.
6. **CommonJS Require**: Statically extracts `require("./foo")` without executing runtime code.
7. **Re-Exports**: Extracts star (`export * from "./utils"`), namespace (`export * as utils from "./utils"`), and named re-exports (`export { foo } from "./utils"`).
8. **TypeScript Path-Alias Resolution**: Resolves `@/*` and other custom path mappings against `tsconfig.json` `baseUrl` and `paths`.
9. **Extension & Index Resolution**: Deterministically resolves relative imports lacking extensions or pointing to directories (`./components` -> `./components/index.ts`).
10. **Classification & Diagnostics**: Deterministically classifies targets as `internal`, `external`, `unresolved`, or `unsupported_dynamic` and captures parse diagnostics without throwing unhandled exceptions.

### Deterministic Architecture & Safe Invariants

- **Untrusted Input Guarantee**: Customer code is never executed, evaluated, dynamically imported by the runtime, or passed to external package managers.
- **In-Memory Virtual Resolution**: Resolves modules against an in-memory `SnapshotFileMap` using a custom `ts.ModuleResolutionHost`, completely decoupled from network and disk access.
- **Explicit Barrel Relationships**: Preserves barrel re-export edges explicitly (`re_export`). Barrel-file collapsing and normalization is strictly deferred to Step 25.
- **Cross-Platform Determinism**: Normalizes path separators to POSIX slashes and lexicographically sorts all emitted arrays (`filesAnalyzed`, `references`, `internalEdges`, `externalReferences`, `unresolvedReferences`).

### Scope Boundary

Step 20 does not:
- detect Next.js API routes or Express routers (Step 21);
- detect event publishers or subscribers (Step 22);
- detect ORM or database references (Step 23);
- implement tree-sitter fallback parsers (Step 24);
- implement symbol normalizers or barrel-file collapses (Step 25);
- persist GraphNode, GraphEdge, or Evidence database rows (Phase 4);
- invoke an LLM.

---

**## 38. Step 21 - Next.js API Route and Express Router Detection**

Step 21 implements deterministic static detection of Next.js API routes and Express routers (`docs/architecture/05-component-responsibilities.md §5.5`, `docs/architecture/17-implementation-roadmap.md §Phase 3 Step 4`).

### Purpose and Responsibilities

Given an immutable repository snapshot, the route detector deterministically discovers and classifies all HTTP API entrypoints and router instances:
1. **Next.js App Router Route Handlers**: Discovers route handlers in `app/**/route.(ts|tsx|js|jsx)` and extracts exported HTTP method functions (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`).
2. **Next.js Pages Router API Routes**: Discovers API routes in `pages/api/**` and extracts default exported handlers (`export default function handler(req, res)`).
3. **Route Path Derivation**: Deterministically computes public HTTP endpoint paths (e.g. `app/api/posts/[id]/route.ts` -> `/api/posts/[id]`, `pages/api/users.ts` -> `/api/users`).
4. **Express Router Detection**: Detects `express.Router()` and `Router()` invocations when imported from `"express"`, capturing registered routes (`router.get`, `router.post`, etc.) and middleware mounts (`router.use`).
5. **Express App Route Detection**: Detects `app.get`, `app.post`, etc. only when proven to originate from `express()`.
6. **Static Value Extraction**: Statically parses string literals and template literals for paths; dynamic expressions safely fall back to `(unresolved)` without executing code.
7. **False-Positive Prevention**: Strictly excludes frontend page files (`page.tsx`, `layout.tsx`) and arbitrary non-Express objects named `router` or `app`.

### Deterministic Architecture & Safe Invariants

- **Untrusted Input Guarantee**: Customer code is never executed, evaluated, dynamically imported, or run via external processes.
- **AST Provenance Verification**: Uses the TypeScript Compiler API (`ts.createSourceFile`) to verify AST identifier origins and call sites.
- **Reproducible Findings**: Given identical snapshot inputs, route IDs, counts, locations, and evidence are 100% deterministic.
- **Explicit Evidence**: Every detected route and router record carries an explanatory evidence statement detailing why it was classified.

### Scope Boundary

Step 21 does not:
- detect event publishers or subscribers (Step 22);
- detect ORM or database references (Step 23);
- implement tree-sitter fallback parsers (Step 24);
- implement symbol normalizers or barrel-file collapses (Step 25);
- persist GraphNode, GraphEdge, or Evidence database rows (Phase 4);
- invoke an LLM.

---

**## 39. Step 22 - Event Producer and Consumer Pattern Detection**

Step 22 implements deterministic static detection of event producer and consumer patterns (`docs/architecture/05-component-responsibilities.md §5.5`, `docs/architecture/17-implementation-roadmap.md §Phase 3 Step 5`).

### Purpose and Responsibilities

Given an immutable repository snapshot, the event pattern detector statically and deterministically discovers where pub/sub events are emitted and consumed across four initial ecosystems:
1. **Node.js EventEmitter**:
   - Producers: `emitter.emit("event", ...)` and subclassed `this.emit("event", ...)`.
   - Consumers: `emitter.on("event", fn)`, `emitter.once("event", fn)`, `emitter.addListener("event", fn)`.
2. **Redis Pub/Sub**:
   - Producers: `client.publish("channel", ...)`.
   - Consumers: `client.subscribe("channel", fn)`, `client.pSubscribe("pattern", fn)`.
3. **KafkaJS**:
   - Producers: `producer.send({ topic: "..." })`.
   - Consumers: `consumer.subscribe({ topic: "..." })`, `consumer.run({ eachMessage: ... })`, `consumer.run({ eachBatch: ... })`.
4. **RabbitMQ / amqplib**:
   - Producers: `channel.publish(exchange, routingKey, ...)`, `channel.sendToQueue(queue, ...)`.
   - Consumers: `channel.consume(queue, fn)`.
5. **Static Value Extraction**:
   - Statically extracts string literals and no-substitution template literals for event names, topics, channels, and queues.
   - Dynamic, computed, or non-literal expressions safely fall back to `null` with `status: "unresolved"`. Code is never executed.
6. **False-Positive Prevention**:
   - Strictly enforces receiver provenance from known imports (`events`, `redis`, `ioredis`, `kafkajs`, `amqplib`), constructor calls, or factory functions. Arbitrary objects named `socket`, `blog`, `client`, or `channel` without proven provenance are excluded.

### Deterministic Architecture & Safe Invariants

- **Untrusted Input Guarantee**: Customer code is never executed, evaluated, dynamically imported, or run via external processes.
- **AST Provenance Verification**: Uses the TypeScript Compiler API (`ts.createSourceFile`) to verify module imports and variable instantiation bindings before matching call sites.
- **Reproducible Findings**: Given identical snapshot inputs, detected patterns, counts, locations, and IDs are 100% deterministic.
- **Explicit Evidence**: Every detected producer and consumer carries an explanatory evidence statement detailing why it was classified.

### Scope Boundary

Step 22 does not:
- detect ORM or database references (Step 23);
- implement symbol normalizers or barrel-file collapses (Step 25);
- persist GraphNode, GraphEdge, or Evidence database rows (Phase 4);
- link producers and consumers across the graph (Phase 4);
- invoke an LLM.

---

**## 40. Step 23 - Database Reference Detection**

Step 23 implements deterministic static detection of database and ORM references (`docs/architecture/05-component-responsibilities.md §5.5`, `docs/architecture/17-implementation-roadmap.md §Phase 3 Step 6`).

### Purpose and Responsibilities

Given an immutable repository snapshot, the database reference detector statically and deterministically discovers where database operations occur across four initial ORM ecosystems:
1. **Prisma**:
   - Model operations: `prisma.<model>.findMany`, `findUnique`, `findFirst`, `create`, `createMany`, `update`, `updateMany`, `delete`, `deleteMany`, `upsert`.
   - Raw queries & transactions: `$queryRaw`, `$queryRawUnsafe`, `$executeRaw`, `$executeRawUnsafe`, `$transaction`.
2. **Drizzle ORM**:
   - Query builder shapes: `select().from(table)`, `insert(table)`, `update(table)`, `delete(table)`.
   - Relational query shapes: `db.query.<table>.findMany`, `db.query.<table>.findFirst`.
3. **TypeORM**:
   - Repository patterns: `getRepository(Entity).find`, `save`, `insert`, `update`, `delete`, `remove`, `userRepo.find`, `userRepo.save`.
   - Entity Manager patterns: `manager.find(Entity, ...)`, `manager.save(Entity, ...)`, `manager.insert(Entity, ...)`, `manager.update(Entity, ...)`.
4. **Sequelize**:
   - Model patterns: `User.findAll`, `User.findOne`, `User.findByPk`, `User.create`, `User.bulkCreate`, `User.update`, `User.destroy`, `User.upsert`.

### Operation Taxonomy

All detected calls are mapped into a unified operation taxonomy:
- `read`: Query and fetch operations (`findMany`, `findUnique`, `select`, `findAll`, `findOne`, `findByPk`).
- `insert`: Entity and row insertions (`create`, `createMany`, `insert`, `save`, `bulkCreate`).
- `update`: Mutation and update calls (`update`, `updateMany`).
- `delete`: Removal operations (`delete`, `deleteMany`, `remove`, `destroy`).
- `upsert`: Atomic create-or-update calls (`upsert`).
- `query`: Raw database query evaluations (`$queryRaw`, `$queryRawUnsafe`).
- `execute`: Raw command executions (`$executeRaw`, `$executeRawUnsafe`).
- `transaction`: Transaction block boundaries (`$transaction`).

### Provenance & False-Positive Prevention

- **Strict In-File Provenance Verification**: Calls are evaluated against in-file ORM provenance scopes built from top-level imports (`@prisma/client`, `drizzle-orm`, `typeorm`, `sequelize`), CommonJS requires, class declarations (`extends Model`, `extends BaseEntity`, `@Entity()`), and client variable bindings (`new PrismaClient()`, `drizzle()`, `getRepository(User)`).
- **False-Positive Elimination**: Unproven calls like `foo.findMany()`, `file.save()`, `element.create()`, or `user.update()` on arbitrary objects without ORM provenance are strictly excluded.

### Static Resource Name Resolution

- Model, table, or entity names are extracted as `resourceName` with `status: "resolved"` when statically knowable (string literals, identifier names, or no-substitution template literals).
- Dynamic or computed resource expressions (e.g. `prisma[dynamicModel].findMany()`) resolve to `resourceName: null` with `status: "unresolved"`.
- Raw queries (`$queryRaw`, `$executeRaw`) set `resourceName: null` with `status: "resolved"`.

### Deterministic Architecture & Safe Invariants

- **Untrusted Input Guarantee**: Customer code is never executed, evaluated, dynamically imported, or run via external processes. No database connections are opened.
- **AST Provenance Verification**: Uses TypeScript Compiler API (`ts.createSourceFile`) to verify bindings and call sites.
- **Reproducible Findings**: Output reference lists, IDs, source locations, and counts are 100% deterministic across runs.

### Scope Boundary

Step 23 does not:
- implement tree-sitter fallback parsers (Step 24);
- implement symbol normalizers or barrel-file collapses (Step 25);
- persist GraphNode, GraphEdge, or Evidence database rows (Phase 4);
- build graph edges or graph database relationships;
- invoke an LLM.

---

**## 41. Step 24 - Tree-sitter Fallback Pass**

Step 24 implements a WebAssembly Tree-sitter-based fallback parsing pass for source files that are outside the primary TypeScript Compiler API scope or cannot be parsed safely by the primary parser (`docs/architecture/05-component-responsibilities.md §5.2`, `docs/architecture/17-implementation-roadmap.md §Phase 3 Step 7`).

### Purpose and Responsibilities

The Tree-sitter fallback pass complements the existing compiler-based analysis pipeline:
1. **Primary Parser Rule**: If the primary TypeScript Compiler API can parse a TS/JS file, Fluxora keeps using the compiler API. Tree-sitter NEVER replaces or duplicates successful TS/JS parsing.
2. **Non-TS/JS Scope**: Non-TypeScript/JavaScript files recognized by Fluxora (JSON, CSS, HTML, Markdown) are parsed via Tree-sitter / static AST fallback.
3. **Primary Parse Failure Fallback**: If primary parsing fails or encounters critical syntax errors on a supported TS/JS file, Tree-sitter provides a fault-tolerant syntax fallback pass.

### Architecture & Parser Abstraction

- Located in `apps/workers/src/tree-sitter/` (`parser.ts`, `languages.ts`, `result.ts`).
- Uses `web-tree-sitter` with precompiled WASM grammars from `tree-sitter-wasms`.
- Maintains a cached, reusable parser and WASM language grammar instance pool.
- Exposes generic syntax information: root node type, node counts, source ranges (1-based line/col, 0-based offset), and generic structural units (`json_property`, `css_rule`, `html_element`, `markdown_heading`, `code_block`).

### Fallback Decision Path

The decision logic (`evaluateFallbackDecision`) enforces:
1. File path ignored directory check (`node_modules`, `.next`, `dist`, etc. -> skipped/unparsed).
2. Language determination via extension mapping. Unsupported extensions return `language: "unsupported"` safely.
3. TS/JS files with `primaryParserSucceeded === true` -> return `parserUsed: "compiler-primary"`, `usedFallback: false`.
4. Non-TS/JS supported files or failed TS/JS files -> execute Tree-sitter fallback pass.

### Malformed Source Tolerance & Diagnostics

- Malformed input never throws or crashes ingestion workers.
- Captures Tree-sitter error nodes (`ERROR`, `isError`) and records structured, deterministic diagnostics.
- Returns partial syntax trees and structural units when available.
- All diagnostics and structural units are deterministically sorted by line/column and character offsets.

### Security Invariants

- Strictly static analysis.
- WebAssembly isolation.
- Target repository code is never executed, dynamically imported, or evaluated.
- No network connections, process spawning, or database calls.

### Scope Boundary

Step 24 does not:
- normalize symbols or resolve barrel files (Step 25);
- merge cross-detector results into graph entities (Step 25/26);
- create database tables or persist `GraphNode` / `GraphEdge` / `Evidence` records (Phase 4);
- invoke an LLM.

---

**## 42. Step 25 - Normalization**

Step 25 implements the Phase 3 Normalizer engine (`docs/architecture/05-component-responsibilities.md §5.7`, `docs/architecture/17-implementation-roadmap.md §Phase 3 Step 8`).

### Purpose and Responsibilities

The Normalizer takes raw detector outputs produced across Steps 18–24 (language detection, per-file symbol extraction, import/export graph extraction, API route detection, event pattern detection, database reference detection, and tree-sitter fallback parsing) and produces a canonical, deterministic representation (`RepositoryNormalizedResult`).

The primary responsibilities are:
1. **Barrel-File / Re-Export Resolution**: Traverses static re-export relationships (`export { foo } from "./foo"`, `export * from "./users"`, `export { a as b }`, etc.) extracted in Step 20 to resolve re-exported names and aliases to their underlying canonical symbol declarations.
2. **Symbol Deduplication**: Ensures multiple barrel references or alias re-exports point to a single canonical symbol declaration without collapsing distinct declarations that share names across different files or locations.
3. **Canonical Identity Generation**: Computes stable, deterministic IDs for symbols (`sym:${file}#${kind}:${parent ? parent + "." : ""}${name}:${offset}`), module edges, routes, event patterns, database references, and unresolved references.
4. **Cycle Safety**: Bounds re-export graph traversal to prevent infinite recursion, recording cycle status deterministically when cycles (`a.ts <-> b.ts`) exist.
5. **Cross-Detector Symbol Linkage**: Connects API routes, event producers/consumers, and database references to their corresponding canonical symbol declarations in the repository snapshot when static evidence is present.
6. **Deterministic Ordering**: Sorts all output collections (`symbols`, `exportResolutions`, `moduleEdges`, `routes`, `events`, `databaseReferences`, `unresolved`, `diagnostics`) using explicit alphanumeric comparison keys to guarantee 100% reproducible analysis output across runs.
7. **Provenance & Evidence Preservation**: Maintains source detector provenance (`step-19-symbols`, `step-20-modules`, etc.) and original IDs without erasing context.

### Data Contracts

Shared normalizer contracts are defined in `packages/shared-types/src/normalized.ts`:
- `RepositoryNormalizerInput`: Input container accepting raw detector outputs.
- `NormalizedSymbol`: Canonical symbol representation with aliases and provenance.
- `NormalizedAlias`: Record of an export alias or re-export alias pointing to a canonical symbol declaration.
- `NormalizedExportResolution`: Resolution result for re-exported names (`"resolved" | "unresolved" | "ambiguous" | "cyclic"`).
- `NormalizedModuleEdge`: Normalized module dependency edge with linked symbol IDs.
- `NormalizedRoute`: Normalized API route with linked canonical symbol ID.
- `NormalizedEventPattern`: Normalized event pattern with linked canonical symbol ID.
- `NormalizedDatabaseReference`: Normalized database reference with linked canonical symbol ID.
- `NormalizedUnresolvedReference`: Explicit record of unresolved module specifiers, ambiguous exports, or cyclic re-exports.
- `NormalizedDiagnostic`: Unified diagnostic entry from all underlying detector passes.
- `NormalizerStatistics`: Deterministic metrics summary.
- `RepositoryNormalizedResult`: Complete deterministic result model.

### Pure Invariants & Security Safeguards

- **Immutability**: The Normalizer is a pure function (`normalizeAnalysis`). Raw detector inputs are never mutated in place.
- **No LLM Dependence**: Re-export resolution, symbol deduplication, and linkage are 100% static and deterministic.
- **No Code Execution**: Resolution relies solely on static AST module graphs and tsconfig path alias information extracted in Step 20. Customer code is never executed, evaluated, or imported.
- **Cycle & Depth Bounds**: Recursion depth is capped at 100 hops, and visited re-export keys (`file:exportName`) prevent infinite loops on cyclic barrel graphs.

### Scope Boundary

Step 25 does NOT:
- run the full Phase 3 pipeline end-to-end verification (Step 26);
- create database tables or persist `GraphNode` / `GraphEdge` / `Evidence` records (Phase 4);
- build graph builder persistence engines or graph traversal APIs (Phase 4);
- invoke an LLM.

**## 43. Step 26 - Full Phase 3 Golden-Fixture Pipeline Verification**

Step 26 implements the final verification milestone of Phase 3 (`docs/architecture/05-component-responsibilities.md §5.7`, `docs/architecture/17-implementation-roadmap.md §Phase 3 Step 9`).

### Architecture & Pipeline Orchestrator

Step 26 defines the reusable internal pipeline orchestrator `runPhase3Pipeline` in `apps/workers/src/pipeline/phase3.ts`, orchestrating Steps 18–25 sequentially over a repository snapshot:

1. **Step 18 — Stack Detection**: Detects languages (TypeScript, JavaScript, JSON, CSS, Markdown) and frameworks (Next.js, React, Node.js).
2. **Step 19 — Per-File AST Symbol Extraction**: Extracts functions, classes, interfaces, types, and variables.
3. **Step 20 — Import/Export Module Graph**: Extracts module edges and resolves `tsconfig.json` path aliases (`@/*`).
4. **Step 21 — API Route & Express Router Detection**: Identifies Next.js App Router HTTP handlers and Express router mounts.
5. **Step 22 — Event Pattern Detection**: Detects pub/sub event method shapes (EventEmitter, Redis, KafkaJS, RabbitMQ).
6. **Step 23 — Database Reference Detection**: Detects ORM/database interaction points (Prisma, Drizzle, TypeORM, Sequelize).
7. **Step 24 — Tree-sitter Fallback Pass**: Executes WebAssembly Tree-sitter parsing for non-TS/JS files.
8. **Step 25 — Normalization**: Dedupes symbols, resolves barrel file re-export chains, assigns canonical IDs (`sym:...`, `edge:...`), and aggregates diagnostics.

### Verification against Golden Fixture (`shadcn-ui/taxonomy`)

The pipeline was executed and validated against the production golden fixture repository (`shadcn-ui/taxonomy`), verifying extracted claims against actual source evidence:
- **Representative Symbols**: `db` (`lib/db.ts`), `siteConfig` (`config/site.ts`), `GET` (`app/api/posts/route.ts`).
- **Representative Module Edges**: `app/api/posts/route.ts` -> `lib/db.ts`, `app/layout.tsx` -> `config/site.ts`, `components/user-auth-form.tsx` -> `lib/validations/auth.ts`.
- **Representative Routes**: `/api/posts` (`GET`, `POST`), `/api/og` (`GET`).
- **Determinism**: Repeated execution yields identical canonical IDs, ordering, and summary counts across platforms.

### Scope Boundary & Phase 4 Transition

Step 26 does NOT:
- persist `GraphNode` / `GraphEdge` / `Evidence` records to PostgreSQL (Phase 4 Step 1 & 2);
- build graph traversal APIs or graph query endpoints (Phase 4 Step 4 & 5);
- invoke AI or LLM models (Phase 9).

With Global Step 26 complete, **Phase 3 — Code Intelligence is 100% complete** and ready for Phase 4 graph persistence.

---

**## 44. Step 27 - Graph Storage — GraphNode, GraphEdge, and Evidence Persistence**

Step 27 implements the relational database persistence layer for Fluxora's code knowledge graph (`docs/architecture/05-component-responsibilities.md §5.8`, `docs/architecture/17-implementation-roadmap.md §Phase 4 Step 1`).

### Purpose and Data Model

Step 27 creates four core database tables in `packages/db/migrations/0014_graph_storage.sql`:

1. **`analysis_runs`**: Parent execution scope for graph analysis of a `RepositorySnapshot`.
2. **`graph_nodes`**: Persists canonical graph entities (modules, symbols, functions, routes, databases, services).
3. **`graph_edges`**: Persists directed relationships between nodes within an `analysis_run` (`IMPORTS`, `CALLS`, `EXPOSES_ROUTE`, `READS_TABLE`).
4. **`evidence`**: Persists code provenance records (file paths, line/column ranges, symbol IDs, relationship explanations).

### Conceptual Data-Flow Diagram

```
Repository / Snapshot / Analysis scope
                  ↓
              AnalysisRun
            /             \
      GraphNode  ------->  GraphEdge
          ↓                   ↓
       Evidence  <-------  Evidence
```

### Multi-Tenant Isolation & Row-Level Security (RLS)

- **Strict Tenant Boundaries**: All tables enforce PostgreSQL Row-Level Security (RLS).
- **RLS Helper Functions**: `fluxora_snapshot_in_current_tenant(snapshot_id)` and `fluxora_analysis_run_in_current_tenant(analysis_run_id)` verify that `repositories.organization_id = fluxora_current_org_id()`.
- **Recursion-Free Policies**: Policies on `analysis_runs` evaluate `fluxora_snapshot_in_current_tenant(snapshot_id)` directly on its foreign key column to eliminate RLS policy recursion loops.
- **Cross-Tenant Prevention**: Cross-tenant reads, inserts, updates, and deletes are denied at the database layer.

### Referential Integrity & Uniqueness Constraints

- **Composite Foreign Keys**: `graph_edges` uses composite foreign keys `FOREIGN KEY (source_node_id, analysis_run_id) REFERENCES graph_nodes (id, analysis_run_id)` to guarantee at the database level that an edge can ONLY connect nodes belonging to the exact same analysis run and tenant.
- **Node Deduplication**: `UNIQUE (analysis_run_id, canonical_id)` prevents duplicate canonical nodes per analysis run.
- **Edge Deduplication**: `UNIQUE (analysis_run_id, source_node_id, target_node_id, edge_type)` prevents duplicate edges of the same type between identical nodes within a run.

### Scope Boundary

Step 27 is **storage only**. It does NOT:
- construct graph nodes or edges from Phase 3 AST outputs (Step 28);
- perform recursive graph traversal CTE queries (Step 29);
- expose graph query API endpoints (Step 30);
- generate graph diffs across snapshots (Step 31);
- publish `graph.updated` WebSocket events (Step 32);
- process LLM/AI explanations or speculative summaries.

---

**## 45. Step 28 - Graph Builder — Transforming Normalized Intelligence into Graph Storage**

Step 28 implements the Graph Builder component (`docs/architecture/05-component-responsibilities.md §5.7`, `docs/architecture/17-implementation-roadmap.md §Phase 4 Step 2`).

### Architecture & Conceptual Flow

The Graph Builder transforms the normalized, deduplicated Phase 3 code-intelligence result (`RepositoryNormalizedResult`) into structured `GraphNode`, `GraphEdge`, and `Evidence` records created by Step 27.

```
Phase 3 Normalized Output
            │
            ▼
      Graph Builder (Projection & Validation)
            │
      ┌─────┼─────┐
      ▼     ▼     ▼
    Nodes  Edges Evidence
      │     │     │
      └─────┼─────┘
            ▼
   PostgreSQL (withTenant Transaction)
```

### Pure Graph Projection & Endpoint Invariants

- **Decoupled Projection Layer**: `buildGraphProjection` performs in-memory node, edge, and evidence projection without database calls, enabling instant unit testing.
- **Node Classification**:
  - `symbols` $\rightarrow$ `GraphNodeType = "symbol"` (preserves canonical symbol IDs `sym:...`).
  - `modules` $\rightarrow$ `GraphNodeType = "module"` (`mod:${filePath}`).
  - `routes` $\rightarrow$ `GraphNodeType = "api"` (`route:...`).
  - `events` $\rightarrow$ `GraphNodeType = "event"` (`event:...`).
  - `databaseReferences` $\rightarrow$ `GraphNodeType = "database"` (`db:...`).
- **Endpoint Verification**: Every directed edge requires both source and target nodes to exist in the generated node map. If an edge endpoint is missing or unresolvable, the edge is safely rejected and counted in `statistics.rejectedEdgesCount`.
- **Non-Fabrication**: Unresolved Phase 3 specifiers or references (`normalizedResult.unresolved`) remain unresolved. Fake nodes or dangling edges are never created.

### Deterministic Identifiers & Idempotency

- **Deterministic UUID Generation**: Primary keys (`id`) are derived deterministically using SHA-256 hashes (`generateDeterministicUuid`).
- **Deterministic Ordering**: Output nodes, edges, and evidence arrays are sorted lexicographically ASC before returning or persisting.
- **Idempotency**: Running `buildAndPersistGraph` twice on the same snapshot produces identical IDs and uses `ON CONFLICT (...) DO UPDATE` in PostgreSQL, preventing duplicate records.

### Atomic Transactions & RLS Isolation

- **Atomic Transactions**: `persistGraphBuild` executes all node, edge, and evidence insertions within a single `withTenant` PostgreSQL transaction block.
- **All-or-Nothing Rollback**: Any error or constraint failure triggers a database `ROLLBACK`, guaranteeing zero partial graph data.
- **RLS Enforced**: All records inherit `analysis_run_id` and pass `fluxora_analysis_run_in_current_tenant` RLS validation.

### Scope Boundary

Step 28 does NOT:
- expose graph query or traversal API endpoints (Step 29/30);
- generate graph diffs across snapshot runs (Step 31);
- publish `graph.updated` WebSocket events (Step 32);
- perform golden graph verification as a separate roadmap step (Step 33);
- invoke LLM/AI reasoning.

---

## 46. Phase 4 Step 29 Architecture — Evidence Writer & CI Evidence Lint

Step 29 implements the Evidence Writer abstraction and static CI Evidence Lint (`docs/architecture/05-component-responsibilities.md §5.7`, `docs/architecture/12-testing-strategy.md §12.1`, `docs/architecture/17-implementation-roadmap.md §Phase 4 Step 3`).

### Architecture & Data Flow

Every structural conclusion in Fluxora (graph nodes and graph edges) must have corresponding Evidence records preserving exact source provenance. Step 29 introduces `EvidenceWriter` as an explicit architectural component and enforces its usage via static AST analysis in CI.

```
                  Phase 3 Normalized Intelligence
                                 │
                                 ▼
                 Graph Builder Projection Layer
                                 │
           ┌─────────────────────┴─────────────────────┐
           ▼                                           ▼
      Graph Nodes                               Evidence Writer
      & Graph Edges                         (createNodeEvidence /
           │                                 createEdgeEvidence)
           └─────────────────────┬─────────────────────┘
                                 │
                                 ▼
                     persistGraphBuild Transaction
                        (PostgreSQL withTenant)
                                 │
           ┌─────────────────────┼─────────────────────┐
           ▼                     ▼                     ▼
      graph_nodes           graph_edges             evidence
     (ON CONFLICT)         (ON CONFLICT)         (ON CONFLICT)
```

### Evidence Writer Responsibilities (`EvidenceWriter`)

- **Deterministic Identity (`generateEvidenceId`)**: Evidence UUID primary keys are derived deterministically using SHA-256:
  `${analysisRunId}:evidence:${subjectType}:${subjectId}:${filePath}:${relationshipDescription}`
- **Validation (`assertEvidenceInput`)**: Validates UUID formats, 1-based line/column numbers (`lineStart >= 1`, `lineEnd >= lineStart`), confidence bounds (`0.0 <= confidence <= 1.0`), and non-empty string attributes.
- **Non-Fabrication**: Unresolved relationships or missing source maps retain `null` for `symbolId`, `lineStart`, `columnStart`, etc. Source locations are never fabricated.
- **Single & Batch Database Persistence**: `writeEvidence`, `writeEvidenceBatch`, and `writeEvidenceBatchTx` write evidence records using `ON CONFLICT (id) DO UPDATE` to guarantee idempotency.

### CI Evidence Lint (`verifyGraphWritePaths`)

- **Static AST Inspection**: Uses TypeScript Compiler API (`ts.createSourceFile`) to inspect graph-write implementation files (`packages/db/src/repositories/graph.ts` and `apps/workers/src/builder/graph-builder.ts`) without requiring a live database.
- **Architectural Invariant Enforcement**: Asserts that every function performing graph node or edge creation/persistence explicitly invokes `EvidenceWriter`.
- **CI Gate**: Executed via `pnpm lint:evidence` in `.github/workflows/ci.yml`.

### Scope Boundary

Step 29 does NOT:
- implement bounded-depth recursive CTE queries (Step 30);
- expose `POST /api/v1/graph/query` (Step 30);
- compute graph diffs or publish `graph.updated` events (Step 31/32);
- implement Phase 5 UI visualization or Phase 9 AI reasoning.

---

## 47. Phase 4 Step 30 Architecture — Bounded-Depth Recursive-CTE Graph Traversal

Step 30 implements Bounded-Depth Recursive-CTE Graph Traversal as a reusable internal query function (`traverseGraph`) in `@fluxora/db` (`docs/architecture/05-component-responsibilities.md §5.9`, `docs/architecture/06-database-schema.md §6.1`, `docs/architecture/17-implementation-roadmap.md §Phase 4 Step 4`).

### Architecture & Conceptual Flow

`traverseGraph` provides tenant-isolated, analysis-run scoped, bounded-depth graph exploration over PostgreSQL using a recursive Common Table Expression (`WITH RECURSIVE`).

```
                   Graph Traversal Request
            (orgId, analysisRunId, startNodeId, maxDepth)
                               │
                               ▼
            Validation & Hard Cap Enforcement (maxDepth <= 20)
                               │
                               ▼
                   PostgreSQL withTenant Session
                     (app.current_org_id set)
                               │
                               ▼
                  PostgreSQL Recursive CTE (WITH RECURSIVE)
         ┌─────────────────────┴─────────────────────┐
         ▼                                           ▼
   Anchor Member                              Recursive Member
(startNode at depth 0)                     (joins edges & target nodes)
         │                                           │
         └─────────────────────┬─────────────────────┘
                               │
                       Cycle Check (WHERE NOT (next_node.id::text = ANY(t.path)))
                       Depth Check (WHERE t.depth < maxDepth)
                               │
                               ▼
               Shortest Path & Distinct Node Selection
            (ROW_NUMBER() OVER (PARTITION BY node_id ORDER BY depth ASC))
                               │
                               ▼
                      Evidence Collection
          (queries evidence for traversed nodes & edges)
                               │
                               ▼
                    GraphTraversalResult
         (startNode, nodes[], edges[], maxDepthReached, evidence[])
```

### Core Invariants & Security Safeguards

1. **Deterministic Core**: Graph reachability calculations are purely structural and 100% deterministic, depending only on graph records and query options (`docs/architecture/03-architecture-principles.md §P1`).
2. **Server-Side Hard Depth Cap**: Validation enforces `0 <= maxDepth <= 20` (`HARD_MAX_TRAVERSAL_DEPTH`), preventing runaway recursion or client-driven denial of service. Inside PostgreSQL, `WHERE t.depth < maxDepth` halts recursion at `maxDepth`.
3. **Cycle Prevention**: Each CTE iteration maintains a path array (`ARRAY[n.id::text]`). The recursive member checks `WHERE NOT (next_node.id::text = ANY(t.path))`, pruning cyclic graph paths (`n5 -> n6 -> n7 -> n5`).
4. **Shortest Path & Fan-In Deduplication**: Uses `ROW_NUMBER() OVER (PARTITION BY node_id ORDER BY depth ASC, path::text ASC) WHERE rn = 1` to collapse multiple paths to the same node while preserving minimum depth and deterministic path ordering.
5. **Multi-Tenancy & RLS Isolation**: All traversal operations execute within `withTenant(pool, organizationId, ...)` and explicitly filter on `analysis_run_id = $2::uuid` across all CTE queries.
6. **Parameterized SQL**: All query values use parameterized SQL placeholders (`$1, $2, $3...`). Raw user values are never interpolated into SQL strings.
7. **Evidence Preservation**: Associated `evidence` records for traversed nodes and edges are retrieved without altering or fabricating source provenance.

### Scope Boundary & Next Roadmap Item

Step 30 does NOT:
- expose `POST /api/v1/graph/query` HTTP API endpoints (Step 31);
- compute graph diffs or publish `graph.updated` WebSocket events (Step 32);
- implement Phase 5 UI visualization or Phase 9 AI reasoning.

---

## 48. Phase 4 Step 31 Architecture — Graph Query API (POST /api/v1/graph/query)

Step 31 implements the public HTTP boundary for graph queries: `POST /api/v1/graph/query` (`docs/architecture/07-api-architecture.md §7.2`, `docs/architecture/17-implementation-roadmap.md §Phase 4 Step 5`).

### Architecture & Conceptual Flow

`handleGraphQuery` exposes the deterministic, bounded-depth recursive-CTE graph traversal functionality implemented in Step 30 (`traverseGraph`) to authenticated API consumers while isolating internal database concerns.

```
                      Client HTTP Request
                POST /api/v1/graph/query
                           │
                           ▼
                 Content-Type Validation
                (must be application/json)
                           │
                           ▼
                 Bearer JWT Authentication
                (Clerk verifyToken + Identity)
                           │
                           ▼
                  Tenant Derivation
             (organizationId from auth session)
                           │
                           ▼
                 Request Body Validation
          (analysisRunId, startNodeId, direction,
           maxDepth, edgeTypes, nodeTypes, minConfidence)
                           │
                           ▼
                 Direction Mapping
         (downstream -> outgoing, upstream -> incoming)
                           │
                           ▼
               Repository Traversal (Step 30)
                 traverseGraph(pool, options)
                           │
                           ▼
                 Response Formatting
        (Deterministic confidence filtering,
         internal-to-public mapping, evidence linking)
                           │
                           ▼
                    JSON Response (200)
         { nodes: [...], edges: [...], truncated: false }
```

### Core Invariants & Security Safeguards

1. **Authentication & Tenant Derivation**: The tenant `organization_id` is strictly derived from the authenticated Clerk GitHub session and user record. Request bodies attempting to specify `organization_id` or `organizationId` are explicitly rejected with HTTP 400 (`invalid_request`).
2. **Direction Mapping**:
   - `"downstream"` → mapped to internal `"outgoing"` traversal.
   - `"upstream"` → mapped to internal `"incoming"` traversal.
   - `"both"` → mapped to internal `"both"` traversal.
3. **Hard Depth Cap Enforcement**: `max_depth` enforces `0 <= max_depth <= 20` (`HARD_MAX_TRAVERSAL_DEPTH`). Values exceeding 20 or non-integers are rejected with HTTP 400 (`invalid_traversal_options`).
4. **Deterministic Confidence Filtering**: If `min_confidence` is provided, nodes and edges below the threshold are pruned deterministically, along with any dangling edges or orphaned evidence.
5. **Read-Only Guarantee**: The endpoint is strictly read-only and performs zero writes or mutations against `graph_nodes`, `graph_edges`, or `evidence`.
6. **Safe Public Error Contract**: Follows Fluxora's standard error format `{ "error": { "code": "...", "message": "..." } }`. Missing or cross-tenant start nodes return HTTP 404 (`start_node_not_found`) without leaking cross-tenant existence.

### Scope Boundary & Next Roadmap Item

Step 31 does NOT:
- generate graph diffs across snapshot runs (Step 32);
- publish `graph.updated` WebSocket events (Step 32);
- perform golden graph verification as a separate roadmap step (Step 33);
- implement Phase 5 UI visualization or Phase 9 AI reasoning.

With Global Step 31 complete, the next official Phase 4 roadmap item is **Step 32: Implement `graph.updated` event + diff summary computation**.

---

## 49. Phase 4 Step 32 Architecture — Graph Update Event Emission & Diff Summary

Step 32 implements deterministic graph diff summary computation and transactional `graph.updated` event emission (`docs/architecture/08-events-and-async-architecture.md §8.1`, `docs/architecture/17-implementation-roadmap.md §Phase 4 Step 6`).

### Architecture & Conceptual Flow

When repository ingestion produces an updated graph representation, `persistGraphBuild` computes the structural diff between the previous analysis run graph state and the newly projected graph state. The diff is calculated deterministically in memory, linked to the `graph.updated` domain event payload, and persisted to the transactional outbox (`events` table) within the same `withTenant` PostgreSQL transaction. Once committed, PostgreSQL `LISTEN/NOTIFY` pushes the event envelope to listening WebSocket clients scoped to the tenant organization.

```
   Worker: buildAndPersistGraph(input, options)
                     │
                     ▼
       withTenant(pool, organizationId) Transaction (Step 28 + Step 32)
                     │
       ┌─────────────┴─────────────────────────┐
       │ 1. Resolve prior graph state          │
       │    (getGraphStateForAnalysisRunTx)    │
       │                                       │
       │ 2. Compute deterministic diff         │
       │    computeGraphDiff(previous, current)│
       │                                       │
       │ 3. Persist nodes, edges, evidence     │
       │    (EvidenceWriter AST-enforced)      │
       │                                       │
       │ 4. Insert outbox event                │
       │    events.insert(graph.updated)       │
       └─────────────┬─────────────────────────┘
                     │ COMMIT
                     ▼
         PostgreSQL Trigger: fluxora_notify_event()
                     │ NOTIFY fluxora_events
                     ▼
         API Gateway Event Listener (LISTEN)
                     │
                     ▼
         WebSocket Server (apps/api/src/ws/server.ts)
                     │
                     ▼
      Authenticated Tenant WS Clients
      { type: "event", event: { type: "graph.updated", payload: { ... } } }
```

### Core Invariants & Security Safeguards

1. **Deterministic In-Memory Diff Engine**: `computeGraphDiff(previous, current)` compares nodes by canonical ID and edges by `(sourceNodeId, targetNodeId, edgeType)`. Metadata is recursively sorted before serialization (`canonicalStringify`) to eliminate JSON key ordering differences. Added, removed, and changed items are deterministically sorted.
2. **Transactional Outbox Guarantee**: Graph nodes, edges, evidence, and the `graph.updated` event row are written in the exact same `withTenant` transaction. If graph writes fail or roll back, no event is committed or broadcast.
3. **Idempotency**: The event uses a deterministic `idempotency_key = graph:updated:<analysisRunId>:<previousAnalysisRunId|initial>`, preventing duplicate outbox event generation on re-runs.
4. **Strict Multi-Tenant Isolation**: State queries set `app.current_organization_id` under RLS and enforce defensive SQL assertions (`AND fluxora_analysis_run_in_current_tenant(analysis_run_id)`). WebSocket dispatch checks client organization membership before broadcasting.
5. **No Database Row Leakage**: The public event payload contains only domain-safe fields (`nodeType`, `name`, `path`, `confidence`, `metadata`, `provenance`). Internal table columns and sensitive credentials are never exposed.

### Scope Boundary & Next Roadmap Item

Step 32 does NOT:
- perform golden fixture graph verification as a standalone roadmap step (Step 33);
- implement React Flow or interactive visual canvas components (Phase 5);
- calculate PR blast radius or change impact traversal (Phase 6);
- generate natural language explanations or LLM summaries (Phase 9).

With Global Step 32 complete, the next official Phase 4 roadmap item is **Step 33: Golden graph verification (end-to-end fixture: TypeScript repo -> full graph in DB)**.

---

## Global Step 33 — Golden Fixture Graph Verification

### Overview & Objective

Global Step 33 establishes the end-to-end integration and verification gate for the complete code intelligence to relational graph persistence pipeline (`docs/architecture/17-implementation-roadmap.md §Phase 4 Step 7`).

Step 33 takes the multi-file canonical fixture (`packages/db/src/fixtures/taxonomy`), runs it through Phase 3 AST extraction and normalization, executes the Graph Builder (`buildAndPersistGraph`), persists the resulting nodes, edges, and evidence to PostgreSQL under Row-Level Security, and reads the entire state back using production repository APIs to assert canonical contracts.

### End-to-End Pipeline Data Flow

```
[ Golden Fixture: taxonomy ]
           │
           ▼
[ Step 18–26: runNormalizedAnalysisPipeline ]
           │
           ▼
[ Step 28: buildAndPersistGraph ]
           │
           ├── withTenant Transaction
           │     ├── EvidenceWriter.createNodeEvidence (graph_nodes + evidence)
           │     ├── EvidenceWriter.createEdgeEvidence (graph_edges + evidence)
           │     └── Step 32 Diff Engine (events table outbox)
           ▼ COMMIT
[ PostgreSQL: graph_nodes, graph_edges, evidence, events ]
           │
           ▼ Production Repositories (listGraphNodes, listGraphEdges, etc.)
[ Step 33 Canonical Contract Verification Suite (apps/workers/src/pipeline/golden-graph.test.ts) ]
```

### Canonical Contracts Verified

1. **Canonical GraphNodes Contract**:
   - Asserts 490 total nodes: 367 `symbol`, 118 `module`, 5 `api`.
   - Asserts canonical ID formats: `mod:<path>`, `sym:<path>#<name>:<line>`, `route:<path>#<handler>:<method>:<path>:<line>`.
   - Asserts uniqueness: zero duplicate canonical IDs within the analysis run.
2. **Canonical GraphEdges Contract**:
   - Asserts 888 total edges: 511 `IMPORTS`, 372 `RESOLVES_TO`, 5 `EXPOSES_ROUTE`.
   - Asserts valid directionality (`IMPORTS` module->module, `EXPOSES_ROUTE` module->route).
   - Asserts complete referential integrity with zero dangling endpoints.
3. **Evidence Provenance Contract**:
   - Asserts 1378 total evidence records (490 node evidence + 888 edge evidence).
   - Asserts valid file paths, confidence scores of 1.0, and positive 1-based start coordinates.
4. **Determinism & Idempotency Contract**:
   - Asserts that re-running graph construction on identical source code produces identical nodes and edges.
   - Asserts that repeated persistence does not create duplicate graph records.
5. **Tenant and Analysis-Run Isolation Contract**:
   - Asserts that PostgreSQL Row-Level Security (RLS) completely isolates Organization A's graph from Organization B.
   - Asserts that separate analysis runs within the same organization do not cross-contaminate.
6. **Meaningful Negative Assertions**:
   - Asserts the absence of non-existent files (`services/billing.ts`), phantom symbols, and synthetic routes.
7. **Step 30 Recursive-CTE Traversal Smoke Test**:
   - Asserts that bounded-depth CTE graph traversal successfully navigates module, symbol, and route chains on the persisted golden graph.

### Architectural Hardening & Bug Fixes Discovered

1. **Multi-line Evidence Coordinate Validation**: Fixed `EvidenceWriter` coordinate checks and database check constraint `0015_evidence_coordinates_constraint.sql` to support tokens where `column_end < column_start` across multi-line declarations.
2. **PostgreSQL NOTIFY Payload Limit**: Added database migration `0016_event_notify_payload_truncation.sql` ensuring event notifications exceeding 7500 bytes send a summary envelope to prevent PostgreSQL `pg_notify` 8000-byte errors, while preserving full durable payloads in the `events` table.

### Scope Boundary & Next Roadmap Item

Step 33 does NOT:
- Implement Global Step 34 (Phase 4 completion review & transition);
- Implement React Flow, visual graph layout, or web canvas UI (Phase 5);
- Implement PR change-impact traversal or GitHub webhooks (Phase 6);
- Implement AI reasoning or natural language summaries (Phase 9).

With Global Step 33 complete, the roadmap advances to **Global Step 34: React Flow Graph Canvas + Node Renderers**.

---

## Global Step 34 — React Flow Graph Canvas + Node Renderers

### Overview & Objective

Global Step 34 initiates Phase 5 (Architecture UI) by integrating `@xyflow/react` (React Flow) into `apps/web` and delivering the deterministic graph canvas and per-node-type rendering foundation.

The primary objective is to bridge the deterministic graph contracts verified in Phase 4 (`GraphNode`, `GraphEdge`, and `GraphQueryResponse`) to an interactive React Flow diagram without introducing duplicate graph logic, random IDs, or client-side dependency inference.

### Component Architecture & Data Flow

```
   ┌──────────────────────────────────────────────────────────────┐
   │ Fluxora Backend (Steps 27–33)                                │
   │ Deterministic Graph State (PostgreSQL + RLS + EvidenceWriter)│
   └──────────────────────────────┬───────────────────────────────┘
                                  │ POST /api/v1/graph/query (Step 31)
                                  ▼
   ┌──────────────────────────────────────────────────────────────┐
   │ Graph Query Response / Domain Graph                          │
   │ { nodes: GraphQueryResponseNode[], edges: ... }              │
   └──────────────────────────────┬───────────────────────────────┘
                                  │
                                  ▼
               mapDomainGraphToFlow(inputNodes, inputEdges)
                                  │
                                  ▼
   ┌──────────────────────────────────────────────────────────────┐
   │ React Flow Model                                             │
   │ - nodes: Node<FluxoraNodeData>[] (deterministic layout)      │
   │ - edges: Edge[] (stroke, labels, animation)                  │
   └──────────────────────────────┬───────────────────────────────┘
                                  │
                                  ▼
   ┌──────────────────────────────────────────────────────────────┐
   │ GraphCanvas Component ("use client")                        │
   │ ┌──────────────────────────────────────────────────────────┐ │
   │ │ ReactFlow Viewport (Pan, Zoom, FitView)                  │ │
   │ │  ├─ NodeRenderer (per-node-type styling & handles)       │ │
   │ │  ├─ Background (Dots pattern)                            │ │
   │ │  └─ Controls (Zoom in / out / reset)                     │ │
   │ └──────────────────────────────────────────────────────────┘ │
   └──────────────────────────────────────────────────────────────┘
```

### Core Invariants Preserved

1. **Deterministic Core vs. UI Projection**:
   The frontend canvas never invents graph relationships, synthesizes phantom nodes, or calculates change propagation. The UI is strictly a presentational consumer of server-verified graph records.
2. **Stable Node & Edge Identity**:
   Domain IDs (`canonical_id` / `canonicalId`, node `id`, edge `id`) are preserved 1:1. Render keys and React Flow identifiers are never generated using `Date.now()`, `Math.random()`, or client UUIDs.
3. **Decoupled Data Fetching**:
   `GraphCanvas` and `NodeRenderer` contain zero `fetch` or React Query calls. State fetching remains the responsibility of route and container components.
4. **Per-Node-Type Visual Differentiation**:
   All 8 domain node categories (`application`, `service`, `package`, `module`, `symbol`, `api`, `event`, `database`) are visually distinct through tokens in `node-styles.ts`, while maintaining uniform handle positions, depth markers, path displays, and confidence indicators.
5. **Resilient Graph Mapping**:
   `mapDomainGraphToFlow` handles empty graphs, preserves source/target mappings, filters dangling edges pointing to non-existent nodes, and computes deterministic grid positions without external physics.

### Scope Boundary & Next Roadmap Item

Step 34 does NOT:
- Implement `/repositories/[repoId]/explorer` route or page layout (Step 35);
- Implement API data fetching or React Query query hooks (Step 35);
- Implement `NodeInspectorPanel` or `EvidenceTrail` (Step 36);
- Implement `GraphFilters` (Step 37);
- Implement clustering / level-of-detail pre-aggregation (Step 38);
- Implement live WebSocket invalidation (Step 39);
- Implement change-mode or simulation-mode overlays (Phase 6 / Phase 8).

With Global Step 34 complete, the next official Phase 5 roadmap item is **Step 35: Architecture Explorer Route (`/repositories/[repoId]/explorer`) + API Fetching via `POST /graph/query`**.


---

## Global Step 35 — Architecture Explorer Route & Graph API Fetching

### Overview & Objective

Global Step 35 connects the Next.js frontend to the backend graph query engine by implementing the dedicated Architecture Explorer route (`/repositories/[repoId]/explorer`). The route resolves the repository's analysis context, executes authenticated graph queries against `POST /api/v1/graph/query` (Step 31), maps the resulting `GraphQueryResponse` into React Flow primitives, and mounts the presentational `GraphCanvas` (Step 34).

### Component Architecture & Data Flow

```
  ┌─────────────────────────────────────────────────────────────┐
  │ Browser / Next.js Route Navigation                          │
  │ /repositories/[repoId]/explorer?analysis_run_id=...&start_node_id=...│
  └──────────────────────────────┬──────────────────────────────┘
                                 │
                                 ▼
  ┌─────────────────────────────────────────────────────────────┐
  │ Server Component (page.tsx)                                 │
  │ - Enforces Clerk auth() session                             │
  │ - Resolves repository & analysis run context                │
  │ - Renders empty/not-ready state if analysis context missing │
  │ - Hands off apiUrl and context to Client Boundary           │
  └──────────────────────────────┬──────────────────────────────┘
                                 │
                                 ▼
  ┌─────────────────────────────────────────────────────────────┐
  │ Client Component (ArchitectureExplorerClient)               │
  │ - Retrieves Clerk JWT token via useAuth().getToken()        │
  │ - Issues POST /api/v1/graph/query (Never sends org_id)      │
  │ - Handles loading, empty, and error states                  │
  │ - Transforms GraphQueryResponse via mapDomainGraphToFlow()   │
  └──────────────────────────────┬──────────────────────────────┘
                                 │
                                 ▼
  ┌─────────────────────────────────────────────────────────────┐
  │ Presentational Canvas (Step 34 GraphCanvas)                 │
  │ - Zero network logic                                        │
  │ - Renders interactive React Flow graph deterministically     │
  └─────────────────────────────────────────────────────────────┘
```

### Core Invariants Preserved

1. **Frontend Does Not Own the DB Boundary**:
   The frontend application (`apps/web`) communicates with the backend exclusively via HTTP API contracts. `apps/web` does not import `@fluxora/db`, execute SQL queries, or manage database connection pools.
2. **Backend Derives Tenancy**:
   `POST /api/v1/graph/query` receives a Bearer JWT token from Clerk. The client never supplies `organization_id` or `organizationId` in request bodies or query parameters. The API server derives tenant isolation deterministically from verified authentication tokens and scopes transactions using Row-Level Security (RLS).
3. **Deterministic Core vs. UI Projection**:
   The frontend performs zero graph traversal, cycle detection, or relationship derivation. All nodes, edges, types, confidence values, and depth measurements are returned by the backend's bounded recursive CTE traversal (Step 30/31).
4. **Decoupled Architecture**:
   `GraphCanvas` remains strictly presentational and reusable across future visualization features (e.g., simulation, impact diffs). Data fetching, error handling, and route-level state live entirely in the route container.
5. **Robust State Handling**:
   - **Loading State**: Accessible spinner/indicator during API query execution.
   - **Not Ready / Empty State**: Clear explanation when no completed analysis run or start node is specified, rather than fabricating a graph.
   - **Error State**: Safe error presentation without leaking authentication secrets or server internals.

### Scope Boundary & Next Roadmap Item

Step 35 does NOT:
- Implement `NodeInspectorPanel` or `EvidenceTrail` (Step 36);
- Implement `GraphFilters` (Step 37);
- Implement clustering / level-of-detail pre-aggregation (Step 38);
- Implement live WebSocket invalidation or `graph.updated` cache handling (Step 39);
- Implement change-mode, simulation-mode, or AI explanation overlays (Phase 6 / Phase 8);
- Introduce any database or PostgreSQL dependencies into `apps/web`.

With Global Step 35 complete, the next official Phase 5 roadmap item is **Step 36: Node Inspector Panel & Evidence Trail (selection state, node details, source coordinates, file links)**.

---

## Global Step 36 — Node Inspector Panel & Evidence Trail

### Overview & Objective

Global Step 36 extends the Architecture Explorer (`/repositories/[repoId]/explorer`) by introducing interactive node selection, the `NodeInspectorPanel`, and the `EvidenceTrail`. When an engineer selects any node in the React Flow canvas, the right-side inspector renders the node's architectural properties, metadata, and verified source code evidence trail linking the node directly to its concrete AST declarations.

All node properties and evidence records originate strictly from the backend's existing `GraphQueryResponse` (`POST /api/v1/graph/query`). No secondary network queries or database operations are executed.

### Component Architecture & Data Flow

```
   ┌─────────────────────────────────────────────────────────────┐
   │ Backend Engine (POST /api/v1/graph/query)                   │
   │ Bounded CTE traversal + verified EvidenceWriter records     │
   └──────────────────────────────┬──────────────────────────────┘
                                  │
                                  ▼
   ┌─────────────────────────────────────────────────────────────┐
   │ ArchitectureExplorerClient State                            │
   │ - graph: GraphQueryResponse (nodes, edges, evidence)        │
   │ - selectedNodeId: string | null (React useState)            │
   └──────────────────────────────┬──────────────────────────────┘
                                  │
            ┌─────────────────────┴─────────────────────┐
            ▼                                           ▼
   ┌─────────────────────────────┐             ┌─────────────────────────────┐
   │ GraphCanvas (Left Pane)     │             │ NodeInspectorPanel (Right)  │
   │ - onNodeClick(id)           │             │ - node details & metadata   │
   │ - onPaneClick() (clear)     │             │ - onClose() (clear button)  │
   │ - isSelected visually shown │             │ - empty state when null     │
   └─────────────────────────────┘             └──────────────┬──────────────┘
                                                              │
                                                              ▼
                                               ┌─────────────────────────────┐
                                               │ EvidenceTrail               │
                                               │ - explicit association:     │
                                               │   subject_type='graph_node' │
                                               │   AND subject_id=node.id    │
                                               │ - deterministic sort:       │
                                               │   path → start → end → id   │
                                               └─────────────────────────────┘
```

### Core Invariants Preserved

1. **Deterministic Core vs. UI Projection**:
   The browser does not compute, infer, or hallucinate evidence relationships. All evidence items match the verified provenance collected by `EvidenceWriter` during ingestion and stored in PostgreSQL.
2. **Explicit Evidence Association**:
   Evidence records are associated strictly via:
   `evidence.subject_type === "graph_node" && evidence.subject_id === selectedNode.id`.
   Edge evidence (`subject_type === "graph_edge"`), other subject types, and other node IDs are strictly excluded.
3. **Deterministic Multi-Key Ordering**:
   Evidence items are sorted using a stable comparator: `file_path` → `line_start` → `line_end` → `id`.
4. **Least-Privilege State Management**:
   Selection state is owned cleanly at the minimal shared parent (`ArchitectureExplorerClient`) using React `useState`. No external state libraries (e.g., Zustand, Redux) are introduced.
5. **Database Boundary Protection**:
   `apps/web` does **not** import `@fluxora/db`, execute SQL queries, or connect directly to PostgreSQL.
6. **Robust Sanitization and Formatting**:
   - `formatCoordinates` handles full ranges, single lines, and partial/missing coordinates safely.
   - `safeFormatMetadataValue` serializes complex objects and enforces a strict length cap (200 characters) to prevent UI overflow.
   - Content is rendered as text nodes to guarantee XSS prevention.

### Scope Boundary & Next Roadmap Item

Step 36 does NOT:
- Implement `GraphFilters` (Step 37);
- Implement clustering / level-of-detail pre-aggregation (Step 38);
- Implement live WebSocket invalidation or `graph.updated` subscriptions (Step 39);
- Implement final Step 40 visual polish;
- Implement PR change-impact or simulation UI (Phase 6 / Phase 8);
- Implement AI-driven explanations (Phase 9).

With Global Step 36 complete, the next official Phase 5 roadmap item is **Step 37: Graph Filters (Node Types, Confidence Thresholds, Edge Types)**.

---

## Global Step 37 — Graph Filters

### Overview & Objective

Global Step 37 implements the `GraphFilters` component and typed filtering state for the Architecture Explorer. It empowers engineers to narrow the displayed digital twin by node types, edge types, minimum confidence scores, and maximum traversal depth.

All filters are applied through the existing backend graph query contract (`POST /api/v1/graph/query` created in Step 31) without fabricating client-side traversal logic, altering backend graph truth, introducing global state libraries, or exposing database operations to the browser.

### Component Architecture & Data Flow

```
   ┌─────────────────────────────────────────────────────────────┐
   │ GraphFilters Component (Presentational UI)                 │
   │ - Node types (GraphNodeTypes buttons)                       │
   │ - Edge types (GraphEdgeTypes buttons)                       │
   │ - Min confidence (Range slider 0–100%)                      │
   │ - Max depth (Slider & input bounded to 1–20)                │
   │ - Reset Filters button                                      │
   └──────────────────────────────┬──────────────────────────────┘
                                  │ onChange(nextFilters) / onReset()
                                  ▼
   ┌─────────────────────────────────────────────────────────────┐
   │ ArchitectureExplorerClient State                            │
   │ - filters: GraphFilterState                                 │
   │ - selectedNodeId: string | null                             │
   └──────────────────────────────┬──────────────────────────────┘
                                  │ buildGraphQueryRequest({ context, filters })
                                  ▼
   ┌─────────────────────────────────────────────────────────────┐
   │ POST /api/v1/graph/query                                    │
   │ - node_types?: string[]                                     │
   │ - edge_types?: string[]                                     │
   │ - min_confidence?: number                                   │
   │ - max_depth?: number                                        │
   │ - organization_id NOT passed (enforced by Clerk session)    │
   └──────────────────────────────┬──────────────────────────────┘
                                  │ GraphQueryResponse
                                  ▼
   ┌─────────────────────────────────────────────────────────────┐
   │ Selection & Inspector Reconciliation                        │
   │ - Does selectedNodeId still exist in response.nodes?        │
   │   YES ──> Keep selection & synchronized NodeInspectorPanel  │
   │   NO  ──> Safely clear selectedNodeId & empty inspector     │
   └──────────────────────────────┬──────────────────────────────┘
                                  │
                                  ▼
   ┌─────────────────────────────────────────────────────────────┐
   │ React Flow GraphCanvas                                      │
   │ Renders updated filtered nodes and edges deterministically  │
   └─────────────────────────────────────────────────────────────┘
```

### Core Invariants Preserved

1. **Backend as Source of Graph Truth**:
   Filtering is not performed by arbitrarily hiding nodes or running client-side graph algorithms. All query filters are communicated through `GraphQueryRequest` (`node_types`, `edge_types`, `min_confidence`, `max_depth`), preserving the backend recursive CTE's traversal correctness and depth guarantees.
2. **Deterministic Filter State & Reset**:
   Filter state is represented as a focused immutable interface (`GraphFilterState`). Reset restores `DEFAULT_GRAPH_FILTERS` (unconstrained) without altering repository context, analysis run context, or authentication.
3. **Selection & Inspector Synchronization**:
   When filters remove the currently selected node from the graph, `selectedNodeId` is cleared, safely returning `NodeInspectorPanel` and `EvidenceTrail` to their default empty states without error.
4. **Race Condition Prevention**:
   Effect-level cleanup and cancellation ensure slow or out-of-order network responses never overwrite newer filter queries.
5. **Database Boundary Protection**:
   `apps/web` does **not** import `@fluxora/db`, execute SQL queries, or connect directly to PostgreSQL.
6. **Hard Depth Limits**:
   The browser UI enforces `HARD_MAX_TRAVERSAL_DEPTH = 20`. Traversal bounds cannot exceed backend invariants.

### Scope Boundary & Next Roadmap Item

Step 37 does NOT:
- Implement clustering or Level of Detail (LOD) pre-aggregation (Step 38);
- Implement live WebSocket invalidation or `graph.updated` subscriptions (Step 39);
- Implement final Step 40 visual polish;
- Implement PR change-impact or simulation UI (Phase 6 / Phase 8);
- Implement AI-driven explanations (Phase 9);
- Introduce Zustand, Redux, Jotai, or another state-management library.

With Global Step 37 complete, the next official Phase 5 roadmap item is **Step 38: Graph Performance & LOD (Clustering, Virtualization, Level of Detail)**.

---

## Global Step 38 — Graph Clustering / Level-of-Detail (LOD)

### Overview & Objective

Global Step 38 adds deterministic client-side Level-of-Detail (LOD) and visual aggregation to the Architecture Explorer.

As repository graphs expand to thousands of AST symbols, rendering every node at low zoom levels produces unreadable visual clutter and degrades browser frame rates. Step 38 ties visual granularity to the React Flow viewport zoom level:
- **`overview` (`zoom < 0.6`)**: Shows high-level architectural components (`application`, `service`, `database`, `package`), reducing visual density.
- **`module` (`0.6 <= zoom < 1.1`)**: Displays module-level structures, routes, APIs, and event channels (`module`, `api`, `event`).
- **`detail` (`zoom >= 1.1`)**: Reveals fine-grained code symbols (`symbol`) with complete call and declaration edges.

### Architecture & Data Flow

```
   ┌─────────────────────────────────────────────────────────────┐
   │ React Flow Viewport Zoom Change                             │
   │ onMoveEnd(viewport) ──> zoom                                │
   └──────────────────────────────┬──────────────────────────────┘
                                  │
                                  ▼
   ┌─────────────────────────────────────────────────────────────┐
   │ getLodLevelFromZoom(zoom)                                   │
   │ - zoom < 0.6   ──> "overview"                               │
   │ - 0.6 <= zoom < 1.1 ──> "module"                            │
   │ - zoom >= 1.1  ──> "detail"                                 │
   └──────────────────────────────┬──────────────────────────────┘
                                  │
                                  ▼
   ┌─────────────────────────────────────────────────────────────┐
   │ computeLodGraph({ nodes, edges, lod, selectedNodeId })      │
   │ 1. Filter nodes by LOD priority                             │
   │ 2. Always preserve selectedNodeId (Selected Node Immunity)  │
   │ 3. Prune dangling edges (both endpoints must be visible)    │
   │ 4. Retain exact domain IDs and stable source ordering       │
   └──────────────────────────────┬──────────────────────────────┘
                                  │
                                  ▼
   ┌─────────────────────────────────────────────────────────────┐
   │ mapDomainGraphToFlow & NodeRenderer                         │
   │ Renders visible nodes and edges cleanly in React Flow       │
   └─────────────────────────────────────────────────────────────┘
```

### Core Invariants Preserved

1. **Presentation Layer Isolation**:
   LOD is strictly a visual projection. The backend `POST /api/v1/graph/query` remains the sole authority for graph truth. The browser does not perform BFS/DFS or graph discovery.
2. **Selected Node Immunity**:
   If a node is selected (`selectedNodeId`), it is **always visible** across all zoom tiers. Selection state, `NodeInspectorPanel`, and `EvidenceTrail` are never broken by zoom changes.
3. **No Dangling Edges**:
   Edges are included if and only if both source and target nodes are in the visible node set.
4. **Stable Identity Guarantee**:
   All node IDs, edge IDs, and canonical IDs remain exact and deterministic. No synthetic clusters or random IDs are fabricated.
5. **Composability with Step 37 Filters**:
   LOD filters are applied over the authoritative response of Step 37 filters; LOD never re-introduces nodes filtered out by the user.
6. **No External Dependencies**:
   Implemented using pure TypeScript functions and React Flow hooks without adding external libraries.

### Scope Boundary & Next Roadmap Item

Step 38 does NOT:
- Implement live WebSocket invalidation or `graph.updated` subscriptions (Step 39);
- Implement final Step 40 loading/empty/error UI polish;
- Modify backend CTE recursive traversal or database schemas;
- Introduce synthetic cluster abstractions that distort evidence provenance.

With Global Step 38 complete, the next official Phase 5 roadmap item is **Step 39: Live Updates & Analysis Invalidation**.

---

## Global Step 39 — WebSocket Live Updates & Analysis Invalidation

### Overview & Objective

Global Step 39 connects the existing `graph.updated` domain event bus to the Architecture Explorer. Authenticated clients receive real-time graph-update notifications for their tenant and refresh the displayed graph safely and deterministically.

Rather than requiring manual page reloads or running continuous database-draining polling loops, Step 39 wires the explorer directly into the existing Step 32 outbox and WebSocket architecture (`apps/api/src/ws/`). The WebSocket operates strictly as an **invalidation channel**: receipt of a relevant event triggers a fresh `POST /api/v1/graph/query`, ensuring that the backend recursive CTE remains the sole source of graph truth.

### Architecture & Data Flow

```
 Worker Ingestion / Analysis Pipeline
               │
               ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ 1. Ingestion completes, commits nodes/edges in PostgreSQL   │
 │ 2. Outbox event persisted: type = "graph.updated"           │
 │ 3. pg_notify('fluxora_events', envelope) triggered          │
 └──────────────────────────────┬──────────────────────────────┘
                                │ PostgreSQL LISTEN/NOTIFY
                                ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ PostgresEventListener (apps/api/src/ws/listener.ts)         │
 │ - Forwards notification envelope to WebSocketHub            │
 └──────────────────────────────┬──────────────────────────────┘
                                │
                                ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ WebSocketHub (apps/api/src/ws/hub.ts)                       │
 │ - Matches client organizationId with envelope.organization_id │
 │ - Broadcasts solely to authenticated tenant sockets         │
 └──────────────────────────────┬──────────────────────────────┘
                                │ RFC 6455 WebSocket
                                ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ Explorer WebSocket Client (apps/web/src/events/)            │
 │ - Subprotocol auth: ["bearer." + sessionToken]              │
 │ - Bounded exponential backoff (max 5 retries, 1s - 10s)     │
 │ - Strict teardown & timer cancellation on unmount           │
 └──────────────────────────────┬──────────────────────────────┘
                                │ Valid & Relevant Event
                                ▼
 ┌─────────────────────────────────────────────────────────────┐
 │ ArchitectureExplorerClient Refetch Cycle                    │
 │ 1. Validates repository_id and analysis_run_id              │
 │ 2. Dispatches POST /api/v1/graph/query                      │
 │ 3. Preserves current Step 37 filters (types, depth, conf)   │
 │ 4. Replaces displayed graph with fresh authoritative data   │
 │ 5. Preserves Step 38 LOD tier and viewport pan/zoom         │
 │ 6. Synchronizes Step 36 selection (retains or safely clears)│
 └─────────────────────────────────────────────────────────────┘
```

### Core Invariants Preserved

1. **WebSocket as Invalidation Signal, Graph Query as Source of Truth**:
   The client never mutates its graph state directly from differential event payloads. The backend recursive CTE remains the sole engine determining topological structure, reachable depth, and confidence thresholds.
2. **Server-Authoritative Tenant Isolation**:
   The browser never supplies `organization_id` for WebSocket subscriptions. Tenancy is derived server-side from the verified Clerk session token via `Sec-WebSocket-Protocol: bearer.<jwt>`.
3. **No Polling Fallback**:
   The system does not fall back to HTTP polling. If the WebSocket connection is unavailable or interrupted, the explorer continues to function seamlessly with its current loaded state.
4. **Race-Condition & Stale Response Protection**:
   Effect-level cancellation and sequence generation tracking ensure slow out-of-order responses from earlier queries cannot overwrite newer authoritative graph data.
5. **Selection & LOD Continuity**:
   If the currently selected node exists in the refreshed graph, `selectedNodeId` is preserved and the inspector stays open. If the node was deleted or filtered out, selection is safely reset to `null`. Step 38 LOD is reapplied to the fresh graph data without resetting viewport zoom or pan.
6. **Strict Lifecycle & Clean Teardown**:
   Unmounting the explorer or navigating between repositories cancels any scheduled backoff timers, unregisters all event listeners, and cleanly closes the underlying socket. React Strict Mode duplicate mounting is handled gracefully without leaking orphaned connections.

### Scope Boundary & Next Roadmap Item

Step 39 does NOT:
- Implement Step 40 loading/empty/error UI polish, skeleton animations, or visual refinements;
- Modify backend recursive CTE traversal logic or database schemas;
- Add client-side BFS/DFS or client-side synthetic clustering;
- Introduce direct database imports or SQL execution in `apps/web`.

With Global Step 39 complete, the next official Phase 5 roadmap item is **Step 40: Explorer Polish (Loading, Empty, and Error States)**.


---

## Global Step 40 — Final Architecture Explorer UI Polish

### Overview & Objective

Global Step 40 concludes Phase 5 (Architecture Explorer UI) by delivering production-quality UX feedback across all graph query lifecycle and connection states.

The existing backend, graph semantics, query API (`POST /api/v1/graph/query`), Step 37 filters, Step 38 level-of-detail (LOD), Step 36 node inspector/evidence trail, and Step 39 WebSocket invalidation remain authoritative and unchanged. Step 40 is strictly a presentation and UX hardening step that eliminates blank or unexplained UI states, adds non-blocking background refresh feedback, provides clear actionable error and empty states, displays live connection health, and ensures lightweight accessibility compliance.

### State Model Architecture

The explorer explicitly separates the **query lifecycle** from the **live WebSocket connection status**:

```
                         ┌──────────────────────────────────────────┐
                         │              Explorer State              │
                         │                                          │
                         │   Query Lifecycle (ExplorerState):       │
                         │   • loading                              │
                         │   • ready                                │
                         │   • empty                                │
                         │   • not_ready                            │
                         │   • error                                │
                         │                                          │
                         │   Connection Status:                     │
                         │   • connected                            │
                         │   • reconnecting                         │
                         │   • disconnected                         │
                         │                                          │
                         │   Supplementary Flags:                   │
                         │   • isRefreshing (boolean)               │
                         │   • refreshError (string | null)         │
                         └──────────────────────────────────────────┘
```

1. **Query Lifecycle (`ExplorerState`)**:
   - `loading`: Initial query in flight; no graph data loaded yet. Full-screen `ExplorerLoadingState` with accessible spinner and announcement.
   - `ready`: Graph query succeeded with ≥ 1 renderable nodes. Renders `GraphCanvas`, `GraphFilters`, and `NodeInspectorPanel`.
   - `empty`: Graph query succeeded but returned 0 renderable nodes for active filters. Renders `ExplorerEmptyState` with guidance to adjust filters.
   - `not_ready`: Repository analysis is still running or pending. Renders `ExplorerAnalysisNotReady` with distinct icon (⏳) and guidance.
   - `error`: Initial query failed (network, auth, or server error). Renders `ExplorerErrorState` with retry button and accessible alert role.

2. **Background Refresh & Stale-Data Preservation**:
   - When a refetch is triggered (via `graph.updated` WebSocket invalidation, filter changes, or retry) and an existing graph is already displayed (`ready`), the current graph remains visible.
   - A non-blocking `ExplorerUpdatingIndicator` (animated progress bar at top) signals the in-flight query.
   - If the refresh succeeds: the displayed graph updates smoothly, selection is reconciled, and LOD is reapplied.
   - If the refresh fails: the existing graph remains visible and interactive; an `ExplorerRefreshErrorBanner` displays the failure with a retry action.

3. **Live Connection Status (`ExplorerConnectionStatus`)**:
   - Derived from `ExplorerWsStatus` via `mapWsStatusToConnectionStatus()`:
     - `connected` → "Live" (green dot)
     - `connecting` → "Reconnecting" (amber dot)
     - `idle` / `disconnected` / `closed` → "Offline" (gray dot)
   - Rendered as `ExplorerConnectionBadge` in the explorer header.
   - A WebSocket disconnection or reconnection attempt **never** hides or disables an already-loaded graph.

### Component Structure

```
 apps/web/src/components/graph/
 ├── explorer-status-data.ts       <-- Pure TS component implementations & status mapping
 ├── ExplorerStatus.tsx            <-- Re-export barrel wrapper
 ├── index.ts                      <-- Package barrel re-export
 └── explorer-status.test.ts       <-- 20 focused Step 40 verification tests

 apps/web/src/app/repositories/[repoId]/explorer/
 ├── explorer-client.tsx           <-- Wired with loading/refresh/empty/error/connection states
 └── explorer-data.ts             <-- Updated ExplorerState union ("empty" status added)
```

### Core Invariants Preserved

1. **Deterministic Core & Backend Authoritativeness**:
   All graph nodes, edges, reachable paths, and evidence provenance remain strictly determined by the backend recursive CTE via `POST /api/v1/graph/query`. No client-side graph simulation, synthetic clustering, or BFS/DFS was added.
2. **Stale-Data Resilience**:
   Already-valid graph data is never destroyed because a later background refresh failed. The existing graph remains interactive under refresh failures.
3. **Single Fetch Path on Retry**:
   Manual retries increment `liveUpdateTrigger`, re-entering the standard `buildGraphQueryRequest` → `fetchGraphQuery` pipeline with current context, filters, and LOD settings intact. No secondary data-fetch path exists.
4. **WebSocket Decoupled from Graph Availability**:
   WebSocket state informs connection indicators only; an outage never blocks graph exploration. No HTTP polling fallback was introduced.
5. **Selection & LOD Continuity**:
   Selection survival is checked against refreshed node IDs (`exists ? current : null`). Zoom thresholds and LOD tier calculations remain identical to Step 38.
6. **Accessible Presentation**:
   Appropriate ARIA roles (`role="status"`, `role="alert"`, `aria-live="polite"`, `aria-live="assertive"`) and descriptive accessible names (`aria-label`) are used across all status and retry elements.

### Scope Boundary & Phase 5 Completion

Step 40 does NOT:
- Add backend API endpoints, database tables, or migrations;
- Alter WebSocket authentication, routing, or event contracts;
- Modify traversal algorithms, blast-radius queries, or RLS policies;
- Introduce Phase 6 functionality (PR impact analysis, GitHub webhooks, diff traversal).

With Global Step 40 verified, **Phase 5 (Architecture Explorer UI) is officially complete**. The Architecture Explorer is production-ready.

---

## Global Step 41 — GitHub Pull Request Webhook Handling

### Overview & Objective

Global Step 41 begins Phase 6 (PR Impact Analysis) by establishing the secure ingestion boundary for GitHub pull request events.

It implements the HTTP webhook endpoint (`/api/v1/webhooks/github` and `/api/v1/github/webhooks`), timing-safe HMAC-SHA256 signature verification over the raw incoming request body, event and action filtering (`pull_request.opened` and `pull_request.synchronize`), payload validation, server-side tenant association from stored GitHub App installations, deterministic event normalization, and asynchronous handoff to the PostgreSQL-backed job queue with delivery idempotency.

Step 41 strictly focuses on webhook handling and queue handoff. Database persistence for pull requests, changed-file/diff extraction, graph traversal, and impact analysis are deferred to subsequent Phase 6 steps.

### Webhook Processing Pipeline

```
GitHub Delivery (POST /api/v1/webhooks/github)
                     ↓
  1. Read Raw Body (max 1MB cap, no early JSON parsing)
                     ↓
  2. HMAC-SHA256 Verification (timingSafeEqual over raw bytes)
       ├─ Missing/Invalid Signature → 401 Unauthorized
       └─ Secret Unconfigured → 500 Internal Error
                     ↓
  3. Event Type Filter (X-GitHub-Event: "pull_request")
       └─ Unrelated Event → 200 OK { status: "ignored" }
                     ↓
  4. Parse JSON & Filter Action ("opened" | "synchronize")
       ├─ Malformed JSON → 400 Bad Request
       └─ Unsupported Action → 200 OK { status: "ignored" }
                     ↓
  5. Validate Required Fields (repo ID, PR number, installation ID, base/head)
       └─ Missing/Malformed → 400 Bad Request
                     ↓
  6. Server-Side Tenant Resolution (lookup github_installations)
       └─ Unmapped Installation → 404 Not Found (no work enqueued)
                     ↓
  7. Deterministic Normalization (NormalizedPullRequestWebhookPayload)
                     ↓
  8. Enqueue Asynchronous Job (pull_request.webhook)
       └─ Idempotency Key: pull_request.webhook:${deliveryId}
                     ↓
  9. Fast Acknowledgment (200 OK { status: "accepted", jobId })
```

### Key Architectural Invariants

1. **Byte-Accurate Signature Verification**:
   Signatures are verified strictly against the raw request body buffer before any JSON parsing. Comparison uses `crypto.timingSafeEqual` with buffer length validation to prevent timing attacks.
2. **Server-Side Tenant Derivation**:
   Webhooks are unauthenticated requests. Incoming payloads are never trusted for tenant identity. The tenant `organization_id` is derived strictly from the internal `github_installations` table using the verified `installation.id`. Unmapped installations return `404 Not Found` without enqueuing any downstream work.
3. **Delivery Idempotency**:
   GitHub's `X-GitHub-Delivery` GUID forms the idempotency key `pull_request.webhook:${deliveryId}`. The PostgreSQL `jobs` table unique constraint (`organization_id`, `idempotency_key`) prevents duplicate job creation across delivery retries.
4. **Decoupled Asynchronous Handoff**:
   No impact analysis, AST parsing, or graph traversal occurs synchronously in the webhook handler. Webhook responses acknowledge immediately (sub-100ms), well below GitHub's 10-second timeout.
5. **No Secret Leakage**:
   Webhook secrets and authorization credentials are never logged or exposed in responses or error payloads.
6. **Zero Speculative Database Migrations**:
   Step 41 reuses the existing `github_installations` and `jobs` schema with zero new database migrations.

### Scope Boundary Against Steps 42–47

Step 41 does NOT:
- Create `PullRequest` database tables or migrations (Step 42);
- Store changed files or git diffs (Step 42);
- Implement the Impact Analysis Engine or BFS/DFS symbol traversal (Step 43);
- Persist `ImpactAnalysis` records or evidence links (Step 44);
- Implement impact analysis REST endpoints (Step 45);
- Implement frontend change-mode overlay on GraphCanvas (Step 46);
- Execute golden-fixture PR impact validation (Step 47).

---

## Global Step 42 — PullRequest + Changed-File/Diff Storage

### Overview & Objective

Global Step 42 implements the durable, multi-tenant persistence layer for pull requests, changed files, and unified git diff/patch data, and extends the background worker harness to process Step 41's normalized `pull_request.webhook` jobs into this storage model.

This step establishes the persisted source of truth that the downstream Impact Analysis Engine (Step 43) will query to calculate symbol diffs and change-impact propagation.

### Data Model & Database Migration

Migration `0017_pull_requests_and_diff_storage.sql` establishes two normalized tables under PostgreSQL Row-Level Security:

1. **`pull_requests`**:
   - Primary Key: `id` (UUID).
   - Tenant Scope: `organization_id` (UUID, Foreign Key to `organizations(id)`).
   - Repository Association: `repository_id` (UUID, Foreign Key to `repositories(id)`).
   - Identity & Revisions: `github_pr_id`, `number`, `title`, `url`, `base_ref`, `base_sha` (40-char SHA), `head_ref`, `head_sha` (40-char SHA), `status` (`'open' | 'closed' | 'merged'`).
   - Audit & Tracking: `author_login`, `author_id`, `last_delivery_id`, `created_at`, `updated_at`.
   - Unique Constraint: `CONSTRAINT uq_pull_requests_repo_number UNIQUE (repository_id, number)`.

2. **`pull_request_files`**:
   - Primary Key: `id` (UUID).
   - PR Association: `pull_request_id` (UUID, Foreign Key to `pull_requests(id)` on delete cascade).
   - File Path & Rename: `path` (relative file path), `previous_path` (populated when renamed).
   - Modification Status: `status` (`'added' | 'modified' | 'removed' | 'renamed'`).
   - Metrics: `additions`, `deletions`, `changes` (non-negative integers).
   - Unified Diff Storage: `patch` (TEXT), `patch_truncated` (BOOLEAN).
   - Blob References: `base_sha`, `head_sha` (optional 40-char commit/blob SHAs).
   - Unique Constraint: `CONSTRAINT uq_pull_request_files_pr_path UNIQUE (pull_request_id, path)`.

### Multi-Tenant Row-Level Security (RLS)

- Strict tenant isolation is enforced at the database level with `FORCE ROW LEVEL SECURITY`.
- `pull_requests` evaluates `organization_id = fluxora_current_org_id()`.
- `pull_request_files` evaluates tenant isolation via the parent relationship using `fluxora_pull_request_in_current_tenant(pull_request_id)`:
  ```sql
  CREATE OR REPLACE FUNCTION fluxora_pull_request_in_current_tenant(target_pull_request_id uuid)
  RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public
  AS $$
    SELECT EXISTS (
      SELECT 1
      FROM pull_requests
      WHERE id = target_pull_request_id
        AND organization_id = fluxora_current_org_id()
    );
  $$;
  ```
- Cross-tenant access is physically impossible even under direct SQL queries using application roles.

### Worker Processing Architecture

```
[pull_request.webhook] Job Triggered
             │
             ▼
1. Validate Normalized Payload (action, installationId, repoId, prNumber)
             │
             ▼
2. Verify Tenant Isolation (job.organizationId === payload.organizationId)
             │
             ▼
3. Resolve Repository (lookup by organizationId + githubRepoId)
   └─ Not found / unmapped ──> IngestionError("tenant_mismatch", retryable: false)
             │
             ▼
4. Mint GitHub App Installation Token (installationId)
             │
             ▼
5. Fetch GitHub PR Metadata (GET /repos/:owner/:repo/pulls/:number)
             │
             ▼
6. Fetch Changed Files (GET /repos/:owner/:repo/pulls/:number/files, paginated)
   └─ Apply limits: max 1,000 files, 512 KB per patch, 10 MB total
             │
             ▼
7. Atomically Save in PostgreSQL Transaction (`savePullRequestWithFiles`)
   ├─ Upsert `pull_requests` ON CONFLICT (repository_id, number) DO UPDATE
   ├─ Delete existing `pull_request_files` for this PR
   └─ Insert current `pull_request_files` records
             │
             ▼
8. Complete Job & Record OpenTelemetry Spans
```

### Core Invariants Preserved

1. **Deterministic Core vs. Probabilistic Edge**:
   Pull request metadata and diff representations are 100% deterministic, pulled directly from GitHub APIs, and stored with strict constraints. No LLMs or generative models are involved.
2. **Atomic Consistency (`savePullRequestWithFiles`)**:
   Updating pull request metadata and replacing changed files occurs within a single PostgreSQL transaction (`withTenant`). A failure in any file insertion or constraint rolls back the entire operation.
3. **Network I/O Outside Database Transactions**:
   All GitHub API requests, token minting, and pagination occur *prior* to opening the database transaction, preventing connection pool starvation.
4. **Delivery Idempotency**:
   Repeated delivery of the same webhook payload updates the existing PR and replaces its files deterministically, resulting in identical database state without duplicates or errors.
5. **Zero Secret Leakage**:
   GitHub App installation access tokens are minted in memory and never logged, exposed, or persisted to PostgreSQL.
6. **Defensive Resource Caps**:
   Files per PR (max 1,000), patch size (max 512 KB), and total patch bytes (max 10 MB) are strictly bounded to protect worker memory and database storage.

### Scope Boundary Against Steps 43–47

Step 42 does NOT:
- Implement the Impact Analysis Engine (Step 43);
- Resolve changed files to AST symbols or traverse the dependency graph (Step 43);
- Calculate blast radius or affected endpoints/events (Step 43);
- Create `impact_analyses` tables or generate evidence records (Step 44);
- Implement impact analysis REST APIs (Step 45);
- Implement frontend change-mode overlay on GraphCanvas (Step 46);
- Execute golden-fixture PR impact validation (Step 47).

---

## Global Step 43 — Impact Analysis Engine

### Overview & Objective

Global Step 43 implements the **deterministic Impact Analysis Engine** for Fluxora. Taking a stored pull request's changed files, unified diffs (from Step 42), and the repository's current graph snapshot, the engine computes the pull request's blast radius across downstream architectural dependencies.

This fulfills **Global Step 43** of **Phase 6: PR Impact Analysis** as defined by `docs/architecture/17-implementation-roadmap.md` and `docs/architecture/05-component-responsibilities.md §5.9`.

### Architecture & Pipeline

```
PullRequest Changed Files (path, status, patch)
                       │
                       ▼
    1. Diff Hunk Parsing (`parsePatchModifiedLines`)
       └─ Extract affected line ranges from unified diff headers
                       │
                       ▼
    2. Changed-Symbol Resolution (`resolveFilesToSeeds`)
       ├─ Intersect line numbers with AST symbol ranges [lineStart..lineEnd]
       ├─ Fallback to file-level symbols if patch is unaligned/missing
       └─ Track non-code/unmatched files in `unresolvedFiles`
                       │
                       ▼
    3. Multi-Seed BFS Traversal (`computeImpactAnalysis` / `traverseGraph`)
       ├─ Seeds initialized at depth = 0, confidence = 1.0
       ├─ Downstream traversal across graph_edges (source -> target)
       ├─ Visited set prevents infinite loops on cyclic dependencies
       ├─ Deduplication to shallowest path when reached by multiple seeds
       └─ Bounded depth: default 5 hops, hard cap 20 hops
                       │
                       ▼
    4. Taxonomy Classification & Metrics
       ├─ Direct Impacts (depth = 1) vs Downstream Impacts (depth >= 2)
       ├─ Affected APIs (api_route)
       ├─ Affected Events (event_producer, event_consumer, event)
       ├─ Affected Services (service)
       └─ Workflow Impact Summary (aggregate counts, affected services, max depth)
                       │
                       ▼
    5. Confidence Decay & Truncation
       ├─ Geometric confidence decay: C = 1.0 * (0.9 ^ depth)
       └─ Explicit truncation flag if maxDepth reached with outgoing edges
                       │
                       ▼
    6. Deterministic Output Normalization
       └─ Sort results by depth ASC, confidence DESC, nodeId ASC
```

### Core Invariants Preserved

1. **Deterministic Core vs. Probabilistic Edge**:
   Dependency graph traversal, blast-radius calculation, and change-impact propagation are 100% deterministic and statically computed. No LLMs or generative models are involved.
2. **Multi-Seed Shallowest Path Deduplication**:
   When multiple changed symbols or alternate graph paths reach the same downstream node, the engine retains the shallowest path (shortest hop distance) to preserve maximal confidence and avoid duplicate findings.
3. **Monotonic Confidence Decay**:
   Confidence strictly decays with depth ($C = 1.0 \times 0.9^d$). Deeper hops never increase confidence over a shallower path.
4. **Explicit Truncation Reporting**:
   If graph exploration reaches the configured `maxDepth` ceiling (default 5, hard maximum 20) and untraversed downstream edges exist, the result explicitly reports `truncated: true`. Traversal is never unbounded and truncation is never silently ignored.
5. **Multi-Tenant Row-Level Security (RLS)**:
   All database queries are executed within `withTenant(pool, organizationId, ...)` and evaluated against PostgreSQL `FORCE ROW LEVEL SECURITY`. Pull requests not belonging to the authenticated tenant are rejected with `PullRequestNotFoundError`.
6. **Pure In-Memory Calculation (Step 43 Boundary)**:
   Step 43 produces an evidence-ready, in-memory `ImpactAnalysisResult`. It does not create database tables, insert rows into `impact_analyses`, or generate `evidence` records (which are strictly owned by Step 44).

### Scope Boundary Against Steps 44–47

Step 43 does NOT:
- Create `impact_analyses` database tables or execute migrations (Step 44);
- Persist `ImpactAnalysis` records or insert evidence rows via `EvidenceWriter` (Step 44);
- Implement impact analysis REST endpoints in `apps/api` (Step 45);
- Implement the frontend change-mode overlay on GraphCanvas (Step 46);
- Execute golden-fixture PR impact validation (Step 47);
- Add AI narrative explanations (Step 48+).

---

## Global Step 44 — ImpactAnalysis Persistence + Evidence

### Overview & Objective

Global Step 44 implements durable, multi-tenant persistence for the deterministic change-impact results computed by the Step 43 Impact Analysis Engine, and integrates `EvidenceWriter` to generate first-class `impact_finding` evidence records.

This fulfills **Global Step 44** of **Phase 6: PR Impact Analysis** as defined by `docs/architecture/17-implementation-roadmap.md`, `docs/architecture/05-component-responsibilities.md §5.8 and §5.9`, and `docs/architecture/06-database-schema.md §6.3`.

### Architecture & Conceptual Flow

```
PullRequest (PR metadata + changed files + diffs from Step 42)
                    │
                    ▼
Step 43 Impact Analysis Engine (`analyzePullRequestImpact` / `computeImpactAnalysis`)
                    │
                    ▼
Deterministic ImpactAnalysisResult (direct/downstream findings, taxonomy, decay, truncation)
                    │
                    ▼
Step 44 Persistence Orchestration (`persistPullRequestImpactAnalysis` / `saveImpactAnalysis`)
   ├─ 1. Multi-Tenant Validation & Scoping (RLS verification via `withTenant`)
   ├─ 2. Evidence Derivation (`EvidenceWriter.createImpactFindingEvidence`)
   │     ├─ subject_type: 'impact_finding'
   │     ├─ subject_id: finding.node.id
   │     ├─ Deterministic evidence ID derivation via SHA-256
   │     └─ Metadata: impactAnalysisId, pullRequestId, depth, propagation path, supporting evidence
   ├─ 3. Finding Evidence Linkage (evidenceIds populated on each ImpactFinding)
   ├─ 4. Atomic PostgreSQL Transaction
   │     ├─ INSERT INTO impact_analyses ... ON CONFLICT (id) DO UPDATE ...
   │     └─ EvidenceWriter.writeEvidenceBatchTx(client, evidenceRecords)
   │
   ▼
Committed ImpactAnalysis row + durable impact_finding Evidence records
```

### Data Model & Database Migration

Migration `0018_impact_analyses_storage.sql` adds the `impact_analyses` table with strict Row-Level Security:

1. **Table Schema (`impact_analyses`)**:
   - `id`: `uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `pull_request_id`: `uuid NOT NULL REFERENCES pull_requests (id) ON DELETE CASCADE`
   - `analysis_run_id`: `uuid NOT NULL REFERENCES analysis_runs (id) ON DELETE CASCADE`
   - `status`: `text NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'running', 'completed', 'failed'))`
   - `direct_impact`: `jsonb NOT NULL DEFAULT '[]'::jsonb`
   - `downstream_impact`: `jsonb NOT NULL DEFAULT '[]'::jsonb`
   - `affected_apis`: `jsonb NOT NULL DEFAULT '[]'::jsonb`
   - `affected_events`: `jsonb NOT NULL DEFAULT '[]'::jsonb`
   - `affected_services`: `jsonb NOT NULL DEFAULT '[]'::jsonb`
   - `workflow_impact_summary`: `jsonb NOT NULL DEFAULT '[]'::jsonb`
   - `unresolved_files`: `jsonb NOT NULL DEFAULT '[]'::jsonb`
   - `truncated`: `boolean NOT NULL DEFAULT false`
   - `truncation_reason`: `text`
   - `max_depth_reached`: `integer NOT NULL DEFAULT 0 CHECK (max_depth_reached >= 0)`
   - `execution_metrics`: `jsonb NOT NULL DEFAULT '{}'::jsonb`
   - `metadata`: `jsonb NOT NULL DEFAULT '{}'::jsonb`
   - `created_at`: `timestamptz NOT NULL DEFAULT now()`

2. **Indexes**:
   - `impact_analyses_pull_request_id_idx` on `(pull_request_id)`
   - `impact_analyses_analysis_run_id_idx` on `(analysis_run_id)`
   - `impact_analyses_pull_request_created_at_idx` on `(pull_request_id, created_at DESC)`
   - `evidence_impact_analysis_id_idx` partial index on `evidence ((metadata->>'impactAnalysisId')) WHERE subject_type = 'impact_finding'`

3. **Row-Level Security & Tenant Isolation**:
   - Helper function: `fluxora_impact_analysis_in_current_tenant(p_impact_analysis_id uuid)`
   - Table security: `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`
   - SELECT policy: `fluxora_pull_request_in_current_tenant(pull_request_id)`
   - INSERT & UPDATE policies: `fluxora_pull_request_in_current_tenant(pull_request_id) AND fluxora_analysis_run_in_current_tenant(analysis_run_id)`
   - Cross-tenant queries return `null` / `[]` and cross-tenant mutations are blocked by PostgreSQL engine policies.

### EvidenceWriter Integration

`EvidenceWriter.createImpactFindingEvidence` extends the Evidence Writer layer:
- Links every affected graph node finding to an explicit `impact_finding` evidence row.
- Preserves exact source location coordinates (`lineStart`, `lineEnd`, `columnStart`, `columnEnd`) from node metadata/AST provenance.
- Records propagation depth, path array, and supporting graph edge evidence IDs in evidence metadata.
- Updates finding objects so `evidenceIds` includes the newly created evidence ID.
- Re-running persistence produces identical deterministic evidence UUIDs and uses idempotent `ON CONFLICT (id) DO UPDATE`.

### Repository Surface (`packages/db`)

- `saveImpactAnalysis(pool, input)`: Atomically persists analysis and evidence within `withTenant`.
- `saveImpactAnalysisTx(client, input)`: Transactional save logic supporting caller-managed transactions.
- `persistPullRequestImpactAnalysis(pool, options)`: End-to-end execution of Step 43 engine + Step 44 persistence.
- `getImpactAnalysisById(pool, orgId, id)`: Tenant-scoped retrieval by analysis ID.
- `getLatestImpactAnalysisForPullRequest(pool, orgId, prId)`: Returns the newest analysis for a PR.
- `listImpactAnalysesForPullRequest(pool, orgId, prId)`: Returns chronological history of analyses for a PR.
- `listImpactFindingEvidence(pool, orgId, impactAnalysisId)`: Retrieves all evidence records generated for an impact analysis.

### Scope Boundary Against Steps 45–47

Step 44 does NOT:
- Implement REST API endpoints (`POST /pull-requests/:id/analyze-impact`, `GET /impact-analyses/:id`) in `apps/api` (Step 45 owns this);
- Implement the change-mode visual overlay on GraphCanvas in `apps/web` (Step 46 owns this);
- Run golden-fixture PR impact validation (Step 47 owns this);
- Add AI/LLM narrative explanations (Step 48+).

---

## Global Step 45 — PR Impact Analysis API

### Overview & Objective

Global Step 45 exposes the deterministic change-impact analysis engine (Step 43) and its durable persistence store (Step 44) through authenticated, tenant-scoped, and asynchronous HTTP REST endpoints in `apps/api` and coordinates background processing through the PostgreSQL job queue and worker harness in `apps/workers`.

This fulfills **Global Step 45** of **Phase 6: PR Impact Analysis** as defined by `docs/architecture/17-implementation-roadmap.md`, `docs/architecture/05-component-responsibilities.md §5.8, §5.9, §5.14, §5.16`, `docs/architecture/06-database-schema.md §6.3`, and `docs/architecture/07-api-architecture.md`.

### Architecture & Conceptual Flow

```
1. Client POST Request
   POST /api/v1/pull-requests/:id/analyze-impact
   Authorization: Bearer <JWT>
   Idempotency-Key: <client-key>
   { "analysis_run_id": "...", "max_depth": 3, "direction": "outgoing" }
                    │
                    ▼
2. HTTP API Server (`apps/api`)
   ├─ Authenticate Bearer JWT & resolve authenticated user session
   ├─ Derive organizationId from session (reject if body contains organization_id)
   ├─ Validate pullRequestId format (UUID regex)
   ├─ Resolve PR & AnalysisRun inside tenant scope (`resolveAnalysisRunForPullRequest`)
   │  └─ Returns 404 pull_request_not_found if PR belongs to another tenant
   ├─ Compute deterministic impactAnalysisId & idempotencyKey
   ├─ Enqueue job into PostgreSQL `jobs` table (type: "pull_request.impact_analysis")
   │  └─ Deduplication via unique idempotencyKey
   └─ Return HTTP 202 Accepted:
      {
        "status": "queued",
        "job_id": "...",
        "pull_request_id": "...",
        "idempotency_key": "..."
      }
                    │
                    ▼
3. Distributed Worker Harness (`apps/workers`)
   ├─ Dequeue job payload (`parsePullRequestImpactAnalysisJobPayload`)
   ├─ Validate tenant-scoped pull request & analysis run
   ├─ Execute `persistPullRequestImpactAnalysis`:
   │  ├─ Step 43 Deterministic Impact Analysis Engine (`analyzePullRequestImpact`)
   │  ├─ Step 44 Evidence Generation (`EvidenceWriter.createImpactFindingEvidence`)
   │  └─ Step 44 Atomic Persistence (`INSERT INTO impact_analyses ... ON CONFLICT DO UPDATE`)
   └─ Mark job completed
                    │
                    ▼
4. Client GET Request
   GET /api/v1/impact-analyses/:id
   Authorization: Bearer <JWT>
                    │
                    ▼
5. Read-Only Retrieval (`apps/api`)
   ├─ Authenticate Bearer JWT & derive organizationId
   ├─ Retrieve persisted record via `getImpactAnalysisById(pool, organizationId, id)`
   │  └─ Evaluated against PostgreSQL Row-Level Security (RLS)
   ├─ If cross-tenant or missing, return 404 impact_analysis_not_found
   ├─ Pure formatting via `formatImpactAnalysisResponse` (NO recomputation)
   └─ Return HTTP 200 OK with full finding taxonomy and evidence IDs
```

### Endpoints & Contract Specifications

1. **`POST /api/v1/pull-requests/:id/analyze-impact`**:
   - **Authentication**: Requires `Authorization: Bearer <JWT>` with linked GitHub identity.
   - **Tenancy**: `organization_id` derived exclusively from auth session. Body payloads containing `organization_id` are rejected with `400 invalid_request`.
   - **Input Validation**: `pullRequestId` and optional `analysis_run_id` validated as UUIDs. Traversal options (`max_depth`, `direction`, `decay_factor`, `edge_types`, `node_types`) validated against domain constraints.
   - **Asynchronous Execution**: Graph traversal is non-blocking. Schedules job `pull_request.impact_analysis` and responds with `HTTP 202 Accepted`.
   - **Idempotency**: Honors optional `Idempotency-Key` header; deduplicates via `pull_request.impact_analysis:${prId}:${runId}:${clientKey}`.

2. **`GET /api/v1/impact-analyses/:id`**:
   - **Authentication**: Requires valid Bearer JWT.
   - **Tenancy**: Scoped to authenticated user's organization; foreign or non-existent IDs return `404 impact_analysis_not_found`.
   - **Read-Only**: Strictly reads from persisted `impact_analyses` table via `getImpactAnalysisById`. Performs zero graph traversal or diff recalculation.
   - **Response**: Returns `HTTP 200 OK` with `direct_impact`, `downstream_impact`, `affected_apis`, `affected_events`, `affected_services`, `workflow_impact_summary`, `unresolved_files`, `truncated`, `truncation_reason`, `max_depth_reached`, `execution_metrics`, and linked `evidence_ids`.

3. **Standard Error Shape**:
   - All error responses conform to `{ "error": { "code": string, "message": string, "details"?: unknown } }`.
   - Standard HTTP codes: `400` (invalid request/UUID), `401` (missing/invalid token), `403` (missing GitHub link), `404` (PR/run/analysis not found or cross-tenant), `405` (method not allowed), `500` (internal server error).

### Scope Boundary Against Steps 46–47

Step 45 does NOT:
- Implement frontend UI components, routes, or the GraphCanvas change-mode overlay in `apps/web` (Step 46 owns this);
- Run golden-fixture PR impact validation (Step 47 owns this);
- Add AI/LLM narrative explanations or scenario simulation (Step 48+).
---

## Global Step 46 — Change-Mode Overlay in Architecture Explorer

### Overview & Objective

Global Step 46 implements the frontend Change-Mode overlay within the flagship Architecture Explorer in `apps/web`. It enables software engineers and reviewers to inspect the deterministic blast radius of a pull request visually superimposed on top of the system's canonical dependency graph.

This fulfills **Global Step 46** of **Phase 6: PR Impact Analysis** as defined by `docs/architecture/17-implementation-roadmap.md`, `docs/architecture/05-component-responsibilities.md §5.9, §5.15`, `docs/architecture/07-api-architecture.md`, and `docs/architecture/10-frontend-architecture.md`.

### Architecture & Conceptual Flow

```
PR Impact Analysis (PostgreSQL `impact_analyses`, Step 44)
      │
      ▼
GET /api/v1/impact-analyses/:id (Step 45 REST API, Bearer JWT Auth)
      │
      ▼
Frontend Normalization (`normalizeImpactAnalysisResponse`)
      │  ├─ Set<string> directNodeIds
      │  ├─ Set<string> downstreamNodeIds
      │  ├─ Set<string> affectedApiNodeIds
      │  ├─ Set<string> affectedEventNodeIds
      │  ├─ Map<string, number> hopDistanceByNodeId
      │  ├─ Map<string, number> confidenceByNodeId
      │  └─ Map<string, readonly string[]> evidenceIdsByNodeId
      ▼
ChangeModeState (`NormalizedChangeModeState`)
      │
      ▼
GraphCanvas / NodeRenderer Overlay
      │  ├─ Direct change: Crimson border (#dc2626) + glowing ring + "Direct Change" badge
      │  ├─ Downstream: Chromatic amber (#d97706 -> #fbbf24) + "Downstream (hop N)" badge
      │  ├─ Contract badges: "API" (emerald) and "Event" (purple)
      │  ├─ Uncertainty: Dashed border + "(low)" badge for confidence < 0.70
      │  └─ Unaffected nodes: De-emphasized (opacity: 0.45, grayscale: 30%)
      ▼
Selection + NodeInspectorPanel + Evidence Trail
      ├─ Selection priority: Primary blue (#2563eb) strictly overrides change-mode styles
      ├─ "PR Impact Analysis" card rendered in NodeInspectorPanel
      └─ Clickable links to durable AST / diff provenance evidence IDs
```

### Data & State Ownership

1. **Server Authoritative Data**:
   - The impact analysis findings are computed strictly server-side by the Step 43 deterministic engine and persisted in PostgreSQL under Step 44.
   - The browser never executes graph traversal, symbol extraction, AST parsing, or diff calculations.
   - The frontend communicates exclusively with `GET /api/v1/impact-analyses/:id` via Bearer JWT. It never connects to PostgreSQL, Redis, MinIO, or GitHub directly.

2. **Frontend State Ownership (`NormalizedChangeModeState`)**:
   - The normalized change-mode state is managed in the client component `ExplorerClient`.
   - Node lookups are optimized to $O(1)$ complexity via `Set<string>` and `Map<string, number>`.
   - Multi-seed shallowest path deduplication resolves conflicting findings deterministically (direct takes priority over downstream, lowest hop distance wins, highest confidence wins, evidence IDs deduplicated and sorted lexicographically).
   - URL synchronization (`?impact_id=<uuid>`) enables link-sharing without state divergence.

### Visual Priority & Presentation Hierarchy

1. **Selection Priority**: Selection state (`isSelected`) has highest visual priority. When a user selects any node—whether direct, downstream, or unaffected—the primary blue border (`#2563eb`) and focus ring take precedence.
2. **Direct Changes**: Crimson border (`#dc2626`) with 3px glowing ring and red badge (`Direct Change`).
3. **Downstream Impacts**: Graduated chromatic amber borders (`#d97706` for hop 1, `#f59e0b` for hop 2, `#fbbf24` for hop 3+) and amber badge (`Downstream (hop N)`).
4. **Architectural Contracts**: Emerald badge (`API`) for HTTP/RPC endpoints; purple badge (`Event`) for async message producers/consumers.
5. **Confidence & Uncertainty**: Findings with confidence $< 0.70$ render with dashed borders (`2px dashed <color>`) and `(low)` tag.
6. **Unaffected Nodes**: Softened with `opacity: 0.45` and `filter: grayscale(30%)` while preserving full interactivity.

### Filter and Level-of-Detail (LOD) Interaction

- **GraphFilters**: Filtering by node type, edge type, confidence threshold, or depth remains fully operational and does not alter or erase the normalized impact state.
- **Level-of-Detail (LOD)**: Zoom-driven clustering (System, Module, Detail tiers) continues to aggregate nodes smoothly. LOD is never globally disabled.
- **Slice Metrics**: If impacted nodes are excluded by current filters or LOD tiers, the canvas LOD badge dynamically displays an active slice counter (e.g. `• 3/5 impacted visible`), preventing false assumptions of safety.

### Error, Pending, and Truncated States

- **PENDING / RUNNING**: When a server analysis is in progress, the UI displays a status badge and polls every 4 seconds until completion.
- **ERROR**: Network or server errors display a prominent warning banner with an actionable "Retry" button, preserving the underlying architecture graph without interruption.
- **TRUNCATED**: If blast-radius traversal exceeded the configured `maxDepth` ceiling, `ChangeModeBar` renders an amber warning banner detailing `truncation_reason` and `max_depth_reached`.
- **UNRESOLVED FILES**: Non-code files that could not be mapped to graph nodes are surfaced in an expandable drawer with clear path-by-path rationales.

### Scope Boundary Against Steps 47–48

Step 46 does NOT:
- Implement Golden-Fixture PR Impact Validation (Step 47 owns this);
- Modify backend impact-analysis engine, persistence, DB schema, worker logic, webhook handling, or API contracts;
- Add AI/LLM narrative explanations or scenario simulation (Step 48+).

---

## Global Step 47 — Golden-Fixture PR Impact Validation

### Overview & Objective

Global Step 47 is the culminating step of **Phase 6: PR Impact Analysis** as defined by `docs/architecture/17-implementation-roadmap.md`, `docs/architecture/12-testing-strategy.md §12.1–§12.4`, `docs/architecture/05-component-responsibilities.md §5.7–§5.9, §5.16`, and `docs/architecture/06-database-schema.md`.

It establishes an automated, end-to-end deterministic validation pipeline proving that for a real-world repository and recorded golden Pull Request fixture, Fluxora's deterministic PR impact analysis pipeline produces the exact hand-verified direct and downstream impact findings across the core traversal engine, PostgreSQL persistence, and API retrieval contracts.

### Architecture & Verification Pipeline

```
Golden PR Manifest (fixtures/golden/pr-impact-manifest.json)
      │
      ├─ Recorded PR: "Harden subscription plan validation and grace period checks" (#42)
      ├─ Pinned Repository: "shadcn-ui/taxonomy" @ commit 298a8857c7128a0d121e7f699dfd729f23b3966d
      └─ Changed Files: lib/subscription.ts (modified), content/docs/billing.mdx (unresolved documentation)
      │
      ▼
PostgreSQL Ingestion & Graph Projection
      │
      ├─ Organizations, Repositories, Snapshots, Analysis Runs (multi-tenant RLS setup)
      ├─ AST extraction & canonical graph build: 490 nodes, 888 edges, Phase 3 pipeline
      └─ PullRequest & PullRequestFiles persisted into PostgreSQL
      │
      ▼
Step 43 Impact Analysis Engine (traverseGraph & computeImpactAnalysis)
      │
      ├─ Diff Hunk Parsing: @@ -7,4 +7,6 @@ in lib/subscription.ts
      ├─ Seed Resolution: sym:lib/subscription.ts#function:getUserSubscriptionPlan:197
      ├─ Traversal (direction: "both", maxDepth: 2, decayFactor: 0.9):
      │    ├─ Direct Impact (Depth 1): Exactly 4 module nodes (confidence = 0.90)
      │    └─ One-Hop Downstream (Depth 2): Exactly 45 nodes: 3 API routes, 14 modules, 28 symbols (confidence = 0.81)
      ├─ Affected APIs: GET /api/posts, GET /api/users/stripe, POST /api/posts
      └─ Unresolved Files: content/docs/billing.mdx (no graph nodes, no phantom nodes)
      │
      ▼
Step 44 Impact Analysis Persistence + EvidenceWriter
      │
      ├─ PostgreSQL impact_analyses table insertion
      ├─ EvidenceWriter: 49 deterministic impact_finding evidence records
      └─ Idempotency: ON CONFLICT DO UPDATE, zero duplicate evidence records
      │
      ▼
Step 45 API / Worker Job Readback Contract
      │
      ├─ processPullRequestImpactJob: Successful job execution with golden payload
      ├─ getLatestImpactAnalysisForPullRequest & getImpactAnalysisById readback
      └─ RLS Tenant Isolation: Non-member tenant receives null / empty array
      │
      ▼
Golden Ground Truth Assertion (Assert Actual == Expected)
      └─ 100% exact set equality on sorted canonical IDs, unaffected negative controls confirmed absent
```

### Golden Ground Truth & Direct vs. Downstream Semantics

1. **Seed (Depth 0)**:
   - Symbol: `sym:lib/subscription.ts#function:getUserSubscriptionPlan:197`
   - Confidence: 1.0
2. **Direct Impact (Depth 1)**:
   - Exactly 4 module nodes:
     1. `mod:app/(dashboard)/dashboard/billing/page.tsx`
     2. `mod:app/api/posts/route.ts`
     3. `mod:app/api/users/stripe/route.ts`
     4. `mod:lib/subscription.ts`
   - Confidence: $1.0 \times 0.9^1 = 0.90$
3. **One-Hop Downstream Impact (Depth 2)**:
   - Exactly 45 nodes:
     - 3 API Route Handlers:
       - `route:app/api/posts/route.ts#app-router-handler:GET:/api/posts:360`
       - `route:app/api/posts/route.ts#app-router-handler:POST:/api/posts:907`
       - `route:app/api/users/stripe/route.ts#app-router-handler:GET:/api/users/stripe:361`
     - 14 Modules: UI alerts, cards, forms, shell, header, config, auth, db, session, stripe, utils, types
     - 28 Symbols: exported functions, route handlers, config objects, type definitions
   - Confidence: $1.0 \times 0.9^2 = 0.81$
4. **Affected APIs**: `GET /api/posts`, `GET /api/users/stripe`, `POST /api/posts`
5. **Unresolved Files**: `content/docs/billing.mdx` (verified that Markdown docs do NOT become phantom nodes)
6. **Negative Controls (Unaffected Nodes)**:
   - `route:app/api/og/route.tsx#app-router-handler:GET:/api/og:238`
   - `route:app/api/webhooks/stripe/route.ts#app-router-handler:POST:/api/webhooks/stripe:561`
   - `mod:components/site-footer.tsx`
   - `sym:config/site.ts#constant:siteConfig:49`
   - `mod:lib/toc.ts`
   - `mod:app/(marketing)/page.tsx`
   All verified strictly absent from the impact sets.

### Invariants & Boundaries

1. **Deterministic Core Preserved**: No LLM, probabilistic ranking, or simulation heuristics were introduced. Traversal is 100% deterministic graph mathematics.
2. **Offline & CI-Safe**: No live GitHub API calls or external network dependencies; operates on pinned golden repository files.
3. **Strict Scope Boundaries**: Phase 6 is complete. Phase 7 (evidence hardening, AI explanations, scenario simulation) was NOT entered.

---

## Global Step 48 — Evidence Completeness Audit + Hardening

### Overview & Objective

Global Step 48 initiates **Phase 7: Evidence Engine (Hardening Pass)** per `docs/architecture/17-implementation-roadmap.md`, `docs/architecture/05-component-responsibilities.md §5.7, §5.8, §5.9`, and `docs/architecture/06-database-schema.md`.

Its mission is to audit every conclusion-producing write path in Fluxora and establish the absolute architectural guarantee of **Evidence Completeness**:
Every confirmed graph conclusion (node, edge) and change-impact finding produced by the platform MUST have corresponding immutable evidence created via `EvidenceWriter` within the same atomic database transaction.

### Conclusion-Producing Path Inventory & Hardening Matrix

| Component            | Write Path              | Conclusion Produced              | Evidence Enforcement                                                                                                                                                                                                                                                                 |
| -------------------- | ----------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Graph Builder**    | `persistGraphBuild`     | `graph_nodes`, `graph_edges`     | Pre-flight validation guarantees all nodes, edges, and evidence match `organizationId` and `analysisRunId`. All 8 edge types (`IMPORTS`, `CALLS`, `EXTENDS`, `EXPOSES_ROUTE`, `EMITS_EVENT`, `CONSUMES_EVENT`, `QUERIES_DB`, `WRITES`) produce traceable `graph_edge` evidence rows. |
| **Impact Analysis**  | `saveImpactAnalysisTx`  | `impact_analyses` row & findings | Unified finding processing via `processFinding` links every finding across all 5 categories (`directImpact`, `downstreamImpact`, `affectedApis`, `affectedEvents`, `affectedServices`) to a deduplicated, deterministic `impact_finding` evidence record.                            |
| **Static CI Linter** | `verifyGraphWritePaths` | AST validation of codebase       | Expanded to scan all conclusion-producing files (`graph.ts`, `impact-analysis.ts`, `graph-builder.ts`, `impact-handler.ts`) for graph node/edge writes and impact persistence calls, enforcing `EvidenceWriter` invocation in CI (`pnpm lint:evidence`).                             |

### Core Invariants Proven

1. **Evidence Completeness**: No code path can commit or expose a graph edge or impact finding without an associated evidence record.
2. **Confidence Decay Preservation**: Depth-decayed confidence scores ($1.0 \times 0.9^{\text{depth}}$) are passed directly into evidence rows without artificial resets or rounding. Monotonic decay is verified.
3. **Transactional Atomicity**: Conclusion writes and evidence writes share a single client transaction. A simulated evidence failure triggers full database rollback, leaving zero orphan conclusions.
4. **Deterministic Identity & Idempotency**: Evidence IDs are derived via deterministic SHA-256 UUID v5. Repeated executions on the same analysis run produce 0 duplicate records.
5. **Multi-Tenant & Analysis-Run Isolation**: Evidence is strictly partitioned by `analysis_run_id` and isolated across organizations by PostgreSQL Row-Level Security (RLS).
6. **Non-Fabrication**: Source coordinates are preserved from AST when known; traversal paths are recorded in metadata. No synthetic line numbers are ever invented.
7. **Scope Boundaries**: Steps 49–51 (UI citations, visual weighting, coverage displays) and future simulation engine evidence remain strictly separated.

---

## Global Step 49 — Clickable Evidence Citation UI

### Overview & Objective

Global Step 49 continues **Phase 7: Evidence Engine** per `docs/architecture/17-implementation-roadmap.md`, `docs/architecture/08-frontend-application.md`, and `docs/architecture/22-definition-of-done.md`.

Its core objective is **Traceability**:
Turn the verified, append-only evidence produced by Fluxora into an accessible, clickable `EvidenceCitation` experience in the frontend, end-to-end. Wherever Fluxora presents a graph or blast-radius conclusion (edges, nodes with provenance, PR impact findings, and inspector details), a user can see that the conclusion is backed by evidence and click to inspect its exact provenance and navigate to the verified source location without fabricating source paths, line ranges, or commit SHAs.

### Architecture & Contract Extensions

1. **Impact Analysis API Response Contract (`@fluxora/shared-types` & `apps/api`)**:
   - Extended `ImpactAnalysisResponse` with optional `evidence?: readonly GraphQueryResponseEvidence[] | undefined`.
   - Updated `apps/api/src/http/impact-analysis.ts` and `apps/api/src/http/impact-analysis-response.ts` to join and format associated evidence records using `listImpactFindingEvidence` under strict tenant isolation.
   - Backward-compatible: retains existing finding structures (`node_id`, `evidence_ids`, `confidence`, `hop_distance`) while delivering complete evidence records to the frontend.

2. **Source Permalink & Provenance Engine (`evidence-citation-data.ts`)**:
   - **Deterministic URL Construction**: Constructs GitHub source permalinks (`https://github.com/{owner}/{repo}/blob/{commitSha|gitRef}/{filePath}#L{start}-L{end}`).
   - **Strict Non-Fabrication**: Accepts real positive numeric lines (`line_start`, `line_end`) only; never invents fake line numbers or synthetic commits.
   - **Path Traversal & Injection Defense**: Sanitizes file paths, rejecting `..`, absolute paths, colons, or URI scheme injections (`javascript:`, `data:`).
   - **Ref & Commit Validation**: Prefers pinned, immutable commit SHAs (`/^[0-9a-fA-F]{7,40}$/`) over mutable refs (`/^[a-zA-Z0-9_./-]+$/`). Rejects refs containing `..`.
   - **Honest Fallbacks**: If repository name, commit, or valid path is missing, returns `available: false` with a clear explanation (`reason`), preventing broken or fabricated URLs.
   - **Deduplication & Deterministic Ordering**: `deduplicateAndSortEvidence` deduplicates by evidence ID and sorts by file path, line start, line end, relationship description, and ID.

3. **Reusable `EvidenceCitation` & `EvidenceCitationList` (`EvidenceCitation.tsx`)**:
   - Implemented using `React.createElement` for full Vitest / Next.js SSR compatibility without external JSX transpilation overhead.
   - **Compact Mode**: Inline chip showing short file name, line badge (`L15–L45` or `L15`), confidence percentage chip (only when provided by API), and direct permalink or expanded trigger.
   - **Expanded Mode**: Full provenance inspection card displaying relationship description, file path, line range, AST symbol, analysis run, confidence, and metadata key-value pairs.
   - **Loading, Error, & Fallback States**:
     - `citation-loading-state`: Animated pulse indicator during evidence fetching.
     - `citation-error-state`: Accessible alert banner with retry/error messaging.
     - `citation-source-unavailable`: Informative tooltip explaining why source navigation is disabled (e.g. unconfigured repository or missing commit).
     - `citation-unresolved-id`: Fallback badge when evidence ID exists but record metadata is not loaded.
   - **Accessibility & Security**: Semantic HTML (`<a>`, `<button>`), accessible ARIA attributes (`role="status"`, `role="alert"`, `aria-label`), visible focus rings (`focus:ring-2 focus:ring-blue-500`), and external link security (`target="_blank" rel="noopener noreferrer"`).

4. **Integration into Graph Explorer & Change-Mode UI**:
   - **NodeInspectorPanel**:
     - Extended to support edge selection inspection (`edge` prop) displaying edge type, provenance, confidence, and an expanded `EvidenceCitation` for the edge's `evidence_id`.
     - In PR Change Mode, inspects selected nodes with compact `EvidenceCitation` chips for each linked PR impact finding.
     - Updated `EvidenceTrail` with `citation-source-link` permalinks and honest unavailable badges, preserving all legacy Step 36 test IDs.
   - **GraphCanvas**:
     - Added `selectedEdgeId` and `onEdgeClick` to support interactive edge selection and styling (`strokeWidth: 3`, `#3b82f6`).
   - **ChangeModeBar**:
     - Added expandable `impact-findings-panel` displaying all direct, downstream, API, and event impact findings with clickable `EvidenceCitationList` components and "View in graph" selection actions.
   - **Explorer Client**:
     - Threaded repository context (`repositoryName`, `commitSha`, `gitRef`) and active edge selection across `ChangeModeBar`, `GraphCanvas`, and `NodeInspectorPanel`.

### Verification & Test Matrix

- **Unit & Integration Tests**:
  - `apps/web/src/components/graph/evidence-citation.test.ts`: 26 unit & integration tests covering permalink construction, security sanitization, line formatting, deduplication, component rendering, loading/error states, edge inspection, and PR findings panel.
  - `apps/web`: 12 test files, 158 tests passing.
  - `apps/api`: 11 test files, 124 tests passing (including Test W for impact evidence readback).
- **TypeScript & Linting**:
  - `pnpm typecheck`: 0 errors across all 7 workspace packages.
  - `pnpm lint`: 0 ESLint errors across the workspace.
  - `pnpm lint:evidence`: 0 violations; all conclusion write paths invoke `EvidenceWriter`.
  - `pnpm build`: Next.js production build compiled cleanly in Turbopack.


---

## Global Step 50 — Confidence-Based Visual Weighting

### Overview & Objective

Global Step 50 continues **Phase 7: Evidence Engine** per `docs/architecture/17-implementation-roadmap.md`, `docs/architecture/08-frontend-application.md`, and `docs/architecture/22-definition-of-done.md`.

Its core objective is **Presentation Weighting**:
Visually communicate relative confidence across graph edges and impact-analysis findings in the Fluxora UI using the authoritative confidence values already computed and persisted by the backend.

**Core Invariants Preserved**:
1. **Backend is Authoritative**: Confidence is presentation information only. The frontend never recomputes, recalculates, adjusts, or simulates confidence (e.g. no frontend `0.9 ** depth` decay).
2. **Preserve Topology & Semantics**: Low-confidence edges remain visible, selectable, inspectable, and topologically intact. No graph edges or nodes are hidden, filtered, or culled based on confidence.
3. **Multi-Channel Accessibility**: Confidence is never communicated by color or opacity alone; stroke width, dash patterns, and textual/screen-reader labels (`aria-label`) ensure WCAG 2.1 AA compliance.
4. **Non-Fabrication**: Missing confidence remains `null`/missing. Missing confidence renders neutral styling and no synthetic percentages or bands are invented.
5. **Node Invariant**: Graph nodes in the current backend contract do not have node-level confidence (`GraphQueryResponseNode` has no confidence field). Therefore, graph nodes remain structurally unweighted; node confidence is never derived from adjacent edges or graph depth.
6. **Strict Step Boundary**: Evidence coverage metrics, repository health statistics, and coverage heatmaps are strictly reserved for Global Step 51.

### Architecture & Implementation Details

1. **Presentation Normalization Module (`confidence-data.ts`)**:
   - `NormalizedConfidence`: Read-only presentation model containing:
     - `value`: Original raw floating-point confidence score in $[0, 1]$.
     - `percentage`: Formatted whole number integer percentage (`Math.round(val * 100)`).
     - `percentageLabel`: Human-readable label (e.g., `"92%"`).
     - `tier`: Discrete presentation tier (`'high' | 'medium' | 'low'`).
     - `accessibleLabel`: Multi-channel accessible descriptor (e.g., `"High confidence, 92 percent"`).
   - **Deterministic Thresholds**:
     - `High`: $\ge 0.90$ (direct AST assertions, 1-hop traversal with default $0.90$ hop decay).
     - `Medium`: $0.70$–$0.89$ (dynamic imports, 2–3 hop traversals).
     - `Low`: $< 0.70$ (heuristic edges, 4+ hop traversals).
   - **Edge Style Computation**:
     - `High`: `strokeWidth: 2px`, `opacity: 1.0`, solid `#64748b`.
     - `Medium`: `strokeWidth: 1.5px`, `opacity: 0.85`, solid `#94a3b8`.
     - `Low`: `strokeWidth: 1.25px`, `opacity: 0.65`, strokeDasharray `"4 4"` `#94a3b8`.
     - `Default` (missing/neutral): `strokeWidth: 1.5px`, `opacity: 0.8`, solid `#94a3b8`.

2. **Graph Edge Weighting (`graph-mapping.ts` & `GraphCanvas.tsx`)**:
   - `mapDomainGraphToFlow`: Evaluates authoritative `edge.confidence` using `computeEdgeConfidenceStyles` to set React Flow `style` and stores `normalizedConfidence` and `ariaLabel` in `edge.data`.
   - `GraphCanvas`: Preserves confidence-weighted edge styling while maintaining selection priority (`selectedEdgeId` highlights at `strokeWidth: 3px`, `opacity: 1.0`, and `#3b82f6`).

3. **Impact Findings Visual Weighting (`ChangeModeBar.tsx`)**:
   - Direct, downstream, API, event, and service impact findings in the `impact-findings-panel` display normalized confidence badges with tier indicator (`data-confidence-tier="high|medium|low"`) and accessible `aria-label`.
   - Visual Legend: Subtle, non-intrusive legend explaining confidence tiers and edge stroke/dash patterns without introducing unrequested Step 51 coverage analytics.
   - Deterministic ordering: Findings maintain their deterministic order (by hop distance, file path, symbol name); confidence modulates visual prominence only.

4. **Evidence Citation Integration (`EvidenceCitation.tsx`)**:
   - `EvidenceCitation`: Integrates `normalizeConfidence` to format and present the verified confidence tier on compact and expanded citation cards with `data-confidence-tier` data attributes and accessible screen-reader text.
   - Missing confidence gracefully renders without a confidence chip, adhering strictly to non-fabrication.

5. **Node & Edge Inspector Integration (`node-inspector-data.ts`)**:
   - Edge inspection displays normalized confidence percentage, tier badge, and accessible description alongside edge type and provenance.
   - Node inspection displays confidence badges on linked PR impact findings while preserving unweighted node headers (honoring the lack of node-level confidence in the backend model).

### Verification & Test Matrix

- **Unit & Integration Tests**:
  - `apps/web/src/components/graph/confidence-weighting.test.ts`: 19 tests covering confidence normalization, edge style computation, monotonic weighting, low-confidence visibility and selectability, node invariance, impact finding badges, deterministic ordering preservation, `EvidenceCitation` integration, and multi-channel accessibility.
  - `apps/web`: 13 test files, 177 tests passing.
  - Workspace: 50 test files, 389 tests passing across all packages.
- **TypeScript & Linting**:
  - `pnpm typecheck`: 0 errors across all 7 workspace packages.
  - `pnpm lint`: 0 ESLint errors across the workspace.
  - `pnpm lint:evidence`: 0 violations; all conclusion write paths invoke `EvidenceWriter`.
  - `pnpm build`: Next.js production build compiled cleanly in Turbopack.


---

## Global Step 51 — Analysis-Coverage View

### Overview & Objective

Global Step 51 completes **Phase 7: Evidence Engine** per `docs/architecture/17-implementation-roadmap.md`, `docs/architecture/08-frontend-application.md`, `docs/architecture/03-architecture-principles.md` (Principles P1, P2, P3), and `docs/architecture/22-definition-of-done.md`.

Its core objective is **Evidence Coverage Visibility**:
Surface an honest, deterministic view answering:
> *"How much of the analyzed surface has verified evidence, and where are the gaps?"*

Step 51 bridges the gap between static analysis and human trust, clearly distinguishing analyzed conclusions, evidence-backed conclusions, missing evidence, and unsupported/unresolved files without altering underlying analysis semantics or graph topology.

**Core Invariants Preserved**:
1. **Deterministic Ratio**: Coverage is defined strictly as:
   $$\text{Coverage} = \frac{\text{Evidence-Backed Analyzed Conclusions}}{\text{Analyzed Conclusions in Scope}}$$
2. **Strict Scope Partitioning**: Graph edge coverage and PR impact finding coverage maintain strictly independent numerators and denominators. They are never conflated into an artificial repository-wide average.
3. **Orthogonal Confidence vs. Coverage**: High confidence never serves as a proxy for evidence. Unbacked claims remain strictly uncovered regardless of confidence score.
4. **Actionable Gaps**: Missing evidence is not just an aggregate metric; individual uncovered edges and impact findings can be inspected directly on the interactive graph canvas.
5. **Multi-Channel Accessibility**: Coverage status is communicated via text badges, explicit numeric counts, and ARIA progressbars (`role="progressbar"`), complying with WCAG 2.1 AA without relying on color alone.
6. **Read-Only Presentation Engine**: Zero database queries from the client, zero schema mutations, and zero frontend recomputation of graph analysis.

### Architecture & Implementation Details

1. **Deterministic Coverage Engine (`coverage-data.ts`)**:
   - `calculateGraphEdgeCoverage`:
     - Denominator ($N$): Total graph edges in the query slice (`edges.length`).
     - Numerator ($K$): Edges with valid non-empty `evidence_id`.
     - Categories: Grouped by edge type (`IMPORTS`, `CALLS`, `EXPOSES_ROUTE`, `QUERIES_DB`, etc.).
     - Uncovered items: Sorted deterministically by edge type, source node name, target node name, and edge ID.
   - `calculateImpactFindingCoverage`:
     - Denominator ($N$): Total findings across direct, downstream, API, event, and service categories.
     - Numerator ($K$): Findings with verified `evidence_ids` or `evidence_id`.
     - Categories: 5 authoritative impact tiers.
     - Unresolved files: Surfaced explicitly as unmapped PR files (`unresolved_files`).
     - Uncovered items: Sorted deterministically by category tier, hop distance, finding name, and node ID.
   - Precision: Computes deterministic single-decimal percentages (`formatCoveragePercentage`). Handles zero analyzed items ($N = 0$) with explicit `N/A` text rather than a fabricated 0% failure.

2. **Analysis Coverage Component (`AnalysisCoverageBar.tsx`)**:
   - Integrated into the Architecture Explorer directly below the header/ChangeModeBar and above GraphFilters.
   - **Summary Bar**: Displays status dot, scope badge (`Analysis Run: {id}`), refreshing indicator, summary counts (`Covered: K | Missing: U | Total: N`), percentage badge (`100%`, `96.5%`, `0%`), and ARIA progress bar.
   - **Surface Tabs**: When PR Change Mode is active, allows seamless switching between `Graph Edges` and `PR Impact Findings` scopes.
   - **Expanded Category Drawer**: Displays category breakdown cards with covered/total ratios, percentage chips, and mini progress indicators.
   - **Actionable Findings Drawer**: Filterable by `All`, `Covered`, and `Missing Evidence`. Each uncovered item renders an "Inspect in Graph" action that triggers native graph selection (`onSelectEdge` or `onSelectNode`).

3. **Explorer Client & Node Inspector Integration**:
   - `explorer-client.tsx`: Renders `AnalysisCoverageBar` with live graph edges, nodes, change mode state, and selection handlers.
   - `node-inspector-data.ts`: Edge inspection displays an explicit `Covered` vs `Missing Evidence` status chip (`inspector-edge-coverage-status`) linking directly into `EvidenceCitation`.

### Verification & Test Matrix

- **Unit & Integration Tests**:
  - `apps/web/src/components/graph/coverage.test.ts`: 22 tests covering precision percentage formatting, full/partial/zero/empty states, scope isolation, category breakdowns, high/low confidence evidence orthogonality, UI rendering, expanded drawers, multi-channel accessibility, and NodeInspectorPanel coverage badges.
  - `apps/web`: 14 test files, 199 tests passing.
  - Workspace: 50 test files, 411 tests passing across all packages.
- **TypeScript & Linting**:
  - `pnpm typecheck`: 0 errors across all 7 workspace packages.
  - `pnpm lint`: 0 ESLint errors across the workspace.
  - `pnpm lint:evidence`: 0 violations; all conclusion write paths invoke `EvidenceWriter`.
  - `pnpm build`: Next.js production build compiled cleanly in Turbopack.
  - `git diff --check`: 0 whitespace or formatting errors.

---

## Global Step 52 — Simulation Persistence Foundation

### Overview & Objective

Global Step 52 launches **Phase 8: Simulation** per `docs/architecture/17-implementation-roadmap.md`, `docs/architecture/05-component-responsibilities.md §5.10`, `docs/architecture/06-database-schema.md §6.3`, and `docs/architecture/04-system-architecture-diagrams.md §4.7`.

Its core objective is **Persistence & Domain-Contract Foundation**:
Establish the PostgreSQL database schema, forward-only migration, Row-Level Security (RLS) policies, domain contracts in `@fluxora/shared-types`, and tenant-scoped repository operations in `@fluxora/db` for Fluxora's simulation system:
- `Scenario`: The definition of a what-if experiment (target node, failure type, parameters).
- `Simulation`: An execution record of a scenario against an immutable analysis run snapshot.
- `SimulationResult`: The deterministic resulting state of each affected graph node resulting from a simulation execution.

**Core Invariants Preserved**:
1. **Separation of Concerns**:
   - `Scenario` owns *what* hypothesis is being tested (name, target node, failure type, parameters).
   - `Simulation` owns *which* graph snapshot was used (`analysisRunId`) and execution status (`pending`, `running`, `completed`, `failed`).
   - `SimulationResult` owns *how* each node was affected (resulting state, propagation path, rule applied, assumptions, confidence).
2. **Analysis-Run Snapshot Boundary**: A simulation must never combine a target node from one graph run with results computed against another graph run. The persistence layer enforces that `targetNodeId` and all result `nodeId`s belong to the simulation's `analysisRunId`.
3. **Multi-Tenancy & Hardware RLS**: All tables enforce PostgreSQL `FORCE ROW LEVEL SECURITY`. Scenarios are directly tenant-scoped via `organization_id`. Simulations and SimulationResults inherit tenant boundaries transitively through security-definer helper functions (`fluxora_scenario_in_current_tenant` and `fluxora_simulation_in_current_tenant`).
4. **Domain Enum Bounding vs Rule Table Scope**: The schema supports all 4 domain failure types (`unavailable`, `latency`, `capacity`, `removal`) and 4 resulting states (`healthy`, `degraded`, `at_risk`, `failed`). The MVP rule table in Step 53 will execute rules for `unavailable` and `latency`, but all valid failure types persist safely without schema migrations.
5. **Idempotency**: `simulation_results` enforces `UNIQUE (simulation_id, node_id)` and supports idempotent batch upserts via `ON CONFLICT (simulation_id, node_id) DO UPDATE`.
6. **Strict Step Boundary**: Rule table (Step 53), Simulation Engine (Step 54), Simulation APIs (Step 55), and Frontend Simulation Mode (Step 56) are strictly excluded from Step 52.

### Architecture & Implementation Details

1. **Database Migration (`0019_simulation_storage.sql`)**:
   - `scenarios`: `id` (UUID PK), `organization_id` (FK organizations), `repository_id` (FK repositories), `name`, `target_node_id` (FK graph_nodes), `failure_type` (CHECK in `'unavailable', 'latency', 'capacity', 'removal'`), `parameters` (JSONB), `created_by` (FK users, nullable), `created_at`.
   - `simulations`: `id` (UUID PK), `scenario_id` (FK scenarios), `analysis_run_id` (FK analysis_runs), `status` (CHECK in `'pending', 'running', 'completed', 'failed'`), `created_at`.
   - `simulation_results`: `id` (UUID PK), `simulation_id` (FK simulations), `node_id` (FK graph_nodes), `resulting_state` (CHECK in `'healthy', 'degraded', 'at_risk', 'failed'`), `propagation_path` (JSONB), `rule_applied`, `assumptions` (JSONB), `confidence` (float in `[0.0, 1.0]`), `created_at`.
   - Indexes:
     - `scenarios`: `organization_id`, `repository_id`, `target_node_id`, `(repository_id, created_at DESC)`.
     - `simulations`: `scenario_id`, `analysis_run_id`, `(scenario_id, created_at DESC)`.
     - `simulation_results`: `simulation_id`, `node_id`, and `UNIQUE (simulation_id, node_id)`.
   - RLS Policies: Configured with `FORCE ROW LEVEL SECURITY` and `STABLE SECURITY DEFINER` tenant check helpers.

2. **Domain Models (`@fluxora/shared-types`)**:
   - Created `packages/shared-types/src/simulation.ts` exporting:
     - `ScenarioFailureTypes`, `ScenarioFailureType`
     - `SimulationResultStates`, `SimulationResultState`
     - `SimulationStatuses`, `SimulationStatus`
     - `Scenario`, `Simulation`, `SimulationResult`
     - `CreateScenarioInput`, `CreateSimulationInput`, `CreateSimulationResultInput`, `ListScenariosOptions`
   - Re-exported from `@fluxora/shared-types/src/index.ts`.

3. **Repository Layer (`@fluxora/db`)**:
   - Created `packages/db/src/repositories/simulation.ts` providing:
     - Scenario: `createScenario`, `getScenarioById`, `listScenarios`, `deleteScenario`.
     - Simulation: `createSimulation`, `getSimulationById`, `listSimulationsForScenario`, `updateSimulationStatus`.
     - SimulationResult: `createSimulationResult`, `saveSimulationResults`, `getSimulationResultById`, `listSimulationResults`.
     - Error types: `SimulationPersistenceValidationError`, `ScenarioNotFoundError`, `SimulationNotFoundError`, `SimulationResultNotFoundError`, `SimulationConflictError`.
   - Re-exported from `@fluxora/db/src/index.ts`.

### Verification & Test Matrix

- **Migration**:
  - `0019_simulation_storage.sql` applied cleanly via `pnpm --filter @fluxora/db migrate`.
- **Unit & Integration Tests**:
  - `packages/db/src/repositories/simulation.test.ts`: 19 tests covering input validation, failure types, snapshot boundaries, lifecycle status updates, result idempotency, RLS isolation, deterministic ordering, and cascade deletions.
  - `@fluxora/db`: 15 test files, 153 tests passing.
- **TypeScript & Linting**:
  - `pnpm typecheck`: 0 errors across workspace.
  - `pnpm lint`: 0 ESLint errors.
  - `pnpm lint:evidence`: 0 violations; all conclusion write paths invoke `EvidenceWriter`.
  - `git diff --check`: 0 whitespace or formatting errors.

---

## Global Step 53 — Initial Simulation Rule Table

### Overview & Objective

Global Step 53 implements the **Initial Simulation Rule Table** for Phase 8 per `docs/architecture/17-implementation-roadmap.md §Phase 8 Step 2`, `docs/architecture/02-product-scope.md`, `docs/architecture/04-system-architecture-diagrams.md §4.7`, `docs/architecture/05-component-responsibilities.md §5.10`, and `docs/architecture/12-testing-strategy.md §12.1`.

Its core objective is **Deterministic, Pure, Versioned Simulation Rules**:
Establish a deterministic, versioned, side-effect-free, and independently testable Rule Table abstraction with explicit assumption surfacing and confidence scoring:
1. `calls.sync.no_fallback` (`CALLS + sync + no fallback` → dependent/caller `DEGRADED`, uncapped).
2. `calls.circuit_breaker` (`CALLS + circuit breaker present` → dependent/caller `DEGRADED`, `capped: true`).
3. `writes.failure` (`WRITES + failed dependency` → dependent READERS `AT_RISK`).
4. `emits.consumer_only` (`EMITS + consumer` → consumer `AT_RISK`, producer unaffected).

All other cases represent explicit non-matches rather than synthetic state transitions.

**Core Invariants Preserved**:
1. **Deterministic Core vs Probabilistic Edge**: All state transitions, assumptions, and confidence values are 100% deterministic and rule-driven. The LLM layer is strictly excluded from defining simulation transitions.
2. **Fallback & Async as Suppressors**: Fallback presence suppresses the `calls.sync.no_fallback` degradation rule; it does not invent a synthetic transition to `HEALTHY`. Likewise, asynchronous calls do not match the synchronous rule. Both return explicit non-matches (`matched: false`), allowing the future Simulation Engine to preserve current state.
3. **Narrowed `WRITES+failure`**: Strictly scoped to dependent read/query operations (`QUERIES_DB`). Dependent writes (`WRITES`) return non-match (`matched: false`).
4. **Explicit Unknown Metadata & Conservative Assumptions (§5.10)**: Uses `MetadataPresence = boolean | "unknown"`. Unknown metadata is never silently converted to `false`. When metadata is `"unknown"` (or omitted), conservative defaults apply (assume absence of protection) and an explicit assumption is surfaced in `decision.assumptions` (e.g. `"No circuit breaker detected on call"`), calibrated with confidence `0.90`.
5. **Qualitative Latency**: Supports `failureType: "latency"` deterministically through dependency semantics without quantitative telemetry (milliseconds, percentiles, queueing theory).
6. **Strict Step Boundary**: The Rule Table is purely domain logic independent of PostgreSQL, HTTP/API, React, or job workers. Simulation Engine traversal loop (Step 54), API endpoints (Step 55), and UI mode (Step 56) are strictly excluded from Step 53.

### Architecture & Implementation Details

1. **Domain Types & Contracts (`@fluxora/shared-types`)**:
   - `packages/shared-types/src/simulation.ts`:
     - Added `MetadataPresence = boolean | "unknown"`.
     - Added `DEFAULT_SIMULATION_RULE_TABLE_VERSION = "1.0.0"`.
     - Added `SimulationRuleIds`, `SimulationRuleId` (normative: `CALLS_CIRCUIT_BREAKER`, `CALLS_SYNC_NO_FALLBACK`, `WRITES_FAILURE_DEPENDENT_READS`, `EMITS_CONSUMER_AT_RISK`).
     - Added `AffectedNodeRole` (`"source" | "target" | "none"`).
     - Added `SimulationRuleInput`: `edgeType`, `sourceState`, `targetState`, `sync?`, `hasFallback?`, `hasCircuitBreaker?`, `failureType?`, `isWriteFailure?`, `sourceNodeName?`, `targetNodeName?`, `metadata?`.
     - Added `SimulationRuleDecision`: `matched`, `resultingState?`, `ruleId`, `ruleVersion`, `affectedNode?`, `capped?`, `assumptions`, `confidence`.
     - Added `SimulationRule`: `id`, `version`, `name`, `description`, `supportedEdgeTypes`, `evaluate`.
     - Added `SimulationRuleTable`: `version`, `rules`.
     - Added `ExtractedSimulationEdgeMetadata`: `sync: MetadataPresence`, `hasFallback: MetadataPresence`, `hasCircuitBreaker: MetadataPresence`.

2. **Simulation Rule Table Engine (`packages/shared-types/src/simulation-rules.ts`)**:
   - Canonical Rule IDs:
     - `RULE_ID_CALLS_CIRCUIT_BREAKER = "CALLS+circuit_breaker"`
     - `RULE_ID_CALLS_SYNC_NO_FALLBACK = "CALLS+sync+no_fallback"`
     - `RULE_ID_WRITES_FAILURE = "WRITES+failure"`
     - `RULE_ID_EMITS_CONSUMER_AT_RISK = "EMITS+consumer_only"`
     - `RULE_ID_NO_MATCH = "NO_MATCH"`
   - Normative Rules in `DEFAULT_SIMULATION_RULES`:
     - `callsCircuitBreakerRule`: Matches when callee is impaired and circuit breaker is confirmed present (`hasCircuitBreaker: true`); produces caller `degraded`, `capped: true`.
     - `callsSyncNoFallbackRule`: Matches when callee is impaired, call is synchronous (or unknown), fallback is absent (or unknown), and circuit breaker is absent (or unknown); produces caller `degraded`, `capped: false`. Suppressed by `hasFallback === true` (non-match) and `sync === false` (non-match).
     - `writesFailureRule`: Matches dependent query/read edges (`QUERIES_DB`) against impaired datastores or write failures; produces reader `at_risk`. Explicitly non-matching for dependent writes (`WRITES`).
     - `emitsConsumerAtRiskRule`: Matches event consumer edges (`CONSUMES_EVENT`); produces consumer `at_risk`. Explicitly non-matching for event producers (`EMITS_EVENT`), keeping producers unaffected.
   - Evaluator Functions:
     - `evaluateSimulationRule(input, table?)`: Evaluates against rules in order, returning first matching decision or `NO_MATCH`.
     - `evaluateAllSimulationRules(input, table?)`: Evaluates against all rules in table.
     - `extractSimulationEdgeMetadata(metadata)`: Normalizes metadata properties, preserving explicit `"unknown"` values.
     - `createSimulationRuleInputFromEdge(edge, sourceState, targetState, options?)`: Adapter constructing input from GraphEdge.
     - `isStateMoreSevere(newState, currentState)`: State severity hierarchy (`failed > degraded > at_risk > healthy`).

3. **Bridge & Re-exports (`@fluxora/db`)**:
   - Created `packages/db/src/repositories/simulation-rules.ts` re-exporting the rule engine and contracts.
   - Re-exported from `packages/db/src/index.ts`.

### Verification & Test Matrix

- **Unit Tests**:
  - `packages/db/src/repositories/simulation-rules.test.ts`: 44 tests covering:
    - Rule 1 (`calls.sync.no_fallback`): failure/degradation propagation, healthy/failed caller boundaries, fallback suppression (Correction 1: no match), async call suppression (Correction 2: no match).
    - Rule 2 (`calls.circuit_breaker`): capped propagation (`capped: true`), fail-fast isolation assumptions, non-match on unknown circuit breaker.
    - Conservative defaults & explicit unknown metadata (Correction 4 & §5.10): unknown metadata handling, node name formatting, latency degradation scenario.
    - Rule 3 (`writes.failure`): datastore outage, read-after-write latency assumption, QUERIES_DB dependent reads, regression test for dependent writes (Correction 3: no match).
    - Rule 4 (`emits.consumer_only`): consumer at risk, producer unaffected (no match on EMITS_EVENT).
    - Rule Table priority & evaluation fallthrough.
    - Extensibility & custom versioned rule tables.
    - State severity hierarchy (`isStateMoreSevere`).
    - Metadata extraction and edge adapter helpers.
  - `@fluxora/db`: 16 test files, 197 passed, 5 skipped (total 202).
- **TypeScript & Linting**:
  - `pnpm typecheck`: 0 errors across 7 workspace projects.
  - `pnpm lint`: 0 ESLint errors.
  - `pnpm lint:evidence`: 0 violations; all conclusion write paths invoke `EvidenceWriter`.
  - `pnpm build`: Next.js production build compiled cleanly with Turbopack.
  - `git diff --check`: 0 whitespace or formatting errors.


---

## Global Step 54 — Simulation Engine

### Overview & Objective

Global Step 54 implements the **Simulation Engine** for Phase 8 per:
- `docs/architecture/17-implementation-roadmap.md §Phase 8 Step 3`
- `docs/architecture/04-system-architecture-diagrams.md §4.7`
- `docs/architecture/05-component-responsibilities.md §5.10`
- `docs/architecture/06-database-schema.md` (Scenario, Simulation, SimulationResult, Evidence)
- `docs/architecture/12-testing-strategy.md §12.1`
- `docs/architecture/02-product-scope.md` (MVP simulation boundary)

Its core objective is **Deterministic Scenario Propagation with Convergence, Causal Paths, Assumptions/Confidence, and Evidence-Backed Simulation State Changes**:
To build an in-memory pure domain propagation engine and an atomic database persistence/orchestration layer that executes scenario experiments against versioned graph snapshots using the Step 53 normative rule table.

**Core Invariants Preserved**:
1. **Deterministic Core vs Probabilistic AI Edge**: Graph state initialization, target failure seeding, edge traversal, rule evaluation, and convergence are 100% deterministic and never call an LLM.
2. **Domain / Persistence Separation**: The pure propagation engine (`runSimulationEngine`) is completely decoupled from PostgreSQL and SQL transactions, operating only on in-memory snapshot data. The orchestration layer (`executeSimulation`) handles transactions, RLS tenant boundaries, status updates, and EvidenceWriter persistence.
3. **Monotonic State Transitions**: Transitions only proceed toward greater severity (`healthy (0) -> at_risk (1) -> degraded (2) -> failed (3)`). Competing equal-severity explanations preserve the first deterministic explanation (tie-breaker).
4. **Guaranteed Convergence on Cyclic Graphs**: Monotonicity bounds the total possible transitions across $N$ nodes to at most $3N$, guaranteeing termination without relying on arbitrary hop truncations.
5. **Bidirectional Incident Edge Traversal**: Incident edges are inspected symmetrically; the affected node (`source` or `target`) is determined by the Step 53 rule decision (`affectedNode`).
6. **Full Causal Path & Assumption Preservation**: Every state change records an append-only chain of `SimulationCausalStep` objects linking back to the seeded failure root, carrying cumulative deduplicated assumptions and calibrated confidence.
7. **Atomic EvidenceWriter Integration**: Every persisted `SimulationResult` is atomically committed alongside a corresponding `simulation_state` evidence record citing the underlying graph edge and code provenance. Rolling back the transaction leaves zero unevidenced simulation results.
8. **Analysis-Run Snapshot Isolation**: Graph nodes and edges belonging to foreign analysis runs are rejected (`CrossAnalysisRunBoundaryError`), preventing cross-snapshot contamination.
9. **Strict Step 54 Boundary**: HTTP APIs (Step 55), frontend simulation overlays (Step 56), and golden-fixture evaluations (Step 58) are strictly excluded.

### Architecture & Implementation Details

1. **Domain Contracts & Types (`@fluxora/shared-types`)**:
   - `packages/shared-types/src/simulation.ts`:
     - Added `RULE_ID_TARGET_FAILURE = "target_failure"`.
     - Added `SimulationCausalStep`: `nodeId`, `edgeId?`, `ruleId`, `ruleVersion`, `previousState`, `resultingState`, `assumptions`, `confidence`, `capped?`.
     - Added `SimulationPropagationPathStep = SimulationCausalStep | string`.
     - Updated `SimulationResult.propagationPath` to `readonly (SimulationCausalStep | string)[]`.
     - Added `SimulationNode`: `id`, `canonicalId?`, `nodeType?`, `name`, `path?`, `metadata?`, `confidence?`, `analysisRunId?`.
     - Added `SimulationEdge`: `id`, `sourceNodeId`, `targetNodeId`, `edgeType`, `canonicalId?`, `metadata?`, `confidence?`, `provenance?`, `analysisRunId?`.
     - Added `SimulationGraphSnapshot`: `analysisRunId`, `nodes`, `edges`.
     - Added `SimulationEngineInput`: `scenario`, `graph`, `ruleTable?`, `options?`.
     - Added `SimulationEngineNodeResult`: `nodeId`, `resultingState`, `propagationPath`, `ruleApplied`, `assumptions`, `confidence`, `capped?`.
     - Added `SimulationEngineResult`: `converged`, `iterations`, `ruleTableVersion`, `results`, `nodeStates`.

2. **Evidence Writer Extension (`@fluxora/db`)**:
   - `packages/db/src/repositories/evidence-writer.ts`:
     - Added `EvidenceWriter.createSimulationStateEvidence(...)`: constructs deterministic `CreateEvidenceInput` with `subjectType: "simulation_state"`, `subjectId: simulationResultId`, preserving graph-edge file/symbol/line coordinates and relationship descriptions without coordinate fabrication.
   - `packages/db/src/repositories/evidence-lint.ts`:
     - Added `packages/db/src/repositories/simulation-engine.ts` to `DEFAULT_CONCLUSION_WRITE_TARGETS`.
     - Extended AST lint to detect `writesSimulationResults` and verify invocation of `EvidenceWriter.createSimulationStateEvidence`.

3. **Simulation Engine Implementation (`packages/db/src/repositories/simulation-engine.ts`)**:
   - Error Hierarchy:
     - `SimulationEngineValidationError`
     - `UnsupportedScenarioFailureTypeError`
     - `SimulationConvergenceError`
     - `CrossAnalysisRunBoundaryError`
     - `ScenarioNotFoundError`
     - `SimulationNotFoundError`
   - Pure Domain Engine (`runSimulationEngine`):
     - Validates MVP failure types (`unavailable` or `latency`).
     - Defensively verifies snapshot nodes and edges match `analysisRunId`.
     - Indexes nodes and incident edges with deterministic sorting (`sourceNodeId ASC`, `targetNodeId ASC`, `edgeType ASC`, `id ASC`).
     - Initializes all nodes to `healthy`.
     - Seeds target failure (`unavailable` -> `failed`, `latency` -> `degraded`) with `RULE_ID_TARGET_FAILURE`.
     - Processes deterministic FIFO worklist: evaluates incident edges via `evaluateSimulationRule`, enforces `isStateMoreSevere`, appends causal steps, propagates deduplicated assumptions, isolates cascading failure when `capped === true`, and enqueues affected nodes.
   - Database Orchestration Layer (`executeSimulation`):
     - Enforces tenant isolation via `withTenant`.
     - Transitions simulation status: `pending -> running`.
     - Fetches tenant-scoped graph snapshot via `getGraphStateForAnalysisRunTx`.
     - Invokes `runSimulationEngine`.
     - Persists `SimulationResult` records via atomic upsert (`ON CONFLICT (simulation_id, node_id) DO UPDATE`).
     - Links each result to base edge provenance and writes `simulation_state` evidence batch via `EvidenceWriter.writeEvidenceBatchTx`.
     - Transitions simulation status: `running -> completed`.
     - On failure, rolls back transaction and marks simulation as `'failed'`.

### Verification & Test Matrix

- **Unit & Hand-Built Full-Scenario Tests (`src/repositories/simulation-engine.test.ts`)**:
  - Test 1: Single unavailable target seeds FAILED and leaves unrelated nodes healthy.
  - Test 2: One-hop synchronous CALLS degrades caller.
  - Test 3: Two-hop propagation through intermediate degraded node.
  - Test 4: Circuit breaker isolates failure with caller DEGRADED and capped=true.
  - Test 5: Fallback suppresses CALLS propagation.
  - Test 6: Async CALLS does not propagate impairment.
  - Test 7: Database outage places dependent reader at risk (QUERIES_DB).
  - Test 8: Dependent write is not propagated by WRITES+failure (Step 53 correction).
  - Test 9: Event broker impairment places consumer at risk (CONSUMES_EVENT).
  - Test 10: Producer remains unaffected by event broker failure (EMITS_EVENT).
  - Test 11: Latency scenario seeds DEGRADED and propagates qualitatively without numerical modeling.
  - Test 12: Cyclic dependencies converge deterministically without infinite loop.
  - Test 13: Fan-out propagates independently to multiple callers.
  - Test 14: Fan-in applies state changes monotonically to the most severe state.
  - Test 15: Mixed rules graph evaluates only supported rules and ignores irrelevant edges.
  - Test 16: Monotonic state invariant - node never reverts to a less severe state.
  - Test 17: Multiple executions produce strictly identical results, orderings, and paths.
  - Test 18: Conservative Step 53 assumptions for unknown metadata preserved into engine output.
  - Test 19: Cross-analysis-run boundary rejection throws CrossAnalysisRunBoundaryError.
  - Test 20: Unsupported scenario failure type throws UnsupportedScenarioFailureTypeError.
  - Test 21 (Defensive): Missing target node throws SimulationEngineValidationError.
  - Test 22 (Defensive): Edge referencing unknown source node throws SimulationEngineValidationError.
  - Test 23 (Defensive): Edge referencing unknown target node throws SimulationEngineValidationError.
  - Test 24 (Defensive): Missing or invalid snapshot analysisRunId throws SimulationEngineValidationError.
  - Test 25 (Defensive): Edge with incompatible analysisRunId throws CrossAnalysisRunBoundaryError.
  - Test 26 (Defensive): Convergence safety guard activation throws SimulationConvergenceError when maxIterations is exceeded.
- **Database Persistence & Invariant Tests**:
  - Test 27: `executeSimulation` runs scenario, persists SimulationResults and Evidence atomically.
  - Test 28: Deterministic idempotency across reruns without duplicate rows.
  - Test 29: Status transitions to `failed` and rolls back on invalid failure type.
  - Test 30: Tenant isolation: Org B cannot execute or access Org A simulation.
  - Test 31 (Defensive): `executeSimulation` rolls back results and marks simulation as failed when evidence persistence fails.
- **Evidence Linter Tests (`src/repositories/evidence-audit.test.ts`)**:
  - A4: Linter detects missing evidence on raw simulation result write.
  - A5: Linter passes when EvidenceWriter is properly invoked for simulation state.
  - A6: CI lint check passes for all 5 configured conclusion-producing target files.
- **Static Verification & Builds**:
  - `pnpm test`: 223 passed across 17 test files in `@fluxora/db`.
  - `pnpm typecheck`: 0 errors across all 7 workspace projects.
  - `pnpm lint`: 0 ESLint errors.
  - `pnpm lint:evidence`: 0 violations across 5 conclusion-producing targets.
  - `pnpm build`: Next.js production build cleanly compiled.
  - `git diff --check`: 0 whitespace or formatting issues.

---

## Global Step 55 — Simulation HTTP APIs

### Overview & Objective

Global Step 55 implements the **Simulation HTTP APIs** for Phase 8 per:
- `docs/architecture/17-implementation-roadmap.md §Phase 8 Step 4`
- `docs/architecture/04-system-architecture-diagrams.md §4.7`
- `docs/architecture/05-component-responsibilities.md §5.3` (API Server) and `§5.10` (Simulation Engine)
- `docs/architecture/02-product-scope.md` (MVP simulation boundary)
- `docs/architecture/06-database-schema.md` (Scenario, Simulation, SimulationResult, Evidence)
- `docs/architecture/07-api-architecture.md §7.2` (Simulation endpoints)

Its core objective is **Exposing Deterministic Simulation Capabilities via Secure, Tenant-Scoped HTTP Endpoints**:
Expose the existing Step 52 persistence models, Step 53 simulation rules, and Step 54 simulation engine (`executeSimulation`) through native `node:http` API endpoints with strict authentication, tenant boundary isolation, payload validation, and deterministic results serialization.

### The Four HTTP Endpoints

1. **Endpoint A — Create a Scenario (`POST /scenarios` & `POST /api/v1/scenarios`)**:
   - Creates a scenario using existing domain contracts and repository conventions.
   - Requires non-empty `name`, valid UUID `target_node_id`, and supported `failure_type`.
   - Requires repository scoping via `repository_id` or `analysis_run_id` (or both).
   - Validates target node existence and analysis-run compatibility within the tenant.
   - Restricts failure types to MVP-supported values: `"unavailable"` and `"latency"`. Explicitly rejects unsupported types (`"capacity"`, `"removal"`).
   - Responds with `201 Created` and direct `ScenarioResponse` (without redundant wrapper).

2. **Endpoint B — Run a Scenario (`POST /scenarios/:id/run` & `POST /api/v1/scenarios/:id/run`)**:
   - Executes an authorized scenario through the Step 54 `executeSimulation(...)` engine.
   - Loads the scenario within the authenticated tenant boundary; returns `404 Not Found` if missing or foreign.
   - Resolves target analysis run (from request body, scenario parameters, or target node snapshot).
   - Verifies target node membership in the analysis run snapshot.
   - Initializes a Simulation record (`pending`), invokes `executeSimulation`, and transitions through the lifecycle (`running -> completed` or `failed`).
   - Execution is synchronous: returns `200 OK` with full outcome (`SimulationResponse`, `results`, `assumptions`, convergence metrics). Does not return `202 Accepted` because no asynchronous background queue is used.
   - Execution model & result persistence idempotency: Each accepted HTTP request creates a distinct Simulation record (no request-level deduplication). Within each simulation, result persistence is idempotent via Step 54's `ON CONFLICT (simulation_id, node_id) DO UPDATE` to prevent duplicate result rows.

3. **Endpoint C — Retrieve a Simulation (`GET /simulations/:id` & `GET /api/v1/simulations/:id`)**:
   - Retrieves simulation metadata and execution status for the authenticated tenant.
   - Scoped strictly to `organization_id` via tenant join; returns `404 Not Found` for nonexistent or cross-tenant simulations.
   - Returns simulation identifier, scenario identifier, analysis run identifier, execution status, timestamps, and result summary.

4. **Endpoint D — Retrieve Simulation Results (`GET /simulations/:id/results` & `GET /api/v1/simulations/:id/results`)**:
   - Retrieves persisted `SimulationResult` records for the specified authorized simulation.
   - Returns deterministic results ordered by `created_at ASC, id ASC`.
   - Preserves full causal paths (`SimulationCausalStep[]`), applied rule identifiers, explicit assumptions, and confidence scores without summarization or truncation.
   - Gracefully returns empty results array (`total: 0`) for simulations with no persisted results.

### Authentication & Tenant Isolation

- Enforces Bearer JWT verification via `authenticateClerkToken`.
- Validates connected GitHub identity (`isCanonicalGithubId`) and provisions/loads tenant organization membership via `provisionGithubUser` and `getUserById`.
- Rejects explicit caller-specified `organization_id` or `organizationId` in request bodies (`400 invalid_request`).
- Prevents cross-tenant access and enumeration: queries verify tenant ownership via joins on `organizations` and `scenarios`. Foreign resources return `404 Not Found` rather than leaking existence.

### Error Handling & HTTP Status Conventions

- `400 invalid_request`: Missing required fields, invalid UUIDs, tenant body override, incompatible node/run relationships.
- `400 unsupported_failure_type`: Unsupported failure types (`"capacity"`, `"removal"`).
- `400 invalid_json`: Malformed JSON request bodies.
- `401 invalid_session`: Missing or invalid Bearer authentication header.
- `403 github_account_required`: Authenticated identity lacking connected GitHub account.
- `403 tenant_session_rejected`: Account cannot be loaded for tenant organization.
- `404 not_found`: Missing or cross-tenant scenario, simulation, or results.
- `404 analysis_snapshot_unavailable`: Missing or cross-tenant analysis run snapshot.
- `405 method_not_allowed`: Unsupported HTTP methods on registered simulation routes.
- `413 payload_too_large`: Request body exceeding 16KB limit.
- `415 unsupported_media_type`: Request body with non-JSON Content-Type.
- `422 simulation_convergence_failure`: Convergence guard tripped in cyclic graphs.
- `500 internal_error`: Internal server or unexpected database errors.

### Implementation Architecture

- `packages/shared-types/src/simulation.ts`: Added HTTP API contracts (`CreateScenarioRequest`, `ScenarioResponse`, `RunScenarioRequest`, `SimulationResultResponse`, `SimulationResponse`, `SimulationResultsListResponse`).
- `apps/api/src/http/simulation-request.ts`: URL regex patterns (`SCENARIOS_PATTERN`, `SCENARIO_RUN_PATTERN`, `SIMULATION_GET_PATTERN`, `SIMULATION_RESULTS_GET_PATTERN`), route matchers, `SimulationRequestValidationError`, and body parsers.
- `apps/api/src/http/simulation-response.ts`: Pure response serialization formatting scenarios, simulations, and result collections.
- `apps/api/src/http/simulation.ts`: Handlers (`handleCreateScenario`, `handleRunScenario`, `handleGetSimulation`, `handleGetSimulationResults`) with dependency injection for unit and integration testing.
- `apps/api/src/http/server.ts`: Route registration, CORS preflight integration, and 405 Method Not Allowed handling.

### Explicit Scope Exclusions

- No rewrite of Step 54 Simulation Engine or Step 53 Rule Table.
- No frontend simulation mode overlay or React components (deferred to Step 56).
- No golden-fixture validation scenarios (deferred to Step 58).
- No background workers, job queues, or asynchronous execution for simulation runs.
- No AI/LLM narrative generation or probabilistic inference (deferred to Phase 9).


---

## Global Step 56 — Simulation Studio UI

### Overview & Objective

Global Step 56 implements the **Simulation Studio UI** for Phase 8 per:
- `docs/architecture/17-implementation-roadmap.md §Phase 8 Step 5`
- `docs/architecture/04-system-architecture-diagrams.md §4.7`
- `docs/architecture/05-component-responsibilities.md §5.3` (API Server — Node native `node:http`) and `§5.10` (Simulation Engine)
- `docs/architecture/02-product-scope.md` (MVP simulation boundary)
- `docs/architecture/07-api-architecture.md §7.2` (Simulation endpoints)

Its core objective is **Delivering a Production-Quality Simulation Studio Workbench**:
Provide a comprehensive, responsive Next.js App Router application page (`/simulations`) where authenticated users can select repositories and analysis run snapshots, query real graph nodes to seed failure scenarios, create versioned scenarios via `POST /api/v1/scenarios`, run deterministic propagation runs via `POST /api/v1/scenarios/:id/run`, inspect affected nodes in a filterable/sortable table, and explore multi-hop causal chains with explicit assumptions, confidence scores, and circuit-breaker capping indicators.

### Key Architectural Features & Decisions

1. **Dedicated Route & URL Synchronization (`/simulations`)**:
   - Location: `apps/web/src/app/simulations/page.tsx`
   - Server-side Clerk authentication check via `await auth()`; unauthenticated users are redirected to sign-in with preserved return back URL.
   - Deep-linking support via search parameters: `repository_id` / `repo_id`, `analysis_run_id` / `run_id`, `start_node_id`, `target_node_id` / `node_id`, `scenario_id`, `simulation_id`.
   - Convenience redirects: `/simulation` redirects to `/simulations`; `/repositories/[repoId]/simulation` scopes to `repository_id=${repoId}` and redirects to `/simulations`.
   - Connected navigation: Links added from Dashboard (`/dashboard`) and Architecture Explorer header bar.

2. **Dual-Column Workbench Interface (`SimulationStudio.tsx`)**:
   - **Configuration & Controls (Left Column)**:
     - Repository & analysis run selection with format validation (UUID regex). Includes action to query snapshot nodes via `POST /api/v1/graph/query`.
     - Target node failure seed selection with real-time text search over actual graph nodes.
     - Scenario name input with required non-empty validation.
     - Failure type selection restricted to MVP supported types: `"unavailable"` and `"latency"`.
     - Distinct **Create Scenario** action button (`POST /api/v1/scenarios`) with in-flight loading states.
     - Distinct **Run Simulation** action button (`POST /api/v1/scenarios/:id/run`) with duplicate-submission prevention.
   - **Outcomes & Causal Inspection (Right Column)**:
     - Impact summary: Total affected count (derived from `total` or results length), breakdown by canonical state (`failed`, `degraded`, `at_risk`, `healthy`), circuit-breaker capped count, convergence status, and iterations.
     - Affected nodes table: Filterable by state (`all`, `failed`, `degraded`, `at_risk`, `healthy`) and searchable by node name/ID/rule. Sortable by canonical state severity (`failed > degraded > at_risk > healthy`), name, confidence, and path length. Row selection activates causal path inspection.
     - Causal path inspector: Step-by-step breadcrumb timeline rendering state transitions (`previousState → resultingState`), rule ID & version, edge ID (or `"None (Seed target failure)"`), capped badge, explicit assumptions list, and confidence.
     - Details & limitations: Displays runtime IDs, derived rule table version (from causal step metadata), deterministic guarantees, qualitative latency limitations, and repository/analysis context resolution notes.

3. **Step 55 Contract Alignment & Response Shape Mapping**:
   - Scenario Creation (`POST /api/v1/scenarios`): Sends established fields `name`, `target_node_id`, `failure_type`, `repository_id`, `analysis_run_id`, and optional `parameters`. Never sends `seed_failures` or client-specified `organization_id`. Consumes verified `ScenarioResponse` shape.
   - Simulation Execution (`POST /api/v1/scenarios/:id/run`): Sends optional `analysis_run_id`. Consumes `SimulationResponse` containing `status`, `total_results`, `converged`, `iterations`, `results`, and `assumptions`.
   - Result List Retrieval (`GET /api/v1/simulations/:id/results`): Consumes `SimulationResultsListResponse` containing `simulation_id`, `results`, and `total` (not `total_affected`).
   - Node Result Model: Consumes `SimulationResultResponse` containing `node_id`, `resulting_state`, `state`, `propagation_path` (array of `SimulationCausalStep | string`, not `causal_steps`), `rule_applied`, `assumptions`, and `confidence`.
   - Derived Metadata Discipline: `rule_table_version` is derived from causal step metadata without assuming top-level presence in API responses. `converged` and `iterations` are displayed when returned by run execution and omitted when undefined (as on `GET /simulations/:id`).

4. **Dependent Selection Invalidation**:
   - Changing Repository ID invalidates analysis run, target node, loaded graph nodes, scenario ID, simulation outcome, and results table.
   - Changing Analysis Run ID invalidates target node, loaded graph nodes, scenario ID, simulation outcome, and results table.
   - Changing Target Node invalidates scenario ID, simulation outcome, and results table.

5. **Honest Simulation Confidence & Qualitative Latency**:
   - Explicitly displays that confidence scores reflect static metadata completeness and conservative assumptions, not statistical real-world failure probabilities or SLA guarantees.
   - Clarifies that latency degradation simulates at-risk dependency propagation through topology without fabricating numerical millisecond queueing metrics.
   - Network and backend errors (401, 404, 422 convergence failure, 500) are rendered as explicit error banners and never disguised as successful empty simulations.

### Implementation Architecture

- `apps/web/src/components/simulation/simulation-types.ts`: Domain types, impact summary models, filter states, and API result wrappers.
- `apps/web/src/components/simulation/simulation-api.ts`: Typed API client functions for graph querying, scenario creation, simulation execution, and results retrieval.
- `apps/web/src/components/simulation/simulation-helpers.ts`: Pure computation helpers for impact summaries across all 4 canonical states, sorting/filtering, causal step extraction from `propagation_path`, and form validation.
- `apps/web/src/components/simulation/SimulationStudio.tsx`: Full interactive React workbench component.
- `apps/web/src/components/simulation/index.ts`: Barrel exports.
- `apps/web/src/app/simulations/page.tsx`: Server component App Router page with Clerk authentication and search parameter resolution.
- `apps/web/src/app/simulation/page.tsx`: Convenience route redirecting to `/simulations`.
- `apps/web/src/app/repositories/[repoId]/simulation/page.tsx`: Convenience route redirecting repository-scoped requests to `/simulations`.
- `apps/web/src/app/dashboard/page.tsx`: Added link to Simulation Studio.
- `apps/web/src/app/repositories/[repoId]/explorer/explorer-client.tsx`: Added Simulation Studio button to explorer header.
- `apps/web/src/components/simulation/simulation-studio.test.ts`: 21 focused tests covering form validation, Step 55 request/response serialization, dependent invalidation, multi-hop causal paths, canonical states, and error handling.
- `apps/api/src/http/simulation-web-contract.test.ts`: 8 API regression tests validating that the frontend's serialized payloads pass Step 55's actual `parseCreateScenarioBody` and `parseRunScenarioBody` parsers and serializers.

### Explicit Scope Exclusions

- No golden-fixture benchmark evaluations (reserved for Step 58).
- No speculative failure types (`capacity`, `removal`).
- No AI/LLM narrative explanations (reserved for Phase 9).
- No background workers or queueing for simulations.

---

## Global Step 57 — Simulation Mode Overlay in Architecture Explorer

### Overview & Objective

Global Step 57 connects persisted deterministic failure-simulation results (persisted in Step 54/55 and authored/run in Step 56 Simulation Studio) directly to the interactive Architecture Explorer at `/repositories/[repoId]/explorer`.

Authenticated users can load a persisted simulation run by its UUID—either manually via the Simulation Mode Bar or through URL deep-linking (`?simulation_id=<uuid>`)—and observe the failure propagation directly on the real React Flow architecture graph.

The overlay highlights affected components across all 4 canonical simulation states (`failed`, `degraded`, `at_risk`, `healthy`), visually traces the causal propagation edges between components, surfaces circuit-breaker capped boundaries, preserves neutral presentation for unreached/unaffected nodes without fabricating healthy statuses, and exposes step-by-step causal evidence in the Node Inspector.

### Core Architectural Decisions & Invariants

1. **Analysis-Run Snapshot Isolation**:
   - A simulation is strictly scoped to an analysis-run snapshot (`simulation.analysis_run_id`).
   - Before applying a simulation overlay, the Explorer verifies:
     ```ts
     simulation.analysis_run_id === explorerContext.analysisRunId
     ```
   - If a simulation belongs to a different snapshot, the overlay is rejected with a clear context-mismatch error (`simulation_context_mismatch`). The existing graph topology is preserved, and mismatched results are never rendered over foreign graph nodes.

2. **Semantic Truth for Absent Nodes ("No Result" vs "Healthy")**:
   - A graph node absent from the simulation results was unreached or unaffected by propagation.
   - Nodes absent from the simulation results must **never** be labeled `healthy`.
   - Absent nodes retain their ordinary Architecture Explorer node appearance (opacity 1.0, no grayscale or faded styling, no artificial 'NO RESULT' badge modifying graph node presentation).
   - The Node Inspector explicitly explains that the component was not evaluated by the simulation. Only explicit results returned by the deterministic engine establish a component's resulting state.

3. **Pure Normalized State View Model (`simulation-mode-data.ts`)**:
   - Normalizes raw `SimulationResponse` and `SimulationResultResponse[]` into an immutable `NormalizedSimulationModeState` view model.
   - Indexes results by `nodeId` in `Map<string, SimulationResultResponse>` and causal edges in `Set<string>` for $O(1)$ graph canvas lookups during render cycles.
   - Resolves duplicate node results deterministically by state severity (`failed` > `degraded` > `at_risk` > `healthy`), with `causalEdgeIds` and `ruleTableVersion` derived strictly from final accepted results after duplicate resolution to prevent stale edge or rule-version leakage from discarded results.
   - Computes canonical aggregate metrics (`failed`, `degraded`, `at_risk`, `healthy`, `capped`, `total`) and LOD slice metrics (`visibleAffectedNodes`, `hiddenAffectedNodes`).
   - Validates canonical states against domain enum bounds; invalid or unrecognized states are never converted into `at_risk` or other valid states, but are retained in `invalidResultsByNodeId` strictly for diagnostics without inflating canonical metrics or generating causal edges.
   - Parses structured `SimulationCausalStep` breadcrumbs from `propagation_path` (supporting both structured objects and legacy formatted strings). Rejects steps missing a canonical `nodeId`, `previousState`, or `resultingState` rather than misattributing values from the enclosing result in multi-node paths.

4. **Mutual Exclusivity of Visualization Overlays**:
   - Simulation Mode and Change Mode represent distinct analytical lenses.
   - When Simulation Mode is active and ready, it takes visual precedence on the React Flow canvas to prevent ambiguous or contradictory multi-colored borders.
   - Disabling or clearing Simulation Mode seamlessly restores the underlying Change Mode overlay without requiring a re-fetch of PR impact analysis.
   - Selected-node styling priority is preserved across both modes.

5. **Deterministic Causal Edge Highlighting**:
   - The graph canvas highlights only edge IDs explicitly identified in structured causal propagation steps (`step.edgeId`).
   - Causal edges are rendered with high-visibility failure stroke styling (`#dc2626`, 3px width, opacity 1.0); non-causal edges receive muted opacity (0.35).
   - Seed target failure steps have no edge ID (`null`) and do not synthesize phantom edges.
   - Causal edges exclusively reflect final accepted node results; edges from superseded lower-severity duplicate results are discarded.

6. **Bounded Polling Lifecycle & Stale Response Isolation (`explorer-data.ts` & `explorer-client.tsx`)**:
   - Bounded automatic polling (maximum 15 attempts, 4000ms interval) executes exclusively for `pending` or `running` simulations.
   - No polling is scheduled when UI status is `loading` (active fetch in progress) or `error`, preventing overlapping GET requests and automatic retries upon failure.
   - Polling budgets are strictly scoped per simulation ID; switching simulation IDs resets the attempt counter to 0.
   - Active timers are cancelled on component unmount, mode disable, simulation change, or execution completion/failure.
   - Asynchronous responses from superseded simulations are guarded via target simulation ID checking and discarded to prevent state clobbering.

7. **Honest Confidence & Static Assumptions Notice**:
   - Prominently displayed in both `SimulationModeBar` and `NodeInspectorPanel`:
     > *"Simulation confidence reflects deterministic rule confidence and static metadata assumptions. It is not a real-world failure probability."*
   - Explains that latency degradation models topology-driven risk propagation rather than fabricated numerical millisecond queueing metrics.

### Implementation Structure

- `apps/web/src/components/graph/simulation-mode-data.ts`:
  Pure helper functions: `normalizeSimulationResponse`, `extractSimulationCausalSteps`, `computeSimulationSliceMetrics`, `buildExplorerSimulationUrl`, `isCanonicalSimulationState`, `getSimulationStateBadgeConfig`, `formatSimulationConfidence`. Accurately derives causal edges and rule-table versions from accepted results, rejecting malformed causal steps.
- `apps/web/src/components/graph/SimulationModeBar.tsx`:
  Simulation Mode header component: mode toggle, manual simulation UUID input with synchronized parent prop reflection, Load/Clear/Retry buttons, loading spinner, error banners, summary metric chips, honest confidence notice, and expandable visual legend.
- `apps/web/src/components/graph/node-styles.ts`:
  Visual styling computation: applies distinct border colors, background colors, and box shadows for canonical simulation states (`#dc2626` failed, `#d97706` degraded, `#eab308` at-risk, `#059669` healthy); unreached and invalid nodes retain their ordinary Architecture Explorer node appearance.
- `apps/web/src/components/graph/NodeRenderer.tsx`:
  React Flow node component: renders simulation state badge (`FAILED`, `DEGRADED`, `AT RISK`, `HEALTHY`, `CAPPED`), simulation confidence percentage, and data attributes for testing. Unreached nodes receive no simulation badge and retain their base graph appearance.
- `apps/web/src/components/graph/GraphCanvas.tsx`:
  Graph canvas integration: accepts `simulationMode` prop, highlights causal edges in failure red (`#dc2626`, 3px width), and displays LOD slice indicator when affected nodes exist outside the current viewport.
- `apps/web/src/components/graph/node-inspector-data.ts`:
  Node inspector extension: adds dedicated **Simulation Result** section detailing applied rule ID/version, calibrated confidence, explicit static metadata assumptions, and chronological causal propagation steps (`previousState → resultingState`, rule ID, edge ID, capped status).
- `apps/web/src/app/repositories/[repoId]/explorer/explorer-data.ts` & `page.tsx`:
  Server route handling: parses `simulation_id` query parameter into `initialSimulationId` in `ResolvedAnalysisContext`. Implements bounded polling controller (`createSimulationPollController`) and polling eligibility predicate (`shouldScheduleSimulationPoll`).
- `apps/web/src/app/repositories/[repoId]/explorer/explorer-client.tsx`:
  Client integration: orchestrates `simulationModeState`, syncs `simulation_id` search param, manages polling controller with attempt reset on ID switch, guards against active-fetch overlaps and stale async responses, enforces analysis-run snapshot isolation, handles mismatched metadata and results responses with guarded error transitions preventing stuck loading states, and injects simulation props into `GraphCanvas` and `NodeInspectorPanel`.
- `apps/web/src/components/simulation/SimulationStudio.tsx`:
  Bidirectional deep-link: adds "View on Architecture Graph" action button to the Simulation Studio results header, computing canonical explorer URLs via `buildExplorerSimulationUrl`.
- `apps/web/src/components/graph/simulation-mode.test.ts`:
  49 unit tests covering normalization, canonical states, missing/invalid previous state rejection, missing step nodeId/resultingState rejection, circuit-breaker caps, seed step handling, duplicate resolution with stale causal edge discarding, failure states, pending/running lifecycle states, empty/converged messaging, LOD slice metrics, visual styling, NodeRenderer markup, interactive SimulationModeBar button click/input synchronization, and NodeInspectorPanel causal paths.
- `apps/web/src/app/repositories/[repoId]/explorer/explorer.test.ts`:
  31 unit tests including dedicated polling lifecycle tests (pending/running polling, active-fetch/error suppression, completed/failed termination, per-ID budget reset, max 15 attempts, mode disable cleanup) and mismatched response regression tests (metadata mismatch, results mismatch, stuck loading prevention, and stale response isolation).

### Explicit Scope Exclusions

- No re-implementation or modification of Step 54 Simulation Engine or Step 53 Rule Table.
- No new database tables, migrations, or backend API endpoints.
- No background queue workers for simulations.
- No speculative failure types (`capacity`, `removal`).
- No probabilistic machine learning or LLM-generated simulation graphs.
- No golden-fixture benchmark test suites (reserved for Step 58).

---

## Production Hardening — Fix 1, Fix 1B, Fix 1C & Fix 1D: Job Queue RLS, Least-Privilege Worker Access, and Review Corrections

### 1. Problem & Threat Model

The `public.jobs` table uses forced row-level security (`FORCE ROW LEVEL SECURITY`). Its tenant policies rely on `fluxora_current_org_id()`, which evaluates `current_setting('app.current_org_id', true)`.

However, the background worker queue is intentionally global and cross-tenant:
- Ingestion, PR analysis, and simulation jobs from multiple customer organizations must be claimed and processed by a distributed pool of worker instances.
- The worker claims jobs without establishing a tenant context.
- While queue operations used `SECURITY DEFINER` functions (`fluxora_claim_next_job`, `fluxora_complete_job`, `fluxora_fail_job`, `fluxora_retry_failed_job`), PostgreSQL's `SECURITY DEFINER` executes with the privileges of the function owner. When the function owner is a non-superuser or subject to forced RLS without role-specific bypass policies, RLS evaluation evaluates against the owner's session and filters all jobs.
- Prior tests ran using the `postgres` superuser, masking this failure mode.
- In production reviews (Fix 1B, 1C, 1D), additional vulnerabilities and operational risks were identified and addressed:
  1. **PoolClient vs Pool Detection**: In `packages/db/src/repositories/job.ts`, `withWorkerClient` checked `"query" in clientOrPool && !("connect" in clientOrPool)`. In node-postgres, `pg.PoolClient` inherits `connect` from `pg.Client`, causing caller-supplied pool clients to be misclassified as pools and re-connected.
  2. **Destructive Migration Tests on Non-Disposable Servers**: The incremental migration integration test dropped `fluxora_inc_migration_test` and `fluxora_migrator_test` on whatever server was specified in the URL. A database different from `DATABASE_URL` does not prove the server is disposable.
  3. **Partial Fixture Cleanup in Queue Tests**: In `packages/db/src/repositories/job-queue-rls.test.ts`, cleanup checked `if (pool && orgA && orgB)`. If `orgA` succeeded but `orgB` failed, `orgA` was never cleaned up.
  4. **Migration 0021 Ownership Ordering**: In `0021_job_queue_hardening.sql`, `DROP FUNCTION IF EXISTS public.fluxora_retry_failed_job(uuid, integer)` was placed before obtaining temporary owner authority. Under non-superuser migration roles on deployment platforms (e.g. Render), dropping a function owned by `fluxora_queue` fails without authority.
  5. **Atomic Retry Authorization**: The historical 2-argument `fluxora_retry_failed_job(uuid, integer)` allowed any caller to retry any failed job across any organization without verifying worker identity or lease validity.
  6. **Role Attribute Integrity**: The dedicated `fluxora_queue` role required strict validation across all 7 PostgreSQL role attributes to prevent privilege escalation.
  7. **Host Allowlist Validation Before Database Connection**: In `packages/db/src/repositories/job-queue-rls.test.ts`, `fetchDatabaseIdentity()` previously connected to `FLUXORA_QUEUE_TEST_DATABASE_URL` before verifying that the server was an approved local/CI host, risking running migrations or SQL queries against an unapproved or remote database.

### 2. Architectural Design & Invariants

1. **Reliable PoolClient Detection & Caller-Owned Lifecycle**:
   - `isPoolClient(clientOrPool)` reliably distinguishes `pg.PoolClient` from `pg.Pool`: verifies `release` is a function, rejects `instanceof pg.Pool`, and rejects objects with pool-level counters (`totalCount`).
   - For a supplied `PoolClient`, `withWorkerClient` executes the callback using that client directly without calling `connect()`, `release()`, or altering its role context (`SET ROLE` / `RESET ROLE` are omitted).
   - For a client checked out from a pool, `withWorkerClient` validates the role configuration first via `localDatabaseRole()` before acquiring a connection from the pool. If configuration is invalid (e.g. unsafe identifier), an error is thrown before `pool.connect()`, preventing connection leaks.
   - Once acquired, `withWorkerClient` executes `SET ROLE` when configured, executes `RESET ROLE` upon completion or callback failure, and destroys tainted connections on reset failure via `client.release(resetErr)`.
   - Comprehensive unit tests in `packages/db/src/repositories/job-worker-client.test.ts` verify caller-supplied pool clients, pool-acquired clients, normal paths, callback-failure paths, SET ROLE failure paths, RESET ROLE failure paths, and regression tests ensuring invalid role configuration never leaks connections.

2. **Destructive Migration Test Safety & CI Guarantees**:
   - Introduced explicit opt-in variable: `FLUXORA_ALLOW_DESTRUCTIVE_QUEUE_MIGRATION_TESTS=true`.
   - Restricted automated destructive tests to an explicit allowlist of supported disposable local/CI hosts: `localhost`, `127.0.0.1`, `::1`, `[::1]`, `postgres`.
   - Before connecting to the administrative database or performing any `DROP` or `CREATE` operations, `assertApprovedDestructiveQueueTestHost()` validates the hostname from `FLUXORA_QUEUE_TEST_DATABASE_URL` and rejects unapproved remote hosts with a clear safety violation error.
   - Distinctness check: asserts that `INC_TEST_DB` (`fluxora_inc_migration_test`) is distinct from both `DATABASE_URL` and `FLUXORA_QUEUE_TEST_DATABASE_URL`, and never targets developer databases (`fluxora_dev` or `*_dev`).
   - CI workflow (`.github/workflows/ci.yml`) sets `FLUXORA_ALLOW_DESTRUCTIVE_QUEUE_MIGRATION_TESTS: "true"` exclusively for its dedicated disposable PostgreSQL container service, validated via `actionlint` and YAML parser.
   - Non-silent CI enforcement: in CI, if required test database configuration or safety opt-in is absent, the test fails immediately rather than silently skipping. Unit tests verify unapproved remote host rejection before any database connection or mutation.

3. **Independent Partial Fixture Cleanup**:
   - In `packages/db/src/repositories/job-queue-rls.test.ts`, `orgA` and `orgB` are deleted independently.
   - If only one fixture was created before a failure, that fixture is still cleaned up.
   - Teardown attempts all cleanup operations and surfaces any errors via `AggregateError` so cleanup failures fail the test.

4. **Dedicated Least-Privilege Function Owner (`fluxora_queue`)**:
   - `NOLOGIN`, `NOSUPERUSER`, `NOCREATEROLE`, `NOCREATEDB`, `NOBYPASSRLS`, `NOINHERIT`, `NOREPLICATION`.
   - Migration `0021_job_queue_hardening.sql` strictly validates all 7 role attributes and fails the migration if any unsafe attribute is present.
   - Column-specific grants: `SELECT` on `public.jobs` and `UPDATE` only on mutable queue lifecycle columns.

5. **Atomic Worker-Authorized Retry Model**:
   - Dropped the insecure 2-argument signature `public.fluxora_retry_failed_job(uuid, integer)`.
   - Created atomic `public.fluxora_retry_failed_job(p_job_id uuid, p_worker_id text, p_retry_delay_seconds integer DEFAULT 0, p_error text DEFAULT NULL)`.
   - Requires `j.id = p_job_id AND j.status = 'running' AND j.locked_by = p_worker_id AND j.lease_expires_at > pg_catalog.now()`.
   - Atomically transitions to `'pending'` (if `attempt_count < max_attempts`) or `'dead_letter'` (if attempts exhausted), clearing lease and locks in a single atomic SQL statement.

6. **Correct Migration Ownership & ACL Lifecycle Ordering**:
   - Migration `0021_job_queue_hardening.sql` implements a safe, forward-only sequence:
     1. Obtains temporary `fluxora_queue` authority and schema `CREATE` privileges.
     2. Drops the old function owned by `fluxora_queue` while holding owner authority.
     3. Creates the new 4-parameter function and transfers ownership to `fluxora_queue`.
     4. Configures ACLs while holding owner authority: revokes `ALL` on function from `PUBLIC`, and grants `EXECUTE` to `CURRENT_USER` (and optional dedicated worker/test roles).
     5. Revokes temporary schema privileges and membership before the migration ends.
     6. Verifies all 4 queue functions, lack of `PUBLIC` execute, presence of role execute, and lack of inheriting/setting membership.

7. **Queue Integration Test Host Validation Before Database Connection**:
   - In `packages/db/src/repositories/job-queue-rls.test.ts`, `assertApprovedQueueTestHost()` strictly validates the hostname from `FLUXORA_QUEUE_TEST_DATABASE_URL` against `APPROVED_QUEUE_TEST_HOSTS` (`localhost`, `127.0.0.1`, `::1`, `[::1]`, `postgres`) before creating any database client or issuing SQL.
   - Inside `verifyDatabaseIsolation()` and `beforeAll()`, `assertApprovedQueueTestHost()` executes before `fetchDatabaseIdentity()` or `runMigrations(pool)`.
   - Remote hosts, unapproved IP addresses, and custom hostnames are rejected with a clear safety violation error.
   - Dedicated unit safety tests prove unapproved remote hosts are rejected before client creation or migration execution while preserving existing identity comparison, `fluxora_dev` rejection, and clean-queue checks.

### 3. Verification Summary

- Forward-only migrations: `0020_job_queue_least_privilege_rls.sql` and `0021_job_queue_hardening.sql`.
- Dedicated client/pool unit tests (`job-worker-client.test.ts`): 16 passed, 0 failed.
- Focused queue/RLS integration and safety tests (`job-queue-rls.test.ts`): 18 passed (5 safety guard tests + 13 queue integration tests), 0 failed.
- Incremental non-superuser migration tests (`job-queue-rls-migration.test.ts`): 6 passed (5 safety guard tests + 1 skipped without destructive opt-in flag), 0 failed.
- Combined queue test suite execution: 40 passed, 0 failed.
- @fluxora/db unit & integration tests: 20 test files, 269 passed, 6 skipped.
- @fluxora/api tests: 14 test files, 190 passed.
- @fluxora/workers tests: 21 test files, 295 passed, 4 skipped.
- @fluxora/web tests: 15 test files, 220 passed.
- @fluxora/infrastructure tests: 1 test file, 7 passed.
- Workspace typecheck (`pnpm typecheck`): 0 errors across all 7 workspace projects.
- Workspace lint (`pnpm lint`): 0 errors.
- Evidence lint (`pnpm lint:evidence`): 0 errors across all 5 conclusion-producing target files.
- Workspace build (`pnpm build`): Next.js 16 App Router build successful.
- Git whitespace & safety check (`git diff --check`): clean.

---

## Production Hardening — Fix 2: Worker Crash Recovery and Retry Limits

### 1. Problem & Root Cause

When a background worker crashes unexpectedly (e.g., node OOM killer, host termination, uncaught signal, power loss), it cannot invoke `public.fluxora_fail_job()` or `public.fluxora_retry_failed_job()`.

A worker crash differs fundamentally from a reported failure:
- **Reported failure:** The surviving worker holds an active lease and explicitly calls `public.fluxora_fail_job(p_job_id, p_worker_id, p_error)` or `public.fluxora_retry_failed_job(p_job_id, p_worker_id, p_retry_delay_seconds, p_error)`. The database transitions the job to `failed`, `pending` (with exponential backoff delay), or `dead_letter` atomically while verifying worker identity and active lease ownership.
- **Worker crash:** The worker abruptly ceases execution without executing cleanup logic or notifying PostgreSQL. The job row remains in status `'running'` with `locked_by` set and an unexpired `lease_expires_at` until the lease naturally expires in the past (`lease_expires_at <= pg_catalog.now()`).

Under historical queue implementations, the claim function `fluxora_claim_next_job` reclaimed expired running jobs without checking whether `attempt_count` had already reached `max_attempts`. Consequently:
- If a job repeatedly crashed worker processes, every subsequent claim incremented `attempt_count` past `max_attempts`.
- The configured retry limit (`max_attempts`) was completely bypassed on crash paths, allowing poisoned tasks or crashing bugs to be retried indefinitely.
- Corrupted or inconsistent pending rows at or above `max_attempts` could also be claimed.

### 2. Attempt-Count Invariant & Semantic Definition

`attempt_count` is defined strictly as:
> The number of execution attempts successfully claimed by workers.

The queue enforces this invariant at the database level:
`0 <= attempt_count <= max_attempts`

Rules:
1. Every successful claim increments `attempt_count` by exactly 1.
2. A job is eligible for claim if and only if `attempt_count < max_attempts`.
3. A job must never be returned to a worker if claiming it would cause `attempt_count` to exceed `max_attempts`.
4. The initial claim counts as attempt 1 (`attempt_count = 1`). A job with `max_attempts = 1` may be claimed at most once.

### 3. Database-Level Crash Recovery Policy

Forward-only migration `0022_job_queue_crash_recovery_retry_limit.sql` updates `public.fluxora_claim_next_job` to implement deterministic, atomic crash recovery:

1. **Dead-Letter Cleanup of Exhausted Expired / Pending Jobs**:
   - Before attempting to claim new work, `fluxora_claim_next_job` executes a bounded batch update (up to 25 rows) targeting:
     - Expired `running` jobs whose lease has expired (`status = 'running' AND lease_expires_at <= pg_catalog.now()`) AND whose attempt count has reached or exceeded the limit (`attempt_count >= max_attempts`).
     - Legacy or manually modified `pending` jobs already at or above the limit (`status = 'pending' AND attempt_count >= max_attempts`).
   - Matching rows are locked using `FOR UPDATE SKIP LOCKED` to prevent blocking or racing with concurrent claim operations.
   - Rows are transitioned to `status = 'dead_letter'`.
   - Metadata cleanup: `locked_at`, `locked_by`, and `lease_expires_at` are cleared to `NULL`.
   - Terminal failure timestamp `failed_at` is set to `pg_catalog.now()`.
   - `last_error` records a sanitized diagnostic reason:
     - For expired running jobs: `'Job lease expired after retry limit reached'`.
     - For pending jobs: `COALESCE(j.last_error, 'Job exceeded retry limit while pending')`.
   - Active, unexpired running jobs (`lease_expires_at > now()`) are never touched or dead-lettered.

2. **Atomic Eligible Claim**:
   - The candidate selection query filters candidates strictly by:
     `((j.status = 'pending' AND j.attempt_count < j.max_attempts) OR (j.status = 'running' AND j.lease_expires_at IS NOT NULL AND j.lease_expires_at <= pg_catalog.now() AND j.attempt_count < j.max_attempts)) AND j.available_at <= pg_catalog.now()`
   - Ordered deterministically by `j.available_at ASC, j.id ASC` with `FOR UPDATE SKIP LOCKED LIMIT 1`.
   - The selected candidate is atomically updated to `status = 'running'`, `attempt_count = j.attempt_count + 1`, and leased to `p_worker_id` for `p_lease_seconds`.
   - If no eligible candidate exists, the function returns 0 rows (returning `null` to the calling worker).

3. **Concurrency & Locking Guarantees**:
   - Both the dead-letter cleanup step and candidate selection step use `FOR UPDATE SKIP LOCKED`.
   - Concurrent workers never block on one another or claim the same job.
   - An exhausted expired job is never claimed during a race with dead-letter recovery.

4. **Security & Ownership Sequence**:
   - Function language: `plpgsql` with `#variable_conflict use_column` and pinned `search_path = pg_catalog, public, pg_temp`.
   - Function owner: preserved as dedicated least-privilege role `fluxora_queue`.
   - `PUBLIC` execution revoked; `EXECUTE` granted to `CURRENT_USER` (and `fluxora_rls_test` / `fluxora_worker` if present).
   - Temporary owner-role membership granted to migration user and revoked before migration transaction commit.
   - `FORCE ROW LEVEL SECURITY` reaffirmed on `public.jobs`.

### 4. Verification Summary

- Forward-only migration: `0022_job_queue_crash_recovery_retry_limit.sql`.
- Focused queue/RLS regression suite (`job-queue-rls.test.ts`): 28 passed (5 safety guard tests + 13 queue/RLS tests + 10 crash recovery and invariant enforcement tests), 0 failed.
- Incremental non-superuser migration suite (`job-queue-rls-migration.test.ts`): 7 passed, 0 failed under non-superuser migration role `fluxora_migrator_test`.
- Full workspace verification:
  - `@fluxora/db`: 20 test files, 281 passed, 5 skipped, 0 failed.
  - `@fluxora/workers`: 21 test files, 295 passed, 4 skipped, 0 failed.
  - `@fluxora/api`: 14 test files, 190 passed, 0 failed.
  - `@fluxora/web`: 15 test files, 220 passed, 0 failed.
  - `@fluxora/infrastructure`: 1 test file, 7 passed, 0 failed.
  - `pnpm typecheck`: 0 errors across 7 projects.
  - `pnpm lint`: 0 errors.
  - `pnpm lint:evidence`: 0 errors across 5 targets.
  - `pnpm build`: Next.js 16 build clean.
  - `actionlint`: .github/workflows/ci.yml clean.
  - `git diff --check`: clean.

---

## Production Hardening — Fix 2A: Database Attempt-Count Invariant & Parameter Validation

### 1. Problem & Context

While Fix 2 (migration `0022`) implemented crash recovery and filtered claim candidates to `attempt_count < max_attempts`, it did not enforce the upper-bound invariant at the database level with a table `CHECK` constraint. Consequently:
- Historical rows from pre-Fix-2 operations could exist where `attempt_count > max_attempts`.
- Direct database writes or updates could theoretically violate `attempt_count <= max_attempts`.
- `public.fluxora_claim_next_job` relied on TypeScript wrapper validation and did not validate SQL input parameters inside PostgreSQL, meaning direct SQL calls with `p_worker_id = ''` or negative `p_lease_seconds` would proceed to database queries and row modifications.

### 2. Forward-Only Migration Strategy (`0023_job_queue_attempt_count_invariant.sql`)

Because migration `0022` had already been applied to persistent environments (`fluxora_dev`), migrations `0001`–`0022` were preserved unmodified. Fix 2A is implemented via forward-only migration `0023_job_queue_attempt_count_invariant.sql`.

### 3. Explicit Legacy-Data Reconciliation Policy

Before adding and validating the table `CHECK` constraint, migration `0023` reconciles all existing rows where `attempt_count > max_attempts` across every possible queue status without silently corrupting historical attempt metrics:

1. **Pending rows (`status = 'pending' AND attempt_count > max_attempts`)**:
   - The job has already exhausted all attempts and must not be claimed.
   - Transitioned to `status = 'dead_letter'`.
   - Locks and lease cleared (`locked_at = NULL, locked_by = NULL, lease_expires_at = NULL`).
   - `failed_at = COALESCE(failed_at, now())`.
   - `last_error = COALESCE(last_error, 'Job exceeded retry limit while pending')`.
   - `max_attempts` aligned to `attempt_count` (preserving true historical attempt count).

2. **Expired running rows (`status = 'running' AND lease_expires_at <= now() AND attempt_count > max_attempts`)**:
   - The worker crashed on an over-limit execution.
   - Transitioned to `status = 'dead_letter'`.
   - Locks and lease cleared (`locked_at = NULL, locked_by = NULL, lease_expires_at = NULL`).
   - `failed_at = COALESCE(failed_at, now())`.
   - `last_error = COALESCE(last_error, 'Job lease expired after retry limit reached')`.
   - `max_attempts` aligned to `attempt_count` (preserving true historical attempt count).

3. **Active running rows (`status = 'running' AND lease_expires_at > now() AND attempt_count > max_attempts`)**:
   - An active worker holds an unexpired lease.
   - Active lease is strictly preserved: `status`, `locked_by`, `locked_at`, `lease_expires_at`, and `started_at` remain untouched.
   - `max_attempts` aligned to `attempt_count`.
   - When the worker finishes:
     - On completion (`fluxora_complete_job`): transitions to `completed` with `attempt_count == max_attempts`, preventing it from remaining over-limit indefinitely.
     - On failure (`fluxora_fail_job`): transitions to `dead_letter` because `attempt_count >= max_attempts`.
     - On worker crash: once lease expires, normal claim crash recovery dead-letters it.

4. **Completed rows (`status = 'completed' AND attempt_count > max_attempts`)**:
   - Historical success metrics preserved: `status = 'completed'`, `completed_at` intact, `attempt_count` intact.
   - `max_attempts` aligned to `attempt_count`.

5. **Failed / Dead-letter rows (`status IN ('failed', 'dead_letter') AND attempt_count > max_attempts`)**:
   - Terminal state preserved: transitioned to or kept as `dead_letter`.
   - `failed_at = COALESCE(failed_at, now())`.
   - `max_attempts` aligned to `attempt_count`.

6. **Safety Invariant**:
   - `attempt_count` is **never decremented or corrupted**.
   - If any over-limit row remains after reconciliation, the migration aborts with a diagnostic error (`Failed to reconcile legacy jobs...`).

### 4. Database-Level Constraint & Parameter Validation

1. **Table Constraint**:
   - Constraint `jobs_attempt_count_le_max_attempts` added `NOT VALID` enforcing `CHECK (attempt_count <= max_attempts)`.
   - Validated via `ALTER TABLE public.jobs VALIDATE CONSTRAINT jobs_attempt_count_le_max_attempts`.
   - Pre-existing constraints `jobs_attempt_count_check` (`attempt_count >= 0`) and `jobs_max_attempts_check` (`max_attempts > 0`) remain intact.
   - Together, the database strictly guarantees:
     `0 <= attempt_count <= max_attempts` AND `max_attempts > 0`.

2. **SQL Parameter Validation in `public.fluxora_claim_next_job`**:
   - Rejected before any table queries or row modifications:
     - NULL or whitespace-only `p_worker_id` (via `pg_catalog.length(pg_catalog.btrim(p_worker_id, E' \t\n\r')) = 0`).
     - NULL, zero, or negative `p_lease_seconds` (`p_lease_seconds IS NULL OR p_lease_seconds <= 0`).
   - Uses clear, bounded error messages:
     - `'p_worker_id must be a non-empty, non-whitespace string'`
     - `'p_lease_seconds must be a positive integer'`
   - Rejection causes zero row mutations, zero attempt-count changes, and zero lock updates.
   - Function ownership remains `fluxora_queue`, `SECURITY DEFINER`, pinned `search_path`, no PUBLIC grants, and `FORCE ROW LEVEL SECURITY` reaffirmed.

---

## Production Hardening — Fix 2B: RLS-Safe Legacy Attempt-Count Reconciliation

### 1. Root Cause Analysis

In migration `0023_job_queue_attempt_count_invariant.sql`, the legacy data reconciliation backfill directly executed an `UPDATE` on `public.jobs`.

However:
- Table `public.jobs` enforces `FORCE ROW LEVEL SECURITY`.
- Ordinary tenant policies restrict SELECT and UPDATE to rows where `organization_id = fluxora_current_org_id()`.
- Queue-level policies (`jobs_queue_select`, `jobs_queue_update`) apply strictly to role `fluxora_queue`, which has `NOINHERIT`.
- In a production migration run, the migration runner connects as a constrained non-superuser role (the table owner) without tenant context (`fluxora_current_org_id()` evaluates to `NULL`).
- The original Fix 2A integration test set `app.current_org_id` to a single organization fixture during the test run, inadvertently masking the production condition where no tenant GUC exists.
- In production, without tenant context and without an active RLS policy for the migration role, `UPDATE public.jobs` would match 0 rows, and subsequent `ALTER TABLE public.jobs VALIDATE CONSTRAINT jobs_attempt_count_le_max_attempts` (which validates at the physical storage level) would fail if any historical over-limit rows existed in any organization.

### 2. Least-Privilege Architecture & Solution

To reconcile legacy rows across all organizations without weakening database security boundaries:

1. **Transaction-Scoped Migration Policy**:
   - Migration `0023` creates a temporary migration-scoped RLS policy:
     ```sql
     DROP POLICY IF EXISTS jobs_migration_reconcile_0023 ON public.jobs;
     CREATE POLICY jobs_migration_reconcile_0023
       ON public.jobs
       FOR ALL
       TO CURRENT_USER
       USING (true)
       WITH CHECK (true);
     ```
   - Scoped strictly to `CURRENT_USER` (the table-owning migration role).
   - Because PostgreSQL combines permissive policies with `OR`, `(tenant_policy OR jobs_migration_reconcile_0023)` evaluates to `true` for `CURRENT_USER`, allowing the migration runner to view and reconcile all legacy rows schema-wide regardless of tenant GUC context.
   - Non-migration roles receive zero visibility or privileges from this policy.

2. **Immediate Removal & Rollback Safety**:
   - The temporary policy is dropped immediately following the reconciliation backfill and verification DO block:
     ```sql
     DROP POLICY jobs_migration_reconcile_0023 ON public.jobs;
     ```
   - The migration transaction then proceeds to constraint validation, function updating, and ownership transfer.
   - `FORCE ROW LEVEL SECURITY` remains permanently enabled and enforced on `public.jobs`.
   - Neither `BYPASSRLS` nor superuser privileges are granted or required.
   - If any statement or verification fails, the entire transaction rolls back atomically, ensuring the backfill, temporary policy, and constraint changes are discarded together.
   - The verification DO block confirms that `jobs_migration_reconcile_0023` does not exist in `pg_catalog.pg_policies`.

### 3. Production Context Reproduction & Test Verification

In `packages/db/src/migrate/job-queue-rls-migration.test.ts`:

1. **Multi-Tenant Legacy Fixtures**:
   - Fixtures covering all 5 legacy over-limit cases are created across two distinct organizations (`inc-mig-org-1` and `inc-mig-org-2`) using their respective tenant contexts.
2. **Strict Production Environment Reproduction**:
   - Tenant context is explicitly cleared via `RESET app.current_org_id` and verified `null` prior to running migration 0023.
   - Verified that under `FORCE ROW LEVEL SECURITY`, the non-superuser migration role sees 0 rows in `public.jobs` without tenant context before migration 0023 runs.
3. **Constrained Non-Superuser Execution**:
   - Migration 0023 is applied as non-superuser migration role `fluxora_migrator_test`.
   - Verified that after migration commit, the temporary policy `jobs_migration_reconcile_0023` is completely absent.
   - Verified that the migration role without tenant context continues to see 0 rows (no bypass retained).
4. **Cross-Tenant Reconciliation Assertions**:
   - Switching to `inc-mig-org-1` context verifies pending, expired running, and active running rows were reconciled, and the active running job completes cleanly via `fluxora_complete_job`.
   - Switching to `inc-mig-org-2` context verifies completed, failed, dead-letter, and pending rows were reconciled.
   - Verified that the `CHECK (attempt_count <= max_attempts)` constraint is present, validated, and prevents future invalid writes in both organizations.
5. **Clean Installation Verification**:
   - Added clean installation integration test executing all migrations `0001` through `0023` on a fresh disposable database.
   - Verified constraint presence and validation, function ownership and grants, `fluxora_queue` role attributes, absence of temporary policies, and `FORCE ROW LEVEL SECURITY`.

### 4. Verification Summary

- Forward-only migration: `0023_job_queue_attempt_count_invariant.sql`.
- Focused migration suite (`job-queue-rls-migration.test.ts`): 9 passed (including incremental migration under non-superuser role with no tenant GUC and fresh database clean installation through 0023), 0 failed.
- Focused queue/RLS suite (`job-queue-rls.test.ts`): 32 passed, 0 failed.
- Full workspace test & quality results:
  - `@fluxora/db`: 20 test files, 258 passed, 34 skipped, 0 failed (287 passed, 5 skipped with disposable test database).
  - `@fluxora/workers`: 21 test files, 295 passed, 4 skipped, 0 failed.
  - `@fluxora/api`: 14 test files, 190 passed, 0 failed.
  - `@fluxora/web`: 15 test files, 220 passed, 0 failed.
  - `@fluxora/infrastructure`: 1 test file, 7 passed, 0 failed.
  - `pnpm typecheck`: 0 errors across 7 workspace projects.
  - `pnpm lint`: 0 errors.
  - `pnpm lint:evidence`: 0 errors across 5 conclusion-producing targets.
  - `pnpm build`: Next.js 16 build clean.


---

## Production Hardening — Fix 2C: Preserve Original Retry Configuration During Legacy Reconciliation

### 1. Problem & Semantic Invariant

In Fix 2B, migration `0023_job_queue_attempt_count_invariant.sql` normalized legacy rows whose `attempt_count > max_attempts` by updating `max_attempts = attempt_count`. While this successfully prevented invariant violations and avoided decrementing historical attempt metrics, it permanently overwrote and lost the original configured retry limit for those legacy jobs.

To resolve this without weakening the deterministic execution engine or invalidating the physical attempt-count invariant, Fix 2C introduces a clear semantic and schema distinction between the configured limit and the operational limit:

1. **`configured_max_attempts` (Original Configured Limit)**:
   - Represents the intended maximum retry budget specified when the job was enqueued or configured by the author / system.
   - Remains strictly immutable across worker claims, retries, and legacy data reconciliation.
   - Enforced by CHECK constraint `jobs_configured_max_attempts_check CHECK (configured_max_attempts > 0)`.

2. **`max_attempts` (Effective Operational Upper Bound)**:
   - The operational limit enforced by PostgreSQL and the queue scheduler.
   - For all normal jobs, `max_attempts = configured_max_attempts`.
   - Under legacy reconciliation for pre-existing rows where `attempt_count > max_attempts`, `max_attempts` was elevated to equal `attempt_count` so that the fundamental invariant `0 <= attempt_count <= max_attempts` holds at the physical table level (`CHECK (attempt_count <= max_attempts)`) without falsifying attempt metrics.

### 2. Migration Execution & Reconciliation Order

In revised migration `0023_job_queue_attempt_count_invariant.sql`:

1. **Temporary Migration-Scoped RLS Policy**:
   - Created scoped strictly to `CURRENT_USER` (`jobs_migration_reconcile_0023`) under transactional execution.
2. **Pre-Reconciliation Column Addition & Backfill**:
   - `ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS configured_max_attempts integer;`
   - `UPDATE public.jobs SET configured_max_attempts = max_attempts WHERE configured_max_attempts IS NULL;`
   - Executed **before** any legacy row status or limit normalization, ensuring original limits are permanently preserved in `configured_max_attempts`.
   - Configured with `DEFAULT 3`, `NOT NULL`, and `CHECK (configured_max_attempts > 0)`.
3. **Legacy Reconciliation**:
   - `max_attempts = attempt_count` for rows where `attempt_count > max_attempts`.
   - `configured_max_attempts` remains unmodified, preserving the original limit.
   - `attempt_count` metrics are never decremented or fabricated.
   - Active running leases, locks, and timeouts are preserved.
   - Pending, expired running, and failed over-limit rows transition to `dead_letter`.
   - Completed rows retain terminal status and metrics.
4. **Invariant Validation & Policy Removal**:
   - Verification DO block confirms no over-limit rows remain and `configured_max_attempts` is non-null.
   - Temporary policy `jobs_migration_reconcile_0023` is dropped immediately before transaction commit.
   - CHECK constraint `jobs_attempt_count_le_max_attempts` is added and validated.
5. **Queue Functions & Enqueue Persistence**:
   - `fluxora_claim_next_job` output signature updated to return `configured_max_attempts`.
   - `enqueueJob` persists `configured_max_attempts` alongside `max_attempts`.
   - Domain model `Job` and `EnqueueJobInput` types updated in `@fluxora/shared-types`.
   - Repository `mapJob`, `getJobById`, and `claimNextJob` map `configuredMaxAttempts`.

### 3. Verification Summary

- Forward-only revised migration: `0023_job_queue_attempt_count_invariant.sql`.
- Incremental non-superuser migration suite (`job-queue-rls-migration.test.ts`): 9 passed, 0 failed.
  - Confirmed original configured limits survive reconciliation across pending, expired running, active running, completed, failed, and dead-letter records.
  - Confirmed active leases preserved on active running records.
  - Confirmed CHECK constraint validated and rejects over-limit writes.
  - Confirmed normal enqueue stores requested configured limits.
  - Confirmed clean installation and incremental migration under non-superuser role without tenant context.
- Focused queue/RLS suite (`job-queue-rls.test.ts`): 33 passed, 0 failed.
  - Verified `configured_max_attempts` enqueue persistence, mapping, and CHECK constraints.
- Quality & build verification:
  - `pnpm typecheck`: 0 errors across 7 workspace projects.
  - `pnpm lint`: 0 errors.
  - `pnpm lint:evidence`: 0 errors across 5 conclusion-producing targets.
  - `pnpm build`: Next.js 16 build clean.


---

## Production Hardening — Fix 2D: Correct Configured Retry Limit Propagation, Validation, and Immutability

### 1. Problem & Gap Analysis

In Fix 2C, `configured_max_attempts` was introduced to preserve original retry limits during legacy data reconciliation. However:
1. **Incomplete Function Return Signatures**: `completeJob`, `failJob`, and `retryFailedJob` SQL queries omitted `configured_max_attempts`, while `mapJob` silently fell back to `max_attempts`. For reconciled legacy rows where `max_attempts` was elevated to match `attempt_count`, worker completions and failures incorrectly returned the elevated operational limit rather than the original configured retry limit.
2. **Missing Input Conflict Validation**: Callers supplying conflicting `maxAttempts` and `configuredMaxAttempts` on enqueue were not rejected, permitting new jobs with conflicting limit parameters.
3. **Column Default Divergence on Direct SQL Inserts**: A direct SQL `INSERT` supplying only `max_attempts` (or only `configured_max_attempts`) could silently produce differing values due to the static column default of 3.
4. **Lack of Database-Level Immutability**: No database trigger guarded `configured_max_attempts` against unexpected post-insert mutation.

### 2. Implementation & Database Guard Architecture

1. **Comprehensive Function Return Signatures & Repository Mapping**:
   - Migration-safe function recreation: All 4 queue functions (`fluxora_claim_next_job`, `fluxora_complete_job`, `fluxora_fail_job`, `fluxora_retry_failed_job`) are explicitly dropped via `DROP FUNCTION IF EXISTS` before recreation with `configured_max_attempts integer` in `RETURNS TABLE` and `RETURNING` clauses.
   - Preserved `SECURITY DEFINER`, `SET search_path = pg_catalog, public, pg_temp`, function ownership by `fluxora_queue`, and explicit execution ACLs.
   - In `packages/db/src/repositories/job.ts`:
     - `JobRow` requires `configured_max_attempts: number` (no optional modifier).
     - `mapJob` maps `configuredMaxAttempts: row.configured_max_attempts` with zero fallback.
     - `completeJob`, `failJob`, and `retryFailedJob` select `configured_max_attempts` directly from their respective stored functions.
2. **Conflicting Enqueue Input Validation**:
   - In `validateEnqueueInput`: when both `maxAttempts` and `configuredMaxAttempts` are supplied, they must match; otherwise throws `"job maxAttempts and configuredMaxAttempts must match when both are provided"`.
   - Backward compatibility: callers providing only `maxAttempts` or only `configuredMaxAttempts` continue to work identically, setting both fields to the requested limit.
   - When neither limit is provided, both default to 3.
3. **Database-Level Trigger Guard (`fluxora_jobs_retry_limits_guard`)**:
   - Static column defaults on `max_attempts` and `configured_max_attempts` are dropped in favor of trigger coordination.
   - `BEFORE INSERT`:
     - If both limits are omitted/NULL: sets both to 3.
     - If only `max_attempts` is supplied: propagates to `configured_max_attempts` when positive (or defaults to 3 on invalid inputs so table CHECK constraints evaluate cleanly).
     - If only `configured_max_attempts` is supplied: propagates to `max_attempts` when positive.
     - If both are supplied and positive: verifies they match, raising an exception if they conflict.
   - `BEFORE UPDATE`:
     - Immutability check: raises exception `"configured_max_attempts is immutable and cannot be updated"` if an update attempts to mutate `configured_max_attempts` after initial assignment.
     - Preserves legacy reconciliation during backfill (where `OLD.configured_max_attempts` is initially NULL) and subsequent operational limit elevations.

### 3. Verification & Test Evidence

- **Focused Suite**:
  - `packages/db/src/migrate/job-queue-rls-migration.test.ts` (9 tests passed):
    - Static analysis verifying all 4 functions include `configured_max_attempts`, `DROP FUNCTION IF EXISTS` lifecycle, and trigger guard registration.
    - Incremental migration under non-superuser role: verified `fluxora_complete_job` returns original configured limit on reconciled legacy jobs; verified direct SQL single-parameter insert, conflict rejection, and update immutability.
    - Clean installation through migration 0023 verifying all 4 functions and trigger guard on fresh disposable database.
  - `packages/db/src/repositories/job-queue-rls.test.ts` (36 tests passed):
    - Input validation test verifying matching, conflicting, invalid, and backward-compatible parameters.
    - Direct SQL insert and immutability guard test.
    - Reconciled legacy fixtures verifying `completeJob`, `failJob` (transitioning to failed and dead_letter), and `retryFailedJob` (transitioning to pending and dead_letter) all return the persisted configured limit.
- **Combined Focused Suites**: 45 passed (2 test files), 0 failed.
- **Quality Checks**:
  - `pnpm typecheck`: 0 errors across 7 workspace projects.
  - `pnpm lint`: 0 errors.
  - `pnpm lint:evidence`: 0 errors across 5 conclusion-producing targets.
  - `pnpm build`: Next.js 16 build clean.

---

## Production Hardening — Fix 2E: Forward-Only Migration 0024 and Applied-Schema Reconciliation

### 1. Problem & Migration History Reconciliation

During Fix 2C and Fix 2D, migration file `0023_job_queue_attempt_count_invariant.sql` was revised in-place in the working tree to introduce `configured_max_attempts`, drop/recreate queue functions, and install trigger guards. However, inspection of the applied migration history in production and developer databases (`fluxora_dev`) revealed:
- `public.schema_migrations` recorded:
  - `0022_job_queue_crash_recovery_retry_limit.sql` applied on October 25, 2026 (`2026-10-25T12:55:40.706Z`).
  - `0023_job_queue_attempt_count_invariant.sql` applied on October 26, 2026 (`2026-10-26T08:00:30.636Z`).
- Because the migration runner skips migrations already recorded as applied in `schema_migrations`, databases that already applied 0023 remained at the Fix 2B schema:
  - Column `configured_max_attempts` did NOT exist on `public.jobs`.
  - All 4 queue functions retained the 0022/0023 return table signatures without `configured_max_attempts`.
  - No trigger guard `jobs_retry_limits_guard_trigger` existed on `public.jobs`.
  - Revising an already-applied migration file in-place broke incremental migration for installed environments and created schema drift between fresh installs and upgraded databases.

### 2. Applied-Schema Restoration & Forward-Only Migration Strategy

1. **Preservation of Applied Migration 0023 as Historical**:
   - Migration `0023_job_queue_attempt_count_invariant.sql` is treated strictly as historical reflecting the applied Fix 2B migration history rather than an inaccurate claim of verbatim source restoration. Migrations `0001` through `0022` are preserved untouched.
2. **Forward-Only Migration 0024 (`0024_job_queue_configured_retry_limit.sql`)**:
   - Implemented all post-0023 schema evolutions in a new, transactional, forward-only migration.
   - Adds column `configured_max_attempts integer` to `public.jobs` if it does not exist (nullable).
   - **Temporary RLS Migration Policy**: Creates `jobs_migration_reconcile_0024` scoped to `CURRENT_USER` enabling the non-superuser migration runner to backfill rows under `FORCE ROW LEVEL SECURITY` without a tenant GUC, dropping the policy immediately prior to commit.
   - **Honest Representation of Historical Uncertainty**:
     - For historical records where migration 0023 already executed and elevated `max_attempts = attempt_count`, or where a job reached its operational limit, the original configured value cannot be reliably established without external audit evidence.
     - For legacy rows where `attempt_count < max_attempts`, preserves the available limit as the configured value (`configured_max_attempts = max_attempts`).
     - For rows where `attempt_count >= max_attempts`, honestly represents the original configured value as unknown (`configured_max_attempts = NULL`), rather than inventing or inferring an original value from the normalized value alone.
     - Documents that `NULL` means the original limit cannot be established reliably.
     - `configured_max_attempts` is nullable and propagated as `number | null` through `Job`, repository mappings, consumers, and API responses.
     - Repository mapping directly maps `row.configured_max_attempts` without silently substituting the operational limit.
     - New jobs must always receive a valid, non-null configured limit (defaulting to 3 if omitted, matching if both provided, or rejecting `<= 0`).
   - **Constraints & Immutability**:
     - Drops static column defaults on `max_attempts` and `configured_max_attempts`.
     - Adds `CHECK (configured_max_attempts IS NULL OR configured_max_attempts > 0)` constraint `jobs_configured_max_attempts_check`.
     - Validates `jobs_attempt_count_le_max_attempts`.
     - Installs `fluxora_jobs_retry_limits_guard` trigger function and `jobs_retry_limits_guard_trigger` enforcing:
       - Default limits of 3 on insert when omitted.
       - Single-sided parameter propagation.
       - Matching validation (`"job max_attempts and configured_max_attempts must match on new jobs when both are provided"`).
       - Enforces non-null limit on insert (`"new jobs must receive a valid, non-null configured limit"`).
       - Full update immutability (`"configured_max_attempts is immutable and cannot be updated"`), preventing normal updates from replacing an unknown historical value (`NULL`).
   - **Migration-Safe Function Return Signatures**:
     - Uses `DROP FUNCTION IF EXISTS` before recreating all 4 queue functions (`fluxora_claim_next_job`, `fluxora_complete_job`, `fluxora_fail_job`, `fluxora_retry_failed_job`), safely handling PostgreSQL's restriction against altering `RETURNS TABLE` columns via `CREATE OR REPLACE FUNCTION`.
     - Updates all 4 functions to return `configured_max_attempts`.
     - Uses `GREATEST(0, COALESCE(p_retry_delay_seconds, 0))` without schema prefixing to respect PostgreSQL keyword syntax.
     - Re-establishes `SECURITY DEFINER`, pinned `search_path = pg_catalog, public, pg_temp`, ownership by `fluxora_queue`, least-privilege grants to `CURRENT_USER` (and conditional runtime roles), and revocation of `EXECUTE` from `PUBLIC`.
     - Grants `EXECUTE` on `fluxora_jobs_retry_limits_guard()` to `CURRENT_USER` so trigger creation succeeds under a constrained role without relying on `PUBLIC EXECUTE`.
     - Qualifies all system catalog references (`pg_catalog.pg_roles`, `pg_catalog.current_setting`).
     - Fully validates all constraints, triggers, functions, ownership, and policy cleanup in an inline post-migration `DO $$` validation block.

### 3. Verification & Safety Guarantees

- **Developer Database Safety**: `fluxora_dev` was inspected with strictly read-only queries. Migration 0024 was never executed against `fluxora_dev`, and `fluxora_dev` was never dropped, reset, or recreated.
- **Dedicated Disposable Test Databases**:
  - `fluxora_inc_migration_test`: Verified incremental migration from 0001 through 0020, non-superuser application of 0021, 0022, 0023, legacy row reconciliation under 0023, subsequent forward application of 0024, honest backfill (`NULL` for rows at limit, preserved limit for rows under limit), trigger immutability for both null and non-null values, and function ownership.
  - `fluxora_clean_install_test`: Verified clean installation of 0001 through 0024 using a constrained non-superuser role (`NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, CREATEROLE`), confirming function ownership (`fluxora_queue`), `SECURITY DEFINER`, pinned `search_path`, execution grants (revoked from `PUBLIC`, granted to migrator), validated constraints, trigger behavior, `FORCE ROW LEVEL SECURITY`, and absence of temporary migration policies.
  - `fluxora_queue_test`: Verified complete repository integration suite under RLS.
- **Test Results**:
  - `packages/db/src/migrate/job-queue-rls-migration.test.ts`: 10 passed (10 tests, 0 skipped, 0 failed).
  - `packages/db/src/repositories/job-queue-rls.test.ts`: 36 passed (36 tests, 0 failed).
  - Total queue migration and repository tests: 46 passed across 2 suites.
- **Workspace Quality Checks**:
  - `pnpm typecheck`: 0 errors across 7 workspace projects.
  - `pnpm lint`: 0 errors.
  - `pnpm lint:evidence`: 0 errors across 5 conclusion-producing targets.
  - `pnpm build`: Clean workspace build.

---

## Production Hardening - Fix 2F.1: Historical Migration 0023 Candidate Compatibility Verification

### 1. Problem & Context

While Fix 2E verified that migration `0024_job_queue_configured_retry_limit.sql` upgrades databases running the current working-tree candidate `0023_job_queue_attempt_count_invariant.sql`, it did not verify migration 0024 against the earlier 386-line candidate version of migration 0023 archived in `fluxora-fix2a-review-20261026-162346.zip` (session `8f7d1140-dc1c-4e6c-9f9c-0903dc947d11`).

Because the precise SQL text executed in `fluxora_dev` on October 26, 2026 has not been conclusively established, the archived 386-line candidate represents a historical candidate rather than proven provenance. Fix 2F.1 provides dedicated backward-compatibility test coverage ensuring migration 0024 cleanly upgrades databases initialized with this historical candidate without modifying migrations 0001–0023 or touching `fluxora_dev`.

### 2. Implementation & Test Architecture

1. **Self-Contained Fixture**:
   - `packages/db/src/migrate/fixtures/historical-0023-candidate.sql`: Extracted verbatim 386-line candidate from the Fix 2A archive/session logs.
   - `packages/db/src/migrate/fixtures/historical-0023-candidate.ts`: Documents candidate provenance (`fluxora-fix2a-review-20261026-162346.zip`, session `8f7d1140-dc1c-4e6c-9f9c-0903dc947d11`), line count (386), and explicit caveat that it is treated as a historical candidate, not proven provenance.
   - Static test verifies candidate line count (386 lines), presence of `GRANT fluxora_queue TO CURRENT_USER` and `WHERE j.attempt_count > j.max_attempts`, and absence of `configured_max_attempts` and `jobs_migration_reconcile_0023`.

2. **Dedicated Disposable PostgreSQL Test Path**:
   - Database: `fluxora_historical_migration_test` (fully isolated, distinct from `fluxora_dev`, `fluxora_inc_migration_test`, and `fluxora_clean_install_test`).
   - Applies migrations `0001` through `0022` to establish pre-0023 schema.
   - Seeds representative legacy fixtures across two distinct organizations:
     - Org 1: Over-limit pending job, over-limit expired running job, over-limit active running job with unexpired lease, under-limit pending job.
     - Org 2: Over-limit completed job, over-limit failed job, over-limit dead-letter job, additional over-limit pending job.
   - Clears tenant context (`RESET app.current_org_id`, confirming 0 rows visible under RLS).
   - Applies the archived 386-line candidate as migration 0023 under constrained non-superuser role (`fluxora_migrator_test`, `NOSUPERUSER`, `NOBYPASSRLS`), recording it in `schema_migrations`.
   - Seeds post-0023 jobs under Org 1 & 2 obeying the invariant.
   - Clears tenant context before executing migration 0024.
   - Executes migration 0024 under the constrained non-superuser migration role.

3. **Compatibility Invariants Verified**:
   - **Statuses & Leases**: Active leases remain running with `locked_by` intact. Expired and pending over-limit rows transitioned to `dead_letter`. Completed rows preserved in `completed`.
   - **Configured Limit Backfill**: Honest representation of uncertainty:
     - For rows where `attempt_count < max_attempts`, preserves available limit as `configured_max_attempts`.
     - For rows where `attempt_count >= max_attempts` (including those elevated by candidate 0023), sets `configured_max_attempts = NULL`.
   - **Active Lease Completion**: `fluxora_complete_job` completes active lease, returning `configured_max_attempts = NULL` for legacy rows.
   - **Constraints & Trigger**: `jobs_attempt_count_le_max_attempts`, `jobs_configured_max_attempts_check`, `jobs_attempt_count_check`, and `jobs_max_attempts_check` are present and validated. Trigger guard enforces matching limits on insert and immutability on update for both NULL and non-NULL values.
   - **Function Signatures & Security**: All 5 functions (`claim`, `complete`, `fail`, `retry`, `limits_guard`) owned by `fluxora_queue`, `SECURITY DEFINER`, pinned `search_path`, execution granted to migrator, revoked from `PUBLIC`.
   - **Privilege Revocation**: Temporary policy `jobs_migration_reconcile_0024` dropped; migrator retains no bypass or inheriting membership in `fluxora_queue`.

### 3. Verification Summary

- `packages/db/src/migrate/job-queue-rls-migration.test.ts`: 12 passed (12 tests, 0 skipped, 0 failed).
  - Incremental migration 0021–0024: passed.
  - Clean installation 0001–0024: passed.
  - Historical 386-line candidate upgrade to 0024: passed.
- `packages/db/src/repositories/job-queue-rls.test.ts`: 36 passed (36 tests, 0 failed).
- Total migration and queue repository tests: 48 passed across 2 suites.
- `pnpm typecheck`: 0 errors across 7 workspace projects.
- `pnpm lint`: 0 errors.
- `pnpm lint:evidence`: 0 errors across 5 conclusion-producing targets.
- `pnpm build`: Clean workspace build.
- `fluxora_dev`: Strictly untouched (0 rows in `public.jobs`, migrations 0001–0023 unchanged).

---

## Production Hardening — Fix 3: PostgreSQL SECURITY DEFINER Security Hardening

> **Status:** Implementation and non-destructive verification completed; live destructive PostgreSQL integration verification pending.

### 1. Context & Objectives

In PostgreSQL, functions marked `SECURITY DEFINER` execute with the privileges of the role that owns them rather than the calling role. If not rigorously secured, `SECURITY DEFINER` functions introduce critical privilege escalation vectors:
1. **Search-Path Shadowing (CVE-2018-1058 / Hijacking)**: If `search_path` is unset or omits `pg_temp` from an explicit trailing position, PostgreSQL searches temporary schemas (`pg_temp`) first. An untrusted caller can create a malicious object (table, function, operator) with the same name in `pg_temp` and trigger arbitrary code execution under the function owner's privileges.
2. **Superuser Ownership**: Functions owned by a superuser or the default migration runner break the principle of least privilege, allowing any caller to execute privileged actions across the entire cluster.
3. **Public Execution**: Functions created without `REVOKE ALL ON FUNCTION ... FROM PUBLIC` allow any connected database user (including untrusted or compromised accounts) to invoke them.
4. **Tenant Isolation Bypasses**: Functions that operate across tenants or provide cross-tenant lookups without strict validation or parameter sanitization can leak or corrupt tenant boundaries.
5. **FORCE ROW LEVEL SECURITY Interplay**: Table owners bypass RLS by default unless `FORCE ROW LEVEL SECURITY` is applied. Even with `FORCE ROW LEVEL SECURITY`, dedicated policies must exist for non-superuser owners without `BYPASSRLS`.

**Fix 3 Objectives**:
- Perform a complete, exhaustive inventory of all 20 `SECURITY DEFINER` functions in the Fluxora schema across migrations `0001` through `0024`.
- Validate confirmed vulnerabilities vs. pre-hardened / informational findings.
- Design and execute forward-only migration `0025_security_definer_hardening.sql` without altering historical migrations (`0001`–`0024`) or touching `fluxora_dev`.
- Provision dedicated, least-privilege, `NOLOGIN` service roles: `fluxora_auth` and `fluxora_tenant_guard`.
- Pin safe search paths (`search_path = pg_catalog, public, pg_temp`) and fully schema-qualify all table and function references.
- Revoke `CREATE` on schema `public` from `PUBLIC`.
- Revoke `PUBLIC` `EXECUTE` privileges and grant execution strictly to designated runtime/migration roles.
- Establish comprehensive regression tests in `packages/db/src/migrate/security-definer-hardening.test.ts`.

**Fix 3 Engineering Documentation**:
- Implementation Report: [`learning/implementations/production-hardening/fix-03-security-definer-hardening.md`](../learning/implementations/production-hardening/fix-03-security-definer-hardening.md)
- Technical Learning Notes: [`learning/notes/Fix-03-PostgreSQL-Security-Definer-Hardening.md`](../learning/notes/Fix-03-PostgreSQL-Security-Definer-Hardening.md)
- Interview Preparation Guide: [`learning/interviews/Fix 3 PostgreSQL SECURITY DEFINER Hardening Interview CheatSheet.md`](../learning/interviews/Fix%203%20PostgreSQL%20SECURITY%20DEFINER%20Hardening%20Interview%20CheatSheet.md)

---

### 2. Complete SECURITY DEFINER Function Inventory (20 Functions)

| #   | Function Signature                                                    | Source Migration | Pre-0025 Owner       | Pinned search_path                  | Schema-Qualified | PUBLIC EXECUTE     | Tables / Relations Accessed            | RLS Interaction            | Dynamic SQL | Status in Fix 3      |
| --- | --------------------------------------------------------------------- | ---------------- | -------------------- | ----------------------------------- | ---------------- | ------------------ | -------------------------------------- | -------------------------- | ----------- | -------------------- |
| 1   | `fluxora_create_organization(text, public.plan_tier, bigint)`         | `0001` / `0007`  | `fluxora_bootstrap`  | `pg_catalog, public, pg_temp`       | Yes (`public.*`) | Revoked            | `organizations`, `subscriptions`       | `FORCE RLS` (Owner policy) | None        | Pre-Hardened (Fix 1) |
| 2   | `fluxora_create_user(uuid, text, public.user_role, bigint)`           | `0001` / `0003`  | `fluxora_bootstrap`  | `pg_catalog, public, pg_temp`       | Yes (`public.*`) | Revoked            | `users`, `organization_memberships`    | `FORCE RLS` (Owner policy) | None        | Pre-Hardened (Fix 1) |
| 3   | `fluxora_provision_github_user(bigint, text, text)`                   | `0003`           | `fluxora_bootstrap`  | `pg_catalog, public, pg_temp`       | Yes (`public.*`) | Revoked            | `users`, `github_user_mappings`        | `FORCE RLS` (Owner policy) | None        | Pre-Hardened (Fix 1) |
| 4   | `fluxora_claim_next_job(text, integer)`                               | `0005` / `0024`  | `fluxora_queue`      | `pg_catalog, public, pg_temp`       | Yes (`public.*`) | Revoked            | `jobs`                                 | `FORCE RLS` (Owner policy) | None        | Pre-Hardened (Fix 2) |
| 5   | `fluxora_complete_job(uuid, text)`                                    | `0005` / `0024`  | `fluxora_queue`      | `pg_catalog, public, pg_temp`       | Yes (`public.*`) | Revoked            | `jobs`                                 | `FORCE RLS` (Owner policy) | None        | Pre-Hardened (Fix 2) |
| 6   | `fluxora_fail_job(uuid, text, text)`                                  | `0005` / `0024`  | `fluxora_queue`      | `pg_catalog, public, pg_temp`       | Yes (`public.*`) | Revoked            | `jobs`                                 | `FORCE RLS` (Owner policy) | None        | Pre-Hardened (Fix 2) |
| 7   | `fluxora_retry_failed_job(uuid, text, integer, text)`                 | `0005` / `0024`  | `fluxora_queue`      | `pg_catalog, public, pg_temp`       | Yes (`public.*`) | Revoked            | `jobs`                                 | `FORCE RLS` (Owner policy) | None        | Pre-Hardened (Fix 2) |
| 8   | `fluxora_jobs_retry_limits_guard()`                                   | `0024`           | `fluxora_queue`      | `pg_catalog, public, pg_temp`       | Yes (`public.*`) | Revoked            | `jobs`                                 | `FORCE RLS` (Trigger)      | None        | Pre-Hardened (Fix 2) |
| 9   | `fluxora_store_oauth_login_state(text, text, timestamptz)`            | `0002`           | Migrator / Superuser | `pg_catalog, public` (no `pg_temp`) | No (unqualified) | Explicitly Granted | `oauth_login_states`                   | `FORCE RLS`                | None        | **Hardened (Fix 3)** |
| 10  | `fluxora_consume_oauth_login_state(text)`                             | `0002`           | Migrator / Superuser | `pg_catalog, public` (no `pg_temp`) | No (unqualified) | Explicitly Granted | `oauth_login_states`                   | `FORCE RLS`                | None        | **Hardened (Fix 3)** |
| 11  | `fluxora_insert_refresh_session(uuid, uuid, uuid, text, timestamptz)` | `0002`           | Migrator / Superuser | `pg_catalog, public` (no `pg_temp`) | No (unqualified) | Explicitly Granted | `refresh_sessions`, `users`            | `FORCE RLS`                | None        | **Hardened (Fix 3)** |
| 12  | `fluxora_rotate_refresh_session(text, text, timestamptz)`             | `0002`           | Migrator / Superuser | `pg_catalog, public` (no `pg_temp`) | No (unqualified) | Explicitly Granted | `refresh_sessions`                     | `FORCE RLS`                | None        | **Hardened (Fix 3)** |
| 13  | `fluxora_revoke_refresh_family(text)`                                 | `0002`           | Migrator / Superuser | `pg_catalog, public` (no `pg_temp`) | No (unqualified) | Explicitly Granted | `refresh_sessions`                     | `FORCE RLS`                | None        | **Hardened (Fix 3)** |
| 14  | `fluxora_revoke_user_refresh_sessions(uuid)`                          | `0002`           | Migrator / Superuser | `pg_catalog, public` (no `pg_temp`) | No (unqualified) | Explicitly Granted | `refresh_sessions`                     | `FORCE RLS`                | None        | **Hardened (Fix 3)** |
| 15  | `fluxora_snapshot_in_current_tenant(uuid)`                            | `0014`           | Migrator / Superuser | `pg_catalog, public` (no `pg_temp`) | Partial          | Explicitly Granted | `repository_snapshots`, `repositories` | `FORCE RLS`                | None        | **Hardened (Fix 3)** |
| 16  | `fluxora_analysis_run_in_current_tenant(uuid)`                        | `0014`           | Migrator / Superuser | `pg_catalog, public` (no `pg_temp`) | Partial          | Explicitly Granted | `analysis_runs`, `repositories`        | `FORCE RLS`                | None        | **Hardened (Fix 3)** |
| 17  | `fluxora_pull_request_in_current_tenant(uuid)`                        | `0017`           | Migrator / Superuser | `pg_catalog, public` (no `pg_temp`) | Partial          | Explicitly Granted | `pull_requests`, `repositories`        | `FORCE RLS`                | None        | **Hardened (Fix 3)** |
| 18  | `fluxora_impact_analysis_in_current_tenant(uuid)`                     | `0018`           | Migrator / Superuser | `pg_catalog, public` (no `pg_temp`) | Partial          | Explicitly Granted | `impact_analyses`, `repositories`      | `FORCE RLS`                | None        | **Hardened (Fix 3)** |
| 19  | `fluxora_scenario_in_current_tenant(uuid)`                            | `0019`           | Migrator / Superuser | `pg_catalog, public` (no `pg_temp`) | Partial          | Explicitly Granted | `scenarios`, `repositories`            | `FORCE RLS`                | None        | **Hardened (Fix 3)** |
| 20  | `fluxora_simulation_in_current_tenant(uuid)`                          | `0019`           | Migrator / Superuser | `pg_catalog, public` (no `pg_temp`) | Partial          | Explicitly Granted | `simulations`, `repositories`          | `FORCE RLS`                | None        | **Hardened (Fix 3)** |

---

### 3. Vulnerability Findings vs. Informational Findings

#### Confirmed Vulnerabilities
1. **Search Path Hijacking Vulnerability (`0002`, `0014`, `0017`, `0018`, `0019`)**:
   - The 12 functions lacked `pg_temp` at the end of `search_path`. In PostgreSQL, when `pg_temp` is not explicitly placed in `search_path`, PostgreSQL places it *first* for relation lookup.
   - Combined with unqualified relation names (e.g. `FROM refresh_sessions` instead of `FROM public.refresh_sessions`), any user with temporary table creation privileges could shadow `refresh_sessions` or `oauth_login_states` in `pg_temp`, hijacking the `SECURITY DEFINER` function execution.
2. **Superuser / Migrator Function Ownership (`0002`, `0014`, `0017`, `0018`, `0019`)**:
   - All 12 functions defaulted to being owned by the role that ran the initial migration (typically a superuser or administrative migrator with wide database privileges).
3. **Overly Broad `PUBLIC EXECUTE` Permissions (`0002`, `0014`, `0017`, `0018`, `0019`)**:
   - Every function was explicitly granted `EXECUTE` to `PUBLIC` (`GRANT EXECUTE ON FUNCTION ... TO PUBLIC;`). Untrusted roles could invoke refresh token rotations, session revokations, or probe tenant boundaries.
4. **Public Schema Write Permissions (CVE-2018-1058)**:
   - Schema `public` retained `CREATE` privileges granted to `PUBLIC`, allowing unprivileged database users to define rogue functions or operators.

#### Informational Findings
1. **Bootstrap Functions (`0001`, `0003`, `0007`)**:
   - Functions 1–3 were already hardened during Fix 1 (`fluxora_bootstrap` ownership, pinned `search_path = pg_catalog, public, pg_temp`, `PUBLIC` execute revoked).
2. **Job Queue Functions (`0005`, `0006`, `0021`–`0024`)**:
   - Functions 4–8 were already hardened during Fix 2 (`fluxora_queue` ownership, pinned `search_path = pg_catalog, public, pg_temp`, `PUBLIC` execute revoked).
3. **Dynamic SQL**:
   - Zero functions in Fluxora utilize dynamic SQL (`EXECUTE format(...)`), eliminating SQL injection via dynamic query concatenation.

---

### 4. Implementation Architecture: Forward-Only Migration 0025 & Fix 3 Hardening

Implemented in `packages/db/migrations/0025_security_definer_hardening.sql`:

1. **Service Role Pre-Provisioning & PostgreSQL 16+ `CREATEROLE` Automatic `ADMIN OPTION` Mitigation**:
   - In PostgreSQL 16+, when a non-superuser role possessing `CREATEROLE` creates a role, PostgreSQL automatically grants `ADMIN OPTION` on the created role to the creator with `INHERIT FALSE` and `SET FALSE`. A non-superuser creator *cannot* revoke `ADMIN OPTION` from itself.
   - If migration scripts dynamically create service roles under a non-superuser `CREATEROLE` identity, the migration role retains permanent administrative power over those service roles (allowing it to grant membership in privileged service roles to arbitrary users).
   - **Fix 3 Resolution**:
     - Service roles (`fluxora_auth` and `fluxora_tenant_guard`) are required to be pre-provisioned by a trusted cluster administrator (superuser) prior to migration execution.
     - Migration 0025 validates role existence and asserts strict least-privilege attributes (`NOLOGIN, NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE, NOINHERIT, NOREPLICATION`). If running under a superuser, it provisions them safely; if running under a non-superuser and the roles are missing, it raises an explicit exception requiring administrator pre-provisioning.
     - To transfer function ownership, the administrator pre-grants temporary membership in `fluxora_auth` and `fluxora_tenant_guard` to the migration executor with `WITH SET TRUE, INHERIT FALSE, ADMIN FALSE` (in PostgreSQL 16+) or ordinary membership (in PostgreSQL < 16).
     - Post-migration cleanup by an administrator explicitly revokes this temporary membership, ensuring zero lingering rows in `pg_auth_members`.

2. **CVE-2018-1058 Defense**:
   - `REVOKE CREATE ON SCHEMA public FROM PUBLIC;` prevents unprivileged users from creating objects in `public` to shadow system functions or operators.

3. **Least-Privilege Table and Helper Grants**:
   - `fluxora_auth`: Granted `SELECT, INSERT, DELETE` on `public.oauth_login_states`, `SELECT, INSERT, UPDATE` on `public.refresh_sessions`, and `SELECT` on `public.users`.
   - `fluxora_tenant_guard`: Granted `SELECT` on `public.repositories`, `public.repository_snapshots`, `public.analysis_runs`, `public.pull_requests`, `public.impact_analyses`, `public.scenarios`, `public.simulations`, and `EXECUTE` on `public.fluxora_current_org_id()`.

4. **Dedicated RLS Policies for Service Roles under FORCE ROW LEVEL SECURITY**:
   - Because `FORCE ROW LEVEL SECURITY` is enforced across all Fluxora tables, non-superuser function owners without `BYPASSRLS` must have explicit RLS policies to access required rows:
     - `oauth_login_states_auth_all`: `FOR ALL TO fluxora_auth USING (true) WITH CHECK (true)`
     - `refresh_sessions_auth_all`: `FOR ALL TO fluxora_auth USING (true) WITH CHECK (true)`
     - `users_auth_select`: `FOR SELECT TO fluxora_auth USING (true)`
     - Tenant guard select policies: `FOR SELECT TO fluxora_tenant_guard USING (true)` on all 7 target tables.

5. **Function Recreation with Safe search_path and Full Schema Qualification**:
   - Recreated all 6 Auth functions with `SET search_path = pg_catalog, public, pg_temp`, schema-qualified tables (`public.oauth_login_states`, `public.refresh_sessions`, `public.users`), qualified functions (`pg_catalog.coalesce`, `pg_catalog.now`), and strict input validation.
   - Recreated all 6 Tenant RLS helper functions with `SET search_path = pg_catalog, public, pg_temp`, qualified function call `public.fluxora_current_org_id()`, and schema-qualified tables.

6. **Ownership Transfer & Permission Lifecycle (Fix 3 Ordering & Isolation)**:
   - *Removal of Test Grants*: Production migration 0025 contains zero grants to `fluxora_rls_test`. All test grants are isolated to test harness setup.
   - *Removal of Persistent Migration Execution Grants*: Migration 0025 grants `EXECUTE` only to runtime roles (`fluxora_app` and `fluxora_worker`), not leaving persistent execution grants on auth functions for `CURRENT_USER`.
   - *Ordering Invariant*:
     1. Grant temporary `CREATE ON SCHEMA public` to `fluxora_auth` and `fluxora_tenant_guard` (required for function ownership).
     2. `REVOKE ALL ON FUNCTION ... FROM PUBLIC` across all 12 functions while the migration executor is the function creator and owner.
     3. Conditionally grant `EXECUTE` to `fluxora_app` (all 12 functions) and `fluxora_worker` (6 tenant helper functions) while the migration executor is still the function owner.
     4. `ALTER FUNCTION ... OWNER TO fluxora_auth` (6 auth functions) and `ALTER FUNCTION ... OWNER TO fluxora_tenant_guard` (6 tenant helper functions).
     5. Revoke temporary `CREATE ON SCHEMA public` from `fluxora_auth` and `fluxora_tenant_guard`.
   - This exact sequence prevents `permission denied for function` errors because the non-inheriting migration executor sets all required execution ACLs prior to transferring ownership.

7. **Post-Migration Verification Block**:
   - An inline `DO $$` block validates that:
     - All 20 `SECURITY DEFINER` functions in `public` are owned by their respective service roles (`fluxora_bootstrap`, `fluxora_queue`, `fluxora_auth`, `fluxora_tenant_guard`) with 0 owned by superusers or default migrators.
     - `search_path` strictly matches `pg_catalog, public, pg_temp`.
     - Zero functions retain `PUBLIC EXECUTE`.
     - `fluxora_app` holds execute on all 12 functions; `fluxora_worker` holds execute only on tenant helpers and is denied auth functions.
     - `CURRENT_USER` holds NO unauthorized administrative (`ADMIN OPTION`) or inheriting membership in service roles (checked via `m.admin_option` and `m.inherit_option` in `pg_auth_members`).

---

### 5. Exact Administrator Deployment Procedure & Membership Lifecycle

Because migration `0025` runs under a constrained, non-superuser migration identity without elevated cluster administrative permissions, applying migration 0025 is **not fully automated**; it requires explicit pre-migration provisioning and post-migration cleanup actions by a cluster administrator.

#### Schema Privileges & Database Ownership Prerequisites (Fix 3C)

Migration `0025` performs 5 distinct operations with specific PostgreSQL privilege requirements:

1. **Revoking `CREATE` from `PUBLIC` on schema `public`**:
   - `REVOKE CREATE ON SCHEMA public FROM PUBLIC;`
   - Under PostgreSQL privilege semantics, revoking existing privileges on an object requires that the revoking role is the **owner of the object** (`ALTER SCHEMA public OWNER TO fluxora_migrator;`) or a superuser, or the grantor who originally granted the privilege.
   - The initial grant of `CREATE` on schema `public` to `PUBLIC` is established at database initialization by the system/template owner.
   - A non-owner role holding `CREATE ON SCHEMA public WITH GRANT OPTION` can only grant or revoke privileges that *it* personally granted; it does **not** possess the authority to revoke privileges granted by another grantor or default system grants to `PUBLIC`.
   - Therefore, ordinary non-owners cannot revoke `CREATE` from `PUBLIC` even if they possess `CREATE ... WITH GRANT OPTION`. Schema ownership is strictly required.

2. **Ordinary `REVOKE` vs. `ALTER DEFAULT PRIVILEGES`**:
   - `REVOKE CREATE ON SCHEMA public FROM PUBLIC;` is an **ordinary REVOKE** statement that modifies the existing Access Control List (`nspacl`) on the existing `public` schema object.
   - In contrast, `ALTER DEFAULT PRIVILEGES [FOR ROLE ...] REVOKE/GRANT ...` alters default privilege templates in `pg_default_acl` that PostgreSQL will apply to *future* objects created by a specific role; it does **not** alter permissions on objects that already exist.
   - Defending against CVE-2018-1058 (preventing untrusted users from placing malicious functions or tables in `public` that might shadow system objects) requires the ordinary `REVOKE` directly on the existing `public` schema.

3. **Authority of a Non-Owner Holding Schema Privilege With Grant Option**:
   - If a non-owner is granted `CREATE ON SCHEMA public WITH GRANT OPTION`, that role is authorized only to grant `CREATE` on `public` to other roles and to revoke grants that it issued.
   - It cannot revoke privileges granted by other grantors or system defaults to `PUBLIC`.
   - It cannot alter schema properties, rename the schema, or drop it.
   - It does not possess object ownership and cannot satisfy operations that require ownership.

4. **Authority Conferred by Schema Ownership**:
   - Schema ownership is substantially broader than merely possessing `CREATE` and `USAGE` privileges:
     - The schema owner inherently possesses all privileges (`CREATE`, `USAGE`) on the schema and the grant option over those privileges without requiring explicit grant statements.
     - The schema owner possesses authority to alter the schema (`ALTER SCHEMA`), rename it, or drop it (`DROP SCHEMA`).
     - The schema owner can manage the schema's ACL, including revoking system-level grants to `PUBLIC` (`REVOKE CREATE ON SCHEMA public FROM PUBLIC;`) and issuing temporary `CREATE` grants to service roles during function ownership transfers.
     - Fluxora deliberately chooses schema ownership for the migration identity (`ALTER SCHEMA public OWNER TO fluxora_migrator;`).
     - To satisfy PostgreSQL's prerequisite for `ALTER SCHEMA public OWNER TO fluxora_migrator`, PostgreSQL requires the new schema owner to possess `CREATE` on the database at the time of the transfer (`AlterSchemaOwner` checks database `ACL_CREATE`). The administrator grants `CONNECT, CREATE ON DATABASE`, transfers schema ownership, and immediately revokes the database-level `CREATE` privilege.
     - This leaves `fluxora_migrator` with only `CONNECT` on the database and ownership of `schema public`. Database-level `CREATE` (which authorizes creating new schemas) is not retained, and `fluxora_migrator` strictly remains `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, and `NOCREATEROLE`.

5. **Transferring Function Ownership**:
   - `ALTER FUNCTION <fn> OWNER TO fluxora_auth;`
   - In PostgreSQL, altering function ownership requires:
     a) Current ownership of the function (held by `fluxora_migrator` as function creator in earlier migrations).
     b) Direct or indirect membership in the target role (`fluxora_auth`), pre-granted by the administrator via `WITH SET TRUE, INHERIT FALSE, ADMIN FALSE` on PostgreSQL 16+.
     c) The target role (`fluxora_auth`) must hold `CREATE` privilege on the function's schema (`public`). This is why migration 0025 temporarily grants `CREATE ON SCHEMA public TO fluxora_auth` before the `ALTER FUNCTION ... OWNER TO` statements and revokes it afterwards.
     *Important Invariant*: Membership in `fluxora_auth` or `fluxora_tenant_guard` does **NOT** confer schema ownership or schema grant authority.

6. **Creating or Changing RLS Policies & Table RLS Settings**:
   - `CREATE POLICY <name> ON <table> FOR ... TO ...;`
   - `ALTER TABLE <table> ENABLE/FORCE ROW LEVEL SECURITY;`
   - In PostgreSQL, creating or modifying policies on a table and altering RLS enforcement requires **table ownership** (`relowner`), which `fluxora_migrator` holds by virtue of creating the tables during migrations. Table ownership, not schema ownership, governs RLS policy creation and enforcement.

#### Full ALTER SCHEMA OWNER Prerequisites & Administrator Privileges (Fix 3C)

Executing `ALTER SCHEMA public OWNER TO fluxora_migrator;` requires satisfying four distinct PostgreSQL kernel privilege prerequisites:

1. **Schema Ownership or Superuser Status of the Executing Administrator**:
   - The executing role must own the schema or be a superuser.
   - An administrator holding only `CREATE` or `USAGE` on the schema cannot alter the schema's owner; attempting to do so results in `ERROR: must be owner of schema <name>`.
2. **SET ROLE Authority to the Target Owner Role**:
   - The executing role must be able to `SET ROLE` to the new owner (`fluxora_migrator`), unless the executing role is a superuser.
   - Specifically, a non-superuser administrator must be an immediate or indirect member of `fluxora_migrator` (or hold membership with `SET TRUE` on PG 16+). Superusers bypass this requirement.
3. **Database CREATE Privilege for the New Owner**:
   - The new owner (`fluxora_migrator`) must possess `CREATE` privilege on the database in which the schema resides.
   - PostgreSQL's `AlterSchemaOwner()` kernel function explicitly validates that the destination owner holds `ACL_CREATE` on the database (`ERROR: permission denied for database <dbname>`). This is why the administrator executes `GRANT CONNECT, CREATE ON DATABASE <dbname> TO fluxora_migrator;` prior to transferring schema ownership.
4. **Immediate Revocation of Temporary Database CREATE**:
   - The temporary database `CREATE` privilege must be revoked immediately after ownership transfer (`REVOKE CREATE ON DATABASE <dbname> FROM fluxora_migrator;`).
   - Revoking database `CREATE` ensures `fluxora_migrator` cannot create additional schemas in the database, confining its authority strictly to managing objects inside the pre-existing `public` schema.

#### Administrator Privileges Required in Deployment Runbook

The deployment runbook is unambiguous regarding administrator privileges for Step 2:
- **Cluster Superuser Execution (Standard / Recommended)**:
  - When executed as `postgres` or another cluster superuser, all 4 prerequisites are satisfied seamlessly:
    - Superuser status inherently confers ownership authority over all schemas.
    - Superusers can transfer schema ownership to any valid role without pre-existing membership in that role.
    - Superusers can issue `GRANT CREATE ON DATABASE` and revoke it without grant-option restrictions.
- **Delegated Non-Superuser Administrator Execution**:
  - When executed by a delegated, non-superuser administrator role:
    1. The administrator must currently own schema `public` (or have inherited ownership).
    2. The administrator must hold membership in `fluxora_migrator` with `SET TRUE` (or possess `SET ROLE` authority to `fluxora_migrator`).
    3. The administrator must possess `CREATE ON DATABASE ... WITH GRANT OPTION` (or own the database) to grant and revoke temporary `CREATE` on the database to `fluxora_migrator`.
  - If any of these three conditions is missing, the schema ownership transfer will fail. Therefore, running Step 2 under the database owner or cluster superuser is the documented, tested standard.

#### Minimum Required Privilege Provisioning

The trusted administrator provisions database privileges, schema ownership, and temporary role memberships using the exact sequence:

```sql
-- Connect as postgres / cluster administrator to the target database (e.g. fluxora_prod):

-- 1. Grant minimal database-level privileges required for connection and schema ownership transfer:
GRANT CONNECT, CREATE ON DATABASE fluxora_prod TO fluxora_migrator;

-- 2. Transfer schema public ownership to the migration identity:
ALTER SCHEMA public OWNER TO fluxora_migrator;

-- 3. Revoke temporary database-level CREATE immediately after schema ownership transfer:
REVOKE CREATE ON DATABASE fluxora_prod FROM fluxora_migrator;
```

*Why this is the minimum required privilege*:
- Granting temporary database `CREATE` satisfies PostgreSQL's `AlterSchemaOwner` prerequisite check while transferring `schema public` ownership.
- Revoking database `CREATE` immediately afterwards ensures `fluxora_migrator` possesses no database-level creation rights (preventing accidental or unauthorized schema creation).
- Transferring ownership of `schema public` to `fluxora_migrator` grants the exact authority required to manage schema ACLs (revoking `CREATE` from `PUBLIC` and temporarily granting/revoking `CREATE` to/from `fluxora_auth` and `fluxora_tenant_guard`).
- Redundant grant statements such as `GRANT ALL ON SCHEMA public TO fluxora_migrator WITH GRANT OPTION;` or `GRANT ALL ON DATABASE ...` are avoided because schema owners inherently possess all privileges and the grant option over their schema.
- Does **not** grant unnecessary or elevated privileges: `fluxora_migrator` remains `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, and `NOCREATEROLE`.

#### Why Administrator Cleanup Is Required (and Why 0025 Cannot Self-Revoke)

1. **PostgreSQL Grantor/Admin Authority Rules**:
   - In PostgreSQL, a role cannot revoke its own membership in another role unless it possesses `ADMIN OPTION` on that target role.
   - Migration `0025` strictly enforces that the migration executor holds `ADMIN FALSE` (no `ADMIN OPTION`) on service roles to prevent privilege escalation.
   - If migration `0025` attempted to execute `REVOKE fluxora_auth FROM CURRENT_USER`, PostgreSQL would immediately abort the migration with:
     ```
     ERROR: permission denied to grant role "fluxora_auth"
     ```
2. **Transaction Abort & Failure Containment**:
   - PostgreSQL role memberships are cluster-wide metadata managed in `pg_auth_members`. While schema DDL changes inside a database roll back if a migration script fails, externally granted cluster role memberships persist.
   - If a deployment failure occurs midway through migration `0025`, any transactional revoke placed at the end of the script would never execute.
   - Therefore, the cluster administrator (or privileged CD pipeline) must explicitly execute the revocation cleanup step both on successful completion and upon failure.

#### Step-by-Step Deployment Commands

##### Step 1: Pre-provision Service Roles (Cluster Administrator)

Run once per cluster prior to applying migration `0025`:

```sql
-- Connect as postgres / cluster superuser:
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_auth') THEN
    CREATE ROLE fluxora_auth
      NOLOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'fluxora_tenant_guard') THEN
    CREATE ROLE fluxora_tenant_guard
      NOLOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS;
  END IF;
END $$;
```

##### Step 2: Provision Database Privileges, Schema Ownership, and Temporary Service-Role Membership (Cluster Administrator)

Connect as postgres / cluster administrator to the target database (e.g. `fluxora_prod`):

```sql
-- 1. Grant minimal database-level privileges required for connection and schema ownership transfer:
GRANT CONNECT, CREATE ON DATABASE fluxora_prod TO fluxora_migrator;

-- 2. Transfer schema public ownership to the migration identity:
ALTER SCHEMA public OWNER TO fluxora_migrator;

-- 3. Revoke temporary database-level CREATE immediately after schema ownership transfer:
REVOKE CREATE ON DATABASE fluxora_prod FROM fluxora_migrator;

-- 4. Grant temporary membership allowing SET ROLE without ADMIN OPTION:
-- On PostgreSQL 16+, explicitly specify SET TRUE, INHERIT FALSE, ADMIN FALSE:
DO $$
BEGIN
  IF pg_catalog.current_setting('server_version_num')::int >= 160000 THEN
    GRANT fluxora_auth, fluxora_tenant_guard TO fluxora_migrator
      WITH SET TRUE, INHERIT FALSE, ADMIN FALSE;
  ELSE
    GRANT fluxora_auth, fluxora_tenant_guard TO fluxora_migrator;
  END IF;
END $$;
```

##### Step 3: Apply Migration 0025 (Constrained Migration Role)

Execute migration `0025_security_definer_hardening.sql` under the constrained migration identity:

```bash
psql -U fluxora_migrator -d fluxora_prod -v ON_ERROR_STOP=1 -f packages/db/migrations/0025_security_definer_hardening.sql
```

##### Step 4: Administrator Post-Migration Revocation Cleanup (Success)

Immediately after successful migration completion, revoke the temporary membership:

```sql
-- Connect as postgres / cluster administrator:
REVOKE fluxora_auth, fluxora_tenant_guard FROM fluxora_migrator;

-- Verify complete revocation (must return 0 rows):
SELECT gr.rolname AS service_role, mr.rolname AS member_role
FROM pg_catalog.pg_auth_members m
JOIN pg_catalog.pg_roles gr ON gr.oid = m.roleid
JOIN pg_catalog.pg_roles mr ON mr.oid = m.member
WHERE gr.rolname IN ('fluxora_auth', 'fluxora_tenant_guard')
  AND mr.rolname = 'fluxora_migrator';
```

##### Step 5: Administrator Cleanup on Migration Failure

If migration `0025` encounters an error, the deployment harness / administrator must execute the identical revocation cleanup command in the failure trap:

```sql
-- Connect as postgres / cluster administrator:
REVOKE fluxora_auth, fluxora_tenant_guard FROM fluxora_migrator;
```

This guarantees that a failed deployment never leaves the migration runner with lingering administrative or ownership-transfer capabilities.

---

### 6. Verification & Regression Tests (Fix 3A, Fix 3B, Fix 3C)

- **Integration Test Suite**: `packages/db/src/migrate/security-definer-hardening.test.ts`:
  1. *Static SQL File Analysis*:
     - Verifies pre-provisioning checks, least-privilege role definitions, RLS policies, pinned search_path count (12), ownership transfers, and privilege revocations.
     - Asserts absence of test role grants (`fluxora_rls_test`) in production migration.
     - Asserts absence of persistent `GRANT EXECUTE ... TO CURRENT_USER` on auth functions.
     - Asserts absence of `GRANT/REVOKE fluxora_auth TO CURRENT_USER` within production migration.
     - Confirms inventory sizes: 6 auth, 6 tenant helpers, 12 hardened in 0025, 19 callable functions, 1 trigger-only function, 20 total `SECURITY DEFINER` functions.
  2. *Concurrent Test Execution Serialization & Canonical Lock Database (Fix 3C)*:
     - PostgreSQL advisory locks are database-local, not cluster-global. They only serialize connections attached to the exact same database.
     - To serialize concurrent test runs executing against the same PostgreSQL cluster and prevent race conditions over cluster-wide shared roles (`fluxora_auth`, `fluxora_tenant_guard`, `fluxora_app`, `fluxora_worker`), all test executions targeting a cluster must connect to a single canonical lock database.
     - `FLUXORA_CLUSTER_LOCK_DATABASE_URL` must be explicitly configured. There is **no fallback** to `FLUXORA_QUEUE_TEST_DATABASE_URL` or disposable databases.
     - If `FLUXORA_CLUSTER_LOCK_DATABASE_URL` is omitted, empty, invalid, targeting an unapproved host, targeting `fluxora_dev`, or targeting a disposable test database (including the queue test database), the suite fails immediately with an actionable error before connecting or executing any database or cluster-role mutation.
     - All test executions targeting the same PostgreSQL cluster (such as parallel CI workers or local test runners running against different `FLUXORA_QUEUE_TEST_DATABASE_URL` databases) must use the same stable, existing database (typically `postgres` or the primary maintenance database).
     - Never use a disposable database as the canonical lock database. Disposable test databases are dropped, recreated, or worker-local, which would defeat cross-execution mutual exclusion.
     - **PostgreSQL Endpoint Preflight Validation (Fix 3C Final)**:
       - The canonical lock URL (`FLUXORA_CLUSTER_LOCK_DATABASE_URL`) and destructive test URL (`FLUXORA_QUEUE_TEST_DATABASE_URL`) are validated against each other before connecting either client and before any database or cluster-role mutation.
       - Preflight assertion requires:
         1. Same normalized hostname (`normalizeHost`).
         2. Same effective port (`getEffectivePort`, defaulting to PostgreSQL standard port 5432 when omitted).
         3. Different database names (`lockDb !== adminDb`).
         4. Lock database must not be a disposable test database (`fluxora_secdef_`, `fluxora_inc_`, `fluxora_clean_`, `fluxora_historical_`, `fluxora_queue_`, `_upg_`, `_clean_`) or a development database (`fluxora_dev` or `*_dev`).
       - If hostnames differ (even if both are approved hosts, such as `localhost` vs `127.0.0.1`), or ports differ, the preflight check fails immediately with an actionable error explaining that both URLs must target the same PostgreSQL server endpoint so that advisory locks serialize cluster operations.
       - A comprehensive test suite verifies: matching endpoints accepted, mismatched ports rejected, mismatched approved hosts rejected, missing/invalid URLs rejected, and that no client connection or mutation occurs when endpoint validation fails.
     - **Single Canonical Environment Variable (Fix 3C Final)**:
       - Requires strictly `FLUXORA_CLUSTER_LOCK_DATABASE_URL`. The legacy `CLUSTER_LOCK_DATABASE_URL` alias is removed.
       - Fail-fast behavior is maintained when the variable is missing or empty.
     - **Independent Lock Cleanup (Fix 3C Final)**:
       - In `afterAll`, database and role cleanup remains conditional on `adminClient` being available.
       - Lock cleanup is executed in an **unconditional outer `finally`** block, completely independent of `adminClient`.
       - An explicit `pg_advisory_unlock` is attempted when `lockClient` exists.
       - `lockClient.end()` is always executed in an inner `finally`, guaranteeing session termination and lock release even if explicit unlock fails.
       - `adminClient.end()` is wrapped in its own error handler so admin client errors cannot prevent `lockClient` closure.
     - A dedicated `lockClient` connects to this canonical lock database and acquires a stable session-level advisory lock (`pg_advisory_lock(748920173849102837)`) before any destructive database or cluster-role operations begin.
     - `adminClient` remains responsible for disposable test database creation and cluster-role management on `FLUXORA_QUEUE_TEST_DATABASE_URL`.
     - The advisory lock is held continuously on `lockClient` throughout setup, test execution, and all cleanup operations. It is released in an unconditional outer `finally` block on `lockClient` and the session is closed, or released automatically by PostgreSQL if the session terminates.
     - An explicit concurrency assertion proves that two concurrent test executions with different `FLUXORA_QUEUE_TEST_DATABASE_URL` values sharing the same `FLUXORA_CLUSTER_LOCK_DATABASE_URL` serialize correctly: a second worker attempting `pg_try_advisory_lock` on the canonical lock database returns `false`.
     - **Configuration Instructions**:
       - Local testing: Add to your test environment:
         ```bash
         FLUXORA_ALLOW_DESTRUCTIVE_QUEUE_MIGRATION_TESTS=true
         FLUXORA_QUEUE_TEST_DATABASE_URL=postgresql://<user>:<password>@localhost:5432/fluxora_queue_test
         FLUXORA_CLUSTER_LOCK_DATABASE_URL=postgresql://<user>:<password>@localhost:5432/postgres
         ```
       - CI testing: Configured in `.github/workflows/ci.yml` under `env`:
         ```yaml
         FLUXORA_ALLOW_DESTRUCTIVE_QUEUE_MIGRATION_TESTS: "true"
         FLUXORA_QUEUE_TEST_DATABASE_URL: postgresql://postgres:postgres@localhost:5432/fluxora_queue_ci
         FLUXORA_CLUSTER_LOCK_DATABASE_URL: postgresql://postgres:postgres@localhost:5432/postgres
         ```
  3. *Complete Pre-Existing Role Membership Snapshot Verification (Fix 3C)*:
     - Replaces basic `(role_name, member_name)` tracking with a comprehensive `MembershipSnapshot`:
       - Granted role name (`role_name`)
       - Member role name (`member_name`)
       - Grantor role name (`grantor_name`)
       - Administrative option (`admin_option`)
       - Inherit option (`inherit_option`, PG16+)
       - Set option (`set_option`, PG16+)
     - For PostgreSQL 16+, queries `pg_auth_members` directly for all three membership options (`admin_option`, `inherit_option`, `set_option`).
     - For PostgreSQL < 16, queries available catalog columns (`admin_option`) without making unsupported column references, recording `null` for options not present in older catalogs.
     - Captured before any test changes begin and compared after cleanup using `assert.deepEqual(sortMembershipSnapshots(current), sortMembershipSnapshots(initial))`.
     - The comparator detects any modifications to membership options (e.g., unintended privilege escalation or `ADMIN OPTION` additions) even when the role and member identity remains identical.
  4. *Non-Superuser Incremental Upgrade (0024 -> 0025) with Strict Membership Audits*:
     - Evaluates baseline vulnerabilities prior to 0025 (confirming misconfigurations in 0002/0014/0017/0018/0019).
     - Pre-grants constrained migration role `fluxora_mig_<suffix>` temporary membership `WITH SET TRUE, INHERIT FALSE, ADMIN FALSE` (PG16+).
     - Satisfies PostgreSQL database privilege prerequisite: grants `CONNECT, CREATE ON DATABASE`, transfers schema ownership, and immediately revokes `CREATE ON DATABASE`.
     - Applies migration 0025 under constrained non-superuser role `fluxora_mig_<suffix>`.
     - Directly queries `pg_auth_members` to verify `admin_option = false`, `inherit_option = false`, and `set_option = true`.
     - Proves migration role CANNOT grant service-role membership (`fluxora_auth`, `fluxora_tenant_guard`, `fluxora_queue`, `fluxora_bootstrap`) to unauthorized roles (`permission denied to grant role ...`).
     - Audits all 20 functions: owners, search_path, zero public execute.
     - **Complete Unauthorized Function Execution Coverage (Fix 3B)**:
       - Tests all 19 directly callable `SECURITY DEFINER` functions under an unauthorized role:
         - Bootstrap (Fix 1): `fluxora_create_organization`, `fluxora_create_user`, `fluxora_provision_github_user`.
         - Job Queue (Fix 2): `fluxora_claim_next_job`, `fluxora_complete_job`, `fluxora_fail_job`, `fluxora_retry_failed_job`.
         - Auth & Sessions (Fix 3): `fluxora_store_oauth_login_state`, `fluxora_consume_oauth_login_state`, `fluxora_insert_refresh_session`, `fluxora_rotate_refresh_session`, `fluxora_revoke_refresh_family`, `fluxora_revoke_user_refresh_sessions`.
         - Tenant RLS Helpers (Fix 3): `fluxora_snapshot_in_current_tenant`, `fluxora_analysis_run_in_current_tenant`, `fluxora_pull_request_in_current_tenant`, `fluxora_impact_analysis_in_current_tenant`, `fluxora_scenario_in_current_tenant`, `fluxora_simulation_in_current_tenant`.
       - Verifies that all 19 reject execution with `permission denied for function`.
       - Separately accounts for the 20th function (`public.fluxora_jobs_retry_limits_guard()`), verifying its return type is `trigger` and that direct execution fails.
     - **Runtime Role Isolation & Non-Mutation (Fix 3B)**:
       - Zero mutation of existing cluster runtime roles (`fluxora_app`, `fluxora_worker`, `fluxora_rls_test`).
       - Never resets passwords or alters role attributes of pre-existing roles.
       - Connects via the disposable database administrator and uses `SET ROLE` to execute test operations as `fluxora_app`, `fluxora_worker`, and `fluxora_rls_test`, with `RESET ROLE` guaranteed in `finally` blocks.
       - Validates that `fluxora_rls_test` receives no auth function privileges from migration 0025.
       - Validates that `fluxora_worker` can execute tenant helpers but is denied auth functions.
       - Validates that `fluxora_app` can execute OAuth state management and refresh session rotation.
       - Validates search-path shadowing defense: creating a temporary table `pg_temp.oauth_login_states` fails to hijack execution.
       - Validates tenant RLS helpers: Org 1 returns true, Org 2 returns false, NULL org returns false.
       - Validates job queue continuity: claim and complete continue operating seamlessly.
     - Tests real role cleanup: administrator revokes temporary membership; asserts 0 rows in `pg_auth_members` for the migration role across all service roles.
  5. *Non-Superuser Clean Installation (0001 -> 0025)*:
     - Runs full migration chain from scratch under a constrained non-superuser role, proving clean bootstrap without superuser or BYPASSRLS prerequisites.
     - Satisfies PostgreSQL database privilege prerequisite: grants `CONNECT, CREATE ON DATABASE`, transfers schema ownership, and immediately revokes `CREATE ON DATABASE`.
     - Verifies all 20 `SECURITY DEFINER` functions and revokes temporary membership, verifying complete cleanup.
  6. *Cluster Role Test Isolation & Safe Cleanup (Fix 3B & Fix 3C)*:
     - Tests remove unsafe legacy role deletion: never drop `fluxora_migrator_secdef_test` or `fluxora_unauthorized_secdef_test` at startup.
     - Tests positively track unique execution roles (`fluxora_mig_<suffix>`, `fluxora_unauth_<suffix>`) and test-created service/runtime roles (`TEST_SCOPED_SVC_ROLE`, `TEST_SCOPED_RT_ROLE`) only after successful creation.
     - Cleanup drops only roles positively identified as created by the current execution. Never uses `DROP ROLE CASCADE`.
     - Explicitly asserts that after cleanup:
       - The current execution's migrator role is absent.
       - The current execution's unauthorized role is absent.
       - Every test-created service/runtime role is absent.
       - No test-created memberships remain in `pg_auth_members`.
     - An explicit regression test asserts that all pre-existing cluster roles (`fluxora_app`, `fluxora_worker`, `fluxora_rls_test`, `fluxora_auth`, etc.) maintain unchanged existence, security boolean attributes, and mutable attributes (`rolconnlimit`, `rolvaliduntil`, `rolconfig`).
     - Passwords are verified when `pg_authid` access is available, without printing password hashes in test logs. If `pg_authid` access is unavailable, the limitation is explicitly reported rather than silently claiming verification.
     - Preserves `fluxora_dev` and all cluster-level dependencies strictly untouched.
  7. *Constrained Migration Role Schema Privilege Verification (Fix 3C)*:
     - Verifies that `fluxora_mig_<suffix>` is non-superuser (`rolsuper === false`) and has no `BYPASSRLS` (`rolbypassrls === false`).
     - Verifies that `fluxora_mig_<suffix>` holds `CONNECT` on the database, but does NOT retain `CREATE` on the database.
     - Verifies that `fluxora_mig_<suffix>` owns schema `public`.
     - Verifies that neither `fluxora_auth` nor `fluxora_tenant_guard` owns schema `public` (proving membership does not confer schema ownership).
     - Verifies that the migration role possesses exact required `CREATE` and `USAGE` privileges on schema `public`.
     - Verifies successful execution of all 5 operations: revoking `CREATE` from `PUBLIC`, temporarily granting and revoking `CREATE` to/from service roles, transferring function ownership, creating RLS policies, and setting `FORCE ROW LEVEL SECURITY`.

- **Test Execution Results (Fix 3 Reconciled Verification)**:
  - **Status Statement**: **Implementation and non-destructive verification completed; live destructive PostgreSQL integration verification pending.**
  - **Operational Safety & Environment Constraints**:
    - `FLUXORA_QUEUE_TEST_DATABASE_URL` is not configured locally.
    - `QUEUE_TEST_DATABASE_URL` is not configured locally.
    - `FLUXORA_CLUSTER_LOCK_DATABASE_URL` is not configured locally.
    - `FLUXORA_ALLOW_DESTRUCTIVE_QUEUE_MIGRATION_TESTS=true` is not configured locally.
    - Live integration verification remains pending execution against a dedicated disposable PostgreSQL test database and a separate canonical advisory-lock database (both targeting the same PostgreSQL server with validated host and port consistency).
    - **`fluxora_dev` must never be used for destructive tests.** No credentials or database URLs are exposed in tests or documentation.
  - **Reconciled Verification Table**:
    | Test Scope / Target                          | Command Executed                                                                                                    | Test File(s) Evaluated                                                                                                                | Result                                 | Scope Type              | Scope Explanation                                                                                                                                                                                                             |
    | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | **Fix 3 security-definer suite**             | `pnpm --filter @fluxora/db test src/migrate/security-definer-hardening.test.ts`                                     | `packages/db/src/migrate/security-definer-hardening.test.ts`                                                                          | **32 passed, 5 skipped** (37 total)    | Single test file        | All 32 unit/static SQL and driver tests passed. 5 live integration tests skipped due to unconfigured destructive environment.                                                                                                 |
    | **Fix 1 `job-worker-client.test.ts`**        | `pnpm --filter @fluxora/db test src/repositories/job-worker-client.test.ts`                                         | `packages/db/src/repositories/job-worker-client.test.ts`                                                                              | **16 passed, 0 failed** (16 total)     | Single test file        | Worker client lease renewal, connection hygiene, and role validation.                                                                                                                                                         |
    | **Fix 2 `job-queue-rls-migration.test.ts`**  | `pnpm --filter @fluxora/db test src/migrate/job-queue-rls-migration.test.ts`                                        | `packages/db/src/migrate/job-queue-rls-migration.test.ts`                                                                             | **9 passed, 3 skipped** (12 total)     | Single test file        | Migration invariants, check constraints, and historical candidate checks. 3 destructive live migration tests skipped.                                                                                                         |
    | **Fix 1 regression suite (bootstrap check)** | `pnpm --filter @fluxora/db test src/migrate/bootstrap-function-execute.test.ts`                                     | `packages/db/src/migrate/bootstrap-function-execute.test.ts`                                                                          | **1 passed, 0 failed** (1 total)       | Single test file        | Validates bootstrap function execution and migration 0001/0003 privilege boundaries. Distinct from the 16-test client suite.                                                                                                  |
    | **Fix 2 regression suites (combined)**       | `pnpm --filter @fluxora/db test src/migrate/job-queue-rls-migration.test.ts src/repositories/job-queue-rls.test.ts` | `src/migrate/job-queue-rls-migration.test.ts` (9 passed, 3 skipped) + `src/repositories/job-queue-rls.test.ts` (5 passed, 31 skipped) | **14 passed, 34 skipped** (48 total)   | Aggregate suite         | Evaluates both Fix 2 test files together: 14 total passed (9 + 5) and 34 total skipped (3 + 31) when live queue DB is unconfigured.                                                                                           |
    | **Full `@fluxora/db` suite**                 | `pnpm --filter @fluxora/db test`                                                                                    | 21 test files across `packages/db`                                                                                                    | **292 passed, 44 skipped** (336 total) | Aggregate package suite | Complete package test execution across all 21 test files. The 44 skipped tests are accounted for by: Fix 3 (5 skipped), Fix 2 migration (3 skipped), Fix 2 queue RLS (31 skipped), and graph diff (5 skipped). Zero failures. |
  - **Apparent Difference Reconciliations**:
    1. *Fix 1 (16 passed vs 1 passed)*: `16 passed` is `src/repositories/job-worker-client.test.ts`; `1 passed` is `src/migrate/bootstrap-function-execute.test.ts`. Both are individual test files.
    2. *Fix 2 (9 passed, 3 skipped vs 14 passed, 34 skipped)*: `9 passed, 3 skipped` is `src/migrate/job-queue-rls-migration.test.ts` alone; `14 passed, 34 skipped` is the aggregate of `src/migrate/job-queue-rls-migration.test.ts` (9 passed, 3 skipped) and `src/repositories/job-queue-rls.test.ts` (5 passed, 31 skipped).
    3. *Full `@fluxora/db` suite (292 passed, 44 skipped)*: 21 test files executed. The 44 skipped tests are: Fix 3 (5), Fix 2 migration (3), Fix 2 queue RLS (31), and graph diff (5).
  - **The Five Skipped Fix 3 Live Integration Checks (Preserved as Unverified)**:
    1. Live migration 0025 and service-role isolation (`applies migration 0025 without ADMIN OPTION and verifies strict service-role isolation`).
    2. Clean migration bootstrap from 0001–0025 (`performs clean installation from 0001 through 0025 using a constrained non-superuser role`).
    3. Advisory-lock contention (`serializes a second lock contender with a distinct validated queue database configuration sharing the canonical lock database`).
    4. Preservation of pre-existing PostgreSQL role state (`leaves existing cluster runtime and service role passwords and attributes unchanged`).
    5. Constrained migration schema privileges (`proves the constrained migration role possesses exact required schema privileges without superuser or BYPASSRLS`).
    *Passing unit, mocked, or non-destructive tests does not establish that live PostgreSQL integration tests passed. These 5 checks remain unverified locally until executed against a dedicated disposable PostgreSQL test cluster.*
- **Workspace Quality Verification**:
  - `pnpm typecheck`: Exit code 0 across all 7 workspace projects.
  - `pnpm lint`: Exit code 0 (ESLint clean across the workspace).
  - `pnpm lint:evidence`: Exit code 0 (all 5 conclusion-producing target files verified).
  - `pnpm build`: Exit code 0 (`apps/web` Turbopack production build succeeded).
- **Database Safety Invariant**:
  - `fluxora_dev` was strictly preserved and untouched (all 21 public tables intact). All test operations targeted disposable test databases.

---

### 7. Fix 3C: Final Connection-String Safety & Driver-Level Parser Correction

#### 7.1 Identified Divergence Between URL Parser and pg Driver
The PostgreSQL client (`pg.Client`) delegates connection string parsing to the `pg-connection-string` dependency rather than standard JavaScript `URL` properties:
1. **Percent-Decoding Divergence**: The PostgreSQL driver decodes `%5F` to `_` in database pathnames. A connection string targeting `/fluxora%5Fdev` would bypass naive `URL.pathname === "/fluxora_dev"` checks while `pg.Client` connects directly to the development database.
2. **Query Parameter Overrides**: The driver allows query parameters such as `host`, `port`, and `dbname` to override the URL authority and path. For example, `postgresql://localhost:5432/postgres?host=remote.evil.com` or `?dbname=fluxora_dev` causes `pg.Client` to target the overridden destination rather than `URL.hostname` or `URL.pathname`.

#### 7.2 Resolution Architecture & Safety Guarantees
1. **Installed Dependency Resolution**:
   - `pg-connection-string` is resolved strictly through the installed `pg` package using `createRequire(import.meta.url)`:
     ```ts
     const nodeRequire = createRequire(import.meta.url);
     const pgPackagePath = nodeRequire.resolve("pg");
     const pgConnectionStringPath = nodeRequire.resolve("pg-connection-string", {
       paths: [pgPackagePath],
     });
     const { parse: parsePgConnectionString } = nodeRequire(pgConnectionStringPath);
     ```
   - This ensures validation utilizes the exact same parser logic as `pg.Client` without modifying workspace dependencies.
2. **Effective Configuration Validation**:
   - Both lock (`FLUXORA_CLUSTER_LOCK_DATABASE_URL`) and admin (`FLUXORA_QUEUE_TEST_DATABASE_URL`) connection strings are evaluated for their effective driver destination.
   - Protocols are restricted strictly to `postgres:` and `postgresql:`. Protocols such as `http:`, `mysql:`, and `socket:` are rejected.
   - Malformed percent-encoding (`db%zz`, incomplete `%2`, etc.) is validated and rejected before opening any client.
   - Effective host is normalized (IPv6 brackets stripped, lowercased, trimmed) and checked against `APPROVED_DESTRUCTIVE_HOSTS`. Multiple or ambiguous hosts (comma-separated) are rejected.
   - Effective port is normalized to `5432` when omitted and validated within `1..65535`.
   - Effective database name is decoded and evaluated for development (`fluxora_dev` / `*_dev`), disposable patterns, and collision checks.
3. **Exact Client Configuration Dispatch**:
   - Client instances (`lockClient`, `adminClient`, and contender clients) are constructed using explicit validated configuration objects (`pg.ClientConfig` with `host`, `port`, `database`, `user`, `password`, `ssl`) rather than raw URLs, preventing any subsequent driver-level re-parsing or override divergence.
   - All secondary clients (`dbAdminClient`, `migratorClient`, `pre0025AdminClient`, `migratorClient2`, `testAdminClient`, `cleanupAdminClient`) use the pure `deriveClientConfig` helper to override only `database`, `user`, and `password` while preserving validated SSL configurations and connection options.
   - The base configuration is frozen and never mutated. No client is constructed using reconstructed or raw connection strings.
4. **Branded Configuration Protection**:
   - `ValidatedPostgresConfig` is protected with an internal unique symbol brand (`VALIDATED_CONFIG_BRAND`).
   - Arbitrary structural objects containing `clientConfig` are rejected at runtime and cannot bypass parser validation or preflight security checks.
5. **Strict Port & Host Validation**:
   - Port values are strictly validated to contain decimal digits only (`/^\d+$/`), rejecting non-decimal suffixes (`5432junk`), embedded letters (`54x2`), negative values, decimals, comma-separated lists, and array values.
   - Default port 5432 is applied strictly when the port is genuinely absent from the URL, query parameters, and driver parser.
   - Host values are validated against arrays, comma-separated values, and unsupported parser types without falling back to `URL.hostname`.
6. **Clarified Concurrency Test**:
   - Accurately named and commented to describe a second lock contender opening an independent PostgreSQL session with a distinct validated queue database configuration targeting the shared canonical lock database, verifying serialization via `pg_try_advisory_lock` returning `false`.
7. **Credential Protection**:
   - Passwords and complete credential-bearing URLs are never printed in error messages, assertions, or logs; only normalized endpoints (`host:port/database`) are displayed.

---

### 8. Remaining Security Limitations

1. **Database Role Provisioning**:
   - Creating PostgreSQL roles (`CREATE ROLE fluxora_auth`, etc.) requires `CREATEROLE` or superuser privileges on the PostgreSQL cluster. In shared managed database environments (e.g. AWS RDS or Supabase) without `CREATEROLE`, service roles must be provisioned during initial database provisioning by an administrator.
2. **Dynamic Client Connection search_path**:
   - While `SECURITY DEFINER` functions have their `search_path` pinned during function execution, regular client connections executing ad-hoc queries still depend on the connection string or role-level `search_path`.
3. **Application Layer Token Handling**:
   - The database guarantees cryptographic storage and rotation atomicity for refresh sessions and OAuth states, but client application servers remain responsible for validating transport security (HTTPS/TLS) and cookie HTTPOnly/SameSite attributes.

---

## Fix 4: Scenario and Repository Referential Integrity

### 1. Problem and Relational Architecture Gap
In Fluxora's architecture, a `Scenario` represents an experimental what-if failure hypothesis targeting a specific graph entity within a repository. Prior to Fix 4, the `scenarios` table possessed independent single-column foreign keys:
- `repository_id REFERENCES repositories(id)`
- `target_node_id REFERENCES graph_nodes(id)`

Because `graph_nodes` only maintained a foreign key to `analysis_runs(id)` without a direct `repository_id` column, the database engine could only verify that the referenced repository and node existed independently. It could not verify that the target graph node actually belonged to the selected repository. Consequently:
- A scenario could target a node belonging to another repository, producing falsified blast-radius analysis and corrupted simulation state.
- Relationship enforcement relied on an advisory 3-way join application check in `createScenario`, leaving the database vulnerable to TOCTOU concurrency races, direct SQL updates, and background worker bypasses.

### 2. Composite Foreign-Key Solution
Fix 4 migrates referential integrity enforcement into PostgreSQL's relational core via forward-only migration `0026_scenario_repository_referential_integrity.sql`:
1. **Denormalized `repository_id` on `graph_nodes`**: Added `repository_id uuid NOT NULL REFERENCES repositories(id) ON DELETE CASCADE`, backfilled from `analysis_runs` $\to$ `repository_snapshots` $\to$ `repositories`.
2. **Composite Unique Referenced Key**: Added `CONSTRAINT graph_nodes_repository_id_id_unique UNIQUE (repository_id, id)` on `graph_nodes`.
3. **Composite Foreign Key on `scenarios`**: Replaced single-column `scenarios_target_node_id_fkey` with:
   ```sql
   CONSTRAINT scenarios_repository_target_node_fkey
     FOREIGN KEY (repository_id, target_node_id)
     REFERENCES public.graph_nodes (repository_id, id)
     ON DELETE CASCADE
   ```
4. **Supporting Composite Index**: Created `scenarios_repository_target_node_idx ON scenarios (repository_id, target_node_id)` for high-performance join probes and cascade lookups.
5. **Independent Repository Key Retention**: Retained `scenarios_repository_id_fkey REFERENCES repositories(id) ON DELETE CASCADE` for defense-in-depth.

### 3. Preserved Nullability, Deletion, and Ingestion Semantics
- **Strict Nullability**: `scenarios.repository_id` and `scenarios.target_node_id` remain strictly `NOT NULL`.
- **Cascade Deletion**: Deleting a target node or repository cascades scenario deletion (`ON DELETE CASCADE`), preventing orphaned hypotheses.
- **Fail-Closed Authoritative Ingestion Trigger**: Graph ingestion pipelines insert into `graph_nodes` with or without passing `repository_id`. In forward-only migration `0027_graph_node_lineage_integrity.sql`, the `BEFORE INSERT` trigger (`trg_graph_nodes_set_repository_id`) authoritatively derives `repository_id` from `analysis_runs` $\to$ `repository_snapshots`. If an explicit, non-null `repository_id` is supplied by the caller, it is compared against the authoritative derived identity; any mismatch is rejected with SQLSTATE `23000` (`integrity_constraint_violation`). If the analysis run or associated snapshot cannot be resolved, it fails closed with SQLSTATE `23503` (`foreign_key_violation`).
- **Dual Immutability Enforcement**: The `BEFORE UPDATE` trigger (`trg_graph_nodes_prevent_repository_mutation`) enforces immutability for **both** `repository_id` and `analysis_run_id` using `IS DISTINCT FROM` comparisons, rejecting any attempt to mutate either lineage column with SQLSTATE `23000`. Unrelated mutable attributes (`name`, `path`, `metadata`, `confidence`) remain updateable.
- **Upstream Lineage Verification**: An audit of upstream lineage confirmed that `analysis_runs.snapshot_id` and `repository_snapshots.repository_id` are write-once parent identities with no application or worker update paths, ensuring the derived repository identity invariant cannot be invalidated upstream.

### 4. Tenant-Isolation Boundaries & Trigger Security
- All existing `FORCE ROW LEVEL SECURITY` configurations on `scenarios`, `repositories`, `repository_snapshots`, `analysis_runs`, and `graph_nodes` remain strictly intact.
- Both trigger functions use `SECURITY INVOKER` and explicit `SET search_path = pg_catalog, public`. Lineage resolution operates under the calling role's tenant context (`app.current_org_id`); any cross-tenant analysis run reference returns zero rows under tenant RLS and fails closed with SQLSTATE `23503` without leaking cross-tenant information.
- Execution privileges on trigger functions are granted to runtime service roles `fluxora_app`, `fluxora_worker`, and test role `fluxora_rls_test`.

### 5. Migration Strategy, Test Database Isolation & Verification
- **Migrations**: `0026_scenario_repository_referential_integrity.sql` established the schema, constraints, index, and initial triggers. Forward-only migration `0027_graph_node_lineage_integrity.sql` hardened trigger functions against explicit repository spoofing and analysis-run mutations without editing or rewriting migration 0026.
- **Test Database Isolation Policy**: Destructive and integration tests must never run against `fluxora_dev` or production databases. A dedicated disposable test database framework (`packages/db/src/testing/test-database.ts`) strictly enforces approved local hosts (`localhost`, `127.0.0.1`, `::1`, `postgres`), validates disposable test database naming patterns (`fluxora_fix4_test`, `fluxora_clean_*`), rejects development (`*_dev`) and production databases, recreates the isolated database, points `DATABASE_URL` to it, and cleanly tears it down after test completion.
- **Deterministic Concurrency Verification**: In concurrency tests, timing-based assertions have been replaced by database-observed lock waits (`waitForLockWait` polling PostgreSQL's `pg_locks` for `NOT granted`), guaranteeing that the transaction was physically blocked waiting on the tuple lock before committing the contender.
- **Verification Results**:
  - `scenario-referential-integrity.test.ts`: 30/30 passed against isolated disposable database `fluxora_fix4_test` (valid creation, cross-repo rejection, update checks, cascade deletions, tenant isolation, deterministic concurrency, explicit repository mismatch rejection `23000`, dual immutability `23000`, permitted updates, and RLS invoker checks).
  - `scenario-referential-integrity-migration.test.ts`: 8/8 passed (0026 & 0027 static analysis, catalog constraint verification, pre-migration audit check violation `23514`, trigger derivation, and forward-only 0026 $\to$ 0027 migration upgrade test).
  - Full `@fluxora/db` test suite: Clean passing.
  - Workspace `typecheck`, `lint`, and `lint:evidence`: Clean (0 errors).

### 6. Architectural Decision Record & Learning Documentation
- **ADR**: `docs/architecture/18-decision-log.md` (ADR-011) and [`learning/decisions/adr-011-scenario-repository-referential-integrity.md`](../learning/decisions/adr-011-scenario-repository-referential-integrity.md).
- **Engineering Implementation Report**: [`learning/implementations/production-hardening/fix-04-scenario-repository-referential-integrity.md`](../learning/implementations/production-hardening/fix-04-scenario-repository-referential-integrity.md).
- **Technical Learning Notes**: [`learning/notes/Fix-04-Scenario-Repository-Referential-Integrity.md`](../learning/notes/Fix-04-Scenario-Repository-Referential-Integrity.md).
- **Interview Guide**: [`learning/interviews/Fix 4 Scenario and Repository Referential Integrity Interview CheatSheet.md`](../learning/interviews/Fix%204%20Scenario%20and%20Repository%20Referential%20Integrity%20Interview%20CheatSheet.md).

---

## Global Step 58: Golden Fixture Simulation Validation

### 1. Objective and Architectural Context
Global Step 58 concludes Phase 8 (Simulation) by validating the Step 53 Simulation Rule Table and Step 54 Simulation Engine against Fluxora's real, immutable Taxonomy golden repository fixture (`shadcn-ui/taxonomy` at pinned commit `298a8857c7128a0d121e7f699dfd729f23b3966d`).

The objective is to establish an offline, deterministic, hand-verified simulation scenario that proves:
1. The actual pinned repository fixture loads and passes integrity checks without external network access or source code execution.
2. The canonical Phase 3 pipeline (`runPhase3Pipeline`) and graph projection (`buildGraphProjection`) produce the exact expected baseline graph (490 nodes, 888 edges).
3. The semantic boundary between module importing (`IMPORTS`) and runtime function invocation (`CALLS`) is preserved: `IMPORTS` does NOT propagate failure.
4. An authentic, fixture-backed dependency invocation (`app/api/users/stripe/route.ts:20` awaiting `getUserSubscriptionPlan` from `lib/subscription.ts`) is explicitly represented as a test-only `CALLS` edge without polluting the production graph projection (ADR-012).
5. The deterministic engine produces exact expected state transitions (`mod:lib/subscription.ts` failed, `mod:app/api/users/stripe/route.ts` degraded).
6. Every non-seed transition identifies its traversed edge, rule ID (`CALLS+sync+no_fallback`), rule version (`1.0.0`), confidence (`0.9`), and generated assumptions.
7. Unrelated nodes (`mod:components/site-footer.tsx`) remain unaffected.
8. Repeated executions produce identical logical results.

### 2. Architecture & Decision Highlights (ADR-012)
- **Sanctity of Production Graph**: The production `GraphProjectionResult` produced by `buildGraphProjection` remains 100% untouched. It projects 490 nodes (367 symbol, 118 module, 5 api) and 888 edges (511 `IMPORTS`, 5 `EXPOSES_ROUTE`, 372 `RESOLVES_TO`). Zero `CALLS` edges exist in the production projection.
- **IMPORTS is Not CALLS**: `IMPORTS` represents a static packaging/compilation dependency; `CALLS` represents runtime execution. Conflating them would falsely propagate failures across dormant imports. Test B verifies that seeding the target module without a `CALLS` edge results in zero caller degradation.
- **Fixture-Backed Test Provenance**: The awaited invocation at `app/api/users/stripe/route.ts:20` is documented in `fixtures/golden/simulation-manifest.json` and injected into the in-memory `SimulationGraphSnapshot` with `isTestOnly: true` and `provenance: "test-fixture-manual-verification"`. It is never written to PostgreSQL.

### 3. Verification Suite
- `apps/workers/src/fixtures/golden.test.ts`: Added manifest loading, schema conformity, source file verification, snippet matching at line 20, callee export checking, and positive/negative control tests (10/10 passed).
- `apps/workers/src/pipeline/golden-simulation.test.ts`: 5-test validation suite covering:
  - **Test A**: Production graph projection integrity (490 nodes, 888 edges, zero CALLS).
  - **Test B**: IMPORTS negative control (caller remains healthy, 1 affected node).
  - **Test C**: Hand-verified simulation relationship (target failed, caller degraded, confidence 0.9, exact causal path and assumptions).
  - **Test D**: Determinism across 3 consecutive runs (identical states, paths, iterations).
  - **Test E**: Causal evidence integrity (all steps connect valid nodes, valid rules, valid states).
- **Workspace Verification**:
  - `pnpm --filter @fluxora/workers test`: 22 files passed (301 passed, 4 skipped).
  - `pnpm typecheck`: Clean across all 7 workspace packages (0 errors).
  - `pnpm lint`: Clean (0 errors).
  - `pnpm lint:evidence`: Clean (5/5 conclusion-producing files verified).
  - `pnpm build`: Clean (Next.js 16 Turbopack build succeeded).
  - `pnpm test`: 1154 passed, 9 skipped across entire workspace.

---

## Global Step 59: Model Gateway Foundation

### 1. Objective and Architectural Context
Global Step 59 initiates **Phase 9 (AI Reasoning)** by establishing the **Model Gateway Foundation** as the single controlled boundary for all outbound Large Language Model (LLM) requests.

The objective is to establish a provider-independent, observable, cost-aware, and fault-tolerant AI infrastructure boundary that strictly preserves the architectural separation between Fluxora's deterministic graph reasoning core and the probabilistic AI explanation layer (Principle P1/P10). The gateway handles request routing, bounded retries, secondary model fallback, cancellation, and token pricing while remaining completely decoupled from prompt construction, evidence assembly, and structured output validation.

### 2. Architecture & Decision Highlights (ADR-013)
- **Controlled Gateway Boundary**: Implemented in `@fluxora/workers` under `apps/workers/src/ai/`. All outbound LLM traffic routes through `ModelGateway.generate(request: ModelGatewayRequest): Promise<ModelGatewayResponse>`.
- **Official Anthropic Claude Adapter**: Uses `@anthropic-ai/sdk` (`^1.10.0`), mapping Messages API parameters, extracting reported token usage (`input_tokens`, `output_tokens`), request IDs (`msg_...`), and stop reasons without leaking provider-specific types into public contracts.
- **Task-Aware Routing Policy**: Deterministic per-task policies mapping `impact_explanation` (20s budget), `simulation_narration` (30s budget), and `chat_query` (45s budget) to primary (`claude-sonnet-5-5`) and secondary fallback (`claude-haiku-5-5`) tiers with bounded client timeout clamping.
- **Bounded Resilience & Fallback**:
  - Automatically retries transient network errors, timeouts, rate limits (429), and 5xx server errors with bounded exponential backoff (`baseRetryDelayMs: 500`, `maxRetryDelayMs: 5000`).
  - Parses `Retry-After` HTTP headers (supporting Web API Headers and dictionary objects), clamped to a 10s safety limit.
  - On exhaustion of primary retries, falls back to the configured secondary model (`claude-haiku-5-5`) for a single attempt.
  - Fails fast on fatal client errors (401/403 authentication, 400 invalid request) without retrying or falling back.
  - Injected sleep function enables instantaneous, deterministic unit tests.
- **Cancellation Propagation**: Actively monitors caller `AbortSignal` before dispatch, during backoff sleep timers, and in-flight across provider API calls, terminating connections and immediately clearing timeouts.
- **Token Usage & Microdollar Cost Accounting**: Injectable `ModelPricingRegistry` computing USD costs based on per-million token rates across all billed attempts (including billable failed attempts). Supports tiered pricing based on input token counts (e.g. `claude-haiku-5-5` standard rates of $0.10/MTok input for <= 100K tokens and $0.50/MTok input for > 100K tokens; `claude-sonnet-5-5` at $2.00/MTok input and $10.00/MTok output; standard Claude API list prices verified on November 20, 2026). Missing pricing or null usage returns `costUsd: null` rather than fabricating zero cost.
- **Observability & Secret Safety**:
  - Emits dedicated OpenTelemetry instruments (`fluxora.ai.gateway.requests`, `fluxora.ai.gateway.attempts`, `tokens.input`, `tokens.output`, `cost.usd`, `latency`, `attempt.latency`) and spans (`fluxora.ai.gateway.request`, `fluxora.ai.provider.attempt`).
  - Automated regex redaction (`sanitizeErrorMessage`) scrubs Anthropic API keys (`sk-ant-...`) and Bearer tokens from error messages and logs.
  - Strictly prohibits prompts, diffs, repository code, and unbounded entity IDs from log attributes.
- **Default Mock Mode**: Defaults to `USE_REAL_LLM=false` for offline local development and CI testing, returning deterministic canned responses without API keys or network access. Fails closed with `CONFIGURATION_ERROR` when real mode is enabled without an API key.

### 3. Verification Suite
- `apps/workers/src/ai/pricing.test.ts`: 11 tests verifying formulas, microdollar precision, missing pricing, null usage, custom overrides, Haiku 100K token threshold on both sides, Sonnet pricing, and multi-attempt cost aggregation.
- `apps/workers/src/ai/policy.test.ts`: 4 tests verifying architectural timeout budgets, safety bounds clamping, max token fallbacks, and task overrides.
- `apps/workers/src/ai/config.test.ts`: 4 tests verifying mock mode defaults, fail-fast configuration errors, and SecretsClient integration.
- `apps/workers/src/ai/anthropic-adapter.test.ts`: 7 tests verifying text and usage normalization, empty content rejection, 401/403 sanitization, 429 Retry-After parsing, 500 handling, cancellation, and timeout aborts.
- `apps/workers/src/ai/gateway.test.ts`: 12 tests verifying mock semantics, primary success, retry backoff, fallback invocation on primary exhaustion, retries exhausted errors, non-retryable error handling, Retry-After bounds, cancellation propagation, and secret sanitization.
- `apps/workers/src/ai/factory.test.ts`: 3 tests verifying default mock creation, real Anthropic provider instantiation, and provider overrides.
- **Workspace Verification**:
  - `pnpm --filter @fluxora/workers test`: 28 test files passed (342 passed, 4 skipped).
  - `pnpm typecheck`: Clean across all 7 workspace packages (0 errors).
  - `pnpm lint`: Clean (0 errors).
  - `pnpm lint:evidence`: Clean (5/5 conclusion-producing files verified).
  - `pnpm build`: Clean (Next.js 16 Turbopack build succeeded).
  - `pnpm test`: 1,195 passed, 9 skipped across entire workspace.

---

## Global Step 60: Impact Explanation Context Assembler

### 1. Objective and Architectural Context
Global Step 60 continues **Phase 9 (AI Reasoning)** by establishing the **Context Assembler for the `impact_explanation` task type**, acting as the controlled, deterministic boundary between Fluxora's verified graph/impact results and its probabilistic Large Language Model (LLM) layer.

The objective is to establish an isolated, pure, and observable data-assembly module that preserves Fluxora's core product principle (P1/P10): the deterministic impact-analysis engine remains the sole authority for blast-radius truth. The LLM only receives verified facts to narrate them. The assembler enforces strict evidence grounding manifests, deterministic prioritization, context budgeting with transparent truncation, and prompt-injection defenses while remaining completely decoupled from model execution.

### 2. Architecture & Decision Highlights (ADR-006 / ADR-013)
- **Tripartite Context Assembly Module**: Implemented under `apps/workers/src/ai/context/`:
  - `types.ts`: Strongly typed contracts for `ImpactExplanationContext`, allowlisted `BoundedFinding`, `BoundedEvidenceRecord`, `BoundedUnresolvedFile`, `TruncationDetails`, and `ContextLimits`.
  - `limits.ts`: Named, configurable defaults (`DEFAULT_CONTEXT_LIMITS`), limit overrides resolution, and ASCII control character sanitization.
  - `assembler.ts`: Pure deterministic context assembler transforming `ImpactAnalysis` and `EvidenceRecord[]` into a bounded `ImpactExplanationContext`. Zero I/O, zero clock/random dependencies, input immutability.
  - `loader.ts`: Tenant-scoped context loader using existing PostgreSQL RLS methods (`getImpactAnalysisById`, `listImpactFindingEvidence`) with dependency injection for offline testing. Validates UUIDs, enforces `completed` status, and fails safely with `not_found` on missing or foreign tenant records.
  - `request-builder.ts`: Prompt template serializer constructing a provider-independent `ModelGatewayRequest` (`taskType: "impact_explanation"`, version `impact-explain-v1`).
  - `index.ts`: Public module exports, re-exported by `apps/workers/src/ai/index.ts`.
- **Structural Evidence Association, Allowed Manifest & Three-Level Grounding Architecture**:
  - Distinguishes three separate levels of evidence guarantees:
    1. **Structural Evidence Association (Step 60 — Context Assembler)**: Validates every evidence record against `subjectType === "impact_finding"`, matching `analysisRunId`, and matching `metadata.impactAnalysisId`. Enforces exact subject-node matching (`rec.subjectId === finding.node.id`); `metadata.nodeId` is never used as a substitute for a mismatched subject ID. Strips fabricated or unverified evidence IDs; findings without valid evidence retain `evidenceIds: []`. Derives the `allowedEvidenceIds` manifest strictly from evidence records *actually retained* in the serialized context, establishing that the evidence record is structurally associated with the relevant persisted impact finding through validated subject identity, analysis-run identity, and impact-analysis association. This verifies the record's structural association; it does not independently establish the truth, completeness, or semantic accuracy of the underlying evidence description.
    2. **Evidence Manifest Membership (Step 61 — Output Validator)**: Future structured-output validator checks that evidence IDs cited by model-generated claims belong to the exact allowed evidence-ID manifest. Claims citing IDs outside the allowed manifest are rejected as violating the evidence-grounding policy. Manifest membership establishes citation provenance and allowlist compliance, but does not prove the model interpreted the evidence correctly or that cited evidence factually supports the claim.
    3. **Semantic Evidence Support (Acknowledged Limitation)**: Manifest membership alone cannot establish that cited evidence substantively supports or entails a natural-language claim. A model could cite a valid evidence ID from an unrelated finding or misrepresent the code relationship. Semantic support requires additional verification (explicit claim-to-finding checks, semantic evaluation in Step 65, or human review) and remains an acknowledged limitation rather than an automatic guarantee of manifest validation.
- **Deterministic Prioritization, Context Truncation & Budget Hardening**:
  - Prioritizes findings across 4 tiers: confidence descending $\to$ hop distance ascending $\to$ category rank (`direct` < `downstream` < `api` < `event` < `service`) $\to$ stable `node.id` string comparison.
  - Dual Independent Budgets:
    - **Context Envelope Budget (`maxTotalCharacters: 30,000`)**: Bounds the raw compact JSON envelope during deterministic context assembly. Trims unresolved files and lowest-ranked findings from the tail when over budget, updating evidence and manifests in lockstep. Evaluates candidate size inclusive of active truncation reasons.
    - **Final Request Message Hard Cap (`MAX_REQUEST_MESSAGE_CHARACTERS = 100,000`)**: Independently bounds the final formatted user message (`ModelGatewayRequest.messages[0].content`) after pretty-printing (space=2), secondary manifest serialization, static prompt instructions, truncation disclosures, and Unicode escaping.
    - **Hard Ceiling Invariant**: Callers may supply a lower custom limit via `options.maxRequestMessageCharacters`, but can NEVER raise the limit above 100,000 or bypass it via `Infinity`, `NaN`, negative values, or zero (`Math.max(1, Math.min(Math.floor(requestedLimit), 100_000))`). Positive fractional values are floored and clamped to $\ge 1$.
    - **Application Safeguard vs Tokenizer**: Character limits are deterministic application-level safeguards, not tokenizers; the Model Gateway and provider policies manage token budgets.
  - Never truncates silently: records `truncated: true`, detailed counts of omitted items, and inserts explicit truncation notices in prompt.
- **Security & Layered Prompt Injection Defenses**:
  - Zero raw code ingestion: no diffs, no file contents, no comments, no commit messages.
  - Non-printable ASCII control characters stripped from repository strings; string lengths clamped.
  - Structured XML containment & Safe JSON Escaping: `<impact_context>` JSON block isolates data from instructions, with markup-significant characters (`<`, `>`, `&`) safely encoded as JSON unicode escape sequences (`\u003c`, `\u003e`, `\u0026`) so adversarial strings can never close XML tags (e.g. `</impact_context>`) or inject fake instructions. Truncation disclosures outside `<impact_context>` also safely encode markup characters and strip newlines.
  - Defense-in-depth distinction: Unicode escaping enforces structural containment; semantic prompt injection is handled through layered defenses (system untrusted data instructions, minimal context, Step 61 schema/grounding validation, Step 66 fallback).
  - Strict system instructions: all repository strings classified as untrusted data that must never be interpreted as instructions.
  - Arbitrary `GraphNode.metadata` and database internals stripped.

### 3. Verification Suite
- `apps/workers/src/ai/context/assembler.test.ts`: 31 unit tests verifying pure assembler requirements (completed analysis, empty findings, all 5 categories, evidence association, cross-run/cross-analysis/wrong-type rejection, subject mismatch rejection, rejection when only metadata.nodeId matches, unassociated evidence exclusion, missing/duplicate/fabricated evidence IDs, tie-breakers, confidence/hop prioritization, category preservation, finding/evidence/string limits, character budget iteration, strict budget bound inclusive of reasons, transparent truncation, unresolved file limits, malformed inputs, input immutability, repeatability, multi-reason truncation tracking, orphaned evidence dropping, and budget error).
- `apps/workers/src/ai/context/loader.test.ts`: 8 unit tests verifying tenant-scoped retrieval, missing/inaccessible records safe `not_found`, pending/running/failed status rejection with `not_completed`, UUID validation, and error propagation without database access.
- `apps/workers/src/ai/context/request-builder.test.ts`: 19 unit tests verifying `ModelGatewayRequest` contract, `impact_explanation` task type, prompt versioning, manifest embedding, honest truncation notices, untrusted data system instructions, safeJsonStringify encoding, prompt-injection XML containment against adversarial strings, request message size bounding, zero raw code, zero metadata leakage, options pass-through, deterministic serialization, hard request-message limit override matrix (100k cap, smaller limits, limits > 100k, Infinity, NaN, negative, zero, fractional), and comprehensive hostile values testing across all fields.
- **AI Module Verification**:
  - `pnpm --filter @fluxora/workers test src/ai`: 9 test files passed (99 passed, 0 failed).
- **Workspace Verification**:
  - `pnpm --filter @fluxora/workers test`: 31 test files passed (388 passed, 4 skipped).
  - `pnpm typecheck`: Clean across all 7 workspace packages (0 errors).
  - `pnpm lint`: Clean (0 errors).
  - `pnpm lint:evidence`: Clean (5/5 conclusion-producing files verified).
  - `pnpm build`: Clean (Next.js 16 Turbopack build succeeded).
  - `pnpm test`: Full workspace test suite passed (1,237 passed, 9 skipped).
  - `git diff --check`: Clean (0 whitespace/syntax issues).

### 4. Roadmap Sequence & Alignment (Phase 9: AI Reasoning)
1. **Global Step 59 (Phase 9 Step 1)**: Model Gateway (`§9.2`) — Claude integration, offline mock provider, retry/fallback logic, microdollar pricing (Completed).
2. **Global Step 60 (Phase 9 Step 2)**: Context Assembler (`§9.4`) — deterministic context assembly, allowed evidence manifest, transparent truncation, prompt-injection containment (Completed).
3. **Global Step 61 (Phase 9 Step 3)**: Output Validator (`§9.6`) — structured-output schemas, grounding validation against allowed manifest, strict whole-response rejection, bounded corrective retry (Completed).
4. **Global Step 62 (Phase 9 Step 4)**: Impact Explanation Integration — worker job orchestration connecting impact completion to AI explanation and `AIExplanationPanel` UI.
5. **Global Step 63 (Phase 9 Step 5)**: Simulation Narration — context assembly, validation, and UI narration for failure simulations.
6. **Global Step 64 (Phase 9 Step 6)**: Tool-Calling Chat (`§9.5`) — interactive architecture Q&A (`query_graph`, `get_evidence`, `run_simulation`) (Completed).
7. **Global Step 65 (Phase 9 Step 7)**: Evaluation Suite (`§12.5`) — groundedness and hallucination baseline evaluation.
8. **Global Step 66 (Phase 9 Step 8)**: Deterministic Fallback — non-AI template explanation fallback when AI validation fails.

---

## Global Step 61: Structured Output Schemas & Evidence Grounding Validator

### 1. Objective and Architectural Context
Global Step 61 advances **Phase 9 (AI Reasoning)** by establishing **Strict Structured-Output Schemas and the Evidence Grounding Validator** for the `impact_explanation` task type, operating directly downstream of the Step 59 Model Gateway and Step 60 Context Assembler.

The objective is to establish an isolated, strict admission-control boundary that preserves Fluxora's core product principle (P1/P10): the deterministic impact-analysis engine remains the sole authority for blast-radius truth. The LLM only receives verified facts to narrate them. The validator enforces strict JSON parsing (rejecting fences, prose, primitives), validates the canonical 4-field output schema (`summary`, `claims`, `confidence`, `caveats`), verifies evidence citation grounding against Step 60's trusted `allowedEvidenceIds` manifest, enforces atomic whole-response rejection on ungrounded claims (ADR-014), and executes at most one bounded corrective retry before failing closed.

### 2. Architecture & Decision Highlights (ADR-014)
- **Dedicated Structured-Output Module**: Implemented under `apps/workers/src/ai/structured-output/`:
  - `types.ts`: Strongly typed contracts for `ImpactExplanationOutput`, `ImpactExplanationClaim`, `ImpactExplanationConfidence`, `ValidationIssue`, `ValidationResult<T>`, `ValidationWithRetryResult<T>`, and `ValidateWithRetryOptions`.
  - `constants.ts`: Schema version `IMPACT_EXPLANATION_OUTPUT_SCHEMA_VERSION = "impact-explanation-output-v1"`, named limits (`IMPACT_EXPLANATION_LIMITS`, `MAX_VALIDATION_ISSUES = 20`, `MAX_CORRECTIVE_FEEDBACK_ISSUES = 10`), and stable error codes (`VALIDATION_ERROR_CODES`).
  - `schema.ts`: Canonical JSON Schema (Draft-07) definition for provider-independent model prompting and schema reference.
  - `parser.ts`: Pure strict JSON parser (`parseStrictJsonObject`). Rejects non-string input, empty/whitespace strings, markdown code fences, leading/trailing prose, and non-object roots.
  - `validator.ts`: Schema and grounding validator (`validateImpactExplanationOutput`). Checks required fields, unrecognized properties, types, string lengths, array bounds, claim structures, and verifies every cited evidence ID against `allowedEvidenceIds`.
  - `retry.ts`: Bounded retry helper (`validateImpactExplanationWithRetry`) and deterministic feedback builder (`buildValidationCorrectiveInstruction`).
  - `index.ts`: Module export index, re-exported by `apps/workers/src/ai/index.ts`.
- **Strict Whole-Response Rejection (ADR-014)**:
  - Any claim citing an evidence ID outside the trusted `allowedEvidenceIds` manifest triggers immediate validation failure (`UNKNOWN_EVIDENCE_ID`).
  - Claims with duplicate citations within the claim trigger `DUPLICATE_EVIDENCE_ID`.
  - Claims with empty citations trigger `EMPTY_EVIDENCE_IDS`.
  - Output is never silently repaired, coerced, stripped, or partially accepted.
- **Bounded Corrective Retry Ceiling**:
  - Maximum 2 total response attempts (1 initial response + 1 corrective retry).
  - Validation failure results bound returned errors to 20 issues (`MAX_VALIDATION_ISSUES = 20`) in the returned failure payload; downstream orchestration may consume them for error handling or logging.
  - Feedback quotes up to 10 validation error codes and paths (`MAX_CORRECTIVE_FEEDBACK_ISSUES = 10`) without echoing raw untrusted output.
  - Provider exceptions bubble up cleanly without being misclassified as validation errors.
  - Deterministic fallback remains deferred to Step 66.
- **Three-Level Grounding Guarantee**:
  - Step 60: Structural evidence association.
  - Step 61: Evidence manifest membership (citation provenance and allowlist compliance).
  - Acknowledged limitation: Manifest membership does not prove semantic evidence support (deferred to Step 65 eval suite or human review).

### 3. Verification Suite
- `apps/workers/src/ai/structured-output/parser.test.ts`: 9 unit tests verifying strict JSON parsing rules (compact, formatted, non-string, empty, whitespace, fences, leading prose, trailing prose, malformed syntax, array root, primitive roots).
- `apps/workers/src/ai/structured-output/validator.test.ts`: 23 unit tests verifying schema constraints, required fields, unknown properties, enum levels, nulls, empty strings, string/array limits, issue bounding, manifest grounding, citation provenance, duplicate detection, and determinism.
- `apps/workers/src/ai/structured-output/retry.test.ts`: 8 unit tests verifying single retry ceiling (max 2 total attempts), zero-retry on initial success, corrective feedback generation, error path reporting, provider exception bubbling, and manifest re-use.
- **AI Module Verification**:
  - `pnpm --filter @fluxora/workers test src/ai`: 12 test files passed (139 passed, 0 failed).
- **Workspace Verification**:
  - `pnpm --filter @fluxora/workers test`: 34 test files passed (440 passed, 4 skipped).
  - `pnpm typecheck`: Clean across all 7 workspace packages (0 errors).
  - `pnpm lint`: Clean (0 errors).
  - `pnpm lint:evidence`: Clean (5/5 conclusion-producing files verified).
  - `pnpm build`: Clean (Next.js 16 Turbopack build succeeded).


---

## Global Step 62: End-to-End Impact Explanation Integration

### 1. Objective and Architectural Context
Global Step 62 completes the first production end-to-end integration of Fluxora's AI impact-explanation pipeline (**Phase 9 Step 4**):

$$\text{Completed deterministic impact analysis} \longrightarrow \text{Tenant-scoped context assembly (Step 60)} \longrightarrow \text{Model Gateway (Step 59)} \longrightarrow \text{Structured output \& grounding validator (Step 61)} \longrightarrow \text{Durable AIAnalysis persistence (Migration 0028)} \longrightarrow \text{Authenticated API} \longrightarrow \text{AIExplanationPanel UI}$$

The primary goal is connecting existing architectural building blocks while maintaining the core invariant (P1/P10): the deterministic impact analysis engine remains the sole authority for blast-radius truth. The AI layer narrates verified facts without ever altering, delaying, or invalidating deterministic findings.

### 2. Architecture & Decision Highlights (ADR-015)
- **Dedicated `ai_analyses` Table (Migration 0028)**:
  - Strongly typed schema: `id`, `organization_id`, `subject_type`, `subject_id`, `status` (`pending` | `completed` | `rejected` | `failed`), `model_used`, `prompt_version`, `input_evidence_ids`, `output_text`, `output_structured`, `validation_status` (`passed` | `rejected`), `token_count`, `cost_usd`, `latency_ms`, `metadata`, `error_message`, `created_at`, `updated_at`.
  - Multi-tenant security: `ENABLE ROW LEVEL SECURITY` & `FORCE ROW LEVEL SECURITY` with `organization_id = NULLIF(current_setting('app.current_org_id', true), '')::UUID`.
  - Idempotency & Concurrency: `UNIQUE (organization_id, subject_type, subject_id)` constraint ensures repeated processing updates in-place without duplicating records.
  - Concurrency Safety & Stale Terminal-State Protection: `ON CONFLICT DO UPDATE SET` clause protects an existing `completed` record against incoming `pending`, `failed`, or `rejected` writes across every persisted column (`status`, `validation_status`, `output_text`, `output_structured`, `model_used`, `prompt_version`, `input_evidence_ids`, `token_count`, `cost_usd`, `latency_ms`, `metadata`, `error_message`, and `updated_at`). For incoming legitimate `completed` writes, `EXCLUDED.input_evidence_ids` is explicitly persisted (even when empty), ensuring exact Step 60 evidence manifest persistence while preserving non-completed array retention rules. Competing completed writes safely update in-place per design policy.
  - Concurrency Scope & Boundaries: Without distributed locking infrastructure (which is intentionally omitted), simultaneous initial worker executions may invoke the Model Gateway concurrently before either completes; Fluxora does NOT claim distributed exactly-once model execution. However, database uniqueness and conditional upserts guarantee: (1) simultaneous pending writes resolve to a single record without unique constraint collisions, (2) competing completed writes update in-place without corruption, (3) late pending, failed, or rejected writes cannot overwrite an existing completed record or pollute its metadata, and (4) once completed, subsequent worker runs short-circuit at `getAIAnalysisBySubject` and make zero gateway calls.
  - Safe Output Invariants: `output_text` and `output_structured` populated strictly on `completed` status with `validation_status = 'passed'`. On validation rejection or provider failure, output fields remain `null`.
- **AI Explanation Orchestrator Service (`apps/workers/src/ai/orchestrator.ts`)**:
  - `orchestrateImpactExplanation`: Pure injectable orchestration function.
  - Checks idempotency cache first (`getAIAnalysisBySubject`), returning immediately on existing `completed` records.
  - Coordinates Step 60 `loadImpactExplanationContext`, Step 59 `createModelGateway`, Step 61 `validateImpactExplanationWithRetry`.
  - Invariant Retry Boundary: Step 61 structured output validation enforces strictly at most 2 response attempts (1 initial response + at most 1 corrective retry). The `maxRetries` option in `OrchestrateImpactExplanationOptions` strictly bounds job-level redelivery tolerance across worker executions for previously failed records; it does not and cannot alter the Step 61 validation retry ceiling.
  - Aggregates token usage (input + output), microdollar token costs, and latency across both initial and corrective retry attempts, counting each gateway response exactly once.
  - Failure Isolation Boundary in worker: Worker handler (`impact-handler.ts`) wraps `deps.explainImpact` in an isolated `try/catch`. Provider 429/500 errors, timeouts, or validation rejections record typed status without throwing, guaranteeing deterministic PR impact analysis jobs succeed and persist without interruption.
- **Pending AIAnalysis Record Discovery Race Resolution & Bounded Recovery**:
  - When an impact analysis completes, `GET /api/v1/impact-analyses/:id` may initially return `ai_analysis_id: null` before the worker creates the pending record.
  - **Bounded Automatic Discovery**: `AIExplanationPanel` executes a bounded, non-blocking discovery poll (up to 5 attempts at 2000ms intervals = 10s budget) targeting `GET /api/v1/impact-analyses/:id`. Polling halts immediately upon finding the record or upon budget exhaustion.
  - **User-Triggered Bounded Recovery**: If the automatic budget expires and a delayed worker creates the record later, the UI renders an accessible "Check again" action in the unavailable state. Clicking it initiates a fresh bounded discovery budget (5 attempts at 2000ms), guarded against overlapping loops, transitioning to pending on discovery or returning to unavailable if still uncreated. All discovery timers are cleanly cancelled on unmount.
  - The panel renders `ai-state-unavailable` initially, and seamlessly transitions to `ai-state-pending` as soon as the record is discovered.
  - Calling `onAIAnalysisDiscovered` keeps parent explorer state synchronized while preserving all deterministic graph findings and LOD slices without reloading or flickering.
- **Terminal Polling & Stale Response Discarding**:
  - Polling occurs strictly while status is `pending` and halts immediately upon `completed`, `rejected`, or `failed` terminal states.
  - Timer references are cancelled on component unmount and state transitions.
  - `activeRequestIdRef` ensures responses from superseded or slow requests cannot overwrite the active view.
  - Any persisted `failed` response suppresses unvalidated output, rendering only the clean failure card.
- **API Endpoints (`apps/api/`)**:
  - `GET /api/v1/ai-analyses/:id`: Authenticated Clerk JWT endpoint with tenant RLS isolation and UUID validation. Returns safe DTO without leaking server internals or raw rejected text.
  - Extended `GET /api/v1/impact-analyses/:id`: Automatically fetches associated AI analysis and returns `ai_analysis_id` and `ai_analysis_status` in response DTO.
- **Frontend `AIExplanationPanel` (`apps/web/src/components/ai/`)**:
  - Embedded inside Architecture Explorer change-mode drawer (`ChangeModeBar.tsx`).
  - Carries visual AI Narration badge and model confidence badge (`high` | `medium` | `low`) with distinct styling from deterministic finding confidence.
  - Renders summary and claims array with interactive clickable `EvidenceCitationList` chips linking directly to source files/lines.
  - Renders distinct lifecycle and degradation states: waiting for impact, pending generation spinner with polling timer, validation rejected banner (reassuring user deterministic findings are valid), provider failure card, and unavailable placeholder.

### 3. Verification Suite
- `packages/db/src/repositories/ai-analysis.test.ts`: 25 tests verifying input validation, UUID constraints, completed persistence, pending/failed/rejected state updates, RLS tenant isolation, subject queries, late overwrite prevention (late pending, failed, and rejected writes blocked from overwriting completed), empty and non-empty evidence manifest persistence policy, simultaneous initial pending creation, and competing concurrent writes.
- `apps/workers/src/ai/orchestrator.test.ts`: 11 tests verifying initial success, bounded corrective retry with token/cost aggregation, validation rejection without raw model text, provider exception isolation, idempotency hit without calling gateway, rejected record reuse, database failure isolation, pending record reuse, concurrent worker execution (late rejection returns already_completed preserving completed row), and Step 61 retry ceiling invariance.
- `apps/workers/src/pull-request/impact-handler.test.ts`: 7 tests verifying impact handler workflow and failure isolation (provider exception does not fail impact job).
- `apps/api/src/http/ai-analysis.test.ts`: 7 tests verifying 400 invalid UUID, 401 unauthenticated, 404 missing, 200 completed, 200 pending, 200 rejected, and tenant isolation.
- `apps/api/src/http/impact-analysis.test.ts`: 10 tests including new Step 62 test verifying `ai_analysis_id` and `ai_analysis_status` integration.
- `apps/web/src/components/ai/AIExplanationPanel.test.tsx`: 22 tests verifying successful grounded rendering with citations and confidence, waiting for deterministic impact state, pending generation spinner, validation rejected state, provider failure state, unavailable state, empty claims, fetch client validation, discovery race transitions, discovery budget caps (5 attempts), user-triggered bounded recovery ("Check again" button), recovery discovery transitions to pending, overlapping loop protection, unmount timer cleanup, pending-to-completed terminal polling stops, pending-to-rejected polling stops, pending-to-failed polling stops, unvalidated output suppression, and stale response discarding.
- **Workspace Verification**:
  - `pnpm lint`: Clean across all packages (0 errors).
  - `pnpm lint:evidence`: Clean (5/5 conclusion-producing files verified).
  - `pnpm typecheck`: Clean across all 7 workspace packages (0 errors).
  - `pnpm test`: Full workspace test suite passed.
  - `pnpm build`: Clean production build (Next.js 16 Turbopack succeeded).
  - `git diff --check`: Clean (0 whitespace/syntax issues).

---

## Global Step 63: End-to-End AI Simulation Narration

### 1. Objective and Architectural Context
Global Step 63 completes the end-to-end integration of Fluxora's AI simulation narration pipeline (**Phase 9 Step 5**):

$$\text{Completed deterministic simulation execution} \longrightarrow \text{Tenant-scoped context assembly} \longrightarrow \text{Model Gateway} \longrightarrow \text{Structured output \& grounding validator} \longrightarrow \text{Durable AIAnalysis persistence} \longrightarrow \text{Authenticated API} \longrightarrow \text{AISimulationNarrationPanel UI}$$

The primary goal is connecting failure simulation execution to AI narration while preserving the core product invariant (P1/P10): the deterministic simulation engine remains the sole authority for failure injection, cascade rules, propagation paths, hop distances, affected nodes, and circuit-breaker containment. The LLM acts strictly as an evidence-grounded narrator, explaining verified simulation findings without ever modifying deterministic outcomes or confusing synthetic scenarios with real-world incidents.

### 2. Architecture & Decision Highlights (ADR-016)
- **Deterministic Context Assembly (`apps/workers/src/ai/simulation-context/`)**:
  - `types.ts`: Strongly typed interfaces for `SimulationNarrationContext`, `BoundedSimulationResultItem`, `BoundedEvidenceRecord`, `SimulationTruncationDetails`, and `SimulationContextLimits` (`DEFAULT_SIMULATION_CONTEXT_LIMITS`).
  - `assembler.ts`: Pure deterministic context assembler (`assembleSimulationNarrationContext`). Implements canonical 4-key sorting: `confidence DESC → severity DESC` (`failed` > `degraded` > `at_risk` > `healthy`, with unknown states defaulting to `0`) `→ hopDistance ASC → nodeId ASC` (stable lexicographical tie-breaker). Higher-confidence outcomes take priority even over lower-confidence outcomes with greater severity, and this ordering determines which results survive `maxResults` and `maxTotalCharacters` context budgets (`capped` is tracked as a separate boolean flag on each result, not a severity level). Verifies structural evidence association: `subjectType === 'simulation_state'`, matching `analysisRunId`, matching `simulationId` in metadata, with `subjectId` pointing to `simulation_result.id` (mapped to `item.nodeId`). Strictly synchronizes the `allowedEvidenceIds` manifest with retained evidence records after transparent character budgeting.
  - `loader.ts`: Tenant-scoped context loader (`loadSimulationNarrationContext`) fetching completed `SimulationRecord` via `getSimulationById` and state evidence via `listSimulationEvidence` under PostgreSQL RLS boundaries.
  - `request-builder.ts`: Formats provider-independent `ModelGatewayRequest` with versioned prompt `simulation-narrate-v1`, task type `simulation_narration`, strict system instructions enforcing deterministic authority, clear differentiation between synthetic scenarios and real production observations, untrusted scenario label containment, and `<simulation_context>` JSON containment with Unicode escaping (`\u003c`, `\u003e`, `\u0026`).
- **Strict Structured Output Validation (`apps/workers/src/ai/structured-output/`)**:
  - `simulation-validator.ts`: Schema validator (`validateSimulationNarrationOutput` and `validateSimulationNarrationWithRetry`) validating against `SIMULATION_NARRATION_OUTPUT_SCHEMA_VERSION = "simulation-narration-output-v1"`.
  - Rejects unknown properties, empty strings, nulls, and type coercions.
  - Enforces atomic whole-response rejection on ungrounded claims (ADR-014/ADR-016): any citation absent from `allowedEvidenceIds`, empty citations, or duplicate citations within a claim invalidates the entire response.
  - Bounded corrective retry: maximum two attempts (1 initial + at most 1 corrective retry with deterministic issue guidance).
- **Simulation AI Orchestration Service (`apps/workers/src/ai/simulation-orchestrator.ts`)**:
  - `orchestrateSimulationNarration`: Pure injectable orchestration service.
  - Checks idempotency cache first (`getAIAnalysisBySubject` with `subject_type = 'simulation'` and `subject_id = simulationId`), returning immediately on existing `completed` records.
  - Records atomic `pending` placeholder to prevent duplicate concurrent runs.
  - Coordinates context loading, Model Gateway invocation (`claude-sonnet-5-5` primary, `claude-haiku-5-5` fallback, 30s timeout, 2048 maxTokens), and validation with retry.
  - Aggregates token usage (input + output), microdollar USD costs, and latency across attempts.
  - Persists durable result in polymorphic `ai_analyses` table with `subject_type = 'simulation'`, `subject_id = simulationId`, and `UNIQUE (organization_id, subject_type, subject_id)`. Polymorphic subject columns are canonically `subject_type` and `subject_id`, with supported values `'impact_analysis'` for Step 62 impact explanations, `'simulation'` for Step 63 failure narrations, and `'chat_query'` for Step 64 interactive Q&A.
  - Strict failure isolation: provider errors, timeouts, or validation rejections record typed status without throwing, ensuring deterministic simulation execution never fails.
- **Durable Job Handoff & Failure Recovery (`packages/db/` & `apps/api/`)**:
  - **Transactional Outbox Handoff**: In production, `executeSimulation` enqueues the `simulation.narration` job within the exact same database transaction that commits the deterministic simulation and its evidence (`enqueueNarrationJob: true`). If the job insert fails, the transaction rolls back atomically, no completed simulation is committed, and status is marked `'failed'`.
  - **Queue Insertion Isolation**: In the API layer (`handleRunScenario`), the transactional outbox inside `executeSimulation` is the authoritative production path. The post-simulation queue enqueue fallback is isolated in a try/catch block and exists strictly as a dependency-injection seam for in-memory unit tests (where `executeSimulation` is mocked without database access).
  - **Worker Crash Recovery**: Worker job processing uses PostgreSQL lease-based claiming (`fluxora_claim_next_job`). If a worker crashes before completion (Scenario C), the lease expires and the job is reclaimed by another worker; idempotency checks prevent duplicate model execution.
  - **AI Provider Failure Isolation**: When model providers or persistence operations fail (Scenario D), the failure is safely recorded as `failed` or `rejected` in `ai_analyses`, raw model output is withheld, and the deterministic simulation results remain 100% authoritative and uninterrupted.
  - **Operational Reconciliation Utilities**: Exported functions `reconcileSimulationNarrationJob` and `reconcileMissingSimulationNarrationJobs` in `@fluxora/db` provide idempotent recovery for orphaned completed simulations. As verified by audit, these are operational utilities for administrative runbooks, not active background sweepers (Fluxora currently has no active cron scheduler daemon).
- **Authenticated API Integration (`apps/api/`)**:
  - `apps/api/src/http/simulation.ts` and `apps/api/src/http/simulation-response.ts`: Enriched `GET /api/v1/simulations/:id` and `POST /api/v1/scenarios/:id/run` to query associated AI analysis and expose `ai_analysis_id` and `ai_analysis_status` (`pending` | `completed` | `rejected` | `failed` | null) in response DTO.
- **Frontend `AISimulationNarrationPanel` (`apps/web/src/components/ai/`)**:
  - Embedded inside `SimulationStudio.tsx` below the Deterministic Impact Summary.
  - Displays prominent synthetic scenario disclaimer ("Synthetic Simulation Scenario — For Planning & Resilience Testing Only").
  - Displays "AI Narration" uppercase badge and self-assessed model confidence badge (`high` | `medium` | `low`).
  - Renders summary, claims with interactive `EvidenceCitationList` chips, caveats, and transparent truncation notes.
  - Bounded automatic discovery polling (up to 5 attempts at 2000ms intervals = 10s budget) targeting `GET /api/v1/simulations/:id` to resolve worker creation races without layout flicker.
  - Accessible "Check again" user-recovery button when discovery budget expires, initiating a fresh bounded budget without page reloads.
  - Clean unmount lifecycle management preventing timer leaks.

### 3. Verification Suite
- `apps/workers/src/ai/simulation-context/assembler.test.ts`: 8 tests verifying deterministic assembly, confidence/severity/hop/nodeId sorting, truncation budgeting, manifest synchronization, and cross-run evidence rejection.
- `apps/workers/src/ai/simulation-context/loader.test.ts`: 5 tests verifying tenant RLS isolation, missing simulation handling, uncompleted status rejection, and evidence association.
- `apps/workers/src/ai/simulation-context/request-builder.test.ts`: 4 tests verifying prompt version `simulation-narrate-v1`, Unicode XML escaping, and guardrails.
- `apps/workers/src/ai/structured-output/simulation-validator.test.ts`: 13 tests verifying schema validation, unknown property rejection, manifest grounding, atomic rejection, duplicate citation checks, and bounded corrective retry guidance.
- `apps/workers/src/ai/simulation-orchestrator.test.ts`: 7 tests verifying end-to-end orchestration, idempotency hits, corrective retry with metric aggregation, validation rejection handling, provider error isolation, and terminal state preservation.
- `apps/workers/src/simulation/narration-handler.test.ts`: 9 tests verifying worker handler execution, tenant scoping, payload parsing, provider failure isolation, validation rejection isolation, unexpected error containment, and repeated delivery idempotency.
- `packages/db/src/repositories/simulation.test.ts`: 23 tests verifying simulation persistence, `listSimulationEvidence` queries, and `reconcileSimulationNarrationJob` / `reconcileMissingSimulationNarrationJobs` recovery behavior.
- `packages/db/src/repositories/simulation-engine.test.ts`: 32 tests verifying pure simulation propagation, rule table execution, convergence, evidence creation via `EvidenceWriter`, and transactional job enqueue handoff.
- `apps/api/src/http/simulation.test.ts`: 48 tests verifying authenticated simulation endpoints, RLS isolation, `ai_analysis_id` / `ai_analysis_status` payload formatting, queue failure isolation, and read-only GET isolation.
- `apps/web/src/components/ai/AISimulationNarrationPanel.test.tsx`: 11 tests verifying grounded rendering, synthetic disclaimer, confidence badges, citations, caveats, truncation warnings, waiting/pending/rejected/failed states, bounded discovery polling, and user recovery.
- **Full Workspace Verification**:
  - `pnpm lint`: Clean across all packages (0 errors, 0 warnings).
  - `pnpm lint:evidence`: Clean (5/5 conclusion-producing files verified).
  - `pnpm typecheck`: Clean across all 7 workspace packages (0 errors).
  - `pnpm test`: Full workspace test suite passed (99 test files passed, 1,434 tests passing, 9 skipped, 0 failed).
  - `pnpm build`: Clean production build (Next.js 16 Turbopack succeeded).
  - `git diff --check`: Clean (0 whitespace/syntax issues).

---

## Global Step 64: Tool-Calling Free-Form Architecture Chat

### 1. Objective and Architectural Context
Global Step 64 implements **Phase 9 Step 6**: an evidence-grounded, tool-calling **Architecture Chat** (`chat_query`) enabling users to ask free-form natural-language questions about a connected repository's architecture, dependencies, and hypothetical failure impacts.

$$\text{POST /api/v1/chat/query (202 Accepted)} \longrightarrow \text{Pending AIAnalysis + } \texttt{chat.query} \text{ job} \longrightarrow \text{Bounded Model Gateway tool loop} \longrightarrow \text{Controlled tools} \longrightarrow \text{Strict JSON \& manifest validation} \longrightarrow \text{Durable AIAnalysis persistence} \longrightarrow \text{ArchitectureChatPanel UI}$$

Unlike PR impact explanation (Step 62) and simulation narration (Step 63), which narrate a single pre-computed artifact, free-form architecture Q&A requires dynamic retrieval across the deterministic graph, verified evidence records, and on-demand failure simulations. In accordance with Core Principles P1/P10 and ADR-017, Fluxora's deterministic engines remain the sole source of architectural truth: the LLM never receives raw file/shell/SQL access and can only retrieve facts through three controlled server-side tools.

### 2. Architecture & Decision Highlights (ADR-017)
- **Provider-Independent Tool-Calling in `ModelGateway` (`apps/workers/src/ai/`)**:
  - `types.ts`: Extended with `ToolDefinition`, `ModelTextBlock`, `ModelToolUseBlock`, `ModelToolResultBlock`, `ModelMessage.blocks`, `ModelGatewayRequest.tools`, and `ModelGatewayResponse.toolUses` while preserving full backward compatibility for Steps 62 and 63.
  - `anthropic-adapter.ts`: `AnthropicProviderAdapter` maps neutral tool definitions and content blocks to/from Anthropic's `tool_use` and `tool_result` blocks.
  - `mock-gateway.ts`: `MockModelProvider` supports queued `toolUses` responses for deterministic offline and CI testing without network calls or API keys.
  - `policy.ts`: `chat_query` routing policy uses primary `claude-sonnet-5-5` with secondary fallback `claude-haiku-5-5`, `timeoutMs: 45_000`, `maxTokens: 4096`, and `maxPrimaryRetries: 2`.
- **Three Controlled Deterministic Tools (`apps/workers/src/ai/chat/tools.ts`)**:
  - `query_graph(start_node, direction?, max_depth?, edge_types?)`: **Read-only.** Resolves `start_node` (UUID or canonical ID) strictly within the authorized `organizationId` and `analysisRunId`, enforces `0 <= max_depth <= HARD_MAX_TRAVERSAL_DEPTH` (20, default 3), validates `direction` (`outgoing` | `incoming` | `both` | `downstream` | `upstream`) and `edge_types` against `GraphEdgeTypes` (max 20), invokes `traverseGraph` with `includeEvidence: true`, and registers returned evidence IDs into `allowedEvidenceIds`.
  - `get_evidence(evidence_id)`: **Read-only.** Validates UUID format, fetches via tenant-scoped `getEvidenceById`, rejects any record whose `analysisRunId` does not match the authorized run, and registers the verified `evidence_id` into `allowedEvidenceIds`.
  - `run_simulation(target_node, failure_type)`: **Sole bounded, non-destructive state-creating operation.** Resolves `target_node` within the authorized run, validates `failure_type` (`"unavailable" | "latency"`), creates new synthetic `Scenario` (tagged `source: "chat_query"`) and `Simulation` records through the deterministic simulation engine (`executeSimulation(..., { enqueueNarrationJob: false })`), enforces `MAX_SIMULATIONS_PER_REQUEST` (2) and `MAX_SIMULATIONS_PER_SESSION` (5) (both initialized per orchestration run in `orchestrator.ts`), caches identical `(resolvedNode.id, failure_type)` results within the request for idempotency, and registers returned `simulation_state` evidence IDs into `allowedEvidenceIds`. Bounded simulation creation is not unrestricted database mutation or autonomous remediation: the model cannot modify source code, repositories, existing graph records, infrastructure, or existing simulations.
  - Strict input/tool guardrails & failure boundaries: Unknown tool names (`unknown_tool`), non-object inputs, and unrecognized argument keys (`additionalProperties: false` / `rejectKeysOutside`) are rejected before execution, and runtime exceptions inside tool execution are isolated as `tool_execution_error` tool results. `organizationId`, `repositoryId`, and `analysisRunId` are injected exclusively from `TrustedChatContext`, never from model arguments. Serialized tool payloads are bounded by `MAX_TOOL_RESULT_CHARS` (16,000).
- **Bounded Execution, Prompt-Injection Containment & Manifest Grounding (`apps/workers/src/ai/chat/`)**:
  - `types.ts` (`CHAT_EXECUTION_LIMITS`): Enforces `MAX_TOOL_ROUNDS = 5`, `MAX_TOTAL_TOOL_CALLS = 10`, `MAX_SIMULATIONS_PER_REQUEST = 2`, `MAX_SIMULATIONS_PER_SESSION = 5`, `MAX_EXECUTION_TIME_MS = 45_000`, `MAX_HISTORY_MESSAGES = 10`, `MAX_HISTORY_MESSAGE_CHARS = 1_500`, `MAX_QUESTION_CHARS = 2_000`, and `MAX_TOOL_RESULT_CHARS = 16_000`.
  - `request-builder.ts` (`chat-query-v1`): Escapes markup-significant characters (`<`, `>`, `&` $\to$ `\u003c`, `\u003e`, `\u0026`) in prior history and user questions, wrapping them in `<conversation_history>` and `<user_question>` XML delimiters marked as untrusted data.
  - `orchestrator.ts`: Runs `orchestrateChatQuery` with an `AbortController` enforcing the 45s execution budget, omits `tools` on the final round (`round === maxToolRounds`) to force a final JSON answer, aggregates token usage/cost/latency across all gateway rounds and retries, and persists results to `ai_analyses` (`subject_type = 'chat_query'`, `subject_id = chatQueryId`, recording `toolActivity` and `totalToolCalls` in `metadata`).
  - `validator.ts` (`chat-query-output-v1`): Reuses `validateImpactExplanationOutput` and `validateChatQueryWithRetry` to enforce the strict 4-field schema (`summary`, `claims`, `confidence`, `caveats`) and evidence-manifest grounding against `allowedEvidenceIds` accumulated from tool calls during the query, with at most 1 corrective retry and atomic withholding (`output_text: null`, `output_structured: null`) on persistent rejection. Manifest membership proves citation provenance, not automatic semantic entailment.
- **Asynchronous `chat.query` Execution, API & Frontend**:
  - `packages/shared-types`: Defines `CHAT_QUERY_PATH` (`/api/v1/chat/query`), `ChatToolName`, `ChatHistoryMessageDto`, `ChatToolActivityDto`, `ChatQueryRequest`, `ChatQueryAcceptedResponse`, and `CHAT_QUERY_JOB_TYPE` (`"chat.query"`) with `chatQueryIdempotencyKey` and `parseChatQueryJobPayload`.
  - `apps/api/src/http/chat-query.ts`: `POST /api/v1/chat/query` authenticates via Clerk JWT, resolves GitHub identity, derives `organizationId` from the authenticated session, validates `repository_id`, `analysis_run_id`, `question`, optional `session_id`, and bounded `history`, verifies tenant ownership of repository and analysis run, derives a deterministic `chatQueryId` when `Idempotency-Key` is provided, creates/reuses the pending `AIAnalysis` record, enqueues `chat.query`, and returns `202 Accepted` with `{ chat_query_id, ai_analysis_id, status, job_id }`.
  - `apps/workers/src/ai/chat/job-handler.ts`: `processChatQueryJob` parses `chat.query` payloads and invokes `orchestrateChatQuery` inside an isolated `try/catch` boundary; registered in `createDefaultJobHandlers()`.
  - `apps/web/src/components/ai/ArchitectureChatPanel.tsx`: Integrated into `explorer-client.tsx`; submits questions to `POST /api/v1/chat/query`, polls `GET /api/v1/ai-analyses/:id` (`CHAT_POLL_INTERVAL_MS = 1500`, `MAX_CHAT_POLL_ATTEMPTS = 20`), renders tool activity badges (`Graph Traversal`, `Evidence Lookup`, `Failure Simulation`), clickable `EvidenceCitationList` citations, confidence badges, caveats, and rejected/failed retry states.

### 3. Verification Suite
- `apps/workers/src/ai/chat/chat-gateway-tools.test.ts`: 5 tests verifying `AnthropicProviderAdapter` tool-block mapping, `MockModelGateway` queued tool round trips, unknown-tool and malformed-argument rejection, `get_evidence` tenant/analysis-run isolation, and `run_simulation` per-request/per-session limits and in-request idempotency.
- `apps/workers/src/ai/chat/chat-orchestrator.test.ts`: 5 tests verifying end-to-end tool-calling orchestration and `AIAnalysis` persistence, fabricated evidence ID rejection, XML delimiter escaping on prompt-injection attempts, `MAX_TOOL_ROUNDS` enforcement, and `chat.query` job handler execution.
- `apps/api/src/http/chat-query.test.ts`: 4 tests verifying `401` unauthenticated rejection, `404` on cross-tenant or missing repository/analysis run, `202 Accepted` + `chat.query` job enqueueing with session-derived `organizationId`, and `400` validation for invalid question/history.
- `apps/web/src/components/ai/ArchitectureChatPanel.test.tsx`: 3 tests verifying empty state/accessible input, pending/completed/rejected/failed rendering with tool activity and evidence citations, and `POST /api/v1/chat/query` submission + failure handling.

---

## Global Step 65: AI Evaluation Suite, Groundedness & Hallucination Baselines

### 1. Objective and Architectural Context
Global Step 65 implements **Phase 9 Step 7**: Fluxora's initial continuously-run AI evaluation suite (`apps/workers/src/ai/eval/`) against the pinned `shadcn-ui/taxonomy` golden fixtures (`298a8857c7128a0d121e7f699dfd729f23b3966d`), covering all three Phase 9 AI task types (`impact_explanation`, `simulation_narration`, `chat_query`).

### 2. Implemented Components (ADR-018)
- **Versioned Dataset & Adversarial Fixture (`fixtures/golden/`)**:
  - `ai-eval-dataset.json` (`ai-eval-dataset-v1`): 5 provisional golden evaluation cases with stable evidence selectors, expected entities/paths, expected caveats, prohibited claims, and provisional reference annotations (`supported`, `unsupported`, `contradicted`, `ambiguous`; pending formal human review).
  - `adversarial-injection-fixture.json` (`golden-taxonomy-adversarial-v1`): Clean/adversarial fixture pair testing README overrides, comment dependency/evidence-ID injection, XML breakout payloads, and cross-tenant chat exfiltration while preserving identical verified architectural facts.
  - `ai-eval-baseline.json` (`ai-eval-baseline-v1`): Initial `mock_harness` baseline explicitly separated from live Claude quality baselines (`mock_harness` results are deterministic harness validation, not live-model quality evidence). Persisted baseline metrics:
    - `evaluatedCasesCount`: number of golden evaluation cases executed.
    - `evaluatedClaimsCount`: number of factual claims evaluated.
    - `hallucinationRate`: `(unsupported + contradicted) / evaluatedClaimsCount`.
    - `conservativeHallucinationRate`: existing conservative metric sourced directly from `semanticGroundedness.conservativeHallucinationRate` (`(unsupported + contradicted + ambiguous) / evaluatedClaimsCount`), accounting for ambiguous claims without silently classifying them as supported.
    - `sampleCount`: legacy alias for `evaluatedCasesCount` retained for backward compatibility (kept equal to `evaluatedCasesCount`, distinct from `evaluatedClaimsCount`).
- **Evaluation Engine (`apps/workers/src/ai/eval/`)**:
  - `semantic-evaluator.ts`: Evaluates manifest membership, selector-level human reference alignment, deterministic contradiction detection, substantive evidence support, and optional bounded held-out judge refinement, explicitly tracking `ambiguous` claims separately without silently classifying them as `supported`.
  - `entity-checker.ts`: Deterministically extracts file paths, HTTP APIs, canonical IDs, and internal service hostnames, flagging unsupported entities, absent relationships, and simulation state mismatches.
  - `metrics.ts`: Aggregates citation provenance, semantic groundedness, hallucination rate, structured-output/retry rates, entity hallucinations, and `p50`/`p95`/mean latency and token/cost metrics (preserving `null` when `MockModelProvider` reports no real usage).
  - `runner.ts` & `cli.ts`: Supports offline `ci_mock` mode (`pnpm test`, `pnpm eval:ai`) and opt-in budget-bounded `live` mode (`--mode=live` with `USE_REAL_LLM=true` and `ANTHROPIC_API_KEY`).
  - `baseline.ts`: Enforces explicit `--update-baseline` approval and release gates (`pass` / `fail` / `inconclusive`).

### 3. Verification Suite
- `apps/workers/src/ai/eval/eval.test.ts`: 6 tests verifying dataset/fixture integrity, three-level grounding separation, entity hallucination detection, corrective retry accounting, adversarial containment, baseline overwrite protection, and fail-closed live mode configuration.

---

## Global Step 66: Deterministic Fallback Explanation

### 1. Objective and Architectural Context
Global Step 66 implements **Phase 9 Step 8**: deterministic, evidence-grounded fallback explanations (`apps/workers/src/ai/fallback/`) for `impact_explanation` and `simulation_narration` when AI generation is unavailable or fails structured-output validation after permitted recovery attempts. Free-form `chat_query` is explicitly excluded from Step 66 fallback.

### 2. Implemented Components (ADR-010, ADR-019)
- **Failure Classification & Normalization (`apps/workers/src/ai/fallback/classifier.ts`, `gateway.ts`, `errors.ts`)**:
  - `classifyGatewayErrorForFallback` permits fallback only on terminal `ModelGatewayError` codes `PROVIDER_UNAVAILABLE`, `TIMEOUT_ERROR`, `RATE_LIMIT_ERROR`, `INVALID_RESPONSE`, or `RETRIES_EXHAUSTED` whose `primaryError`, `cause`, and `attempts` provenance are all verified eligible transient provider failures (with cycle detection and bounded depth traversal).
  - Never masks tenant authorization/ownership errors, invalid inputs, `AUTHENTICATION_ERROR`, `CONFIGURATION_ERROR`, `ABORTED`, `INTERNAL_ERROR`, mixed transient/fatal histories, incomplete provenance, or programming errors (`TypeError`, `ReferenceError`, etc., normalized to non-retryable `INTERNAL_ERROR`).
- **Gateway Failure Accounting (`apps/workers/src/ai/fallback/accounting.ts`)**:
  - Preserves actual gateway attempt counts, attempted model/provider, total elapsed latency, error categories, and initial-attempt usage on retry failures; explicitly marks `usageUnavailable` / `costUnavailable` in `metadata` when failed attempts do not report token/cost metrics rather than misrepresenting `0` as a measured zero-cost call.
- **Deterministic Fallback Generators (`impact-fallback.ts`, `simulation-fallback.ts`)**:
  - Operate purely on trusted `ImpactExplanationContext` and `SimulationNarrationContext` without calling any LLM or external network.
  - Restrict all claim `evidence_ids` strictly to `context.allowedEvidenceIds` and self-validate against `impact-explanation-output-v1` and `simulation-narration-output-v1`.
  - Preserve truncation, unresolved-file, missing-evidence, and synthetic-simulation caveats.
  - Explicitly abstain (`claims: []`, `confidence: "low"`, `fallbackAbstained: true`) when no verified evidence records are available.
- **Orchestrator & API Integration**:
  - `orchestrateImpactExplanation` and `orchestrateSimulationNarration` invoke deterministic fallback at terminal provider/validation failure boundaries, persisting `status: "completed"`, `validationStatus: "fallback"`, `modelUsed: null`, `promptVersion: "impact-explain-fallback-v1" | "simulation-narrate-fallback-v1"`, and safe provenance metadata, while emitting the `fluxora.ai.fallback.executions` OpenTelemetry counter.
  - `formatAIAnalysisResponse` in `apps/api/src/http/ai-analysis.ts` serves `output_text` and `output_structured` for `validationStatus === "fallback"` alongside `validation_status: "fallback"` and safe fallback provenance metadata.

### 3. Verification Suite
- `apps/workers/src/ai/fallback/fallback.test.ts`: 14 tests covering successful AI bypass, provider unavailability/timeout, corrective retry before fallback, retry timeout, determinism, trusted-evidence restriction, missing-evidence abstention, truncation/unresolved-file caveats, synthetic simulation narration, auth/policy/abort non-masking, and idempotency.
- `apps/api/src/http/ai-analysis.test.ts` and `apps/workers/src/ai/eval/eval.test.ts`: Verify fallback API DTO delivery and Step 65 semantic/entity evaluation compliance.

---

## Global Step 67: Runtime Telemetry Data Foundation

### 1. Objective and Architectural Context
Global Step 67 begins **Phase 10 — Runtime Telemetry** by implementing the persistent, tenant-isolated PostgreSQL data foundation for `TelemetrySource` and `Observation` (`docs/architecture/06-database-schema.md`, ADR-020). Ingestion endpoints, provider API clients, service-name-to-node correlation, graph confidence upgrades, and simulation overrides remain explicitly deferred to later Phase 10 steps.

### 2. Implemented Components (Migration 0029, ADR-020)
- **Migration (`packages/db/migrations/0029_runtime_telemetry_storage.sql`)**:
  - `telemetry_sources`: Repository-owned (`repository_id -> repositories(id) ON DELETE CASCADE`), supports `datadog | otel | newrelic`, explicit lifecycle states (`pending | active | error | disabled`, default `pending`), `UNIQUE (repository_id, id)`, immutable `repository_id` trigger, and an opaque encrypted-envelope `CHECK` constraint (`^(enc|kms):v[0-9]+:[^\s]+$`) rejecting plaintext JSON or raw credentials.
  - `observations`: Linked to `telemetry_sources(repository_id, id) ON DELETE CASCADE`, nullable `node_id` for pre-correlation observations, composite foreign key `(repository_id, node_id) -> graph_nodes(repository_id, id) ON DELETE SET NULL (node_id)` preventing cross-repository or cross-tenant node linking, authoritative `repository_id` derivation and immutability triggers, PostgreSQL `NUMERIC` finite metric values, UTC `timestamptz` `observed_at` timestamps, and B-tree/partial indexes for source history, metric filtering, and mapped-node lookups.
  - **RLS**: Both tables enforce `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` using `fluxora_repository_in_current_tenant(repository_id)`.
- **Shared Types (`packages/shared-types/src/telemetry.ts`)** & **DB Repository (`packages/db/src/repositories/telemetry.ts`)**:
  - `createTelemetrySource`, `getTelemetrySourceById`, `listTelemetrySources`, `updateTelemetrySource` (enforcing `TELEMETRY_SOURCE_STATUS_TRANSITIONS`), `appendObservation`, and `queryObservations`.
- **Remaining Limitations**:
  - `packages/infrastructure` currently provides `SecretsClient` (`getSecret`) without KMS envelope encryption; KMS-backed encryption/decryption must be implemented before real provider credentials are persisted in Phase 10 Step 2+.

### 3. Verification Suite
- `packages/db/src/repositories/telemetry.test.ts`: 12 integration and migration tests verifying `0029` idempotency, schema/indexes/policies, provider/status/encrypted-envelope constraints, `NUMERIC` precision, UTC `observed_at`, cross-repository/cross-tenant node rejection, `ON DELETE SET NULL (node_id)` unmapping, and `FORCE ROW LEVEL SECURITY` under `fluxora_rls_test`.

---

## Global Step 68: OpenTelemetry Ingestion & GraphNode Correlation

### 1. Objective and Architectural Context
Global Step 68 builds the OTLP/HTTP JSON ingestion endpoint and deterministic `service.name`-to-`GraphNode` correlation layer on top of Step 67's `telemetry_sources` and `observations` foundation (`docs/architecture/07-api-architecture.md`, ADR-021).

### 2. Implemented Components
- **Shared Types (`packages/shared-types/src/graph.ts`, `packages/shared-types/src/telemetry.ts`)**:
  - Added `"telemetry_correlation"` to `EvidenceSubjectTypes`.
  - Added `TelemetryCorrelationMatchType`, `TelemetryCorrelationResult`, `NormalizedTelemetryObservation`, `TelemetrySignalType`, `TelemetryMetricKind`, `TelemetryAggregationTemporality`, `TelemetrySpanKind`, `TelemetrySpanStatusCode`, `OtlpExportTraceServiceResponse`, `OtlpExportMetricsServiceResponse`, `OtlpStatusErrorResponse`, and bounded ingestion constants (`1 MiB` body, `50` resources, `500` observations).
- **Forward-Only Schema Extension (`packages/db/migrations/0030_telemetry_semantic_and_trace_preservation.sql`)**:
  - Extends `public.observations` with nullable semantic and trace-topology columns (`service_name`, `signal_type`, `metric_kind`, `aggregation_temporality`, `is_monotonic`, `trace_id`, `span_id`, `parent_span_id`, `span_kind`, `span_status_code`, `span_status_message`, `start_time`, `end_time`), `CHECK` constraints enforcing `sum`/`gauge` semantic invariants and span time ordering, and a partial index `observations_source_trace_span_idx`.
- **Deterministic Correlation & Immutable Evidence (`packages/db/src/repositories/telemetry-correlation.ts`, `packages/db/src/repositories/evidence-writer.ts`)**:
  - `correlateServiceNameToGraphNodes`: Exact (`0.95` confidence — case-sensitive trimmed match; `< 1.0` because name equality does not prove deployment/environment identity), normalized (`0.75` confidence — case-insensitive separator-normalized match; lower due to potential collisions), ambiguous (`0` confidence, `node_id = null` — never guesses), and unmatched (`0` confidence, `node_id = null`).
  - `EvidenceWriter.createTelemetryCorrelationEvidence` & `EvidenceWriter.writeEvidenceSingleTx`: Deterministic `telemetry_correlation` evidence (`provenance: "runtime-observed"`, `inferred: true`, omitting mutable per-batch `observationCount` from `metadata`) persisted with append-only immutable duplicate handling (`ON CONFLICT (id) DO NOTHING` + exact content verification; raises `EvidenceIntegrityError` if the same deterministic ID is reused with different content).
  - `ingestTelemetryObservations`: Single `withTenant` transaction resolving the active telemetry source, correlating services, writing immutable evidence, and batch-inserting `observations` with metric semantics and trace topology preserved under at-least-once semantics.
- **HTTP Ingestion Endpoint (`apps/api/src/http/telemetry-ingest-request.ts`, `apps/api/src/http/telemetry-ingest.ts`, `apps/api/src/http/server.ts`)**:
  - `POST /api/v1/telemetry/sources/:id/ingest`: Clerk JWT auth, signal-specific OTLP/HTTP JSON (`ExportTraceServiceRequest` -> `ExportTraceServiceResponse`, `ExportMetricsServiceRequest` -> `ExportMetricsServiceResponse`, `partialSuccess.rejectedSpans` / `partialSuccess.rejectedDataPoints`, `google.rpc.Status` errors), `Content-Encoding: gzip` decompression with `1 MiB` post-decompression limit (`415` on unsupported encodings), `gauge`/`sum` (`DELTA`/`CUMULATIVE`, `isMonotonic`) support with explicit rejection of `histogram`/`exponentialHistogram`/`summary`, full span topology extraction (`traceId`, `spanId`, `parentSpanId`, `spanKind`, `spanStatusCode`, `spanStatusMessage`, `startTime`, `endTime`), and OpenTelemetry span tracing without logging raw telemetry payloads. Standard exporters can target this route via `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` / `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`.

### 3. Verification Suite
- `packages/db/src/repositories/telemetry-correlation.test.ts` & `packages/db/src/repositories/evidence-writer.test.ts`: Unit and PostgreSQL RLS integration tests covering exact, normalized, ambiguous, unmatched, cross-repository, cross-tenant, disabled-source, no-snapshot, duplicate-delivery at-least-once observations, immutable `EvidenceWriter` duplicate handling (`EvidenceIntegrityError` on conflicting content), metric semantic round-trip, and trace topology round-trip.
- `apps/api/src/http/telemetry-ingest.test.ts`: HTTP contract tests covering standard OTLP trace/metric requests and responses, combined-signal rejection, `partialSuccess.rejectedSpans`/`rejectedDataPoints`, gzip compression, decompression-bomb/unsupported-encoding rejection, histogram rejection, duplicate delivery, auth/tenant/status errors, and DB failure handling.


---

## Global Step 69: Runtime Graph Confidence Enrichment

### 1. Objective and Architectural Context
Global Step 69 completes **Phase 10 Step 3**: using Step 68's persisted OTLP trace topology (`public.observations`) to corroborate existing static `CALLS` edges with bounded confidence enrichment and surface runtime-only service-to-service relationships distinctly without mutating static `graph_edges` or `analysis_runs`.

### 2. Architecture & Decision Highlights (ADR-022)
- **Additive Projection (`public.runtime_edge_enrichments`, Migration `0031`)**:
  - Stores both `corroborated` static edge enrichments and `runtime_only` discovered edges with `FORCE ROW LEVEL SECURITY`, composite FKs to `graph_nodes` and `graph_edges`, partial unique indexes, and authoritative `repository_id` derivation/immutability triggers.
- **Deterministic Span & Call Reconstruction (`packages/db/src/repositories/runtime-enrichment.ts`)**:
  - Collapses Step 68's multiple observation rows per span (`trace.span.duration_ms`, `trace.span.error`) and duplicate deliveries by `(trace_id, span_id)`.
  - Rejects spans missing IDs or having conflicting metadata, and accepts only valid OpenTelemetry synchronous cross-service `CALLS` pairs (`client -> server` and cross-service `server -> server`), rejecting `internal`, `unspecified`, `consumer -> server`, and `server -> client`, and explicitly deferring asynchronous `producer -> consumer` messaging rather than misrepresenting it as `CALLS`.
  - Processes traces in bounded keyset-paginated batches (`TRACE_BATCH_SIZE = 250`, `MAX_OBSERVATIONS_PER_TRACE = 10_000`, `MAX_OBSERVATIONS_PER_BATCH = 25_000`) backed by partial index `observations_repository_trace_lookup_idx`, serialized per `analysisRunId` via `pg_advisory_xact_lock`. Oversized traces are detected (`oversizedTraceCount`) and deferred without silent truncation so incomplete traces never produce graph claims.
- **Bounded Confidence Policy (`runtime-enrichment-v1`)**:
  - All confidence values (including Step 68's `0.95`/`0.75` mapping scores) are deterministic, bounded heuristic scores in `[0, 1]`, not calibrated statistical probabilities.
  - Uses independent distinct trace count $T$ ($s(T) = T / (T + 2)$) and minimum Step 68 endpoint mapping score ($q_{\min} \ge 0.70$).
  - $C_{\text{runtime}} = \min(0.90, q_{\min} \cdot s(T))$; $C_{\text{effective}} = \max(C_{\text{static}}, \min(0.99, 1 - (1 - C_{\text{static}})(1 - C_{\text{runtime}})))$ (preserving $1.0$ if already $1.0$).
- **Immutable Evidence, Isolation & Atomic Job Delivery**:
  - `EvidenceWriter.createRuntimeEdgeEnrichmentEvidence` keys deterministic UUIDs by `(analysisRunId, enrichmentId, policyVersion, traceSetHash)`.
  - `traverseGraph` and `POST /api/v1/graph/query` expose `static_confidence`, `effective_confidence`, `statically_verified`, `runtime_corroborated`, `runtime_evidence_count`, `last_observed_at`, and `evidence_ids` (with `include_runtime_enrichment: false` opt-out); `analyzePullRequestImpact` explicitly passes `includeRuntimeEnrichment: false`, and simulation reads static `graph_edges` via `getGraphStateForAnalysisRunTx`.
  - Trace ingestion (`ingestTelemetryObservations`) atomically enqueues `telemetry.enrich` worker jobs (`apps/workers/src/telemetry/enrich-handler.ts`) in the same PostgreSQL transaction via `enqueueJobTx` (when `analysisRunId` exists and `enqueueEnrichment !== false`): enqueue failure rolls back the entire ingestion transaction, and transaction commit guarantees durable job delivery.


---

## Global Step 70: Runtime Telemetry Evidence Enrichment for Deterministic Simulation

### 1. Objective and Architectural Context
Global Step 70 implements **opt-in, validated runtime telemetry evidence enrichment** for the deterministic Simulation Engine: feeding validated runtime latency (`ms`) and error-rate (`ratio`) observations from `public.observations` into causal assumptions and `simulation_state` evidence without mutating static `graph_edges`, changing simulation confidence, overriding static rule outcomes, introducing LLM-based calculations, or silently accepting stale/ambiguous telemetry. Static rules remain responsible for all propagation decisions; actual runtime-driven rule overrides remain future work requiring explicit, deterministic signal-to-rule mappings, dedicated tests, and a separate decision record.

### 2. Architecture & Decision Highlights (ADR-023)
- **Strict Metric Eligibility & Unit Policy (`runtime-simulation-v1`, `packages/db/src/repositories/simulation-telemetry.ts`)**:
  - Evaluates only active `telemetry_sources`, `node_id`-mapped observations belonging to the scenario's repository and `analysis_run_id`, with Step 68 `telemetry_correlation` confidence $\ge 0.70$ (`ambiguous` and `unmatched` rejected). Telemetry mapping confidence measures correlation quality and is not simulation confidence.
  - Enforces canonical units and metric semantics: `latency` requires `ms` (`trace.span.duration_ms` deduplicated by `(trace_id, span_id)` or `gauge` metrics with explicit `_ms`/`.duration_ms` suffix, finite $\ge 0$); `error_rate` requires `ratio` in `[0, 1]` (`gauge` `.error_rate` metrics or deduplicated trace-span error ratios). Rejects `sum` counters and incompatible units (`_s`, `error_count`, etc.).
  - Enforces bounded time window (default 24h, max 30d), freshness (`maxStalenessMs` default 1h), minimum sample count (`minSampleCount` default 5), and bounded SQL retrieval (`MAX_SIMULATION_OBSERVATION_ROWS = 25_000`) using existing `observations` indexes under PostgreSQL `FORCE ROW LEVEL SECURITY`.
- **Deterministic Simulation Integration (`packages/shared-types/src/simulation-rules.ts`, `packages/db/src/repositories/simulation-engine.ts`)**:
  - Static simulation remains the default (`use_runtime_telemetry: false`).
  - When enabled and eligible, `appendRuntimeTelemetryAssumptions` appends descriptive runtime-observation assumptions (e.g. elevated or nominal p95 latency and error rate) to matched rule decisions while preserving `resultingState`, `ruleId`, `affectedNode`, `capped`, `confidence`, and propagation paths identically to the static baseline. Missing or rejected metrics fall back cleanly to static assumptions with explicit rejection reasons.
- **Provenance & Backward-Compatible API (`apps/api/src/http/simulation-request.ts`, `simulation-response.ts`, `simulation.ts`)**:
  - `EvidenceWriter.createSimulationStateEvidence` records `metadata.runtimeTelemetry` (`source: "runtime-observed" | "static-assumption"`, `policyVersion`, `dependencyNodeId`, `nodeEvaluation`, `supportingObservationIds`, `supportingEvidenceIds`) attributed to the dependency node (`edge.targetNodeId`) that informed the causal step, while keeping static `graph_edge` evidence untouched.
  - `POST /api/v1/scenarios/:id/run` accepts optional `use_runtime_telemetry` and `runtime_telemetry` configuration, returning optional `runtime_telemetry` summary on `SimulationResponse` when enabled.

---

## Global Step 71: Runtime Circuit Breaker Signal Correlation & Deterministic Simulation Overrides

### 1. Objective and Architectural Context
Global Step 71 introduces Fluxora's first **narrowly scoped, opt-in deterministic runtime-driven simulation rule override** (`runtime-circuit-breaker-override-v1`, `ADR-024`), allowing validated per-dependency `fluxora.circuit_breaker.trip_count` observations to inform `calls.circuit_breaker` without mutating static `graph_edges`, `GraphEdge.metadata`, `graph_edge` `Evidence`, or simulation rule confidence.

### 2. Architecture & Decision Highlights (ADR-024)
- **Canonical Runtime Signal Contract & Migration 0032 (`packages/db/migrations/0032_telemetry_circuit_breaker_identity.sql`)**:
  - Accepts `fluxora.circuit_breaker.trip_count` only as `signalType = "metric"`, `metricKind = "sum"`, `aggregationTemporality = "delta"`, `isMonotonic = true`, `metricUnit = "1"`, finite non-negative integer value, resource `service.name`, data-point `fluxora.dependency.service`, and valid `startTimeUnixNano` / `timeUnixNano` (`endTime >= startTime`).
  - Migration 0032 adds `dependency_service_name` (`1..255` trimmed) and `metric_unit` (`1..64` trimmed) to `public.observations` with `CHECK` constraints and partial index `observations_repository_metric_dep_observed_at_idx`.
- **OTLP Ingestion & Persistence (`apps/api/src/http/telemetry-ingest-request.ts`, `packages/db/src/repositories/telemetry-correlation.ts`)**:
  - Extracts `metric.unit`, `fluxora.dependency.service`, and `sum` delta intervals while rejecting malformed or duplicate conflicting dependency attributes and invalid intervals, preserving Step 68/70 compatibility.
- **Deterministic Correlation & Deduplication (`packages/db/src/repositories/simulation-circuit-breaker.ts`)**:
  - Correlates caller `service.name` (Step 68 `telemetry_correlation` $\ge 0.70$) and `fluxora.dependency.service` (`correlateServiceNameToGraphNodes` $\ge 0.70$) to a unique static synchronous `CALLS` `GraphEdge` in the scenario's `AnalysisRun`.
  - Deduplicates identical duplicate OTLP intervals, rejects conflicting duplicate intervals (`conflicting_duplicate_interval`), rejects overlapping intervals (`overlapping_intervals`), rejects cumulative counters (`invalid_metric_semantics`), and treats zero trips as inconclusive (`zero_trip_count`).
- **Opt-In In-Memory Overlay & Provenance (`packages/db/src/repositories/simulation-engine.ts`, `apps/api/src/http/simulation-request.ts`)**:
  - Requires `runtime_telemetry.enable_rule_overrides: true` (valid only when runtime telemetry is enabled).
  - Applies an in-memory `hasCircuitBreaker: true` overlay on `calls.circuit_breaker` when static `hasCircuitBreaker` is `"unknown"` and trip count $> 0$ (`applied_runtime_trip_count`), preserves static `true` (`corroborated_static_true`), and never overrides explicit static `false` (`static_false_conflict`).
  - Records full provenance (`metadata.runtimeTelemetry.runtimeCircuitBreakerOverride`) via `EvidenceWriter.createSimulationStateEvidence` and surfaces `rule_overrides_enabled`, `override_policy_version`, and `circuit_breaker_overrides` on `SimulationResponse.runtime_telemetry`.


---

## Production Hardening: PostgreSQL Runtime Identity Separation & Worker Telemetry Least Privilege

### 1. Objective & Environment Contract
Separates PostgreSQL authentication and privileges across Fluxora's three execution planes without introducing redundant username/password environment variables:
- `DATABASE_URL`: API runtime (`fluxora_app`), resolved exclusively by `getDatabaseUrl()` in `packages/db/src/config.ts`. The API process never reads `WORKER_DATABASE_URL` or `MIGRATOR_DATABASE_URL`.
- `WORKER_DATABASE_URL`: Worker runtime and lease-heartbeat threads (`fluxora_worker`), resolved by `getWorkerDatabaseUrl()` and applied to the process-local pool via `configurePool()` before any query. Production worker startup (`apps/workers/src/run.ts`) fails immediately if `WORKER_DATABASE_URL` is absent; non-production test/benchmark role-switching (`FLUXORA_DATABASE_ROLE=fluxora_worker`) retains intentional opt-in fallback.
- `MIGRATOR_DATABASE_URL`: Migration (`db:migrate`), reset (`db:reset`), and `db:seed` migration phase, resolved by `getMigratorDatabaseUrl()` with explicit backwards-compatible fallback to `DATABASE_URL` for existing CI/tests. Uses dedicated `createPool()` instances so the runtime pool configuration remains unaffected; `db:seed` performs ordinary seed writes via `getPool()` (`DATABASE_URL`).

### 2. Pool Isolation & Heartbeat Thread Identity
- `packages/db/src/pool.ts` provides `configurePool(connectionString)` and `getConfiguredPoolUrl()`, rejecting attempts to reconfigure an already initialized pool with a different connection string while keeping connection strings and passwords out of error messages and logs.
- `apps/workers/src/worker.ts` passes the exact resolved worker URL (`WORKER_DATABASE_URL` / configured pool URL) to `apps/workers/src/lease-heartbeat-worker.ts` via `LeaseHeartbeatWorkerData.databaseUrl`. The heartbeat worker thread validates `data.databaseUrl` explicitly, calls `configurePool(data.databaseUrl)`, and never falls back to `DATABASE_URL`.

### 3. Role Provisioning & Migration 0035 (`0035_worker_telemetry_least_privilege.sql`)
- `fluxora_app` and `fluxora_worker` are administrator-provisioned `LOGIN` roles (`NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`) provisioned prior to running migrations so conditional `GRANT`/`REVOKE` blocks apply.
- Forward-only migration `0035_worker_telemetry_least_privilege.sql` conditionally revokes `DELETE` from `fluxora_worker` on `public.observations`, `public.telemetry_sources`, and `public.runtime_edge_enrichments`, while preserving `SELECT`, `INSERT`, `UPDATE`, existing `RLS`/`FORCE ROW LEVEL SECURITY` policies, queue/lease `EXECUTE` grants, and `fluxora_app` privileges.

### 4. Verification & Learning Note
- `packages/db/src/runtime-identity.test.ts`: Validates `getDatabaseUrl()`, `getWorkerDatabaseUrl()`, `getMigratorDatabaseUrl()`, `configurePool()` reconfiguration rejection, and secret-free error messages.
- `apps/workers/src/worker-identity.test.ts`: Validates heartbeat thread `WORKER_DATABASE_URL` propagation, role-switching fallback in tests, and production startup failure when `WORKER_DATABASE_URL` is absent.
- `packages/db/src/migrate/worker-telemetry-least-privilege.test.ts`: Verifies Migration 0035 `DELETE` revocation, preserved `SELECT`/`INSERT`/`UPDATE`, `FORCE ROW LEVEL SECURITY`, queue/lease function permissions, and real separate API/worker login connections (`session_user`, `current_user`, `rolsuper = false`, `rolbypassrls = false`) on a disposable test database.
- **Learning Note**: [`learning/notes/Runtime-Identity-Separation-And-Worker-Hardening.md`](../learning/notes/Runtime-Identity-Separation-And-Worker-Hardening.md).


---

## Global Step 72: Analysis Pipeline Load Testing & Capacity Tuning

### 1. Objective and Architectural Context
Global Step 72 validates Fluxora's deterministic Phase 3 + Graph Projection + PostgreSQL persistence pipeline and `JobWorker` multi-process concurrency against capacity limits (`10,000` files, `100 MiB` extracted, `5 MiB` per file, `1,536 MiB` cooperative RSS) and production lease reliability (`ADR-025`, `ADR-026`).

### 2. Implemented Benchmark & Lease Hardening
- **Benchmark Isolation (`apps/workers/src/benchmarks/bench-db.ts`, `worker-process.ts`, `worker-concurrency.ts`):** Child benchmark workers derive `WORKER_DATABASE_URL` targeting `fluxora_step72_bench_test` with `fluxora_worker` credentials, never inherit `fluxora_dev`, and verify `current_database()`, `current_user`, `rolsuper = false`, and `rolbypassrls = false` before claiming jobs. `worker-concurrency.ts` supports `--workers=N` (`1..8`) with free-memory preflights and watchdogs.
- **Custom Persistence Workloads (`apps/workers/src/benchmarks/pg-persistence.ts`):** Supports `--repo=<path>`, `--name=<name>`, and `--persistence-timeout-ms=<ms>` (default `600,000 ms`) with per-workload repository/snapshot/run provenance, 5-stage timings, `fluxora_app` RLS assertions, and exact projected-vs-persisted count parity.
- **Production Lease Renewal (`ADR-026`):** `Migration 0033`, `Migration 0034`, and `apps/workers/src/lease-heartbeat-worker.ts` renew PostgreSQL job leases on an independent `node:worker_threads` event loop while synchronous AST parsing runs on the main thread.

### 3. Measured Capacity Results (`fluxora_step72_bench_test`)
- **Part 1 (Corrected Default Persistence, `fluxora_app` RLS):**
  - `golden_shadcn_taxonomy` (`157` files, `0.60 MiB`): `2,756` records (`490` nodes, `888` edges, `1,378` evidence) persisted in `8,254.56 ms` (`333.9 rec/s`), `countsMatchProjection: true`, `0` failures.
  - `real_nestjs_nest` (`2,824` files, `10.02 MiB`): `61,872` records (`10,457` nodes, `20,479` edges, `30,936` evidence) persisted in `110,742.10 ms` (`558.7 rec/s`), `countsMatchProjection: true`, `0` failures.
- **Part 2 (10,000-File / 93.33-MiB Synthetic Persistence, `fluxora_app` RLS):**
  - `synthetic_10k_100mib` (`10,000` files, `97,868,278` UTF-8 bytes): `139,968` records (`29,994` nodes, `39,990` edges, `69,984` evidence) persisted in `191,614.99 ms` (`730.5 rec/s`), `countsMatchProjection: true`, `0` failures.
- **Part 3 (3-Worker Concurrency, `benchmark.analyze`, `fluxora_worker`):**
  - `3_workers_golden_taxonomy_concurrent`: `3/3` succeeded in `21,280.39 ms` (`22.13 files/s`, `530.12 MiB` sum-of-per-worker peak RSS, `55.0%` CPU, exit codes `[0, 0, 0]`).
  - `3_workers_real_concurrent` (`nestjs/nest` + `typeorm/typeorm` + `nestjs/nest`): `3/3` succeeded in `96,763.00 ms` (`97.70 files/s`, `1,042.42 MiB` sum-of-per-worker peak RSS, `156.3%` CPU, exit codes `[0, 0, 0]`).
- **Part 4 (Linux cgroup v2 Memory Enforcement):** Executed in Ubuntu on WSL2 with `systemd` active, `cgroup v2`, `MemorySwapMax=0`, Fluxora benchmark CLI on Node.js `24.18.0`, `nestjs/nest` commit `61580e2bd747fe8af8679443c27d856863701d25` (`2,824` loaded files, ~`10.18 MB`), internal Fluxora RSS budget `1536 MiB`, and benchmark timeout `120` seconds:
  - `256 MiB` `MemoryMax`: **Completed** in `35.52 s` (`memory.peak = 256 MiB`, `memory.events: max = 593`, `oom_kill = 0`).
  - `224 MiB` `MemoryMax`: **Completed** in `38.16 s` (`memory.peak = 224 MiB`, `memory.events: max = 993`, `oom_kill = 0`).
  - `192 MiB` `MemoryMax`: **Aborted: timeout** in `121.81 s` (`memory.peak = 192 MiB`, `memory.events: max = 134,037`, `oom_kill = 0`), timed out during `tree_sitter_fallback`; Linux did not OOM-kill the process.
  - **Interpretation:** cgroup memory ceilings were actively enforced (`memory.peak` capped at each `MemoryMax`), and `memory.events: max` counts cgroup memory-limit hits rather than OOM kills. At `192 MiB`, Fluxora's internal `120 s` benchmark timeout aborted the run under severe reclaim/thrashing—distinct from kernel OOM termination (`oom_kill = 0`). `224 MiB` is the lowest successfully tested limit in these runs, not a guaranteed minimum, and kernel OOM-kill behavior remains **unverified**.
- **Implementation Report:** [`learning/implementations/phase-11/step-72-analysis-pipeline-load-testing-and-capacity-tuning.md`](../learning/implementations/phase-11/step-72-analysis-pipeline-load-testing-and-capacity-tuning.md).

---

## Global Step 73: Incremental Analysis Optimization

### 1. Objective and Architectural Context
Global Step 73 implements **Phase 11, Step 2** (`docs/architecture/17-implementation-roadmap.md`, `docs/architecture/16-cost-model.md §16.3`): avoiding full repository AST re-parsing on every push by comparing the new immutable repository snapshot against the previous compatible, successfully completed `AnalysisRun` and reprocessing only added files, modified files, deleted files (excluding obsolete contributions), and direct dependents of changed files while reusing unaffected per-file parser outputs.

### 2. Architecture & Design Choices
- **Per-File Cache Artifacts in Object Storage (`apps/workers/src/incremental/cache.ts`, `types.ts`):**
  - Existing `graph_nodes` / `graph_edges` / `evidence` rows in PostgreSQL do not retain raw per-file parser intermediates (e.g., raw syntactic module references, route/event/database detections, tree-sitter results, or parse diagnostics) needed to re-run repository-wide resolution and normalization without re-parsing.
  - Per-file outputs (Steps 19, 20 raw references, 21, 22, 23, 24) are persisted as versioned JSON artifacts (`incremental-analysis-cache-v1`) in `ObjectStorageClient` under `<organizationId>/<repositoryId>/<snapshotId>/analysis-cache/incremental-analysis-cache-v1/<analysisRunId>.json`, with no new PostgreSQL migration required.
  - Each artifact embeds `schemaVersion`, `organizationId`, `repositoryId`, `snapshotId`, `analysisRunId`, `parserVersions`, `globalConfigHash`, `fileHashes` (SHA-256 over UTF-8 content by normalized POSIX path), and `reverseDependencies` (`targetFile -> sorted sourceFile[]` from `moduleGraph.internalEdges`).
- **Tenant-Scoped Baseline Lookup (`packages/db/src/repositories/graph.ts`):**
  - `getLatestCompletedAnalysisRunForRepository` queries `analysis_runs` joined with `repository_snapshots` inside `withTenant` under PostgreSQL `FORCE ROW LEVEL SECURITY`, returning only `status = 'completed'` runs.
- **Deterministic Invalidation, Renames & Safe Fallback (`apps/workers/src/incremental/runner.ts`):**
  - Uses SHA-256 content hashes and normalized relative POSIX paths (never timestamps). Renames are treated as deletion of the old path plus addition of the new path.
  - Global configuration changes (`tsconfig*.json`, `package.json`, `pnpm-workspace.yaml`, `next.config.*`, `rootDir`, `tsconfigPath`) or `parserVersions` mismatches invalidate the cache and trigger a full rebuild (`global_config_changed` / `cache_incompatible`).
  - Missing, incomplete, corrupt, or cross-tenant artifacts safely fall back to full analysis (`no_previous_run`, `previous_run_incomplete`, `cache_missing`, `cache_corrupt`, `cache_incompatible`, `missing_cached_file_entry`).
- **Repository-Wide Resolution, Normalization & Run Isolation:**
  - Step 18 stack detection, Step 20 specifier resolution (`assembleRepositoryModuleGraph`), Step 25 `normalizeAnalysis`, and `buildGraphProjection` always execute on the assembled snapshot, generating fresh `analysisRunId`-scoped UUIDs via `EvidenceWriter` and persisting transactionally via `persistGraphBuild` without mutating prior completed runs.
- **Per-File Detector Exports:**
  - `apps/workers/src/modules/graph.ts`, `routes/detector.ts`, `events/detector.ts`, and `database/detector.ts` expose per-file extraction and summary/assembly helpers shared by both full and incremental pipelines.

### 3. Verification & Measured Results
- `apps/workers/src/incremental/incremental.test.ts` (9 tests): Verifies first-run full fallback, identical-snapshot zero-parse reuse, modified + direct-dependent reprocessing, additions/deletions, renames without stale nodes/edges/evidence, global config / parser version invalidation, missing/incomplete/corrupt fallbacks, cross-tenant isolation, determinism, and 100% semantic parity against `runPhase3Pipeline` + `buildGraphProjection` on both synthetic fixtures and the `shadcn-ui/taxonomy` golden fixture (`157` files: full `157` files parsed in `7,754.39 ms` vs. 1-file modification `8` files parsed [`1` modified + `7` direct dependents], `149` cached files reused in `1,337.18 ms`).
- `packages/db/src/repositories/graph-storage.test.ts` & `apps/workers/src/incremental/incremental-pg.integration.test.ts`: Verifies `getLatestCompletedAnalysisRunForRepository` and `runAndPersistIncrementalAnalysis` end-to-end against PostgreSQL (`FORCE ROW LEVEL SECURITY`), confirming prior run immutability, exact persisted node/edge/evidence counts, and cross-tenant isolation.
- **Production Integration & Call Graph (`repository.ingest` -> `repository.analyze`):**
  - **Transactional Handoff (`packages/db/src/repositories/repository-snapshot.ts`, `apps/workers/src/ingest/handler.ts`, `persist-snapshot.ts`):** `createProductionIngestDependencies()` wires `snapshots.createAndEnqueueAnalysis` to `createRepositorySnapshotAndEnqueueAnalysis`, which persists `repository_snapshots` and enqueues a durable `repository.analyze` job (`idempotency_key = repository.analyze:<repositoryId>:<snapshotId>`) inside a single `withTenant` PostgreSQL transaction. Migration `0036_worker_analysis_enqueue_grants.sql` grants least-privilege tenant-scoped `SELECT, INSERT` on `public.jobs` to `fluxora_worker` under `FORCE ROW LEVEL SECURITY`.
  - **Worker Dispatch & Snapshot Loading (`apps/workers/src/handlers.ts`, `apps/workers/src/analyze/handler.ts`, `apps/workers/src/analyze/analyze.ts`):** `createDefaultJobHandlers()` registers `[REPOSITORY_ANALYZE_JOB_TYPE]: createRepositoryAnalyzeHandler(createProductionAnalyzeDependencies())`. `analyzeRepositorySnapshotJob` validates the payload, loads the tenant-scoped `RepositorySnapshot`, enforces idempotency (skips if `snapshotId` already has a `completed` `AnalysisRun`) and snapshot ordering (`hasNewerCompletedAnalysisRunForSnapshot` skips delayed older snapshots), fetches `<orgId>/<repoId>/<snapshotId>/snapshot.tar.gz` from `ObjectStorageClient`, verifies its SHA-256 checksum, safely extracts it via `extractTarGz(..., { stripRoot: false })` with existing path-traversal/size/count limits and a dedicated `180s` analysis timeout (`DEFAULT_ANALYSIS_TIMEOUT_MS`), reads the tree into a deterministic `SnapshotFileMap`, and delegates execution + `AnalysisRun` lifecycle to `runAndPersistIncrementalAnalysis(..., { signal })`.
  - **Persistence, Concurrency Control, Event Publication & Failure Isolation (`apps/workers/src/incremental/runner.ts`, `packages/db/src/repositories/graph.ts`):** `runAndPersistIncrementalAnalysis` checks `AbortSignal` before `createAnalysisRun` and before entering the finalization transaction. Inside a single `withTenant` transaction, finalization acquires `SELECT id FROM repositories WHERE id = $1::uuid FOR NO KEY UPDATE` (serializing finalization per repository without blocking concurrent snapshot inserts or unrelated repositories/tenants), re-checks `getCompletedAnalysisRunForSnapshotTx` (idempotent skip if already completed) and `hasNewerCompletedAnalysisRunForSnapshotTx` (stale-snapshot rejection), re-resolves `getLatestCompletedAnalysisRunForRepositoryTx` for accurate diffing, and calls `persistGraphBuildTx(..., { completeAnalysisRun })` so `graph_nodes`, `graph_edges`, `EvidenceWriter` records, `analysis_runs.status = 'completed'`, and the `graph.updated` outbox event commit or roll back atomically. Post-commit cache upload failures are logged without failing the completed run, and handler failures mark the new `AnalysisRun` `failed` while leaving prior completed runs untouched for `JobWorker` retry.
- `apps/workers/src/analyze/analyze.test.ts` & `apps/workers/src/analyze/analyze-e2e.integration.test.ts`: Verifies the real `JobWorker` + `createDefaultJobHandlers` + PostgreSQL (`FORCE ROW LEVEL SECURITY` with `fluxora_worker` / `fluxora_app`) + `FilesystemObjectStorage` production path across all 12 required scenarios plus atomic finalization rollback (`#13`), controlled-barrier concurrent out-of-order snapshots in both completion orders (`#14`, `#15`), and concurrent duplicate delivery (`#16`).
- **Known Limitations:** Production S3 object storage (`OBJECT_STORAGE_DRIVER=s3`) and `10,000`-file / `100 MiB` upper-bound `repository.analyze` executions were not run in this local test environment (`FilesystemObjectStorage` + synthetic/fixture repositories were used). If two workers concurrently analyze the same snapshot before either commits, both perform CPU parsing before the repository lock in finalization deduplicates persistence and marks the losing `AnalysisRun` `failed` (`skippedReason: "already_completed"`). Production-deployment verification against a live deployed environment has not been performed.
- **Implementation Report, Learning Note, Prompt Archive & Interview Guide:** [`learning/implementations/phase-11/step-73-incremental-analysis-optimization.md`](../learning/implementations/phase-11/step-73-incremental-analysis-optimization.md), [`learning/notes/73. Incremental-Analysis-Optimization.md`](../learning/notes/73.%20Incremental-Analysis-Optimization.md), [`prompts/cursor or gemini/phase-11/phase-11-step-73-archive.md`](../prompts/cursor%20or%20gemini/phase-11/phase-11-step-73-archive.md), [`learning/interviews/73. Step 73 Incremental Analysis Optimization Interview CheatSheet.md`](../learning/interviews/73.%20Step%2073%20Incremental%20Analysis%20Optimization%20Interview%20CheatSheet.md).

## Global Step 74: Production-Grade PostgreSQL Read-Replica Routing

### 1. Objective and Architectural Context
Global Step 74 implements **Phase 11, Step 3** (`docs/architecture/17-implementation-roadmap.md`, `docs/architecture/15-scaling-strategy.md §15.2`): offloading eligible, read-only graph-query traffic to an independently configured PostgreSQL read replica while preserving primary-only writes, Step 73 transactional analysis finalization, strong read-after-write consistency for control/orchestration paths, and PostgreSQL `FORCE ROW LEVEL SECURITY` tenant isolation.

### 2. Architecture & Design Choices
- **Optional Independent Replica Pool (`packages/db/src/config.ts`, `packages/db/src/pool.ts`):**
  - Configured via `READ_REPLICA_DATABASE_URL` (optional; when absent, primary-only behavior is preserved without change) with bounded pool sizing (`READ_REPLICA_MAX_POOL_SIZE`, `1..50`, default `10`), connection timeout (`READ_REPLICA_CONNECTION_TIMEOUT_MS`, default `5000ms`), and idle timeout (`READ_REPLICA_IDLE_TIMEOUT_MS`, default `30000ms`).
  - `getReadReplicaPool()` lazily initializes the replica pool; `closePool()` drains both primary and replica pools on API/worker shutdown (`SIGINT`/`SIGTERM`).
  - `assertPrimaryPool()` (backed by a `WeakSet<pg.Pool>` of all pools created via `createReadReplicaPool()` plus the configured singleton `readReplicaPool`) and `ReplicaWriteForbiddenError` guard all graph/analysis write functions (`createAnalysisRun`, `updateAnalysisRunStatus`, `createGraphNode`, `batchCreateGraphNodes`, `createGraphEdge`, `batchCreateGraphEdges`, `persistGraphBuild`, `EvidenceWriter.writeEvidence`, and `EvidenceWriter.writeEvidenceBatch`) against accidental execution on any replica-designated pool.
  - Both primary and replica pools attach an `error` event listener immediately on creation (`createPool`, `createReadReplicaPool`), emitting only bounded metadata (`pool_role`, `error_name`, `error_code`) via `@fluxora/observability/signals` without connection URLs, credentials, SQL, or tenant IDs, and without swallowing normal query errors.
  - `checkReadReplicaHealth()` executes a bounded `SELECT 1` probe and records low-cardinality health-check metrics (note: `SELECT 1` verifies connectivity/availability only, not WAL replay lag or standby promotion state).
- **Explicit Query Routing & Read-Only Tenant Transactions (`packages/db/src/routing.ts`, `packages/db/src/tenant.ts`):**
  - `withTenantReadOnly` opens `BEGIN READ ONLY`, optionally applies `SET LOCAL ROLE` from `FLUXORA_READ_REPLICA_DATABASE_ROLE`, sets `app.current_org_id` via `set_config(..., true)`, and runs the tenant-scoped callback.
  - `withRoutedTenantRead` routes explicitly by `consistency`: `"primary"` (safe default) always executes on the primary via `withTenant`; `"eventual"` executes on the replica via `withTenantReadOnly` (or falls back to primary if no replica is configured).
  - Transient connection/availability errors (`08xxx`, `57P01`–`57P03`, `53300`, `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, connect timeout) and replica-originated physical hot-standby recovery conflicts (`40001` in `BEGIN READ ONLY` `READ COMMITTED`) trigger at most one bounded fallback to primary in a fresh `withTenant` transaction when `allowPrimaryFallback !== false` and `signal` is not aborted. Non-transient SQL, RLS (`42501`), read-only (`25006`), primary-originated `40001`, caller cancellations (`AbortSignal`, `57014`), and validation errors never fall back.
- **Least-Privilege Read-Only Role & RLS (`packages/db/migrations/0037_read_replica_role.sql`):**
  - Migration `0037` fails explicitly if `fluxora_read_replica` has not been pre-provisioned, validates `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOBYPASSRLS`, `NOREPLICATION`, verifies the migration executor has authority to grant `EXECUTE` on `fluxora_snapshot_in_current_tenant(uuid)` and `fluxora_analysis_run_in_current_tenant(uuid)` (superuser, inherited `fluxora_tenant_guard` membership, or `EXECUTE WITH GRANT OPTION`, raising an actionable exception otherwise), grants `USAGE` on `public`, grants `SELECT`-only on `organizations`, `repositories`, `repository_snapshots`, `commits`, `analysis_runs`, `graph_nodes`, `graph_edges`, `evidence`, and `runtime_edge_enrichments`, revokes all write privileges, grants `EXECUTE` on the two guard functions, and runs post-grant privilege checks so the migration cannot partially succeed.
- **Integrated Production Call Sites & Primary-Retained Paths:**
  - **Routed to replica (`consistency: "eventual"`):** `apps/api/src/http/graph-query.ts` (`handleGraphQuery` -> `traverseGraph`, while keeping `provisionGithubUser` and `getUserById` on primary) and `apps/workers/src/ai/chat/tools.ts` (`getGraphNodeById`, `getGraphNodeByCanonicalId`, `traverseGraph`, `getEvidenceById`, while keeping `run_simulation` writes on primary).
  - **Retained on primary:** All mutations, Step 73 incremental selection and `FOR NO KEY UPDATE` finalization (`apps/workers/src/analyze/analyze.ts`, `apps/workers/src/incremental/runner.ts`), `getAnalysisRunById` in `chat-query.ts` and `orchestrator.ts`, `impact-analysis-engine.ts` traversal during PR impact persistence, `simulation-engine.ts` `*Tx` reads, and `simulation.ts` pre-mutation validation.
- **Observability (`packages/observability/src/signals.ts`):**
  - Low-cardinality OpenTelemetry instruments: `fluxora.db.queries`, `fluxora.db.query.latency`, `fluxora.db.pool.acquire.latency`, `fluxora.db.replica.fallbacks`, `fluxora.db.routing.errors`, and `fluxora.db.replica.health_checks` (no URLs, passwords, SQL parameters, or tenant IDs).

### 3. Verification & Known Limitations
- `packages/db/src/routing.test.ts` (15 tests): Verifies missing-replica primary preservation, URL/pool validation without secret leakage, `BEGIN READ ONLY` + `SET LOCAL ROLE` routing, explicit `"primary"` vs `"eventual"` selection, write-on-replica rejection, lazy initialization and `closePool()` cleanup, bounded single-attempt transient fallback (including replica `40001` recovery conflicts into a fresh primary transaction with tenant context), non-transient/primary-`40001`/cancellation (`AbortSignal`, `57014`) non-fallback, broken-rollback client cleanup, and concurrent mixed-consistency routing.
- `packages/db/src/read-replica.integration.test.ts` (5 tests against real PostgreSQL): Verifies `fluxora_read_replica` `SELECT` inside `BEGIN READ ONLY` (via `SET LOCAL ROLE`), write denial (`25006` in read-only tx and `42501` in read-write tx), `FORCE ROW LEVEL SECURITY` cross-tenant denial, primary-consistency enforcement, `persistGraphBuild` replica rejection, and `checkReadReplicaHealth()` + pool cleanup.
- `packages/db/src/migrate/read-replica-role-migration.test.ts` (6 tests): Verifies Migration `0037` fails explicitly when `fluxora_read_replica` is missing, rejects elevated attributes, fails with an actionable exception when the migrator lacks `EXECUTE` grant authority, succeeds under a non-superuser migrator with inherited `fluxora_tenant_guard` membership, and is idempotent on rerun.
- `packages/db/src/pool.test.ts` (5 tests): Verifies primary/replica `error` listeners, safe idle-error logging without credential/SQL/tenant leakage, non-swallowed query failures, `WeakSet`-backed `assertPrimaryPool` rejection of both singleton and independently created replica pools, and `EvidenceWriter.writeEvidence` / `writeEvidenceBatch` replica-pool rejection.
- `apps/api/src/http/graph-query.test.ts` & `apps/workers/src/ai/chat/chat-gateway-tools.test.ts`: Assert `consistency: "eventual"` and expected `operation` labels are passed to `traverseGraph`, `getGraphNodeById`, `getGraphNodeByCanonicalId`, and `getEvidenceById`.
- **Known Limitations:** Local PostgreSQL integration tests exercise a single local database with `SET LOCAL ROLE fluxora_read_replica` and `BEGIN READ ONLY` rather than physical streaming replication across separate primary/standby hosts; `40001` recovery-conflict fallback was simulated in `packages/db/src/routing.test.ts`; `checkReadReplicaHealth()` probes `SELECT 1` connectivity rather than WAL replay lag; and actual physical standby recovery-conflict cancellation, physical WAL replication lag, standby promotion, and failover have not been tested against live multi-node infrastructure.
- **Implementation Report, Learning Note, Prompt Archive & Interview Guide:** [`learning/implementations/phase-11/step-74-read-replica-routing.md`](../learning/implementations/phase-11/step-74-read-replica-routing.md), [`learning/notes/74. Read-Replica-Routing.md`](../learning/notes/74.%20Read-Replica-Routing.md), [`prompts/cursor or gemini/phase-11/phase-11-step-74-archive.md`](../prompts/cursor%20or%20gemini/phase-11/phase-11-step-74-archive.md), [`learning/interviews/74. Step 74 Read-Replica Routing Interview CheatSheet.md`](../learning/interviews/74.%20Step%2074%20Read-Replica%20Routing%20Interview%20CheatSheet.md).

## Global Step 75: Full Security Review & Sandbox Penetration Testing

### 1. Objective and Architectural Context
Global Step 75 executes **Phase 11, Step 4** (`docs/architecture/11-security-architecture.md` §§11.1–11.10): a full security review and penetration-test pass across archive ingestion, static-analysis execution, API authorization/RBAC, PostgreSQL RLS, audit logging, secrets/logging, and AI prompt-injection/tool isolation.

### 2. Remediations & Security Controls Implemented
- **Isolated Preemptive Analysis Subprocess (`apps/workers/src/analyze/sandbox.ts`, `sandbox-worker.ts`, `apps/workers/src/incremental/runner.ts`):** Pure Phase 3 static analysis and Graph Projection execute inside an ephemeral, secret-stripped (`buildSanitizedSandboxEnv`), V8-heap-bounded (`--max-old-space-size`, bounded to `MAX_ANALYSIS_MAX_HEAP_MB = 4096`), output-capped (`MAX_SANDBOX_MAX_OUTPUT_BYTES`), and `SIGKILL`-terminable Node.js child process. In the remediation pass, abort/timer initialization races were fixed, temp working-directory cleanup waits for child termination and logs cleanup errors observably (retaining the `close` listener for idempotent deferred cleanup if a child closes after `terminationTimeoutMs`, while preserving the directory if termination is never confirmed), `SandboxWorkerResponse` uses `IncrementalPhase3AnalysisResult` without `as never` casts, and `parseAndValidateSandboxOutput` performs runtime schema validation + collection-size capping (`MAX_SANDBOX_NODES`/`EDGES`/`EVIDENCE`/`FILES`, `DEFAULT_MAX_SANDBOX_AST_NODES`/`DEPTH`) before trusted persistence (`persistGraphBuildTx`, `EvidenceWriter`), including iterative AST validation, `GraphNodeTypes`/`GraphEdgeTypes` enforcement against `@fluxora/shared-types`, `rootNode`/`genericStructure`/`structuralUnits` validation, and element-level validation across all Phase 3 and normalized collections.
- **Archive Extraction & Parser Hardening (`apps/workers/src/ingest/archive.ts`, `apps/workers/src/tree-sitter/parser.ts`):** Raw tar `rawName` and `prefix` fields are validated against absolute, drive-letter, single-backslash root-relative, UNC, NUL, and `..` traversal before header assembly and `stripArchiveRoot`; `resolveSafeArchivePath` rejects leading backslashes/UNC/drive-letter/NUL paths before normalization; compressed streams enforce `maxArchiveBytes`; PAX/GNU longname metadata is capped at 1 MiB; duplicate file paths and file/directory collisions are rejected; WASM grammars resolve via `createRequire(import.meta.url)`; and Tree-sitter AST structural extraction uses iterative traversal.
- **API RBAC & Endpoint Auth (`apps/api/src/auth/rbac.ts`, `server.ts`, `repositories.ts`, `github-installations.ts`, `impact-analysis.ts`, `simulation.ts`, `chat-query.ts`, `telemetry-ingest.ts`):** `READ_ROLES` is separated from `MUTATION_ROLES` and `ADMIN_ROLES`; `GET /api/v1/impact-analyses/:id` (`handleGetImpactAnalysis`) uses `READ_ROLES` (allowing `viewer`); `POST /api/v1/chat/query` (`handleChatQuery`) enforces `MUTATION_ROLES` prior to body parsing/DB reads because it persists `AIAnalysis`, enqueues LLM jobs, and exposes `run_simulation`; `handleConnectRepository`, `handleCompleteGithubInstallation`, and `handleTelemetryIngest` enforce `ADMIN_ROLES`; and `GET /api/v1/telemetry/dummy` requires Clerk JWT authentication.
- **Durable Append-Only Audit Log (`packages/db/migrations/0038_audit_log.sql`, `packages/db/src/repositories/audit-log.ts`):** `0038_audit_log.sql` explicitly verifies that `fluxora_app`, `fluxora_worker`, and `fluxora_read_replica` exist before applying grants (failing with SQLSTATE `42704` if missing), enforces `FORCE ROW LEVEL SECURITY`, revokes `UPDATE`/`DELETE`/`TRUNCATE`, and attaches a `BEFORE UPDATE OR DELETE OR TRUNCATE` immutability trigger. `handleConnectRepository` and `handleCompleteGithubInstallation` record audit events inside the same `withTenant` transaction as their DB state changes (after external GitHub API calls complete), rolling back and returning `500` if durable audit recording fails.
- **AI, Redis & Log Redaction Hardening (`apps/workers/src/ai/simulation-context/request-builder.ts`, `apps/workers/src/ai/chat/orchestrator.ts`, `apps/workers/src/github/redact.ts`, `packages/infrastructure/src/redis/keys.ts`):** Sanitized `truncationReason`, clamped chat orchestrator bounds to `CHAT_EXECUTION_LIMITS`, blocked `:`/whitespace in `organizationRedisKey`, and expanded `redactForLog` for `ghp_`/`gho_`/`ghu_`/`ghr_`, `sk-ant-`, and Postgres URL passwords.

### 3. Remaining Production Release Blockers
- **OS-Level Container Sandbox (§11.7):** Node.js child-process isolation does not enforce non-root UID, `--network=none`, read-only rootfs, PID limits, or seccomp/cgroups. Container-level sandboxing is not yet deployed and remains a release blocker.
- **KMS Envelope Encryption (§11.2 / §11.3):** Not yet implemented in `packages/infrastructure`.
- **Verification (Focused Remediation Pass):** `sandbox-pentest.test.ts` (17/17 passed), `analyze-e2e.integration.test.ts` (10/10 passed), `pnpm typecheck`, `pnpm lint`, `pnpm lint:evidence`, `pnpm build`, and full `@fluxora/workers` suite (58 files, 667 tests passed).
- **Implementation Report, Learning Note, Prompt Archive & Interview Guide:** [`learning/implementations/phase-11/step-75-security-review-and-sandbox-penetration.md`](../learning/implementations/phase-11/step-75-security-review-and-sandbox-penetration.md), [`learning/notes/75. Security-Review-and-Sandbox-Penetration.md`](../learning/notes/75.%20Security-Review-and-Sandbox-Penetration.md), [`prompts/cursor or gemini/phase-11/phase-11-step-75-archive.md`](../prompts/cursor%20or%20gemini/phase-11/phase-11-step-75-archive.md), [`learning/interviews/75. Step 75 Security Review & Sandbox Penetration Interview CheatSheet.md`](../learning/interviews/75.%20Step%2075%20Security%20Review%20&%20Sandbox%20Penetration%20Interview%20CheatSheet.md).

---

## Global Step 76: Cost Dashboards & Per-Organization Rate Limiting

### 1. Objective and Architectural Context
Global Step 76 implements **Phase 11, Step 5** (`docs/architecture/17-implementation-roadmap.md`, `docs/architecture/16-cost-model.md §16.6`, `docs/architecture/15-scaling-strategy.md §15.2`):
1. Per-organization operational cost visibility covering measured LLM spend/tokens, analysis compute duration/estimates, and snapshot storage volume/estimates.
2. Distributed, fail-closed per-organization API rate limiting backed by shared Redis infrastructure.

### 2. Cost Accounting & Dashboard Architecture
- **Shared Contract (`packages/shared-types/src/cost.ts`):** Defines `COST_DASHBOARD_PATH` (`/api/v1/costs`) and `OrganizationCostSummaryResponse` with explicit `cost_status` (`measured` | `estimated` | `partial` | `unavailable` | `empty`), model/task breakdowns, daily buckets, and operational disclaimer.
- **Read-Only Tenant Aggregation (`packages/db/src/repositories/cost.ts`):** `getOrganizationCostSummary` executes inside `withTenantReadOnly` (`BEGIN READ ONLY` + PostgreSQL `FORCE ROW LEVEL SECURITY`), aggregating:
  - `ai_analyses` deduplicated by `(subject_type, subject_id)` (never double-counting retries/fallbacks), preserving `DefaultModelPricingRegistry` pricing and flagging `costUnavailable` / unpriced rows as `null` rather than `$0`.
- **Worker Cost Metadata (`apps/workers/src/ai/orchestrator.ts`, `simulation-orchestrator.ts`, `chat/orchestrator.ts`):** Explicitly persists `inputTokens`, `outputTokens`, and `costUnavailable: true` in `ai_analyses.metadata` when provider/gateway cost is `null`.
- **Protected API & Web Dashboard (`apps/api/src/http/costs.ts`, `apps/web/src/app/dashboard/costs/page.tsx`, `apps/web/src/components/costs/`):** `GET /api/v1/costs` enforces Clerk auth, `ADMIN_ROLES` (`owner`/`admin`), server-derived `organizationId`, and `cost_read` rate limiting. `/dashboard/costs` renders loading, error/forbidden/rate-limited, empty, unavailable-cost notice, and daily/model/task breakdown views.

### 3. Per-Organization Rate Limiting Architecture
- **Atomic Redis Primitive (`packages/infrastructure/src/redis/`):** Added `RedisClient.incrementWithWindow(key, windowSeconds)` using an atomic Lua `INCR` + `EXPIRE` script in `RedisAdapter` and an atomic synchronous equivalent in `InMemoryRedisAdapter`.
- **Policy & Limiter (`apps/api/src/rate-limit/`):** `OrganizationRateLimiter` uses `rateLimitKey(organizationId, policy)` with conservative 60-second defaults (`chat_query: 20`, `repository_connect: 10`, `impact_analysis: 20`, `simulation_run: 30`, `telemetry_ingest: 120`, `graph_query: 120`, `cost_read: 60`) overridable via `FLUXORA_RATE_LIMIT_<POLICY>_MAX` and `_WINDOW_SECONDS`.
- **Enforcement & Fail-Closed Production Behavior:** Enforced after authentication, tenant provisioning, and RBAC checks, and before expensive DB, GitHub, or AI work across `chat-query.ts`, `repositories.ts`, `impact-analysis.ts`, `simulation.ts`, `telemetry-ingest.ts`, `graph-query.ts`, and `costs.ts`. Returns `429` with `Retry-After` and `X-RateLimit-*` headers (or OTLP `RESOURCE_EXHAUSTED` `code: 8` on telemetry ingest), fails closed (`503`) on Redis errors, requires `REDIS_URL` in `NODE_ENV=production`, closes Redis cleanly on `SIGINT`/`SIGTERM` in `apps/api/src/server.ts`, and emits bounded `fluxora.rate_limit.decisions` OTel metrics without `organizationId`.
- **Implementation Report, Learning Note, Prompt Archive & Interview Guide:** [`learning/implementations/phase-11/step-76-cost-dashboards-and-org-rate-limiting.md`](../learning/implementations/phase-11/step-76-cost-dashboards-and-org-rate-limiting.md), [`learning/notes/76. Cost Dashboards & Org Rate Limiting.md`](../learning/notes/76.%20Cost%20Dashboards%20&%20Org%20Rate%20Limiting.md), [`prompts/cursor or gemini/phase-11/phase-11-step-76-archive.md`](../prompts/cursor%20or%20gemini/phase-11/phase-11-step-76-archive.md), [`learning/interviews/76. Step 76 Cost Dashboards & Org Rate Limiting Interview CheatSheet.md`](../learning/interviews/76.%20Step%2076%20Cost%20Dashboards%20&%20Org%20Rate%20Limiting%20Interview%20CheatSheet.md).


---

## Global Step 77: On-Call & Alerting Thresholds

### 1. Objective and Architectural Context
Global Step 77 implements **Phase 11, Step 6** (`docs/architecture/17-implementation-roadmap.md`): turning Fluxora's existing OpenTelemetry instrumentation into an actionable, evidence-based operational alerting policy without inventing telemetry, adding a monitoring vendor, or claiming that alerts are live without alert-delivery infrastructure.

### 2. Worker Telemetry Bootstrap Resolution
- **Gap Identified:** `apps/api/package.json` preloaded `apps/api/src/telemetry.ts`, whereas `apps/workers/package.json` ran `src/run.ts` directly without initializing `@fluxora/observability`, leaving worker-emitted `fluxora.ai.*` and worker-side `fluxora.db.*` metrics/traces/logs on no-op providers.
- **Resolution (`apps/workers/src/telemetry.ts`, `apps/workers/src/shutdown.ts`, `apps/workers/src/run.ts`, `apps/workers/package.json`):** Added worker telemetry preload (`--import ./src/telemetry.ts`) reusing `loadRootEnv()`, `loadObservabilityConfig("@fluxora/workers")`, `createOpenTelemetrySdk`, and `shutdownOpenTelemetrySdk`. Integrated idempotent `createWorkerShutdownHandler` so `SIGINT`/`SIGTERM` aborts `JobWorker`, waits for `worker.run` settlement, closes PostgreSQL pools, flushes OpenTelemetry via `shutdownTelemetry()`, and exits cleanly without duplicate signal execution.

### 3. Evidence-Based Metric Inventory & Alert Policy (`docs/operations/on-call-alerting.md`)
- **Verified active call sites:** Confirmed `fluxora.db.pool.acquire.latency` is actively recorded in `packages/db/src/tenant.ts`, whereas `fluxora.db.replica.health_checks` (`packages/db/src/pool.ts`) is only invoked in integration tests (not scheduled periodically) and therefore excluded from live threshold alerting.
- **Semantic safeguards:** Excluded `ai.outcome="aborted"` and `ai.is_mock="true"` from production AI provider error alerts; distinguished `fluxora.ai.fallback.executions` (deterministic fallback) from `ai.used_fallback="true"` (gateway secondary model fallback); excluded `aborted`/`57014` cancellations from `fluxora.db.routing.errors`; treated `fluxora.db.replica.fallbacks` as degradation rather than automatic request failure; and distinguished `fluxora.rate_limit.decisions` `outcome="error"` (fail-closed `503`) from `outcome="rejected"` (normal `429`).
- **Provisional thresholds & coverage gaps:** Documented conservative initial thresholds with minimum-sample guards, Critical/Warning/Informational severity definitions, Critical runbooks, and explicit gaps (no OTel Collector/Alertmanager in `docker-compose.yml`, no periodic replica health/lag probe, no job-queue depth/age gauge, no worker job failure/lease-loss counter, no container CPU/RSS metrics, and no exporter dead-man's switch).
- **Documentation & Learning Package:** Updated `docs/operations/on-call-alerting.md`, `docs/architecture/13-deployment-architecture.md`, `docs/architecture/17-implementation-roadmap.md`, `learning/implementations/phase-11/step-77-on-call-and-alerting-thresholds.md`, `learning/notes/77. On-call & Alerting Thresholds.md`, `learning/interviews/77. Step 77 On-call & Alerting Thresholds Interview CheatSheet.md`, and `prompts/cursor or gemini/phase-11/phase-11-step-77-archive.md`.

---

## Global Step 78: Disaster Recovery Drill — Backup Restore, Outbox Replay & Data Consistency

### 1. Objective and Architectural Context
Global Step 78 implements **Phase 11, Step 7** (`docs/architecture/17-implementation-roadmap.md`): proving end-to-end recoverability of Fluxora's PostgreSQL system of record, immutable snapshot object storage, and recoverable outbox work via an isolated, repeatable local disaster-recovery drill without touching `fluxora_dev` or unresolved Phase 11 Step 4 security blockers.

### 2. Gaps Discovered & Implemented Recovery Controls
- **Gaps Identified:** No `pg_dump`/`pg_restore` backup/restore procedures, backup manifests, automated backup schedules, S3 versioning/CRR configuration, RTO/RPO targets, or outbox replay consumer/ledger existed in the repository. Additionally, `events` enforces `UNIQUE (organization_id, idempotency_key)` with `ON CONFLICT DO UPDATE` returning the existing `id` rather than a fresh `event_id`.
- **Controlled Outbox Replay (`packages/db/migrations/0039_outbox_replay_ledger.sql`, `packages/db/src/repositories/outbox-replay.ts`):** Added tenant-scoped `outbox_replay_records` (`FORCE ROW LEVEL SECURITY`, `UNIQUE (organization_id, event_id, consumer_name)`), an explicit allowlist (`repository.indexed` -> `repository.analyze`), schema/payload validation, same-tenant reference checks, terminal/active/failed job preservation (`already_completed`, `already_active`, `manual_review_required`), and transactional `enqueueJobTx` + ledger handoff.
- **Isolated Local DR Drill (`scripts/disaster-recovery/`):** Implemented `safety.ts` (strict DR DB name/host allowlist, `fluxora_dev` & `DATABASE_URL` rejection, `--clean` prohibition, credential redaction), `object-storage-dr.ts` (manifest-driven snapshot backup/restore + SHA-256 verification without altering `ObjectStorageClient`), `fixture.ts`, `consistency.ts`, and `drill.ts` (`pnpm dr:drill`).

### 3. Measured Local Drill Results & Documentation
- **Real Local Drills (`FLUXORA_DR_OPT_IN=true pnpm dr:drill --execute`):** Chronological isolated local-drill RTO history on PostgreSQL `18.6` (`fluxora_dr_source_test` -> `fluxora_dr_restore_test`):
  - **Original drill (historical):** `4,948 ms` measured local RTO (`232,938`-byte custom archive, `459` TOC entries, `measuredBackupDurationMs = 1536`, `measuredRestoreOnlyMs = 2872`, `fixtureToBackupCompletionMs = 1545`).
  - **First corrective drill (historical):** `4,861 ms` measured local RTO.
  - **Latest successful end-to-end drill (`2026-12-13`):** Passed end-to-end on PostgreSQL `18.6` with a `234,210`-byte custom archive (`461` archive TOC entries), `3` snapshot objects verified (SHA-256), `39` schema migrations, `1` recovered job processed by `JobWorker`, `0` duplicate job/event keys, `0` invalid running leases, `0` inconsistent job timestamps, and `fluxora_app` and `fluxora_worker` RLS verified; measured local RTO `4,782 ms`, restore-only duration `2,650 ms`, backup duration `1,423 ms`, fixture-to-backup-completion elapsed time `1,431 ms`, and `localRpoMeasured: false`. Production guarantees remain unconfigured.
- **Documentation & Learning Package:** Created `docs/operations/disaster-recovery.md`, updated `docs/architecture/13-deployment-architecture.md`, `docs/architecture/08-event-schema.md`, and `docs/architecture/17-implementation-roadmap.md`, and added Step 78 learning/interview/archive files. Production scheduled backups, WAL/PITR, and S3 versioning/CRR remain unconfigured.

---

## Production Readiness & Launch Audit (Post-Step 78)

### 1. Audit Summary & Readiness Verdict
- **Assessment Report:** [`docs/operations/production-readiness-assessment.md`](operations/production-readiness-assessment.md)
- **Verdict:** **Not production-ready.** While Fluxora's deterministic core, PostgreSQL `FORCE ROW LEVEL SECURITY`, runtime identity separation (`fluxora_app`, `fluxora_worker`, `fluxora_read_replica`, `fluxora_queue`), fail-closed Redis rate limiting, archive/parser hardening, and local DR drill are implemented, **7 P0 launch blockers** remain open:
  1. **OS-Level Analysis Sandbox & Worker Pool Separation:** `apps/workers/src/analyze/sandbox.ts` provides process-level isolation only (no `--network=none`, non-root UID, read-only rootfs, seccomp, or cgroup CPU/PID limits), and `apps/workers/src/handlers.ts` registers all job handlers in one process.
  2. **KMS Envelope Encryption & Secrets Manager Wiring:** No KMS client or DEK/KEK envelope encryption exists (`telemetry_sources.connection_config` enforces a regex format check only), and `SecretsManagerProvider` is not wired into API/worker startup.
  3. **TLS in Transit & Encryption at Rest Enforcement:** `packages/db/src/pool.ts`, `packages/infrastructure/src/redis/node-redis.ts`, and `packages/infrastructure/src/object-storage/s3.ts` do not enforce production TLS/CA verification or S3 `ServerSideEncryption` (`aws:kms`).
  4. **Automated Backups, WAL/PITR & S3 Durability:** Automated PostgreSQL backups, WAL archiving/PITR, off-site immutable storage, and S3 Versioning/CRR are unconfigured; Step 78's isolated local drill RTOs (`4,948 ms` original, `4,861 ms` first corrective, `4,782 ms` latest on `2026-12-13`) were isolated local fixture measurements (not production guarantees) and local RPO was not measured (`localRpoMeasured: false`).
  5. **Production Containerization, IaC & CD:** Zero `Dockerfile`s, IaC modules, `apps/web/next.config.*`, or CD workflows exist.
  6. **Live Observability & On-Call Paging:** No production OTel Collector, Prometheus/Alertmanager, Grafana, PagerDuty/Opsgenie, or exporter dead-man's switch is provisioned.
  7. **Health/Readiness Probes & Graceful WS Drain:** API exposes `/healthz` (primary DB only) without `/readyz`/`/livez` separation, and `apps/api/src/server.ts` does not close `FluxoraWsServer` or enforce a drain timeout on shutdown.

### 2. Phase 12 — Production Readiness & Launch Roadmap (Pre-AWS) & Deferred Post-Step-96 AWS Phase
- **Canonical Roadmap:** [`docs/architecture/17-implementation-roadmap.md`](architecture/17-implementation-roadmap.md) defines **Phase 12 — Production Readiness & Launch (Pre-AWS Engineering & Local Verification)** (**Global Steps 79–91**), **Phase 13 — Portfolio/Demo Polish** (**Global Steps 92–96**), and an explicitly deferred **Post-Step-96 AWS Provisioning, Live Integration & Production Validation Phase** plus **5 mandatory Production Launch Gates**. **Non-negotiable sequencing:** All **96 Global Steps** must complete **before** any AWS infrastructure provisioning, paid AWS resources, live AWS KMS integration, or live ECS/Fargate deployment (`$0.00` AWS spend before Step 96).
- **Global Step 79 (`ADR-027`, `Proposed`, Revised 2026-12-13):** Authored [`docs/architecture/ADR-027-production-architecture.md`](architecture/ADR-027-production-architecture.md) evaluating three architectures, three sandbox runtimes, and cloud providers, recommending **Option B on AWS (`us-east-1`)** while keeping all 23 decisions `Proposed` and distinguishing target architecture from implemented controls. Finalized the **Pre-AWS Security Remediation Roadmap** across three mandatory pre-production remediations:
  1. **Remediation A — Secure Broker/Task Authentication (Step 82):** Eliminates reusable/plaintext `FLUXORA_TASK_TOKEN` exposure in ECS `containerOverrides` (`ecs:DescribeTasks` / CloudTrail) via a cloud-independent `BrokerAuthProtocol` mutual-auth bootstrap, task/org/workload/operation identity binding, short-lived credentials, atomic replay prevention/revocation, credential redaction, and local security tests (forged identity, cross-tenant, replay, expiry, revocation).
  2. **Remediation B — Untrusted Analysis Workload Isolation (Step 82):** Separates `FLUXORA_WORKER_POOL=analysis` with no shared boundary with trusted API/broker/workers, non-privileged execution, read-only base fs, bounded `/tmp/analysis`, CPU/memory/process/output/`<= 16 MiB`/time limits, strict egress contracts, zero inherited credentials, reliable termination/cleanup, and adversarial local/Docker tests (explicitly not claiming local tests prove deployed Fargate isolation).
  3. **Remediation C — Envelope Encryption (Step 83):** Defines a cloud-independent `KeyProvider` / `EnvelopeEncryptor` interface (`AES-256-GCM` + `kms:v1:...` + tenant/resource-bound AAD), DEK generation/wrapped-DEK contract, key rotation/re-encryption, least-privilege key-use authorization (excluding `analysis`), plaintext DEK zeroing, fail-closed error handling, and a deterministic `LocalTestKeyProvider` (explicitly not proof of real AWS KMS integration).
- **Deferred Post-Step-96 AWS Phase:** Evaluated three architectures (Cost-Conscious Baseline, Balanced Recommended Option B, Higher-Isolation Option C), three sandbox runtimes (ECS Fargate Firecracker microVMs vs. ECS Managed Instances `ISOLATED_SANDBOX`/`CONFIDENTIAL_SANDBOX` vs. ECS EC2 with gVisor/Kata), and cloud providers (AWS vs. GCP vs. PaaS), recommending **Option B on AWS (`us-east-1`)** (ECS Fargate per-task Firecracker microVMs with split worker pools and a **brokered zero-`taskRoleArn` `analysis` pool** holding zero GitHub/LLM/DB/Secrets Manager credentials, `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` unset while `ECS_CONTAINER_METADATA_URI_V4` serves non-secret metadata only, Route 53 Resolver DNS Firewall filtering `AmazonProvidedDNS` alongside restrictive SG egress allowlisting and no-NAT/no-IGW routing, scoped Fargate 1.4+ `ecr.api`/`ecr.dkr`/`logs`/`s3` VPC endpoints for zero-NAT private subnets, private VPC SG-to-SG brokered snapshot/result transfer using the task-specific `BrokerAuthProtocol` bootstrap and mutual-authentication protocol (zero reusable bearer tokens in ECS `containerOverrides`, identity bound to `taskId`/`organizationId`/`workloadType`/permitted operations, short-lived credentials, atomic replay prevention, and revocation, with live ECS `RunTask`/`ecs:DescribeTasks` and CloudTrail exposure validation deferred until after Global Step 96) and SHA-256 verification, RDS PostgreSQL 18 Multi-AZ + Read Replica, ElastiCache Valkey Multi-AZ, S3 Versioning/SSE-KMS/Object Lock/CRR, AWS KMS envelope encryption, Secrets Manager + IAM Task Roles for non-analysis services, Terraform IaC, and OTel Collector -> Grafana Cloud + PagerDuty). Established the **$195.00** AWS credit ceiling (**$156.00** planned validation budget, **$39.00** protected reserve; **$35.90** line-item active spend + **$74.10** idle/debugging buffer = **$110.00** planned validation total, leaving **$46.00** unused headroom), service-by-service AWS Free Plan vs. Paid Plan eligibility matrix (marking account-dependent items as `Owner verification required`), line-item monthly production cost models (**~$224.73/mo** ARM / **~$231.93/mo** x86 in `us-east-1` vs. **~$260.74/mo** in `ap-south-1` for Small Initial Prod), `/livez` vs. `/readyz` health-check contract, and updated Global Steps 80–91 with per-step cost controls. No AWS resources were provisioned, no Paid Plan upgrades were made, and all 7 P0 blockers remain open pending completion of all 96 Global Steps and the deferred Post-Step-96 AWS Phase.

---

## Global Step 80: Production IaC, IAM & Network Policy Definitions (Pre-AWS Static Validation Only)

- **Scope & Artifacts:** Authored reusable Terraform modules (`infra/versions.tf`, `infra/README.md`, `infra/modules/{network,iam,ecr,database,cache,storage,edge}/`), separate `infra/envs/staging/` and `infra/envs/production/` compositions (placeholder `terraform.tfvars.example` only), and fail-closed `scripts/teardown-staging.ps1` (`$0.00` AWS spend; `ADR-027` 23 decisions preserved as `Proposed`).
- **Network & Sandbox Isolation:** Isolated `public`, `app`, `analysis`, and `db` subnets/route tables (no NAT and no IGW on `analysis` or `db`), removed default allow-all outbound rules on `analysis` SGs (permitting only Broker TCP `8443`, `ecr.api`/`ecr.dkr`/`logs` Interface Endpoints TCP `443`, and explicit regional S3 prefix list TCP `443`), configured S3 Gateway Endpoint policy (`prod-<region>-starport-layer-bucket/*` + Fluxora buckets), and enabled fail-closed Route 53 Resolver DNS Firewall (`AmazonProvidedDNS` filtering; direct-IP/DoH blocked by SG allowlist + no-NAT routing).
- **IAM & Data/Edge Definitions:** Confused-deputy-protected ECS execution/task roles (`api`, `trusted_workers`, `broker`) with zero `taskRoleArn` and a dedicated `analysis_execution` role (no Secrets Manager/KMS) for `analysis`; Broker `ecs:DescribeTasks` scoped to `arn:aws:ecs:<region>:<account>:task/<cluster>/*` + `ecs:cluster` condition (retaining `*` only for `ecr:GetAuthorizationToken` per AWS ECR Service Authorization Reference and `logs:DescribeLogGroups` in an isolated VPC Flow Logs statement per AWS CloudWatch Logs Service Authorization Reference, while `logs:DescribeLogStreams` is scoped to `aws_cloudwatch_log_group.flow_logs.arn` and `CreateLogStream`/`PutLogEvents` are scoped to `:log-stream:*`); RDS PostgreSQL 18 (`db_engine_version = "18.7"`, `rds.force_ssl = 1`, KMS external ARN, Multi-AZ + deletion-protected read replica in prod; Enhanced Monitoring deferred to Step 86), ElastiCache Valkey (`cache_engine_version = "8.1"`, `valkey8`; `8.2` assessed as compatible `valkey8` minor upgrade; `9.1`/`valkey9` not introduced without app compatibility; TLS + KMS + prod Multi-AZ failover), private S3 buckets (CMK `aws:kms` in prod; versioning/Object Lock/CRR deferred to Step 87; access logs/notifications to Steps 86–87), and internet-facing ALB (HTTP `301` -> HTTPS TLS 1.3; access logs deferred to Step 86) + Regional WAFv2 (`AWSManagedRulesKnownBadInputsRuleSet` + KMS-wired `waf_logs`). Exact RDS/Valkey minor versions must be reverified post-Step-96 before provisioning.
- **Static Validation & Final Acceptance (`[x]` Passed; Production Readiness `false`):** `terraform fmt -check -recursive infra/` (`Terraform v1.17.3`), `terraform validate` (`staging` & `production`), `.terraform.lock.hcl` (`windows_amd64` + `linux_amd64`, `hashicorp/aws v5.100.0`), `scripts/teardown-staging.ps1` (fixed `$PSScriptRoot` default in `param()` body; AST parse `0` errors; preview mode local-only `exit 0`; `-Execute` / production guards fail-closed `exit 1`), and `git diff --check` **passed**. CloudWatch Logs IAM policies (`trusted_execution`, `analysis_execution`, `flow_logs_permissions`, `logs_endpoint`) are narrowed to explicit service/VPC log groups and `:log-stream:*`. Machine-readable raw scanner outputs and 59 individual triage records (`original_severity: null` preserved for Checkov) are exported in `infra/evidence/`: `checkov` (`3.4.15`) reported `488 passed, 30 failed, 0 skipped` (`0` unresolved High/Critical Step 80 defects; `CKV_AWS_356` High resolved in Step 80; `CKV2_AWS_5` has 3 verified cross-module false positives [`alb`, `database`, `cache`] and 5 deferred to **Steps 81–82**; `CKV_AWS_21`/`144`/`CKV2_AWS_61` deferred to **Step 87**; `CKV_AWS_118`/`91`/`18`/`CKV2_AWS_62` deferred to **Steps 86–87**; `CKV_AWS_378` tracked to **Step 84**/Post-Step-96; staging cost defaults to Post-Step-96; `CKV_AWS_260`/`CKV2_AWS_76` intentional/mitigated). `tfsec` (`v1.28.14`, SHA256-verified) reported `14` findings in `staging` and `12` in `production` (all 6 `HIGH` findings independently assessed as `Info`), while `tfsec infra/ --force-all-dirs` **failed with panic** (`panic: value is unknown` in `defsec v0.84.1` on standalone `modules/storage`). Production readiness remains `false` pending Steps 81–96 and Post-Step-96 AWS provisioning.
- **Learning & Archive Records:** [`learning/implementations/phase-12/step-80-production-iac-iam-network-policy-definitions.md`](../learning/implementations/phase-12/step-80-production-iac-iam-network-policy-definitions.md), [`learning/notes/80. Production IaC, IAM & Network Policy Definitions.md`](../learning/notes/80.%20Production%20IaC,%20IAM%20&%20Network%20Policy%20Definitions.md), [`learning/interviews/80. Step 80 Production IaC, IAM & Network Policy Definitions Interview CheatSheet.md`](../learning/interviews/80.%20Step%2080%20Production%20IaC,%20IAM%20&%20Network%20Policy%20Definitions%20Interview%20CheatSheet.md), [`prompts/cursor or gemini/phase-12/phase-12-step-80-archive.md`](../prompts/cursor%20or%20gemini/phase-12/phase-12-step-80-archive.md).

---

## Global Step 81: Production Containerization, Local Image Security & Next.js Security Configuration

- **Scope & Artifacts (`$0.00` AWS Spend):**
  - Root `.dockerignore` excluding `.git`, `node_modules`, `.pnpm-store`, `.next`/`dist`/`build`/`coverage`, `.env`/`.env.*` (preserving `.env.example`), `*.pem`/`*.key`, `infra/`, `docs/`, `learning/`, `prompts/`, `fixtures/`, `scripts/`, and test files while keeping workspace manifests, `pnpm-lock.yaml`, and source trees intact.
  - **Base Image Pinning & CVE-2026-124747 Remediation (`apps/api/Dockerfile`, `apps/web/Dockerfile`, `apps/workers/Dockerfile`):**
    - *Affected CVE & Packages:* `CVE-2026-124747` in Alpine `3.25.1` affecting `busybox`, `busybox-binsh`, and `ssl_client` (`1.38.0-r9`, fixed in `1.38.0-r12`).
    - *Chosen Remediation & Base Digest Retention:* Inspected `node:24-alpine` and `node:24-alpine3.25` via `docker buildx imagetools inspect`; both still resolve to `sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f` (built `2026-12-16T02:46:13Z`) with `1.38.0-r9`. Retained the pinned base digest `sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f` and added a targeted `RUN apk add --no-cache --upgrade busybox busybox-binsh ssl_client` in each Dockerfile's shared `base` stage rather than running a broad `apk upgrade` or reverting to a mutable tag.
    - *Final Installed Versions:* Verified `busybox-1.38.0-r13`, `busybox-binsh-1.38.0-r13`, and `ssl_client-1.38.0-r13` in all four final images (`fluxora-api:step81`, `fluxora-web:step81`, `fluxora-analysis-sandbox:step81`, `fluxora-workers:step81`).
    - *Reproducibility Implications:* The base OS/Node layers remain pinned by multi-arch index digest (`node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f`), and application dependencies are pinned via `pnpm-lock.yaml` (`--frozen-lockfile`). However, the targeted `apk add --no-cache --upgrade` introduces a build-time dependency on Alpine `v3.25/main` (`cdn.alpinelinux.org`) for those three packages (`--no-cache` builds resolve the latest `v3.25/main` BusyBox revision dynamically at build time if `-r13` is later superseded, avoiding breakage from exact revision pinning while keeping all other base packages untouched; once `node:24-alpine` publishes a new official digest with `>= 1.38.0-r12`, the `apk` step can be removed). Consequently, these builds provide digest-pinned base identity and lockfile-pinned application dependencies rather than full bit-for-bit build reproducibility (which is not required by Step 81).
  - `apps/api/Dockerfile`: Multi-stage `node:24-alpine` build (`base` -> `deps` with `corepack prepare pnpm@10.34.5` & `pnpm install --frozen-lockfile --prod --filter @fluxora/api...` -> `runner` stripping `npm`/`npx`/`corepack`, creating `fluxora` UID/GID `10001`, setting `/app` to `root:root` with `a+rX` so `fluxora` has read/execute access without general write access to root-owned application files, and preserving `node --experimental-strip-types --import ./src/telemetry.ts src/server.ts`).
  - `apps/workers/Dockerfile`: Multi-stage `node:24-alpine` build (`base` -> `deps` with `pnpm install --frozen-lockfile --prod --filter @fluxora/workers...`) with two distinct runtime targets:
    1. `analysis-sandbox`: **Dependency-isolated, non-root image target (`UID/GID 10001`) for untrusted Phase 3 static analysis** (`ENTRYPOINT ["node", "--experimental-strip-types", "src/analyze/sandbox-worker.ts"]`).
       - *Implemented in Step 81 (image-level dependency reduction):* Separate `analysis-sandbox` Docker build target, non-root execution as `fluxora` UID/GID `10001` (with `root:root` `/app` and `a+rX` permissions), reduced runtime dependency set, and exclusion of database (`@fluxora/db`), infrastructure (`@fluxora/infrastructure`), observability (`@fluxora/observability`), telemetry, AI, and worker-runner modules as documented and verified.
       - *Not established merely by building this image (runtime-enforced controls belonging to Step 82 remediation work):* Network isolation, read-only container root filesystem (`--read-only`), dropped Linux capabilities, `no-new-privileges`, CPU/memory/process limits, and kernel or orchestrator-enforced sandbox isolation.
    2. `workers` (default target): Trusted non-root (`10001:10001`) worker runtime preserving OpenTelemetry initialization (`CMD ["node", "--experimental-strip-types", "--import", "./src/telemetry.ts", "src/run.ts"]`).
  - `apps/web/Dockerfile` & `apps/web/next.config.ts` (`apps/web/src/security/headers.ts`, `apps/web/src/security/headers.test.ts`): Enables `output: "standalone"` with monorepo `outputFileTracingRoot`, builds with `pnpm --filter @fluxora/web build`, copies `.next/standalone` and `.next/static` into a non-root (`10001:10001`) `node:24-alpine` runner where `/app` is `root:root`-owned (`chmod -R a+rX /app`) and `fluxora:fluxora` is explicitly granted write access to `/app/apps/web/.next/cache` (these are image filesystem ownership/permission controls and do not prove the container root filesystem is mounted read-only via `--read-only` at runtime; API and Web `/app` permissions are likewise image-level filesystem controls rather than runtime `--read-only` enforcement). Upgrades `next` (`16.5.2`) and `sharp` (`0.35.6`), and configures `Content-Security-Policy` (no `unsafe-eval`, no broad wildcards, explicit Clerk/Turnstile/API origins, documented `unsafe-inline` for Next.js App Router hydration & React Flow/Clerk inline styles), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and HTTPS-gated `Strict-Transport-Security: max-age=31536000` (without `includeSubDomains`/`preload` and omitted on local HTTP). Also adds `@fluxora/evidence` (`packages/evidence`), `projection.ts`, `analysis.ts`, and `tar@^8.1.9` (`package-snapshot.ts`) to decouple `analysis-sandbox` from `@fluxora/db`.
- **Verification Status (`[x]` — Local Builds, Security Headers & Trivy Scans Passed in WSL; Live Multi-Service Runtime & Post-Step-96 AWS Deferred):**
  - **Passed locally & in Ubuntu 24.04.1 WSL:** `pnpm build`, `pnpm lint`, `pnpm lint:evidence`, `pnpm typecheck`, `@fluxora/web` Vitest suite (`21` files, `330` tests including `src/security/headers.test.ts`), sequential `docker build` for all four images (`fluxora-api:step81`, `fluxora-web:step81`, `fluxora-workers:step81`, `fluxora-analysis-sandbox:step81`), non-root `fluxora` (`UID 10001` / `GID 10001`), zero `.env*` files, and final-image `busybox-1.38.0-r13` / `busybox-binsh-1.38.0-r13` / `ssl_client-1.38.0-r13` verification across all four images, in-image `next@16.5.2`/`sharp@0.35.6` verification (noting Yarn `v1.22.22` remains in `node:24-alpine` base), `fluxora-web:step81` smoke test on `127.0.0.1:3100/login` (with dummy Clerk env returning `HTTP/1.1 307 Temporary Redirect` -> `/sign-in` with CSP/security headers; without Clerk env it returns `500`; real Clerk auth not verified), `analysis-sandbox` representative `stdin`/`stdout` smoke test (`{"ok":true,...}` on synthetic TS input; does not prove unsupported languages), and Trivy `0.77.0` (vuln DB `2026-12-18`) `HIGH,CRITICAL` (`--scanners vuln --exit-code 1`: `0` findings, `CVE-2026-124747` resolved) + secret (`--scanners secret --exit-code 1`: `0` findings) scans across all four images (within selected severity/pattern scope).
  - **Deferred / Not Runtime-Verified (Explicitly Out of Step 81 Scope):** Full live boot of `api` and `workers` against RDS PostgreSQL, Valkey/Redis, S3, and real Clerk authentication; runtime kernel/orchestrator sandbox isolation flags (Step 82); and AWS ECR push / ECS Fargate deployment (Post-Step-96, `$0.00` AWS spend). Step 81 is marked `[x]` with all mandatory local acceptance criteria satisfied.
- **Learning & Archive Records:** [`learning/implementations/phase-12/step-81-production-containerization-and-nextjs-security.md`](../learning/implementations/phase-12/step-81-production-containerization-and-nextjs-security.md), [`learning/notes/81. Production Containerization and Next.js Security.md`](../learning/notes/81.%20Production%20Containerization%20and%20Next.js%20Security.md), [`learning/interviews/81. Step 81 Production Containerization and Next.js Security Interview CheatSheet.md`](../learning/interviews/81.%20Step%2081%20Production%20Containerization%20and%20Next.js%20Security%20Interview%20CheatSheet.md), [`prompts/cursor or gemini/phase-12/phase-12-step-81-archive.md`](../prompts/cursor%20or%20gemini/phase-12/phase-12-step-81-archive.md).

---

## Global Step 82: Secure Broker/Task Authentication & Untrusted Analysis Workload Isolation (Remediation A + B)

- **Remediation A — Worker Pool Separation, Database Role Isolation & `BrokerAuthProtocol` (`$0.00` AWS Spend):**
  - Split worker pools via `FLUXORA_WORKER_POOL` (`ingest`, `analysis`, `impact`, `simulation`, `ai`) in `apps/workers/src/pools.ts`, failing closed on unknown values and requiring explicit configuration in `NODE_ENV=production`. The `simulation` pool intentionally has an empty permitted job-type list (`[]`, failing closed in `fluxora_claim_next_job_for_types`) because deterministic scenario simulation executes synchronously inside `apps/api/src/http/simulation.ts` (`executeSimulation`), while asynchronous LLM narration (`simulation.narration`) is assigned to the `ai` pool.
  - Added `packages/db/migrations/0042_worker_pool_isolation_and_scoped_broker_revocation.sql` and `0043_worker_pool_login_and_legacy_role_retirement.sql`, and updated `packages/db/src/config.ts` (`getWorkerPoolDatabaseUrl`, `verifyWorkerDatabaseIdentity`), `packages/db/src/tenant.ts` (`localDatabaseRole`), and `apps/workers/src/run.ts` (`loadWorkerPool`). Five distinct least-privilege PostgreSQL `LOGIN NOINHERIT` identities (`fluxora_worker_ingest`, `fluxora_worker_analysis`, `fluxora_worker_impact`, `fluxora_worker_simulation`, `fluxora_worker_ai`) replace the retired shared `fluxora_worker` runtime identity (`NOLOGIN NOINHERIT`, with `EXECUTE` revoked from `fluxora_claim_next_job`, `fluxora_claim_next_job_for_types`, and all broker auth functions) with zero membership in `fluxora_queue`, `fluxora_worker`, or any other pool role. Each pool requires `FLUXORA_WORKER_POOL` and its dedicated `WORKER_<POOL>_DATABASE_URL` (`WORKER_INGEST_DATABASE_URL`, `WORKER_ANALYSIS_DATABASE_URL`, `WORKER_IMPACT_DATABASE_URL`, `WORKER_SIMULATION_DATABASE_URL`, `WORKER_AI_DATABASE_URL`) at worker runtime startup with zero `WORKER_DATABASE_URL`/`DATABASE_URL` fallback, and `verifyWorkerDatabaseIdentity` enforces `session_user = current_user = expectedRole`, `LOGIN`, `NOINHERIT`, and zero cross-pool/legacy/queue memberships. Local passwords are provisioned interactively via `psql` (`\password <role>`) and never embedded in migrations or Git; live AWS Secrets Manager/RDS credentials remain deferred to Post-Step-96 (`$0.00` AWS spend).
  - Updated `fluxora_claim_next_job_for_types` (`0040`, `0042`, `0043`) to enforce pool-to-job-type authorization inside PostgreSQL using the authenticated session identity and fail closed with SQLSTATE `42501` for both unauthorized job types and unrecognized caller identities (removing the generic `ELSE` fallback), while withholding legacy `fluxora_claim_next_job` from all five pool roles.
  - Added `packages/db/migrations/0044_worker_pool_lifecycle_authorization.sql`, `packages/db/migrations/0045_strict_worker_lifecycle_identity.sql`, and `packages/db/migrations/0046_lifecycle_resolver_internal_only.sql`: previously `fluxora_complete_job`, `fluxora_fail_job`, `fluxora_retry_failed_job`, and `fluxora_renew_job_lease` relied only on caller-supplied `p_worker_id` and did not verify the authenticated database identity against the target job's `type`. Inside `SECURITY DEFINER` functions (`OWNER TO fluxora_queue`), `current_user` resolves to `fluxora_queue` rather than the caller; migration `0044` introduced `fluxora_resolve_lifecycle_caller_authorization()`, migration `0045` hardened it to derive caller identity **exclusively** from authenticated PostgreSQL `session_user` (removing both the unrestricted `fluxora_rls_test` bypass and the `current_setting('role', true)` `SET ROLE` fallback, revoking lifecycle `EXECUTE` from `fluxora_rls_test`, `fluxora_worker`, and `PUBLIC`, locking the target `jobs` row with `FOR UPDATE`, and enforcing the pool-to-job-type allowlist before and inside `UPDATE`), and migration `0046` revoked direct `EXECUTE` on the internal resolver `fluxora_resolve_lifecycle_caller_authorization()` from all five worker pool roles because nested `SECURITY DEFINER` calls from the four `fluxora_queue`-owned lifecycle functions execute as `fluxora_queue` while preserving `session_user` across the call boundary. In `packages/db/src/repositories/worker-pool-lifecycle-auth.test.ts`, tests now: (a) verify configured URL usernames and run a cryptographic per-run database marker handshake (`fluxora_test_cluster_identity_marker`) across all five worker `LOGIN` connections to prove they reach the same disposable PostgreSQL cluster and database as `MIGRATOR_DATABASE_URL` (database-name rewriting alone only changes the URL path and cannot detect a different host/cluster with a same-named database); (b) audit all five pool `LOGIN` roles and `fluxora_rls_test` against `rolsuper`, `rolcreatedb`, `rolcreaterole`, `rolreplication`, `rolbypassrls`, and the full recursive `pg_auth_members` / `SET ROLE` graph; (c) assert complete `JobSnapshot` equality (`id`, `type`, and all state fields) after every single rejected operation; (d) require resolver-level error messages (not generic `42501` ACL denials) for all `112` cross-pool rejections; and (e) guarantee immediate cleanup protection for temporary roles (`unknown`, `fluxora_rls_test`, and legacy memberships) without masking primary failures (`AggregateError`). Note: local PostgreSQL checks do not prove hardware attestation or independent container identity verification.
  - Added `packages/db/migrations/0047_fluxora_app_least_privilege_grants.sql`, `packages/db/migrations/0048_worker_analysis_events_grant.sql`, and `packages/db/migrations/0049_worker_analysis_events_update_rls.sql`: `0047` establishes explicit least-privilege table grants for `fluxora_app` (`SELECT` on read-only core/worker tables, `SELECT, INSERT, UPDATE` on API-managed tables including `simulation_results` for `executeSimulation`'s `ON CONFLICT DO UPDATE` path in `POST /api/v1/scenarios/:id/run`, `SELECT, INSERT` on `jobs`, and zero access to internal auth/migration tables while preserving `FORCE ROW LEVEL SECURITY` and `scenarios` without `DELETE` since `deleteScenario` has no production route); `0048` grants `SELECT, INSERT, UPDATE` on `public.events` and `EXECUTE` on `public.fluxora_notify_event()` to `fluxora_worker_analysis` for `persistGraphBuildTx`; and `0049` adds a forward-only tenant-scoped `UPDATE` RLS policy (`events_worker_analysis_update ON public.events FOR UPDATE TO fluxora_worker_analysis USING (organization_id = public.fluxora_current_org_id()) WITH CHECK (organization_id = public.fluxora_current_org_id())`) so `createEventClient`'s idempotent `ON CONFLICT DO UPDATE` passes `FORCE ROW LEVEL SECURITY` without opening `PUBLIC` or cross-tenant updates. Also added immediate stderr-tail V8 fatal OOM classification (`unsafe_archive`) in `apps/workers/src/analyze/sandbox.ts` so Linux/WSL crash-dump delays do not misclassify heap exhaustion as a retryable `timeout`.
  - Implemented `BrokerAuthProtocol` (`apps/workers/src/analyze/broker-auth.ts`) replacing obsolete `FLUXORA_TASK_TOKEN` env overrides (`assertNoObsoleteTaskTokenEnv`) with Ed25519 broker signatures + ephemeral per-task HMAC-SHA256 `proofKeyB64` delivered exclusively over private `stdin`, bound to `(organizationId, taskId, workloadType, permittedOperations, workerId, audience, nonce, brokerChallenge)`, and backed by `packages/db/migrations/0041_broker_auth_tokens.sql` + `0042` (`public.broker_task_authorizations` with `FORCE ROW LEVEL SECURITY` and `PostgresBrokerAuthStore` atomic `FOR UPDATE` replay prevention and 5-arg tenant/task/workload/worker-scoped revocation restricted exclusively to `fluxora_worker_analysis`). Note: HMAC proof-of-possession proves key possession by the workload that received `stdin`, not independent hardware/cloud container attestation.
  - Added best-effort scoped revocation of unconsumed authorizations on container failure, timeout, cancellation, or malformed output in `runIsolatedPhase3Analysis` (`apps/workers/src/analyze/sandbox.ts`), preserving original errors and never logging credential material.
- **Remediation B — OS-Isolated Analysis Container Execution:**
  - Implemented `DockerContainerRuntime` (`apps/workers/src/analyze/container-runtime.ts`) and updated `apps/workers/src/analyze/sandbox.ts`, `sandbox-worker.ts`, and `apps/workers/Dockerfile` (`analysis-sandbox` target rebuilt as `fluxora-analysis-sandbox:step81` including `broker-auth.ts`).
  - Enforces `--user 10001:10001`, `--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`, `--tmpfs /tmp/analysis:rw,noexec,nosuid,nodev,size=64m`, `--cpus`, `--memory`, `--memory-swap`, `--pids-limit`, `<= 16 MiB` streaming stdout cap, `docker inspect` pre-execution verification (`verifyDockerInspectPayload`) before sending repository data, and fail-closed `NODE_ENV=production` guards (no subprocess fallback, no `FLUXORA_ISOLATION_VERIFIED=true` bypass).
  - Local WSL Docker adversarial tests (`sandbox-pentest.test.ts`), `broker-auth.test.ts`, and `pools.test.ts` verified application and local container controls; live ECS Fargate Firecracker microVM, VPC SG, and Route 53 DNS Firewall validation remain deferred to Post-Step-96 AWS deployment.
  - Added `packages/db/src/testing/test-database.ts` reusable isolated integration-test lifecycle (`setupIsolatedTestDatabase()`, `cleanupOrphanTestDatabases()`, `generateIsolatedTestDatabaseName()`, `derivePoolTestDatabaseUrl()`): generates a unique `fluxora_it_YYYYMMDD_<12hex>` database per suite invocation, validates PostgreSQL identifiers and approved local hosts, holds a deterministic session-level advisory lock (`deriveDatabaseLockKeys`) for the run's lifetime, writes a versioned `public.fluxora_test_db_ownership` marker (`run_marker`), derives pool-specific `WORKER_<POOL>_DATABASE_URL` and `DATABASE_URL` (`fluxora_app`) connections without `WORKER_DATABASE_URL` or `MIGRATOR_DATABASE_URL` fallback, verifies live `current_database()`, `session_user`, `current_user`, and `run_marker` across all required connections, drops only its own database on teardown without `WITH (FORCE)` (reporting errors via `AggregateError`), and safely cleans up orphaned `fluxora_it_*` databases (only when both the `fluxora_it_` prefix and `fluxora_test_db_ownership` marker match, no advisory lock is held, and `pg_stat_activity` shows zero active connections—never touching `fluxora_dev`, `fluxora_queue_test`, `fluxora_step72_bench_test`, `fluxora_step82_role_audit`, `nimphy_dev`, or `nimphy_e2e`). Migrated `apps/workers/src/analyze/analyze-e2e.integration.test.ts` and `apps/workers/src/lease-renewal.integration.test.ts` off `prepareBenchDatabase()` (`fluxora_step72_bench_test` remains intentionally separate for Step 72 benchmarks), eliminating cross-run stale job contamination (`invalid_ref` / stale `telemetry.enrich` claims).
- **Verification Status (`[x]` — Local/Application, PostgreSQL Direct LOGIN & WSL Docker Verification Passed; Live AWS/RDS/Fargate Deferred to Post-Step-96):** `pnpm --filter @fluxora/db test` (`42` files, `564/564` tests, `0` skipped, including `src/testing/test-database.test.ts` `13/13`, `src/repositories/job-queue-rls.test.ts` `40/40`, `src/repositories/worker-pool-lifecycle-auth.test.ts` `7/7`, and `src/repositories/broker-auth.test.ts` `12/12`), `pnpm --filter @fluxora/workers test` (`61` files, `717/717` tests, `0` skipped, including `src/analyze/broker-auth.test.ts`, `src/analyze/sandbox-pentest.test.ts` `29/29` with live `fluxora-analysis-sandbox:step81` Docker verification, `src/worker-identity.test.ts`, `src/lease-renewal.integration.test.ts` `6/6`, and `src/analyze/analyze-e2e.integration.test.ts` `10/10`), `pnpm typecheck`, `pnpm lint`, `pnpm lint:evidence`, and `git diff --check`. Live RDS migrations, ECS Fargate Firecracker microVM isolation, VPC SG egress allowlisting, Route 53 DNS Firewall, and live AWS Secrets Manager credential provisioning remain deferred to the Post-Step-96 AWS Phase.
- **Learning & Archive Records:** [`learning/implementations/phase-12/step-82-secure-broker-auth-and-workload-isolation.md`](../learning/implementations/phase-12/step-82-secure-broker-auth-and-workload-isolation.md), [`learning/notes/82. Secure Broker Authentication and Workload Isolation.md`](../learning/notes/82.%20Secure%20Broker%20Authentication%20and%20Workload%20Isolation.md), [`learning/interviews/82. Step 82 Secure Broker Authentication and Workload Isolation Interview CheatSheet.md`](../learning/interviews/82.%20Step%2082%20Secure%20Broker%20Authentication%20and%20Workload%20Isolation%20Interview%20CheatSheet.md), [`prompts/cursor or gemini/phase-12/phase-12-step-82-archive.md`](../prompts/cursor%20or%20gemini/phase-12/phase-12-step-82-archive.md).

### Global Step 83 — Remediation C: Envelope Encryption Interface, Local Test Provider & Secrets Client Wiring (Pre-AWS)

- **Cloud-Independent KMS & Envelope Encryption (`packages/infrastructure/src/kms/`):**
  - `types.ts`, `aad.ts`, `envelope.ts`: Provider-neutral `KeyProvider` contract and `EnvelopeEncryptor` using `node:crypto` AES-256-GCM (`kms:v1:<header>.<encryptedDek>.<iv>.<tag>.<ciphertext>`), per-operation 32-byte DEKs, fresh 12-byte random IVs, canonical AAD (`["fluxora:aad:v1", organizationId, resourceType, purpose, keyVersion]`), and `fill(0)` DEK zeroing in `finally` blocks.
  - `local-test-key-provider.ts`: `LocalTestKeyProvider` using explicitly supplied 256-bit test key material, refusing `process.env.NODE_ENV === "production"` (`ProductionSecurityError`) on construction and every key operation with zero caller-supplied `nodeEnv` override and no static fallbacks; explicitly scoped as local verification, not proof of AWS KMS integration.
  - `authorization.ts`, `bootstrap.ts`, `index.ts` & `package.json`: Default-deny `authorizeKeyOperation` and `AuthorizedKeyProvider` requiring a frozen, unforgeable `TrustedKeyCallerIdentity` and requiring an explicit matching `organizationId` on every tenant-sensitive key operation (`generate_data_key`, `decrypt_data_key`, `encrypt`, `decrypt`, `rotate`) whenever the identity is tenant-bound (retaining `get_key_metadata` exemption); `issueTrustedKeyIdentity`, `createKeyIdentityAuthority`, and `bootstrapTrustedKeyIdentity` are removed from all public exports and `@fluxora/infrastructure/internal/kms-bootstrap` is removed from `package.json` (`exports` contains only `"."`). Composition roots establish and verify an explicit process-service identity (`FLUXORA_SERVICE_ROLE`) at each executable entrypoint (`apps/api/src/server.ts` -> `establishApiServiceIdentity` for `"api"`, `packages/db/src/cli/rotate-telemetry-keys.ts` `main()` -> `establishRotationCliServiceIdentity` for `"rotation-cli"` only when run as CLI entrypoint, and `apps/workers/src/run.ts` -> `establishWorkerServiceIdentity` for `"worker-<pool>"`). `bootstrapTrustedKeyIdentity` reads `process.env.FLUXORA_SERVICE_ROLE` and `process.env.FLUXORA_WORKER_POOL` directly with zero caller-supplied overrides, failing closed on missing/unknown roles, separating `api`, `rotation-cli`, and `worker-ingest` from each other, unconditionally denying `analysis`/`impact`/`simulation`/`ai` pools, and keeping `organizationId` (tenant identity) strictly distinct from `FLUXORA_SERVICE_ROLE` (service identity). Threat model: defends against forged application-level identities and cross-service/cross-pool escalation; does not defend against arbitrary in-process RCE inside an already-authorized Node.js runtime (all modules in a process share memory and `process.env`), which is why untrusted analysis is isolated in a separate OS container with zero `KeyProvider`/`SecretsClient`.
  - `rotation.ts`: `rotateEnvelope` supporting dry-run, idempotency, safe failure/retry, audit event callbacks, and explicit rejection of legacy `enc:vN:` placeholders.
- **Telemetry Encryption, Rotation CLI & Cryptographic Audit Events (`packages/db/`):**
  - `src/repositories/telemetry.ts`: Added `createEncryptedTelemetrySource`, `updateEncryptedTelemetrySource`, `decryptTelemetrySourceConfig`, and `rotateTelemetrySourceKeysForTenant` preserving `FORCE ROW LEVEL SECURITY` via `withTenant` and keeping `listTelemetrySources` / `getTelemetrySourceById` opaque.
  - `src/repositories/audit-log.ts`: Added `recordCryptoAuditEvent` / `recordCryptoAuditEventTx` (`crypto.encrypt`, `crypto.decrypt`, `crypto.key_access_denied`, `crypto.key_rotation`) with strict non-sensitive metadata.
  - `src/cli/rotate-telemetry-keys.ts`: Tenant-scoped rotation CLI (`--organization-id`, `--dry-run`, `--correlation-id`).
- **`SecretsClient` Bootstrap, Runtime Scoping & `.env` Production Protection:**
  - `packages/infrastructure/src/secrets/bootstrap.ts`, `scoped.ts`, `env.ts` & `cached.ts`: `bootstrapSecretsClient` derives `NODE_ENV`, `FLUXORA_WORKER_POOL`, and `FLUXORA_SERVICE_ROLE` strictly from `process.env` (no caller-supplied overrides), rejects `analysis`/`impact`/`simulation` and unknown/conflicting runtimes (`SecretsAccessDeniedError`), forbids `EnvSecretsProvider` in `NODE_ENV=production` (at both bootstrap and `EnvSecretsProvider` construction), wraps `CachedSecretsClient` in a frozen `ScopedSecretsClient` enforcing per-runtime allowlists (`api`: Clerk + GitHub App/webhook secrets; `worker-ingest`: `GITHUB_APP_PRIVATE_KEY`; `worker-ai`: `ANTHROPIC_API_KEY`; `rotation-cli`: `[]`), and clears cache on `close()`.
  - `apps/api/src/env.ts`, `config.ts`, `auth/clerk.ts`, `github/config.ts`, `http/github-webhooks.ts`, `http/server.ts`, `server.ts` & `apps/workers/src/env.ts`, `github/config.ts`, `ingest/handler.ts`, `pull-request/handler.ts`, `ai/config.ts`, `handlers.ts`, `run.ts`, `shutdown.ts`: Both API and workers skip `.env` when `NODE_ENV=production`, resolve `CLERK_SECRET_KEY`, `ANTHROPIC_API_KEY`, `GITHUB_APP_PRIVATE_KEY`, and `GITHUB_WEBHOOK_SECRET` / `GITHUB_APP_WEBHOOK_SECRET` via scoped `SecretsClient` (`loadGithubAppConfigFromSecrets` / `loadGithubWebhookSecretFromSecrets`) without silent `process.env` or file fallback in production, inject `githubAppConfig` and webhook secret into `createApiServer`, initialize `SecretsClient` only for `ingest` and `ai` worker pools (excluding `analysis`, `impact`, and `simulation`), close `SecretsClient` on graceful shutdown, and reject `SecretsClient`/`githubAppConfig` injection into ineligible pools in `createDefaultJobHandlers`. Live AWS KMS CMK and AWS Secrets Manager calls remain deferred until Step 96.
- **Lease Heartbeat Subpath Isolation & Shutdown Cleanup (`packages/db/src/lease-heartbeat.ts`, `packages/db/package.json`, `apps/workers/src/lease-heartbeat-worker.ts`, `apps/workers/src/worker.ts`, `apps/workers/src/lease-renewal.integration.test.ts`):** Isolated `lease-heartbeat-worker.ts` onto a minimal `@fluxora/db/lease-heartbeat` subpath export (`closePool`, `configurePool`, `JobLeaseLostError`, `renewJobLease`) so worker-thread cold starts under `--experimental-strip-types` do not load the full `@fluxora/db` barrel (25+ repositories and `@fluxora/infrastructure` KMS/Secrets modules, which caused >10s startup timeouts against `DEFAULT_HEARTBEAT_STARTUP_TIMEOUT_MS`); cleared the 2s shutdown fallback timer in `startThreadedHeartbeat` `stop()`; and hardened `lease-renewal.integration.test.ts` with `finally` thread/timer cleanup and explicit `HeartbeatUnavailableError` connection/auth message assertions (rejecting generic startup timeouts).
- **Verification & Pre-Step-96 Boundary (`$0.00` AWS Spend):** `@fluxora/infrastructure` (`3` files, `24/24`), `@fluxora/api` `env-secrets.test.ts` (`3/3`), `@fluxora/workers` (`env-secrets.test.ts`, `ai/config.test.ts`, `ai/factory.test.ts`: `12/12`), `@fluxora/db` (`telemetry.test.ts` `12/12`, `telemetry-encryption.test.ts` `1/1`), `pnpm typecheck`, `pnpm lint`, `pnpm lint:evidence`, and `git diff --check` passed; live AWS KMS CMK and AWS Secrets Manager API calls remain deferred to Post-Step-96.
- **Learning & Archive Records:** [`learning/implementations/phase-12/step-83-envelope-encryption-and-secrets-client.md`](../learning/implementations/phase-12/step-83-envelope-encryption-and-secrets-client.md), [`learning/notes/83. Envelope Encryption and Secrets Client.md`](../learning/notes/83.%20Envelope%20Encryption%20and%20Secrets%20Client.md), [`learning/interviews/83. Step 83 Envelope Encryption and Secrets Client Interview CheatSheet.md`](../learning/interviews/83.%20Step%2083%20Envelope%20Encryption%20and%20Secrets%20Client%20Interview%20CheatSheet.md), [`prompts/cursor or gemini/phase-12/phase-12-step-83-archive.md`](../prompts/cursor%20or%20gemini/phase-12/phase-12-step-83-archive.md).

### Global Step 84 — TLS in Transit & Encryption-at-Rest Enforcement (Pre-AWS Application Guards)

- **Shared Runtime Bootstrap Global TLS Guard (`packages/infrastructure/src/tls.ts`, `index.ts`, `secrets/bootstrap.ts`, `apps/api/src/runtime-identity.ts`, `apps/workers/src/pools.ts`, `packages/observability/src/config.ts`):** `assertProductionTlsEnabled` rejects `NODE_TLS_REJECT_UNAUTHORIZED=0` in `NODE_ENV=production` at every shared runtime bootstrap boundary (`loadObservabilityConfig` before OTel exporters start, `establishApiServiceIdentity`, `establishWorkerServiceIdentity`, and `bootstrapSecretsClient`) before any API or worker network client initializes, in addition to adapter-level checks in PostgreSQL, Redis, and S3.
- **PostgreSQL TLS Enforcement (`packages/db/src/config.ts`, `pool.ts`, `index.ts`, `tls.test.ts`):** `resolvePostgresSslOptions` enforces `rejectUnauthorized: true` and explicit TLS `sslmode` (`require`, `verify-ca`, `verify-full`) in `NODE_ENV=production` across `getDatabaseUrl`, `getReadReplicaDatabaseUrl`, `getWorkerPoolDatabaseUrl`, `createPool`, and `createReadReplicaPool`; loads optional CA bundles (`DATABASE_SSL_CA`, `DATABASE_SSL_CA_PATH`, `PGSSLROOTCERT`); and fails closed without leaking URLs or credentials on `sslmode=disable|allow|prefer|no-verify`, `ssl=false`, `sslrejectunauthorized=false`, `PGSSLMODE=disable`, or `NODE_TLS_REJECT_UNAUTHORIZED=0`. Preserves unencrypted local dev/test connections outside production.
- **Redis TLS Enforcement (`packages/infrastructure/src/redis/node-redis.ts`, `apps/api/src/rate-limit/redis.ts`):** `validateRedisConnectionUrl` and `RedisAdapter` require `rediss://`, `socket: { tls: true, rejectUnauthorized: true }`, and optional CA (`REDIS_TLS_CA`, `REDIS_TLS_CA_PATH`) in `NODE_ENV=production` or when `requireTls: true` (`createApiRedisClient`), rejecting `rejectUnauthorized=false|0` and `NODE_TLS_REJECT_UNAUTHORIZED=0` and redacting URL/credential details in error logs (`{ errorName, errorCode }`).
- **S3 SSE-KMS & Plaintext Fallback Prevention (`packages/infrastructure/src/object-storage/s3.ts`, `filesystem.ts`, `apps/workers/src/ingest/storage-config.ts`):** `S3ObjectStorage` requires `kmsKeyId` and `https://` endpoints in `NODE_ENV=production` (or `requireKms: true`) and sends `ServerSideEncryption: "aws:kms"` + `SSEKMSKeyId` on `PutObjectCommand`; `loadObjectStorageConfig` and `FilesystemObjectStorage` reject `filesystem` storage in `NODE_ENV=production`.
- **OTLP & External-Service TLS (`packages/observability/src/config.ts`, `config.test.ts`, `apps/api/src/github/config.ts`, `apps/workers/src/github/config.ts`):** `loadObservabilityConfig` enforces `https://` for remote OTLP endpoints in `NODE_ENV=production` (permitting `http://` only for explicit `localhost` / `127.0.0.1` / `[::1]` sidecar collectors) and rejects embedded credentials and non-HTTP(S) schemes; `githubApiBaseUrl` requires `https://` when `NODE_ENV=production` (rejecting both loopback and arbitrary non-loopback `http://` URLs while preserving valid GitHub Enterprise HTTPS origins); `AnthropicProviderAdapter` uses the official SDK default HTTPS endpoint.
- **Sensitive Persistence Path Mapping:** `telemetry_sources.connection_config` uses application-level AES-256-GCM envelope encryption (`EnvelopeEncryptor`, `kms:v1:...`); repository snapshots use S3 server-side SSE-KMS (`ServerSideEncryption: "aws:kms"` + `SSEKMSKeyId`, not application-level envelope encryption); `refresh_sessions.token_hash` stores SHA-256 hex digests; GitHub App private keys live in `SecretsClient` (installation tokens are 1h ephemeral); and RDS/ElastiCache encryption at rest is infrastructure-level KMS (Step 80 IaC).
- **Verification & Pre-Step-96 Boundary (`$0.00` AWS Spend):** `@fluxora/observability` (`1` file, `7/7`), `@fluxora/infrastructure` (`3` files, `32/32`), `@fluxora/api` (`22` files, `269/269`), `@fluxora/db` (`43/44` files `569/572` in parallel run; `src/testing/test-database.test.ts` `17/17` standalone without DB contention), `@fluxora/workers` (`62/63` files `726/727`; `src/analyze/sandbox-pentest.test.ts` failed only on missing local/WSL Docker image `fluxora-analysis-sandbox:step81`), `pnpm typecheck`, `pnpm lint`, `pnpm lint:evidence`, and `git diff --check` passed; live Staging RDS/Valkey TLS handshakes and S3 `HeadObject` KMS checks remain deferred to Post-Step-96.
- **Learning & Archive Records:** [`learning/implementations/phase-12/step-84-tls-in-transit-and-encryption-at-rest.md`](../learning/implementations/phase-12/step-84-tls-in-transit-and-encryption-at-rest.md), [`learning/notes/84.%20TLS%20in%20Transit%20and%20Encryption%20at%20Rest.md`](../learning/notes/84.%20TLS%20in%20Transit%20and%20Encryption%20at%20Rest.md), [`learning/interviews/84.%20Step%2084%20TLS%20in%20Transit%20and%20Encryption%20at%20Rest%20Interview%20CheatSheet.md`](../learning/interviews/84.%20Step%2084%20TLS%20in%20Transit%20and%20Encryption%20at%20Rest%20Interview%20CheatSheet.md).

### Global Step 85 — Liveness/Readiness/Dependency Health Checks & Graceful HTTP/WebSocket Drain (Pre-AWS)

- **Read-Replica Lag Health Probe (`packages/db/src/pool.ts`, `pool.test.ts`):** Extended `ReadReplicaHealthStatus` with `inRecovery` and `lagMs` and updated `checkReadReplicaHealth(replicaPool?)` to query `pg_is_in_recovery()` and `pg_last_xact_replay_timestamp()`, reporting non-negative rounded WAL replay lag in milliseconds (`null` when not in recovery) and failing safely (`error.name` only) without leaking connection strings or credentials.
- **API Probe Separation (`apps/api/src/http/server.ts`, `apps/api/src/rate-limit/limiter.ts`, `health-drain.test.ts`):**
  - `GET /livez`: returns `200` (`{ status: "ok", service: "fluxora-api" }`) without querying external dependencies, remaining `200` during graceful drain so orchestrators do not `SIGKILL` draining instances.
  - `GET /readyz`: checks drain state (`503` `{ status: "draining" }` immediately on shutdown), primary PostgreSQL (`SELECT 1`), Redis (`OrganizationRateLimiter.ping()`), S3 (`S3ObjectStorage.exists("__fluxora_readyz_probe__")` when configured, or `"not_configured"`), and non-fatal read-replica lag (`checkReadReplicaHealth()`), with 2000ms bounded timeouts per check and sanitized `"timeout"` / `"unavailable"` failure reasons (zero connection strings, credentials, or stack traces in response bodies or logs).
  - Preserved `GET /healthz` for backward compatibility (now drain-aware).
- **Graceful WebSocket & HTTP Drain (`apps/api/src/ws/server.ts`, `apps/api/src/http/server.ts`, `apps/api/src/shutdown.ts`, `apps/api/src/server.ts`):** Updated `FluxoraWsServer.close({ timeoutMs })` to reject new `upgrade` requests with `503`, stop `PostgresEventListener`, send WebSocket close code `1001` (`"Server shutting down"`) to open clients, and terminate stragglers after the bounded timeout (`5000ms` default). Added `drainApiServer(server, { drainTimeoutMs: 15_000 })` (with `server.closeAllConnections?.()` timeout fallback) and idempotent `createApiShutdownHandler` wired to `SIGINT`/`SIGTERM` in `apps/api/src/server.ts`.
- **Worker Health Probing (`apps/workers/src/health.ts`, `apps/workers/src/run.ts`, `apps/workers/src/shutdown.ts`, `apps/workers/src/health.test.ts`):** Added `resolveWorkerHealthPort` and `startWorkerHealthServer` (enabled when `WORKER_HEALTH_PORT` is set) serving `GET /livez` (`200`) and `GET /readyz` / `GET /healthz` (`200` when `!shutdown.signal.aborted` and primary DB `SELECT 1` succeeds within 2000ms; `503` otherwise without leaking credentials), and wired `closeHealthServer` into `createWorkerShutdownHandler`.
- **Verification & Pre-Step-96 Boundary (`$0.00` AWS Spend):** `@fluxora/db` (`44` files, `575/575`), `@fluxora/api` (`23` files, `274/274`), `@fluxora/workers` (`64` files, `730/730`), `pnpm typecheck`, `pnpm lint`, `pnpm lint:evidence`, and `git diff --check` passed; live Staging ALB target-group health checks, ECS `stopTimeout` rolling-drain tests, and physical RDS standby WAL lag validation remain deferred to Post-Step-96.
- **Learning & Archive Records:** [`learning/implementations/phase-12/step-85-liveness-readiness-and-graceful-drain.md`](../learning/implementations/phase-12/step-85-liveness-readiness-and-graceful-drain.md), [`learning/notes/85.%20Liveness,%20Readiness,%20and%20Graceful%20Drain.md`](../learning/notes/85.%20Liveness,%20Readiness,%20and%20Graceful%20Drain.md), [`learning/interviews/85.%20Step%2085%20Liveness,%20Readiness,%20and%20Graceful%20Drain%20Interview%20CheatSheet.md`](../learning/interviews/85.%20Step%2085%20Liveness,%20Readiness,%20and%20Graceful%20Drain%20Interview%20CheatSheet.md).

### Global Step 86 — Operational Telemetry, OTel Collector Config & Alert Rules (Pre-AWS)

- **Low-Cardinality OTel Instruments (`packages/observability/src/signals.ts`, `signals.test.ts`):** Added bounded operational telemetry instruments and recording helpers without `organizationId` or dynamic paths:
  - HTTP server: `fluxora.http.server.requests` (Counter) and `fluxora.http.server.duration` (Histogram) keyed by `http.route_group`, `http.request.method`, and `http.response.status_class`.
  - Read replica: `fluxora.db.replica.up` (Gauge), `fluxora.db.replica.lag_ms` (Gauge), and `fluxora.db.replica.health_check.latency` (Histogram).
  - Job queue: `fluxora.jobs.queue.depth` (Gauge), `fluxora.jobs.queue.oldest_pending_age` (Gauge), and `fluxora.jobs.queue.monitor.errors` (Counter) keyed by `job.type` and `job.status`.
  - Worker: `fluxora.worker.jobs` (Counter), `fluxora.worker.job.duration` (Histogram), and `fluxora.worker.lease_lost` (Counter) keyed by `job.type`, `worker.pool`, and `job.outcome`.
  - Redis & S3: `fluxora.redis.{operations,operation.latency,errors}` and `fluxora.s3.{operations,operation.latency,errors}` with bounded operation/outcome/error-type labels.
- **API, Worker, DB & Infrastructure Instrumentation:**
  - `apps/api/src/http/server.ts`: Added `classifyHttpRouteGroup(path)` (14 bounded groups) and `res.once("finish", ...)` recording.
  - `packages/db/src/pool.ts`, `packages/db/src/queue-monitor.ts`, `packages/db/migrations/0050_job_queue_metrics_function.sql`: Added `startReadReplicaHealthMonitor` (singleton + overlap guard + `2000ms` bounded probe timeout + `closePool()` cleanup), `fluxora_queue`-owned `SECURITY DEFINER` `public.fluxora_get_job_queue_metrics()` (preserving `FORCE ROW LEVEL SECURITY` on `public.jobs`), and `startJobQueueMonitor` wired into `apps/api/src/server.ts` and `apps/workers/src/run.ts` lifecycles.
  - `apps/workers/src/worker.ts`: Instrumented `JobWorker.executeJob()` outcomes (`completed`, `retried`, `failed`, `lease_lost`, `heartbeat_unavailable`, `completion_error`) and heartbeat lease-loss events while preserving `JobLeaseLostError` abort semantics.
  - `packages/infrastructure/src/object-storage/s3.ts`, `packages/infrastructure/src/redis/node-redis.ts`: Instrumented `S3ObjectStorage` and `RedisAdapter` operations/latency/errors while preserving Step 84 TLS/SSE-KMS enforcement and never logging credentials, keys, or signed URLs.
- **Collector, Grafana Dashboard & Alert Rules (`infra/observability/`, `docs/operations/on-call-alerting.md`):** Authored `otel-collector-config.yaml` (OTLP `:4317`/`:4318`, `memory_limiter`, high-cardinality attribute stripping, Prometheus exporter `:8889` with `add_metric_suffixes: false`), `grafana-dashboard.json` (12 panels), and `alert-rules.yaml` (provisional rules with minimum-sample protections), and updated `docs/operations/on-call-alerting.md` §§3, 5, 7.
- **Pre-Step-96 Boundary (`$0.00` AWS Spend):** Live OTel Collector, Grafana Cloud, and PagerDuty/Opsgenie deployment and live alert-firing verification remain deferred to Post-Step-96.
- **Learning & Archive Records:** [`learning/implementations/phase-12/step-86-operational-telemetry-otel-collector-and-alerts.md`](../learning/implementations/phase-12/step-86-operational-telemetry-otel-collector-and-alerts.md), [`learning/notes/86.%20Operational%20Telemetry,%20OTel%20Collector,%20and%20Alerting.md`](../learning/notes/86.%20Operational%20Telemetry,%20OTel%20Collector,%20and%20Alerting.md), [`learning/interviews/86.%20Step%2086%20Operational%20Telemetry%20and%20Alerting%20Interview%20CheatSheet.md`](../learning/interviews/86.%20Step%2086%20Operational%20Telemetry%20and%20Alerting%20Interview%20CheatSheet.md).

---

## Phase 14 — SaaS Billing & Monetization (Planned Post-Step-96 Workstream)

- **Sequencing & Scope:** Formally documented future workstream (`BILL-01` – `BILL-06`, **not** Global Step numbers; all `Planned (Not Started)`), scheduled **after** completion of Global Step 96 / Phase 13. Does not disrupt Global Steps `81–96` or weaken the `$0.00` pre-Step-96 AWS provisioning boundary. After Global Step 96, local and sandbox billing development may proceed without immediate live AWS deployment; live customer charges remain gated on Phase 12 Production Launch Gates, merchant approval, security verification, and commercial launch approval.
- **Commercial Direction & Payment Strategy (`ADR-028`, `ADR-029`):**
  - **Fluxora SaaS Only:** Charges organizations subscribing to Fluxora (`FORCE ROW LEVEL SECURITY`, `ADMIN_ROLES`, provider-independent domain, server-verified webhook/API state transitions, `SecretsClient`, `audit_log`, OTel observability). Explicitly excludes processing payments for Fluxora's customers, marketplace/escrow/split settlements/payouts, and Nimphy or shared cross-product billing.
  - **India (Investigation):** UPI AutoPay for recurring subscriptions with **Razorpay** as the initial provider candidate (explicitly distinct from static UPI QR payments).
  - **International (Investigation):** **PayPal** recurring subscriptions as the initial provider candidate, subject to a mandatory pre-implementation Indian merchant and API eligibility gate.
- **Workstream Items (`BILL-01` – `BILL-06`):**
  - `BILL-01` Pricing & Commercial Model -> `BILL-02` Billing Domain & Entitlements -> `BILL-03` Payment Provider Architecture -> `BILL-04` Checkout, Recurring Payments & Webhooks -> `BILL-05` Billing Experience & Operations -> `BILL-06` Billing Verification & Commercial Readiness.
- **Canonical Documentation Links:**
  - Roadmap & Workstream Acceptance Criteria: [`docs/architecture/17-implementation-roadmap.md`](architecture/17-implementation-roadmap.md)
  - Product Scope & Unresolved Commercial Decisions: [`docs/architecture/02-product-scope.md`](architecture/02-product-scope.md)
  - Conceptual Billing Domain Schema: [`docs/architecture/06-database-schema.md`](architecture/06-database-schema.md)
  - Planned Billing & Webhook API Boundaries: [`docs/architecture/07-api-architecture.md`](architecture/07-api-architecture.md)
  - Secrets, Webhook Security & Deployment Considerations: [`docs/architecture/13-deployment-architecture.md`](architecture/13-deployment-architecture.md)
  - Architectural & Strategy Decisions (`ADR-028`, `ADR-029`): [`docs/architecture/18-decision-log.md`](architecture/18-decision-log.md)
