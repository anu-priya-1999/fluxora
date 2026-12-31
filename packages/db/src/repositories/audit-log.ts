import type pg from "pg";

import { assertPrimaryPool } from "../pool.ts";
import { withTenant } from "../tenant.ts";

export interface AuditLogEntry {
  readonly id: string;
  readonly organizationId: string;
  readonly actorUserId: string | null;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string | null;
  readonly metadata: Record<string, unknown>;
  readonly ipAddress: string | null;
  readonly createdAt: Date;
}

export interface RecordAuditLogInput {
  readonly organizationId: string;
  readonly actorUserId?: string | null;
  readonly action: string;
  readonly targetType: string;
  readonly targetId?: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly ipAddress?: string | null;
}

interface AuditLogRow {
  id: string;
  organization_id: string;
  actor_user_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  metadata: Record<string, unknown>;
  ip_address: string | null;
  created_at: Date | string;
}

function mapAuditLogRow(row: AuditLogRow): AuditLogEntry {
  return {
    id: row.id,
    organizationId: row.organization_id,
    actorUserId: row.actor_user_id,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    metadata: row.metadata ?? {},
    ipAddress: row.ip_address,
    createdAt:
      row.created_at instanceof Date ? row.created_at : new Date(row.created_at),
  };
}

export async function recordAuditLogTx(
  client: pg.PoolClient,
  input: RecordAuditLogInput,
): Promise<AuditLogEntry> {
  const result = await client.query<AuditLogRow>(
    `INSERT INTO public.audit_log (
       organization_id,
       actor_user_id,
       action,
       target_type,
       target_id,
       metadata,
       ip_address
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
     RETURNING id, organization_id, actor_user_id, action, target_type, target_id, metadata, ip_address, created_at`,
    [
      input.organizationId,
      input.actorUserId ?? null,
      input.action,
      input.targetType,
      input.targetId ?? null,
      JSON.stringify(input.metadata ?? {}),
      input.ipAddress ?? null,
    ],
  );

  return mapAuditLogRow(result.rows[0]!);
}

export async function recordAuditLog(
  pool: pg.Pool,
  input: RecordAuditLogInput,
): Promise<AuditLogEntry> {
  assertPrimaryPool(pool, "recordAuditLog");

  return withTenant(pool, input.organizationId, async (client) =>
    recordAuditLogTx(client, input),
  );
}

export async function listAuditLogs(
  pool: pg.Pool,
  organizationId: string,
  options?: { readonly limit?: number },
): Promise<AuditLogEntry[]> {
  const limit = Math.min(Math.max(1, options?.limit ?? 100), 500);
  return withTenant(pool, organizationId, async (client) => {
    const result = await client.query<AuditLogRow>(
      `SELECT id, organization_id, actor_user_id, action, target_type, target_id, metadata, ip_address, created_at
       FROM public.audit_log
       WHERE organization_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT $2`,
      [organizationId, limit],
    );

    return result.rows.map(mapAuditLogRow);
  });
}

export type CryptoAuditOperation =
  | "encrypt"
  | "decrypt"
  | "key_access_denied"
  | "key_rotation";

export type CryptoAuditOutcome =
  | "success"
  | "failure"
  | "denied"
  | "skipped"
  | "dry_run";

export interface RecordCryptoAuditEventInput {
  readonly organizationId: string;
  readonly actorUserId?: string | null;
  readonly operation: CryptoAuditOperation;
  readonly resourceType: string;
  readonly targetId?: string | null;
  readonly keyId: string;
  readonly keyVersion?: number | null;
  readonly outcome: CryptoAuditOutcome;
  readonly actorService?: string | null;
  readonly correlationId?: string | null;
  readonly reasonCode?: string | null;
  readonly dryRun?: boolean | undefined;
  readonly oldKeyVersion?: number | undefined;
  readonly newKeyVersion?: number | undefined;
  readonly ipAddress?: string | null;
}

function buildSafeCryptoAuditMetadata(
  input: RecordCryptoAuditEventInput,
): Record<string, unknown> {
  const metadata: Record<string, unknown> = {
    operation: input.operation,
    resourceType: input.resourceType,
    keyId: input.keyId,
    outcome: input.outcome,
  };

  if (input.keyVersion !== undefined && input.keyVersion !== null) {
    metadata.keyVersion = input.keyVersion;
  }
  if (input.actorService) {
    metadata.actorService = input.actorService;
  }
  if (input.correlationId) {
    metadata.correlationId = input.correlationId;
  }
  if (input.reasonCode) {
    metadata.reasonCode = input.reasonCode;
  }
  if (input.dryRun !== undefined) {
    metadata.dryRun = input.dryRun;
  }
  if (input.oldKeyVersion !== undefined) {
    metadata.oldKeyVersion = input.oldKeyVersion;
  }
  if (input.newKeyVersion !== undefined) {
    metadata.newKeyVersion = input.newKeyVersion;
  }

  return metadata;
}

export async function recordCryptoAuditEventTx(
  client: pg.PoolClient,
  input: RecordCryptoAuditEventInput,
): Promise<AuditLogEntry> {
  return recordAuditLogTx(client, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId ?? null,
    action: `crypto.${input.operation}`,
    targetType: input.resourceType,
    targetId: input.targetId ?? null,
    metadata: buildSafeCryptoAuditMetadata(input),
    ipAddress: input.ipAddress ?? null,
  });
}

export async function recordCryptoAuditEvent(
  pool: pg.Pool,
  input: RecordCryptoAuditEventInput,
): Promise<AuditLogEntry> {
  return recordAuditLog(pool, {
    organizationId: input.organizationId,
    actorUserId: input.actorUserId ?? null,
    action: `crypto.${input.operation}`,
    targetType: input.resourceType,
    targetId: input.targetId ?? null,
    metadata: buildSafeCryptoAuditMetadata(input),
    ipAddress: input.ipAddress ?? null,
  });
}
