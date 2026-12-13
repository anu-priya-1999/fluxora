import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const APPROVED_DR_HOSTS = [
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
  "postgres",
] as const;

export const DEFAULT_DR_SOURCE_DB = "fluxora_dr_source_test";
export const DEFAULT_DR_RESTORE_DB = "fluxora_dr_restore_test";
export const DR_DATABASE_NAME_REGEX = /^[a-z][a-z0-9_]{0,62}$/;

export function isApprovedDrHost(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase().trim();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "postgres"
  );
}

export function assertApprovedDrHost(rawUrl: string | URL, label: string): URL {
  let parsed: URL;
  try {
    parsed = typeof rawUrl === "string" ? new URL(rawUrl) : new URL(rawUrl.toString());
  } catch (error) {
    throw new Error(
      `DR safety violation: ${label} is not a valid URL (${(error as Error).message}).`,
    );
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(
      `DR safety violation: ${label} must use postgresql:// or postgres:// protocol.`,
    );
  }

  if (!isApprovedDrHost(parsed.hostname)) {
    throw new Error(
      `DR safety violation: ${label} targets unapproved host "${parsed.hostname}". ` +
        `DR drill operations are restricted to local/CI hosts: ${APPROVED_DR_HOSTS.join(", ")}.`,
    );
  }

  return parsed;
}

