import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, it } from "vitest";

import { FilesystemObjectStorage } from "../../packages/infrastructure/src/object-storage/filesystem.ts";
import { snapshotObjectKey } from "../../packages/infrastructure/src/object-storage/paths.ts";
import {
  backupSnapshotObjects,
  restoreSnapshotObjects,
  sha256Hex,
  verifyRestoredSnapshotObjects,
} from "./object-storage-dr.ts";
import {
  buildPgCliEnv,
  cleanupProvisionedDrDatabases,
  execPgCli,
  resolveDrDrillOutcome,
  runDrDrill,
  type DrDrillReport,
} from "./drill.ts";
import {
  buildPgDumpArgs,
  buildPgRestoreArgs,
  buildPgRestoreListArgs,
  createTemporaryPgPassFile,
  formatPgPassEntry,
  isApprovedDrDatabaseName,
  quotePgIdentifier,
  redactConnectionUrl,
  validateBackupAndRestoreTargets,
} from "./safety.ts";

const tempDirs: string[] = [];

afterAll(async () => {
  await Promise.all(
    tempDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("DR safety & PostgreSQL command construction", () => {
  it("constructs safe pg_dump, pg_restore --list, and pg_restore arguments without credentials or --clean", () => {
    const src = "postgresql://postgres:secret@localhost:5432/fluxora_dr_source_test";
    const dst = "postgresql://postgres:secret@localhost:5432/fluxora_dr_restore_test";

    const dumpArgs = buildPgDumpArgs(src, "/tmp/backup.dump");
    assert.ok(dumpArgs.includes("--format=custom"));
    assert.ok(dumpArgs.includes("--no-password"));
    assert.ok(dumpArgs.includes("--host"));
    assert.ok(dumpArgs.includes("localhost"));
    assert.ok(dumpArgs.includes("--port"));
    assert.ok(dumpArgs.includes("5432"));
    assert.ok(dumpArgs.includes("--username"));
    assert.ok(dumpArgs.includes("postgres"));
    assert.ok(dumpArgs.includes("--dbname"));
    assert.ok(dumpArgs.includes("fluxora_dr_source_test"));
    assert.ok(dumpArgs.includes("/tmp/backup.dump"));
    assert.equal(dumpArgs.some((arg) => arg.includes("secret")), false);
    assert.equal(dumpArgs.some((arg) => arg.includes("postgresql://")), false);

    const listArgs = buildPgRestoreListArgs("/tmp/backup.dump");
    assert.deepEqual(listArgs, ["--list", "/tmp/backup.dump"]);

    const restoreArgs = buildPgRestoreArgs(dst, "/tmp/backup.dump");
    assert.ok(restoreArgs.includes("--dbname"));
    assert.ok(restoreArgs.includes("fluxora_dr_restore_test"));
    assert.ok(restoreArgs.includes("--exit-on-error"));
    assert.ok(restoreArgs.includes("--no-password"));
    assert.equal(restoreArgs.includes("--clean"), false);
    assert.equal(restoreArgs.includes("--if-exists"), false);
    assert.equal(restoreArgs.some((arg) => arg.includes("secret")), false);
    assert.equal(restoreArgs.some((arg) => arg.includes("postgresql://")), false);
  });

  it("creates and reliably cleans up a temporary PGPASSFILE", async () => {
    const pgPass = await createTemporaryPgPassFile([
      "postgresql://postgres:p%40ss%3Aword@localhost:5432/fluxora_dr_source_test",
      "postgresql://postgres:p%40ss%3Aword@localhost:5432/fluxora_dr_restore_test",
    ]);

    const content = await fs.readFile(pgPass.filePath, "utf8");
    assert.ok(
      content.includes("localhost:5432:fluxora_dr_source_test:postgres:p@ss\\:word"),
    );
    assert.ok(
      content.includes("localhost:5432:fluxora_dr_restore_test:postgres:p@ss\\:word"),
    );

    if (process.platform !== "win32") {
      const stat = await fs.stat(pgPass.filePath);
      assert.equal(stat.mode & 0o777, 0o600);
    }

    await pgPass.cleanup();
    await assert.rejects(() => fs.stat(pgPass.filePath));
  });

  it("rejects fluxora_dev, production, staging, remote hosts, and identical source/restore targets", () => {
    assert.equal(isApprovedDrDatabaseName("fluxora_dr_source_test"), true);
    assert.equal(isApprovedDrDatabaseName("fluxora_dr_restore_test"), true);
    assert.equal(isApprovedDrDatabaseName("fluxora_dev"), false);
    assert.equal(isApprovedDrDatabaseName("fluxora_prod"), false);
    assert.equal(isApprovedDrDatabaseName("fluxora_staging"), false);
    assert.equal(isApprovedDrDatabaseName("postgres"), false);

    assert.throws(
      () =>
        validateBackupAndRestoreTargets(
          "postgresql://postgres:pw@localhost:5432/fluxora_dev",
          "postgresql://postgres:pw@localhost:5432/fluxora_dr_restore_test",
        ),
      /not an approved isolated DR test database name/,
    );

    assert.throws(
      () =>
        validateBackupAndRestoreTargets(
          "postgresql://postgres:pw@localhost:5432/fluxora_dr_source_test",
          "postgresql://postgres:pw@localhost:5432/fluxora_dr_source_test",
        ),
      /same database/,
    );

    assert.throws(
      () =>
        validateBackupAndRestoreTargets(
          "postgresql://postgres:pw@db.prod.example.com:5432/fluxora_dr_source_test",
          "postgresql://postgres:pw@localhost:5432/fluxora_dr_restore_test",
        ),
      /unapproved host/,
    );

    assert.throws(
      () =>
        validateBackupAndRestoreTargets(
          "postgresql://postgres:pw@localhost:5432/fluxora_dr_source_test",
          "postgresql://postgres:pw@localhost:5432/fluxora_dr_restore_test",
          "postgresql://postgres:pw@localhost:5432/fluxora_dr_restore_test",
        ),
      /matches development DATABASE_URL/,
    );
  });

  it("rejects remote or mismatched admin/migrator URLs even when source and restore are local", async () => {
    assert.throws(
      () =>
        validateBackupAndRestoreTargets(
          "postgresql://postgres:pw@localhost:5432/fluxora_dr_source_test",
          "postgresql://postgres:pw@localhost:5432/fluxora_dr_restore_test",
          undefined,
          "postgresql://postgres:pw@db.prod.example.com:5432/fluxora_dev",
        ),
      /unapproved host/,
    );

    assert.throws(
      () =>
        validateBackupAndRestoreTargets(
          "postgresql://postgres:pw@localhost:5432/fluxora_dr_source_test",
          "postgresql://postgres:pw@localhost:5432/fluxora_dr_restore_test",
          undefined,
          "postgresql://postgres:pw@localhost:5433/fluxora_dev",
        ),
      /same approved PostgreSQL server and port/,
    );

    const prevMigrator = process.env.MIGRATOR_DATABASE_URL;
    const prevSrc = process.env.FLUXORA_DR_SOURCE_DATABASE_URL;
    const prevDst = process.env.FLUXORA_DR_RESTORE_DATABASE_URL;
    const prevOptIn = process.env.FLUXORA_DR_OPT_IN;
    try {
      process.env.MIGRATOR_DATABASE_URL =
        "postgresql://postgres:pw@remote-db.internal:5432/fluxora_dev";
      process.env.FLUXORA_DR_SOURCE_DATABASE_URL =
        "postgresql://postgres:pw@localhost:5432/fluxora_dr_source_test";
      process.env.FLUXORA_DR_RESTORE_DATABASE_URL =
        "postgresql://postgres:pw@localhost:5432/fluxora_dr_restore_test";
      process.env.FLUXORA_DR_OPT_IN = "true";

      await assert.rejects(
        () => runDrDrill({ execute: false, dryRun: true, keepArtifacts: false }),
        /unapproved host/,
      );
    } finally {
      if (prevMigrator === undefined) delete process.env.MIGRATOR_DATABASE_URL;
      else process.env.MIGRATOR_DATABASE_URL = prevMigrator;
      if (prevSrc === undefined) delete process.env.FLUXORA_DR_SOURCE_DATABASE_URL;
      else process.env.FLUXORA_DR_SOURCE_DATABASE_URL = prevSrc;
      if (prevDst === undefined) delete process.env.FLUXORA_DR_RESTORE_DATABASE_URL;
      else process.env.FLUXORA_DR_RESTORE_DATABASE_URL = prevDst;
      if (prevOptIn === undefined) delete process.env.FLUXORA_DR_OPT_IN;
      else process.env.FLUXORA_DR_OPT_IN = prevOptIn;
    }
  });

  it("rejects SQL-injection and malformed database identifiers across all helpers", () => {
    const encodedInjection =
      "postgresql://postgres:pw@localhost:5432/fluxora_dr_test%22%3B%20DROP%20DATABASE%20fluxora_dev%3B--";
    assert.equal(isApprovedDrDatabaseName('fluxora_dr_test"; DROP DATABASE fluxora_dev;--'), false);
    assert.equal(isApprovedDrDatabaseName("fluxora_dr_test "), false);
    assert.equal(isApprovedDrDatabaseName("FLUXORA_DR_TEST"), false);
    assert.equal(isApprovedDrDatabaseName(`fluxora_dr_${"a".repeat(60)}`), false);

    assert.throws(() => quotePgIdentifier('fluxora_dr_test";--'), /invalid PostgreSQL identifier|strict PostgreSQL identifier/);
    assert.throws(
      () =>
        validateBackupAndRestoreTargets(
          encodedInjection,
          "postgresql://postgres:pw@localhost:5432/fluxora_dr_restore_test",
        ),
      /not an approved isolated DR test database name/,
    );
    assert.throws(
      () => buildPgDumpArgs(encodedInjection, "/tmp/backup.dump"),
      /refusing pg_dump against non-DR database/,
    );
    assert.throws(
      () => buildPgRestoreArgs(encodedInjection, "/tmp/backup.dump"),
      /refusing pg_restore against non-DR database/,
    );
  });

  it("cleans up only databases actually provisioned during the run", async () => {
    const dropped: string[] = [];
    const createdByRun = new Set<string>(["fluxora_dr_source_test"]);

    const failures = await cleanupProvisionedDrDatabases(createdByRun, async (dbName) => {
      dropped.push(dbName);
    });

    assert.deepEqual(dropped, ["fluxora_dr_source_test"]);
    assert.deepEqual(failures, []);
  });

  it("strips inherited PGPASSWORD while preserving PGPASSFILE and normal env vars for pg_dump and pg_restore", async () => {
    const src = "postgresql://postgres:secret@localhost:5432/fluxora_dr_source_test";
    const dst = "postgresql://postgres:secret@localhost:5432/fluxora_dr_restore_test";
    const pgPass = await createTemporaryPgPassFile([src, dst]);

    try {
      const parentEnv: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        FLUXORA_KEEP_VAR: "preserved",
        PGPASSWORD: "inherited-parent-password",
        PgPassword: "mixed-case-password",
      };

      const capturedCalls: Array<{
        file: string;
        args: string[];
        env: NodeJS.ProcessEnv;
      }> = [];

      const spyExec = async (
        file: string,
        args: string[],
        opts: { env: NodeJS.ProcessEnv },
      ) => {
        capturedCalls.push({ file, args, env: opts.env });
        return { stdout: "", stderr: "" };
      };

      const dumpArgs = buildPgDumpArgs(src, "/tmp/backup.dump");
      const restoreArgs = buildPgRestoreArgs(dst, "/tmp/backup.dump");

      await execPgCli("pg_dump", dumpArgs, pgPass.filePath, [src, dst], {
        baseEnv: parentEnv,
        execFileFn: spyExec,
      });
      await execPgCli("pg_restore", restoreArgs, pgPass.filePath, [src, dst], {
        baseEnv: parentEnv,
        execFileFn: spyExec,
      });

      assert.equal(capturedCalls.length, 2);
      for (const call of capturedCalls) {
        assert.equal("PGPASSWORD" in call.env, false);
        assert.equal("PgPassword" in call.env, false);
        assert.equal(call.env.PGPASSFILE, pgPass.filePath);
        assert.equal(call.env.FLUXORA_KEEP_VAR, "preserved");
        assert.equal(call.env.PATH, process.env.PATH);
        assert.ok(call.args.includes("--no-password"));
        assert.equal(call.args.some((arg) => arg.includes("secret")), false);
      }

      const listEnv = buildPgCliEnv(parentEnv, undefined);
      assert.equal("PGPASSWORD" in listEnv, false);
      assert.equal("PgPassword" in listEnv, false);
      assert.equal(listEnv.FLUXORA_KEEP_VAR, "preserved");
    } finally {
      await pgPass.cleanup();
    }
  });

  it("rejects CR, LF, and NUL control characters in pgpass fields without exposing credentials", () => {
    const secretWithLf = "super%0Asecret";
    const secretWithCr = "super%0Dsecret";
    const secretWithNul = "super%00secret";

    for (const encodedSecret of [secretWithLf, secretWithCr, secretWithNul]) {
      assert.throws(
        () =>
          formatPgPassEntry(
            `postgresql://postgres:${encodedSecret}@localhost:5432/fluxora_dr_source_test`,
          ),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, /disallowed CR, LF, or NUL/);
          assert.equal(error.message.includes("super"), false);
          return true;
        },
      );
    }
  });

  it("surfaces simulated PGPASSFILE removal failures and preserves original drill errors", async () => {
    const pgPass = await createTemporaryPgPassFile(
      ["postgresql://postgres:secret@localhost:5432/fluxora_dr_source_test"],
      {
        rm: async () => {
          throw new Error("EACCES: simulated permission denied removing pgpass");
        },
      },
    );

    await assert.rejects(
      () => pgPass.cleanup(),
      /EACCES: simulated permission denied removing pgpass/,
    );

    // Manually clean up real temp dir since simulated rm prevented deletion
    await fs.rm(path.dirname(pgPass.filePath), { recursive: true, force: true });

    const baseReport: DrDrillReport = {
      status: "passed",
      executedAt: new Date().toISOString(),
      environment: {
        pgDumpVersion: "18.6",
        pgRestoreVersion: "18.6",
        psqlVersion: "18.6",
        sourceDatabase: "fluxora_dr_source_test",
        restoreDatabase: "fluxora_dr_restore_test",
      },
    };

    // Case 1: Drill succeeded, but PGPASSFILE cleanup failed -> must fail visibly
    assert.throws(
      () =>
        resolveDrDrillOutcome(baseReport, undefined, {
          pgPassFileDeleted: false,
          pgPassFileCleanupError: "EACCES: simulated permission denied",
          failedDatabaseDrops: [],
          tempRootDeleted: true,
        }),
      /Temporary PGPASSFILE removal failed: EACCES: simulated permission denied/,
    );

    // Case 2: Drill failed AND cleanup failed -> must preserve both errors
    const originalError = new Error("pg_restore failed: simulated restore error");
    assert.throws(
      () =>
        resolveDrDrillOutcome(undefined, originalError, {
          pgPassFileDeleted: false,
          pgPassFileCleanupError: "EACCES: simulated permission denied",
          failedDatabaseDrops: [
            { dbName: "fluxora_dr_restore_test", error: "database is being accessed" },
          ],
          tempRootDeleted: true,
        }),
      (error: unknown) => {
        assert.ok(error instanceof AggregateError);
        assert.ok(error.errors.includes(originalError));
        assert.match(error.message, /simulated restore error/);
        assert.match(error.message, /Temporary PGPASSFILE removal failed/);
        assert.match(error.message, /fluxora_dr_restore_test/);
        return true;
      },
    );

    // Case 3: Clean success -> report records pgPassFileDeleted: true
    const cleanOutcome = resolveDrDrillOutcome(baseReport, undefined, {
      pgPassFileDeleted: true,
      failedDatabaseDrops: [],
      tempRootDeleted: true,
    });
    assert.equal(cleanOutcome.cleanup?.pgPassFileDeleted, true);
  });

  it("reports failed approved DR database drops without exposing credentials", async () => {
    const createdByRun = new Set<string>([
      "fluxora_dr_source_test",
      "fluxora_dr_restore_test",
    ]);
    const sensitiveUrl =
      "postgresql://postgres:topsecret_pw@localhost:5432/fluxora_dr_restore_test";

    const failures = await cleanupProvisionedDrDatabases(
      createdByRun,
      async (dbName) => {
        if (dbName === "fluxora_dr_restore_test") {
          throw new Error(`Cannot drop ${dbName} using ${sensitiveUrl}`);
        }
      },
      [sensitiveUrl],
    );

    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.dbName, "fluxora_dr_restore_test");
    assert.equal(failures[0]?.error.includes("topsecret_pw"), false);
    assert.ok(failures[0]?.error.includes("fluxora_dr_restore_test"));
  });

  it("redacts credentials from connection URLs", () => {
    const redacted = redactConnectionUrl(
      "postgresql://fluxora_user:supersecret@localhost:5432/fluxora_dr_source_test",
    );
    assert.equal(redacted.includes("supersecret"), false);
    assert.equal(redacted.includes("fluxora_user"), false);
    assert.ok(redacted.includes("fluxora_dr_source_test"));
  });
});

