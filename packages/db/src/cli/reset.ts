import { fileURLToPath } from "node:url";

import { getMigratorDatabaseUrl } from "../config.ts";
import { closePool, createPool } from "../pool.ts";
import { assertLocalDevelopmentDatabase, loadRootEnvFile } from "./env.ts";
import { seedLocalData } from "./seed.ts";

export async function runResetCli(): Promise<void> {
  loadRootEnvFile();

  const migratorUrl = getMigratorDatabaseUrl();
  assertLocalDevelopmentDatabase(migratorUrl);

  const migratorPool = createPool(migratorUrl);

  try {
    console.log("Resetting local Fluxora data...");

    // Keep the schema and migration history intact. CASCADE clears tenant data
    // and any current/future rows that reference organizations.
    await migratorPool.query("TRUNCATE TABLE oauth_login_states");
    await migratorPool.query("TRUNCATE TABLE organizations CASCADE");

    await seedLocalData();
    console.log("Local data reset and reseeded.");
  } finally {
    await migratorPool.end();
    await closePool();
  }
}

const currentFile = fileURLToPath(import.meta.url);

if (process.argv[1] === currentFile) {
  runResetCli().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
