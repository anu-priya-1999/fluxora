# Phase 11 — Global Step 76 Prompt Archive

- **Step:** Phase 11, Step 5 (`docs/architecture/17-implementation-roadmap.md`)
- **Base Commit:** `fd88e80` (after Step 75)
- **Objective:**
  1. Per-organization cost visibility (`/api/v1/costs` + `/dashboard/costs`) covering measured LLM spend/tokens, analysis compute duration/estimates, and stored snapshot volume/estimates.
  2. Distributed, fail-closed per-organization API rate limiting backed by shared Redis (`rateLimitKey(organizationId, policy)`).
- **Key Files:**
  - `packages/infrastructure/src/redis/{client.ts,in-memory.ts,node-redis.ts}`
  - `packages/observability/src/signals.ts`
  - `packages/shared-types/src/cost.ts`
  - `packages/db/src/repositories/{cost.ts,cost.test.ts,cost.integration.test.ts}`
  - `apps/workers/src/ai/{orchestrator.ts,simulation-orchestrator.ts,chat/orchestrator.ts}`
  - `apps/api/src/rate-limit/{policy.ts,limiter.ts,redis.ts,rate-limit.test.ts}`
  - `apps/api/src/http/{costs.ts,costs.test.ts,server.ts,chat-query.ts,repositories.ts,graph-query.ts,impact-analysis.ts,simulation.ts,telemetry-ingest.ts}`
  - `apps/api/src/server.ts`
  - `apps/web/src/app/dashboard/{page.tsx,costs/page.tsx}`
  - `apps/web/src/components/costs/{costs-api.ts,costs-api.test.ts,CostDashboard.tsx}`
