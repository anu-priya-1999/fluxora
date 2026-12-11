# Phase 11 — Global Step 77 Prompt Archive

- **Step:** Phase 11, Step 6 (`docs/architecture/17-implementation-roadmap.md`)
- **Objective:**
  1. Audit all existing OpenTelemetry metric declarations and actual runtime call sites.
  2. Resolve the missing `@fluxora/workers` OpenTelemetry SDK bootstrap and graceful shutdown integration.
  3. Formalize `docs/operations/on-call-alerting.md` with an evidence-based metric inventory, severity model, provisional alert matrix, critical runbooks, and explicit observability/alert-delivery coverage gaps.
- **Key Files:**
  - `apps/workers/package.json`
  - `apps/workers/src/{telemetry.ts,shutdown.ts,run.ts,telemetry.test.ts}`
  - `docs/operations/on-call-alerting.md`
  - `docs/architecture/{13-deployment-architecture.md,17-implementation-roadmap.md}`
  - `docs/DESIGN.md`
  - `learning/implementations/phase-11/step-77-on-call-and-alerting-thresholds.md`
  - `learning/notes/77. On-call & Alerting Thresholds.md`
  - `learning/interviews/77. Step 77 On-call & Alerting Thresholds Interview CheatSheet.md`