export function extractDatabaseName(parsedUrl: URL): string {
  const rawName = parsedUrl.pathname.replace(/^\//, "");
  try {
    return decodeURIComponent(rawName);
  } catch {
    throw new Error(
      "DR safety violation: database name contains invalid URL percent-encoding.",
    );
  }
}

export function isApprovedDrDatabaseName(dbName: string): boolean {
  if (!DR_DATABASE_NAME_REGEX.test(dbName)) {
    return false;
  }

  if (
    dbName === "fluxora_dev" ||
    dbName === "postgres" ||
    dbName === "template0" ||
    dbName === "template1" ||
    dbName.endsWith("_dev") ||
    dbName.includes("prod") ||
    dbName.includes("staging")
  ) {
    return false;
  }

  return (
    dbName.includes("_dr_") ||
    dbName.endsWith("_dr_test") ||
    dbName.endsWith("_dr_source") ||
    dbName.endsWith("_dr_restore")
  );
}

export function quotePgIdentifier(identifier: string): string {
  if (!DR_DATABASE_NAME_REGEX.test(identifier)) {
    throw new Error(
      `DR safety violation: database identifier "${identifier}" does not match strict PostgreSQL identifier rules.`,
    );
  }
  return `"${identifier.replace(/"/g, '""')}"`;
}

export function normalizedServerKey(parsedUrl: URL): string {
  const host = parsedUrl.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const port = parsedUrl.port || "5432";
  return `${host}:${port}`;
}

export function normalizedDatabaseKey(parsedUrl: URL): string {
  const dbName = extractDatabaseName(parsedUrl).toLowerCase();
  return `${normalizedServerKey(parsedUrl)}/${dbName}`;
}

export interface ValidatedDrTargets {
  readonly adminUrl?: URL;
  readonly sourceUrl: URL;
  readonly restoreUrl: URL;
  readonly sourceDbName: string;
  readonly restoreDbName: string;
}

export function validateBackupAndRestoreTargets(
  rawSourceUrl: string,
  rawRestoreUrl: string,
  rawDevUrl?: string,
  rawAdminUrl?: string,
): ValidatedDrTargets {
  const adminUrl =
    rawAdminUrl !== undefined
      ? assertApprovedDrHost(rawAdminUrl, "DR admin/migrator database URL")
      : undefined;
  const sourceUrl = assertApprovedDrHost(rawSourceUrl, "DR source database URL");
  const restoreUrl = assertApprovedDrHost(rawRestoreUrl, "DR restore database URL");

  if (adminUrl !== undefined) {
    const adminDbName = extractDatabaseName(adminUrl).toLowerCase();
    if (adminDbName.includes("prod") || adminDbName.includes("staging")) {
      throw new Error(
        `DR safety violation: admin/migrator database "${adminDbName}" targets a protected environment.`,
      );
    }

    const adminServer = normalizedServerKey(adminUrl);
    const sourceServer = normalizedServerKey(sourceUrl);
    const restoreServer = normalizedServerKey(restoreUrl);
    if (adminServer !== sourceServer || adminServer !== restoreServer) {
      throw new Error(
        `DR safety violation: admin (${adminServer}), source (${sourceServer}), and restore (${restoreServer}) must resolve to the same approved PostgreSQL server and port.`,
      );
    }
  }

  const sourceDbName = extractDatabaseName(sourceUrl);
  const restoreDbName = extractDatabaseName(restoreUrl);

  if (!isApprovedDrDatabaseName(sourceDbName)) {
    throw new Error(
      `DR safety violation: source database "${sourceDbName}" is not an approved isolated DR test database name.`,
    );
  }

  if (!isApprovedDrDatabaseName(restoreDbName)) {
    throw new Error(
      `DR safety violation: restore database "${restoreDbName}" is not an approved isolated DR test database name.`,
    );
  }

  const sourceKey = normalizedDatabaseKey(sourceUrl);
  const restoreKey = normalizedDatabaseKey(restoreUrl);
  if (sourceKey === restoreKey) {
    throw new Error(
      `DR safety violation: source and restore targets resolve to the same database ("${sourceDbName}").`,
    );
  }

  if (rawDevUrl !== undefined && rawDevUrl.trim().length > 0) {
    const devUrl = new URL(rawDevUrl);
    const devKey = normalizedDatabaseKey(devUrl);
    if (devKey === sourceKey || devKey === restoreKey) {
      throw new Error(
        "DR safety violation: DR source or restore target matches development DATABASE_URL.",
      );
    }
  }

  return {
    ...(adminUrl !== undefined ? { adminUrl } : {}),
    sourceUrl,
    restoreUrl,
    sourceDbName,
    restoreDbName,
  };
}

export function redactConnectionUrl(rawUrl: string | URL): string {
  try {
    const parsed = typeof rawUrl === "string" ? new URL(rawUrl) : new URL(rawUrl.toString());
    if (parsed.username || parsed.password) {
      parsed.username = "***";
      parsed.password = "***";
    }
    return parsed.toString();
  } catch {
    return "[invalid-url]";
  }
}

export function redactSensitiveText(
  text: string,
  urls: readonly (string | URL)[] = [],
): string {
  let sanitized = text.replace(
    /postgres(?:ql)?:\/\/[^\s"'`]+/gi,
    (match) => redactConnectionUrl(match),
  );

  for (const rawUrl of urls) {
    try {
      const parsed =
        typeof rawUrl === "string" ? new URL(rawUrl) : new URL(rawUrl.toString());
      if (parsed.password) {
        const decodedPassword = decodeURIComponent(parsed.password);
        if (decodedPassword.length > 0) {
          sanitized = sanitized.split(decodedPassword).join("***");
        }
        sanitized = sanitized.split(parsed.password).join("***");
      }
    } catch {
      // Ignore invalid URLs during redaction
    }
  }

  return sanitized;
}

function escapePgPassField(value: string, fieldName: string): string {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(
      `DR safety violation: pgpass ${fieldName} contains disallowed CR, LF, or NUL control characters.`,
    );
  }
  return value.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
}

export function formatPgPassEntry(rawUrl: string | URL): string {
  const parsed = assertApprovedDrHost(rawUrl, "pgpass database URL");
  const dbName = extractDatabaseName(parsed);
  if (!DR_DATABASE_NAME_REGEX.test(dbName)) {
    throw new Error(
      `DR safety violation: invalid database name "${dbName}" for pgpass entry.`,
    );
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const port = parsed.port || "5432";
  const username = parsed.username ? decodeURIComponent(parsed.username) : "*";
  const password = parsed.password ? decodeURIComponent(parsed.password) : "";

  return [
    escapePgPassField(host, "host"),
    escapePgPassField(port, "port"),
    escapePgPassField(dbName, "database"),
    escapePgPassField(username, "username"),
    escapePgPassField(password, "password"),
  ].join(":");
}

export interface TemporaryPgPassFile {
  readonly filePath: string;
  readonly cleanup: () => Promise<void>;
}

export interface CreateTemporaryPgPassFileOptions {
  readonly rm?: typeof fs.rm;
}

export async function createTemporaryPgPassFile(
  urls: readonly (string | URL)[],
  options?: CreateTemporaryPgPassFileOptions,
): Promise<TemporaryPgPassFile> {
  const rmFn = options?.rm ?? fs.rm;
  const entries = urls.map((url) => formatPgPassEntry(url));
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "fluxora-pgpass-"));
  const filePath = path.join(tempDir, "pgpass");

  try {
    await fs.writeFile(filePath, `${entries.join("\n")}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });

    if (process.platform === "win32") {
      const currentUser = os.userInfo().username;
      await execFileAsync("icacls", [
        filePath,
        "/inheritance:r",
        "/grant:r",
        `${currentUser}:(R,W)`,
      ]);
    } else {
      await fs.chmod(filePath, 0o600);
    }

    return {
      filePath,
      cleanup: async () => {
        await rmFn(tempDir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    try {
      await rmFn(tempDir, { recursive: true, force: true });
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Failed to create temporary PGPASSFILE and failed to clean up temporary directory "${tempDir}": ${(cleanupError as Error).message}`,
      );
    }
    throw error;
  }
}

