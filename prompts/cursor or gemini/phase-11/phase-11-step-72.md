# Phase 11, Step 72: Large-Repository Analysis Load Testing & Capacity Tuning

## Objective

Complete Phase 11, Step 1 of `docs/architecture/17-implementation-roadmap.md`.

Load-test Fluxora's actual repository analysis pipeline against representative, real-world TypeScript/JavaScript repositories (`shadcn-ui/taxonomy` golden fixture, `nestjs/nest`, and `typeorm/typeorm`). Measure throughput, CPU time, memory consumption, stage latency, graph output size, and failure boundaries. Use those measurements to make evidence-based recommendations or narrowly scoped changes to worker sizing and depth/size limits.

## Scope & Constraints

- Inspect existing pipeline, limits, worker model, and architecture docs before editing.
- Use shallow, pinned checkouts in a temporary directory outside the Fluxora repository; never execute benchmark repository scripts or install their dependencies.
- Build a safe, opt-in benchmark harness (`apps/workers/src/benchmarks/`, `bench:analysis`) that processes one repository at a time and enforces configurable file-count, byte, timeout, and RSS guards without silent truncation.
- Keep real-repository benchmarks out of `pnpm test`; add CI-safe unit tests for budget enforcement, ignored file handling, and semantic parity.
- Do not weaken safety limits or introduce autoscaling/new queue infrastructure.
- Update `docs/architecture/15-scaling-strategy.md`, `16-cost-model.md`, `12-testing-strategy.md`, `17-implementation-roadmap.md`, `18-decision-log.md` (ADR-025), and Step 72 learning artifacts.