describe("Object-storage DR backup, restore, and SHA-256 verification", () => {
  it("backs up, restores, and verifies snapshot objects by SHA-256", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "fluxora-obj-dr-"));
    tempDirs.push(root);

    const srcStorage = new FilesystemObjectStorage({
      rootDirectory: path.join(root, "src"),
    });
    const dstStorage = new FilesystemObjectStorage({
      rootDirectory: path.join(root, "dst"),
    });
    const backupDir = path.join(root, "backup");

    const payload = new Uint8Array(Buffer.from("snapshot-tar-gz-bytes", "utf8"));
    const sha256 = sha256Hex(payload);
    const key = snapshotObjectKey(
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
      "33333333-3333-4333-8333-333333333333",
      "snapshot.tar.gz",
    );

    await srcStorage.put(key, payload);

    const manifest = await backupSnapshotObjects(srcStorage, backupDir, [
      {
        organizationId: "11111111-1111-4111-8111-111111111111",
        repositoryId: "22222222-2222-4222-8222-222222222222",
        snapshotId: "33333333-3333-4333-8333-333333333333",
        storageKey: key,
        storageUri: `fs://${key}`,
        sha256,
        sizeBytes: payload.byteLength,
      },
    ]);

    const restoredCount = await restoreSnapshotObjects(backupDir, dstStorage, manifest);
    assert.equal(restoredCount, 1);

    await verifyRestoredSnapshotObjects(dstStorage, [
      {
        snapshotId: "33333333-3333-4333-8333-333333333333",
        storageKey: key,
        storageUri: `fs://${key}`,
        sha256,
      },
    ]);

    // Missing object must fail explicitly
    await dstStorage.delete(key);
    await assert.rejects(
      () =>
        verifyRestoredSnapshotObjects(dstStorage, [
          {
            snapshotId: "33333333-3333-4333-8333-333333333333",
            storageKey: key,
            storageUri: `fs://${key}`,
            sha256,
          },
        ]),
      /Restored snapshot object missing/,
    );

    // Corrupted object bytes must fail SHA-256 verification
    await dstStorage.put(key, new Uint8Array(Buffer.from("corrupted", "utf8")));
    await assert.rejects(
      () =>
        verifyRestoredSnapshotObjects(dstStorage, [
          {
            snapshotId: "33333333-3333-4333-8333-333333333333",
            storageKey: key,
            storageUri: `fs://${key}`,
            sha256,
          },
        ]),
      /SHA-256 mismatch/,
    );
  });
});
