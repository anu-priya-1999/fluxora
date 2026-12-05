import { fileURLToPath } from "node:url";

import { getMigratorDatabaseUrl } from "../config.ts";
import { runMigrations, type RunMigrationsResult } from "../migrate/runner.ts";
import { createPool } from "../pool.ts";
import { loadRootEnvFile } from "./env.ts";

export async function runMigrateCli(): Promise<RunMigrationsResult> {
  loadRootEnvFile();
  const migratorUrl = getMigratorDatabaseUrl();
  const pool = createPool(migratorUrl);

  try {
    const result = await runMigrations(pool);

    if (result.applied.length === 0) {
      console.log("No pending migrations.");
    } else {
      console.log(
        `Applied migrations:\n${result.applied.map((name) => `  - ${name}`).join("\n")}`,
      );
    }

    return result;
  } finally {
    await pool.end();
  }
}

const currentFile = fileURLToPath(import.meta.url);

if (process.argv[1] === currentFile) {
  runMigrateCli().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
