import { packageName as dbPackageName } from "@fluxora/db";
import { packageName as sharedTypesPackageName } from "@fluxora/shared-types";

void dbPackageName;
void sharedTypesPackageName;

/** Workspace package identifier. */
export const packageName = "@fluxora/workers" as const;
export * from "./errors.ts";
export * from "./pools.ts";
export * from "./handlers.ts";
export * from "./handlers/test-echo.ts";
export * from "./worker.ts";
export * from "./ingest/handler.ts";
export * from "./ingest/errors.ts";
export * from "./ingest/limits.ts";
export * from "./analyze/analyze.ts";
export * from "./analyze/handler.ts";
export * from "./fixtures/golden.ts";
export * from "./detect/detector.ts";
export * from "./symbols/extractor.ts";
export * from "./modules/graph.ts";
export * from "./routes/detector.ts";
export * from "./events/detector.ts";
export * from "./database/detector.ts";
export * from "./tree-sitter/index.ts";
export * from "./pipeline/phase3.ts";
export * from "./builder/graph-builder.ts";
export * from "./ai/index.ts";
export * from "./simulation/narration-handler.ts";