export function buildPgDumpArgs(sourceUrl: string, dumpFilePath: string): string[] {
  if (dumpFilePath.trim().length === 0) {
    throw new Error("dumpFilePath must not be empty");
  }

  const parsed = assertApprovedDrHost(sourceUrl, "pg_dump source URL");
  const dbName = extractDatabaseName(parsed);
  if (!isApprovedDrDatabaseName(dbName)) {
    throw new Error(
      `DR safety violation: refusing pg_dump against non-DR database "${dbName}".`,
    );
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const port = parsed.port || "5432";
  const username = parsed.username ? decodeURIComponent(parsed.username) : "";

  const args = [
    "--format=custom",
    "--no-password",
    "--host",
    host,
    "--port",
    port,
  ];
  if (username.length > 0) {
    args.push("--username", username);
  }
  args.push("--dbname", dbName, "--file", dumpFilePath);
  return args;
}

export function buildPgRestoreListArgs(dumpFilePath: string): string[] {
  if (dumpFilePath.trim().length === 0) {
    throw new Error("dumpFilePath must not be empty");
  }

  return ["--list", dumpFilePath];
}

export function buildPgRestoreArgs(restoreUrl: string, dumpFilePath: string): string[] {
  if (dumpFilePath.trim().length === 0) {
    throw new Error("dumpFilePath must not be empty");
  }

  const parsed = assertApprovedDrHost(restoreUrl, "pg_restore target URL");
  const dbName = extractDatabaseName(parsed);
  if (!isApprovedDrDatabaseName(dbName)) {
    throw new Error(
      `DR safety violation: refusing pg_restore against non-DR database "${dbName}".`,
    );
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const port = parsed.port || "5432";
  const username = parsed.username ? decodeURIComponent(parsed.username) : "";

  // Never use --clean or --if-exists; restore only into a fresh isolated database.
  const args = [
    "--host",
    host,
    "--port",
    port,
  ];
  if (username.length > 0) {
    args.push("--username", username);
  }
  args.push(
    "--dbname",
    dbName,
    "--exit-on-error",
    "--no-password",
    dumpFilePath,
  );
  return args;
}
