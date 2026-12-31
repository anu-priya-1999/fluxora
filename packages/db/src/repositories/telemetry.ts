/**
 * @file telemetry.ts
 * Repository for TelemetrySource and Observation records (Phase 10 Step 67).
 *
 * Implements tenant-scoped persistence and retrieval for external observability
 * source configurations and runtime metric observations.
 */

import {
  AuthorizedKeyProvider,
  EnvelopeEncryptor,
  KeyAccessDeniedError,
  authorizeKeyOperation,
  rotateEnvelope,
  type EnvelopeMetadata,
  type KeyProvider,
  type TrustedKeyCallerIdentity,
} from "@fluxora/infrastructure";
import {
  TELEMETRY_SOURCE_STATUS_TRANSITIONS,
  TelemetryProviders,
  TelemetrySourceStatuses,
  type EncryptedConnectionConfig,
  type Observation,
  type TelemetryAggregationTemporality,
  type TelemetryMetricKind,
  type TelemetryProvider,
  type TelemetrySignalType,
  type TelemetrySource,
  type TelemetrySourceStatus,
  type TelemetrySpanKind,
  type TelemetrySpanStatusCode,
} from "@fluxora/shared-types";
import type pg from "pg";

import { withTenant } from "../tenant.ts";
import {
  recordCryptoAuditEvent,
  recordCryptoAuditEventTx,
} from "./audit-log.ts";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ENCRYPTED_ENVELOPE_REGEX = /^(enc|kms):v[0-9]+:[^\s]+$/;
const DECIMAL_VALUE_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const MAX_METRIC_NAME_LENGTH = 255;
const DEFAULT_OBSERVATION_LIMIT = 100;
const MAX_OBSERVATION_LIMIT = 1000;

export class TelemetryValidationError extends Error {
  readonly code = "invalid_input";
  constructor(message = "Telemetry input fields are invalid.") {
    super(message);
    this.name = "TelemetryValidationError";
  }
}

export class TelemetrySourceNotFoundError extends Error {
  readonly code = "telemetry_source_not_found";
  constructor(message = "Telemetry source not found or inaccessible for this organization.") {
    super(message);
    this.name = "TelemetrySourceNotFoundError";
  }
}

export class TelemetryConflictError extends Error {
  readonly code = "conflict";
  constructor(message = "Telemetry persistence conflict occurred.") {
    super(message);
    this.name = "TelemetryConflictError";
  }
}

export interface CreateTelemetrySourceInput {
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly provider: TelemetryProvider;
  readonly connectionConfig: EncryptedConnectionConfig;
  readonly status?: TelemetrySourceStatus | undefined;
}

export interface ListTelemetrySourcesFilters {
  readonly repositoryId?: string | undefined;
  readonly provider?: TelemetryProvider | undefined;
  readonly status?: TelemetrySourceStatus | undefined;
}

export interface UpdateTelemetrySourceInput {
  readonly connectionConfig?: EncryptedConnectionConfig | undefined;
  readonly status?: TelemetrySourceStatus | undefined;
}

export interface AppendObservationInput {
  readonly organizationId: string;
  readonly telemetrySourceId: string;
  readonly nodeId?: string | null | undefined;
  readonly metricName: string;
  readonly value: string | number;
  readonly observedAt: Date;
}

export interface QueryObservationsInput {
  readonly organizationId: string;
  readonly telemetrySourceId: string;
  readonly nodeId?: string | undefined;
  readonly metricName?: string | undefined;
  readonly startTime?: Date | undefined;
  readonly endTime?: Date | undefined;
  readonly limit?: number | undefined;
}

interface TelemetrySourceRow {
  id: string;
  repository_id: string;
  provider: string;
  connection_config: string;
  status: string;
  created_at: Date;
  updated_at: Date;
}

interface ObservationRow {
  id: string;
  telemetry_source_id: string;
  repository_id: string;
  node_id: string | null;
  metric_name: string;
  value: string;
  observed_at: Date;
  created_at: Date;
  service_name: string | null;
  signal_type: string | null;
  metric_kind: string | null;
  aggregation_temporality: string | null;
  is_monotonic: boolean | null;
  trace_id: string | null;
  span_id: string | null;
  parent_span_id: string | null;
  span_kind: string | null;
  span_status_code: string | null;
  span_status_message: string | null;
  start_time: Date | null;
  end_time: Date | null;
}

const TELEMETRY_SOURCE_COLUMNS = `
  id,
  repository_id,
  provider,
  connection_config,
  status,
  created_at,
  updated_at
`;

const OBSERVATION_COLUMNS = `
  id,
  telemetry_source_id,
  repository_id,
  node_id,
  metric_name,
  value::text AS value,
  observed_at,
  created_at,
  service_name,
  signal_type,
  metric_kind,
  aggregation_temporality,
  is_monotonic,
  trace_id,
  span_id,
  parent_span_id,
  span_kind,
  span_status_code,
  span_status_message,
  start_time,
  end_time
`;

function assertUuid(value: string, label: string): void {
  if (!value || !UUID_REGEX.test(value)) {
    throw new TelemetryValidationError(`Invalid ${label} format. Must be a valid UUID.`);
  }
}

function assertProvider(provider: string): asserts provider is TelemetryProvider {
  if (!(TelemetryProviders as readonly string[]).includes(provider)) {
    throw new TelemetryValidationError(
      `Unsupported telemetry provider '${provider}'. Must be one of: ${TelemetryProviders.join(", ")}.`,
    );
  }
}

function assertStatus(status: string): asserts status is TelemetrySourceStatus {
  if (!(TelemetrySourceStatuses as readonly string[]).includes(status)) {
    throw new TelemetryValidationError(
      `Unsupported telemetry source status '${status}'. Must be one of: ${TelemetrySourceStatuses.join(", ")}.`,
    );
  }
}

function assertEncryptedConnectionConfig(config: string): void {
  if (typeof config !== "string" || config.trim().length === 0) {
    throw new TelemetryValidationError("Encrypted connectionConfig must be a non-empty string.");
  }
  if (!ENCRYPTED_ENVELOPE_REGEX.test(config)) {
    throw new TelemetryValidationError(
      "connectionConfig must be an opaque encrypted envelope (enc:v<N>:... or kms:v<N>:...); plaintext credentials are rejected.",
    );
  }
}

function normalizeMetricName(metricName: string): string {
  if (typeof metricName !== "string") {
    throw new TelemetryValidationError("metricName must be a string.");
  }
  const trimmed = metricName.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_METRIC_NAME_LENGTH) {
    throw new TelemetryValidationError(
      `metricName must be between 1 and ${MAX_METRIC_NAME_LENGTH} characters.`,
    );
  }
  if (trimmed !== metricName) {
    throw new TelemetryValidationError("metricName must not have leading or trailing whitespace.");
  }
  return trimmed;
}

function normalizeNumericValue(value: string | number): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TelemetryValidationError("Observation value must be a finite number.");
    }
    return String(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0 || !DECIMAL_VALUE_REGEX.test(trimmed)) {
      throw new TelemetryValidationError("Observation value must be a valid finite decimal string.");
    }
    return trimmed;
  }
  throw new TelemetryValidationError("Observation value must be a finite number or decimal string.");
}

function assertValidDate(date: Date, label: string): Date {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new TelemetryValidationError(`${label} must be a valid Date.`);
  }
  return new Date(date.toISOString());
}

function mapTelemetrySourceRow(row: TelemetrySourceRow): TelemetrySource {
  assertProvider(row.provider);
  assertStatus(row.status);
  return {
    id: row.id,
    repositoryId: row.repository_id,
    provider: row.provider,
    connectionConfig: row.connection_config,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapObservationRow(row: ObservationRow): Observation {
  return {
    id: row.id,
    telemetrySourceId: row.telemetry_source_id,
    repositoryId: row.repository_id,
    nodeId: row.node_id,
    metricName: row.metric_name,
    value: row.value,
    observedAt: row.observed_at,
    createdAt: row.created_at,
    serviceName: row.service_name,
    signalType: row.signal_type as TelemetrySignalType | null,
    metricKind: row.metric_kind as TelemetryMetricKind | null,
    aggregationTemporality: row.aggregation_temporality as TelemetryAggregationTemporality | null,
    isMonotonic: row.is_monotonic,
    traceId: row.trace_id,
    spanId: row.span_id,
    parentSpanId: row.parent_span_id,
    spanKind: row.span_kind as TelemetrySpanKind | null,
    spanStatusCode: row.span_status_code as TelemetrySpanStatusCode | null,
    spanStatusMessage: row.span_status_message,
    startTime: row.start_time,
    endTime: row.end_time,
  };
}

export async function createTelemetrySource(
  pool: pg.Pool,
  input: CreateTelemetrySourceInput,
): Promise<TelemetrySource> {
  assertUuid(input.organizationId, "organizationId");
  assertUuid(input.repositoryId, "repositoryId");
  assertProvider(input.provider);
  assertEncryptedConnectionConfig(input.connectionConfig);

  const status: TelemetrySourceStatus = input.status ?? "pending";
  assertStatus(status);

  return withTenant(pool, input.organizationId, async (client) => {
    const result = await client.query<TelemetrySourceRow>(
      `INSERT INTO public.telemetry_sources (
         repository_id,
         provider,
         connection_config,
         status
       )
       VALUES ($1::uuid, $2, $3, $4)
       RETURNING ${TELEMETRY_SOURCE_COLUMNS}`,
      [input.repositoryId, input.provider, input.connectionConfig, status],
    );

    const row = result.rows[0];
    if (!row) {
      throw new TelemetryConflictError("Failed to create telemetry source.");
    }
    return mapTelemetrySourceRow(row);
  });
}

export async function getTelemetrySourceById(
  pool: pg.Pool,
  organizationId: string,
  telemetrySourceId: string,
): Promise<TelemetrySource | null> {
  assertUuid(organizationId, "organizationId");
  assertUuid(telemetrySourceId, "telemetrySourceId");

  return withTenant(pool, organizationId, async (client) => {
    const result = await client.query<TelemetrySourceRow>(
      `SELECT ${TELEMETRY_SOURCE_COLUMNS}
       FROM public.telemetry_sources
       WHERE id = $1::uuid`,
      [telemetrySourceId],
    );

    const row = result.rows[0];
    return row === undefined ? null : mapTelemetrySourceRow(row);
  });
}

export async function listTelemetrySources(
  pool: pg.Pool,
  organizationId: string,
  filters?: ListTelemetrySourcesFilters,
): Promise<TelemetrySource[]> {
  assertUuid(organizationId, "organizationId");

  if (filters?.repositoryId !== undefined) {
    assertUuid(filters.repositoryId, "repositoryId");
  }
  if (filters?.provider !== undefined) {
    assertProvider(filters.provider);
  }
  if (filters?.status !== undefined) {
    assertStatus(filters.status);
  }

  return withTenant(pool, organizationId, async (client) => {
    const result = await client.query<TelemetrySourceRow>(
      `SELECT ${TELEMETRY_SOURCE_COLUMNS}
       FROM public.telemetry_sources
       WHERE ($1::uuid IS NULL OR repository_id = $1::uuid)
         AND ($2::text IS NULL OR provider = $2)
         AND ($3::text IS NULL OR status = $3)
       ORDER BY created_at DESC, id DESC`,
      [
        filters?.repositoryId ?? null,
        filters?.provider ?? null,
        filters?.status ?? null,
      ],
    );

    return result.rows.map(mapTelemetrySourceRow);
  });
}

export async function updateTelemetrySource(
  pool: pg.Pool,
  organizationId: string,
  telemetrySourceId: string,
  patch: UpdateTelemetrySourceInput,
): Promise<TelemetrySource | null> {
  assertUuid(organizationId, "organizationId");
  assertUuid(telemetrySourceId, "telemetrySourceId");

  if (patch.connectionConfig === undefined && patch.status === undefined) {
    throw new TelemetryValidationError("At least one field must be provided for update.");
  }
  if (patch.connectionConfig !== undefined) {
    assertEncryptedConnectionConfig(patch.connectionConfig);
  }
  if (patch.status !== undefined) {
    assertStatus(patch.status);
  }

  return withTenant(pool, organizationId, async (client) => {
    const existingResult = await client.query<TelemetrySourceRow>(
      `SELECT ${TELEMETRY_SOURCE_COLUMNS}
       FROM public.telemetry_sources
       WHERE id = $1::uuid
       FOR UPDATE`,
      [telemetrySourceId],
    );

    const existing = existingResult.rows[0];
    if (!existing) {
      return null;
    }

    assertStatus(existing.status);
    if (patch.status !== undefined) {
      const allowed = TELEMETRY_SOURCE_STATUS_TRANSITIONS[existing.status];
      if (!allowed.includes(patch.status)) {
        throw new TelemetryValidationError(
          `Invalid status transition from '${existing.status}' to '${patch.status}'.`,
        );
      }
    }

    const updatedResult = await client.query<TelemetrySourceRow>(
      `UPDATE public.telemetry_sources
       SET
         connection_config = COALESCE($2, connection_config),
         status = COALESCE($3, status),
         updated_at = now()
       WHERE id = $1::uuid
       RETURNING ${TELEMETRY_SOURCE_COLUMNS}`,
      [
        telemetrySourceId,
        patch.connectionConfig ?? null,
        patch.status ?? null,
      ],
    );

    const updated = updatedResult.rows[0];
    return updated === undefined ? null : mapTelemetrySourceRow(updated);
  });
}

export async function appendObservation(
  pool: pg.Pool,
  input: AppendObservationInput,
): Promise<Observation> {
  assertUuid(input.organizationId, "organizationId");
  assertUuid(input.telemetrySourceId, "telemetrySourceId");
  if (input.nodeId !== undefined && input.nodeId !== null) {
    assertUuid(input.nodeId, "nodeId");
  }
  const metricName = normalizeMetricName(input.metricName);
  const numericValue = normalizeNumericValue(input.value);
  const observedAt = assertValidDate(input.observedAt, "observedAt");

  return withTenant(pool, input.organizationId, async (client) => {
    // Authoritatively resolve repository_id from the tenant-visible telemetry_sources row.
    // RLS on telemetry_sources ensures cross-tenant source IDs are invisible and rejected.
    const sourceResult = await client.query<{ repository_id: string }>(
      `SELECT repository_id
       FROM public.telemetry_sources
       WHERE id = $1::uuid`,
      [input.telemetrySourceId],
    );

    const sourceRow = sourceResult.rows[0];
    if (!sourceRow) {
      throw new TelemetrySourceNotFoundError();
    }

    const insertResult = await client.query<ObservationRow>(
      `INSERT INTO public.observations (
         telemetry_source_id,
         repository_id,
         node_id,
         metric_name,
         value,
         observed_at
       )
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::numeric, $6::timestamptz)
       RETURNING ${OBSERVATION_COLUMNS}`,
      [
        input.telemetrySourceId,
        sourceRow.repository_id,
        input.nodeId ?? null,
        metricName,
        numericValue,
        observedAt.toISOString(),
      ],
    );

    const row = insertResult.rows[0];
    if (!row) {
      throw new TelemetryConflictError("Failed to append observation.");
    }
    return mapObservationRow(row);
  });
}

export async function queryObservations(
  pool: pg.Pool,
  query: QueryObservationsInput,
): Promise<Observation[]> {
  assertUuid(query.organizationId, "organizationId");
  assertUuid(query.telemetrySourceId, "telemetrySourceId");

  if (query.nodeId !== undefined) {
    assertUuid(query.nodeId, "nodeId");
  }
  const metricName =
    query.metricName !== undefined ? normalizeMetricName(query.metricName) : null;
  const startTime =
    query.startTime !== undefined ? assertValidDate(query.startTime, "startTime") : null;
  const endTime =
    query.endTime !== undefined ? assertValidDate(query.endTime, "endTime") : null;

  if (startTime !== null && endTime !== null && startTime > endTime) {
    throw new TelemetryValidationError("startTime must be less than or equal to endTime.");
  }

  const limit = query.limit ?? DEFAULT_OBSERVATION_LIMIT;
  if (!Number.isInteger(limit) || limit <= 0 || limit > MAX_OBSERVATION_LIMIT) {
    throw new TelemetryValidationError(
      `limit must be an integer between 1 and ${MAX_OBSERVATION_LIMIT}.`,
    );
  }

  return withTenant(pool, query.organizationId, async (client) => {
    const result = await client.query<ObservationRow>(
      `SELECT ${OBSERVATION_COLUMNS}
       FROM public.observations
       WHERE telemetry_source_id = $1::uuid
         AND ($2::uuid IS NULL OR node_id = $2::uuid)
         AND ($3::text IS NULL OR metric_name = $3)
         AND ($4::timestamptz IS NULL OR observed_at >= $4::timestamptz)
         AND ($5::timestamptz IS NULL OR observed_at <= $5::timestamptz)
       ORDER BY observed_at DESC, id DESC
       LIMIT $6::integer`,
      [
        query.telemetrySourceId,
        query.nodeId ?? null,
        metricName,
        startTime ? startTime.toISOString() : null,
        endTime ? endTime.toISOString() : null,
        limit,
      ],
    );

    return result.rows.map(mapObservationRow);
  });
}

export const TELEMETRY_SOURCE_RESOURCE_TYPE = "telemetry_source" as const;
export const TELEMETRY_CONNECTION_CONFIG_PURPOSE =
  "telemetry_connection_config" as const;

export interface TelemetryCryptoContext {
  readonly keyProvider: KeyProvider;
  readonly callerIdentity: TrustedKeyCallerIdentity;
  readonly actorUserId?: string | null | undefined;
  readonly correlationId?: string | null | undefined;
}

export interface CreatePlaintextTelemetrySourceInput {
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly provider: TelemetryProvider;
  readonly plaintextConnectionConfig: string | Record<string, unknown>;
  readonly status?: TelemetrySourceStatus | undefined;
}

export interface UpdatePlaintextTelemetrySourceInput {
  readonly plaintextConnectionConfig?: string | Record<string, unknown> | undefined;
  readonly status?: TelemetrySourceStatus | undefined;
}

export interface DecryptedTelemetrySourceConfig {
  readonly telemetrySource: TelemetrySource;
  readonly plaintextConnectionConfig: string;
  readonly metadata: EnvelopeMetadata;
}

export interface TelemetrySourceRotationItemResult {
  readonly telemetrySourceId: string;
  readonly status: "rotated" | "would_rotate" | "skipped_up_to_date" | "failed";
  readonly oldKeyVersion?: number | undefined;
  readonly newKeyVersion?: number | undefined;
  readonly reasonCode?: string | undefined;
}

export interface TelemetrySourceRotationSummary {
  readonly organizationId: string;
  readonly dryRun: boolean;
  readonly totalScanned: number;
  readonly rotatedCount: number;
  readonly wouldRotateCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
  readonly items: readonly TelemetrySourceRotationItemResult[];
}

function serializePlaintextConnectionConfig(
  input: string | Record<string, unknown>,
): string {
  if (typeof input === "string") {
    if (input.trim().length === 0) {
      throw new TelemetryValidationError(
        "plaintextConnectionConfig must be a non-empty string or object.",
      );
    }
    return input;
  }

  if (input !== null && typeof input === "object" && !Array.isArray(input)) {
    const serialized = JSON.stringify(input);
    if (!serialized || serialized === "{}") {
      throw new TelemetryValidationError(
        "plaintextConnectionConfig object must not be empty.",
      );
    }
    return serialized;
  }

  throw new TelemetryValidationError(
    "plaintextConnectionConfig must be a non-empty string or JSON object.",
  );
}

async function bestEffortRecordCryptoAudit(
  pool: pg.Pool,
  input: Parameters<typeof recordCryptoAuditEvent>[1],
): Promise<void> {
  try {
    await recordCryptoAuditEvent(pool, input);
  } catch {
    // Do not mask the primary security/crypto error if audit persistence fails
    // (e.g. if organizationId is non-existent or DB is unavailable).
  }
}

export async function createEncryptedTelemetrySource(
  pool: pg.Pool,
  input: CreatePlaintextTelemetrySourceInput,
  crypto: TelemetryCryptoContext,
): Promise<TelemetrySource> {
  assertUuid(input.organizationId, "organizationId");
  assertUuid(input.repositoryId, "repositoryId");
  assertProvider(input.provider);

  const status: TelemetrySourceStatus = input.status ?? "pending";
  assertStatus(status);

  const plaintext = serializePlaintextConnectionConfig(
    input.plaintextConnectionConfig,
  );

  try {
    authorizeKeyOperation(crypto.callerIdentity, {
      operation: "encrypt",
      purpose: TELEMETRY_CONNECTION_CONFIG_PURPOSE,
      organizationId: input.organizationId,
    });
  } catch (error) {
    if (error instanceof KeyAccessDeniedError) {
      await bestEffortRecordCryptoAudit(pool, {
        organizationId: input.organizationId,
        actorUserId: crypto.actorUserId ?? null,
        operation: "key_access_denied",
        resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
        keyId: "denied",
        outcome: "denied",
        actorService: crypto.callerIdentity?.service,
        correlationId: crypto.correlationId ?? null,
        reasonCode: error.code,
      });
    }
    throw error;
  }

  const authorizedProvider = new AuthorizedKeyProvider(
    crypto.keyProvider,
    crypto.callerIdentity,
  );
  const encryptor = new EnvelopeEncryptor(authorizedProvider);

  const encrypted = await encryptor.encrypt(plaintext, {
    organizationId: input.organizationId,
    resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
    purpose: TELEMETRY_CONNECTION_CONFIG_PURPOSE,
  });

  assertEncryptedConnectionConfig(encrypted.envelope);

  return withTenant(pool, input.organizationId, async (client) => {
    const result = await client.query<TelemetrySourceRow>(
      `INSERT INTO public.telemetry_sources (
         repository_id,
         provider,
         connection_config,
         status
       )
       VALUES ($1::uuid, $2, $3, $4)
       RETURNING ${TELEMETRY_SOURCE_COLUMNS}`,
      [input.repositoryId, input.provider, encrypted.envelope, status],
    );

    const row = result.rows[0];
    if (!row) {
      throw new TelemetryConflictError("Failed to create telemetry source.");
    }

    await recordCryptoAuditEventTx(client, {
      organizationId: input.organizationId,
      actorUserId: crypto.actorUserId ?? null,
      operation: "encrypt",
      resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
      targetId: row.id,
      keyId: encrypted.metadata.keyId,
      keyVersion: encrypted.metadata.keyVersion,
      outcome: "success",
      actorService: crypto.callerIdentity.service,
      correlationId: crypto.correlationId ?? null,
    });

    return mapTelemetrySourceRow(row);
  });
}

export async function updateEncryptedTelemetrySource(
  pool: pg.Pool,
  organizationId: string,
  telemetrySourceId: string,
  patch: UpdatePlaintextTelemetrySourceInput,
  crypto: TelemetryCryptoContext,
): Promise<TelemetrySource | null> {
  assertUuid(organizationId, "organizationId");
  assertUuid(telemetrySourceId, "telemetrySourceId");

  if (
    patch.plaintextConnectionConfig === undefined &&
    patch.status === undefined
  ) {
    throw new TelemetryValidationError(
      "At least one field must be provided for update.",
    );
  }
  if (patch.status !== undefined) {
    assertStatus(patch.status);
  }

  let encryptedEnvelope: string | null = null;
  let encryptedMetadata: EnvelopeMetadata | null = null;

  if (patch.plaintextConnectionConfig !== undefined) {
    const plaintext = serializePlaintextConnectionConfig(
      patch.plaintextConnectionConfig,
    );

    try {
      authorizeKeyOperation(crypto.callerIdentity, {
        operation: "encrypt",
        purpose: TELEMETRY_CONNECTION_CONFIG_PURPOSE,
        organizationId,
      });
    } catch (error) {
      if (error instanceof KeyAccessDeniedError) {
        await bestEffortRecordCryptoAudit(pool, {
          organizationId,
          actorUserId: crypto.actorUserId ?? null,
          operation: "key_access_denied",
          resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
          targetId: telemetrySourceId,
          keyId: "denied",
          outcome: "denied",
          actorService: crypto.callerIdentity?.service,
          correlationId: crypto.correlationId ?? null,
          reasonCode: error.code,
        });
      }
      throw error;
    }

    const authorizedProvider = new AuthorizedKeyProvider(
      crypto.keyProvider,
      crypto.callerIdentity,
    );
    const encryptor = new EnvelopeEncryptor(authorizedProvider);
    const encrypted = await encryptor.encrypt(plaintext, {
      organizationId,
      resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
      purpose: TELEMETRY_CONNECTION_CONFIG_PURPOSE,
    });
    assertEncryptedConnectionConfig(encrypted.envelope);
    encryptedEnvelope = encrypted.envelope;
    encryptedMetadata = encrypted.metadata;
  }

  return withTenant(pool, organizationId, async (client) => {
    const existingResult = await client.query<TelemetrySourceRow>(
      `SELECT ${TELEMETRY_SOURCE_COLUMNS}
       FROM public.telemetry_sources
       WHERE id = $1::uuid
       FOR UPDATE`,
      [telemetrySourceId],
    );

    const existing = existingResult.rows[0];
    if (!existing) {
      return null;
    }

    assertStatus(existing.status);
    if (patch.status !== undefined) {
      const allowed = TELEMETRY_SOURCE_STATUS_TRANSITIONS[existing.status];
      if (!allowed.includes(patch.status)) {
        throw new TelemetryValidationError(
          `Invalid status transition from '${existing.status}' to '${patch.status}'.`,
        );
      }
    }

    const updatedResult = await client.query<TelemetrySourceRow>(
      `UPDATE public.telemetry_sources
       SET
         connection_config = COALESCE($2, connection_config),
         status = COALESCE($3, status),
         updated_at = now()
       WHERE id = $1::uuid
       RETURNING ${TELEMETRY_SOURCE_COLUMNS}`,
      [telemetrySourceId, encryptedEnvelope, patch.status ?? null],
    );

    const updated = updatedResult.rows[0];
    if (!updated) {
      return null;
    }

    if (encryptedMetadata) {
      await recordCryptoAuditEventTx(client, {
        organizationId,
        actorUserId: crypto.actorUserId ?? null,
        operation: "encrypt",
        resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
        targetId: updated.id,
        keyId: encryptedMetadata.keyId,
        keyVersion: encryptedMetadata.keyVersion,
        outcome: "success",
        actorService: crypto.callerIdentity.service,
        correlationId: crypto.correlationId ?? null,
      });
    }

    return mapTelemetrySourceRow(updated);
  });
}

export async function decryptTelemetrySourceConfig(
  pool: pg.Pool,
  input: {
    readonly organizationId: string;
    readonly telemetrySourceId: string;
  },
  crypto: TelemetryCryptoContext,
): Promise<DecryptedTelemetrySourceConfig | null> {
  assertUuid(input.organizationId, "organizationId");
  assertUuid(input.telemetrySourceId, "telemetrySourceId");

  try {
    authorizeKeyOperation(crypto.callerIdentity, {
      operation: "decrypt",
      purpose: TELEMETRY_CONNECTION_CONFIG_PURPOSE,
      organizationId: input.organizationId,
    });
  } catch (error) {
    if (error instanceof KeyAccessDeniedError) {
      await bestEffortRecordCryptoAudit(pool, {
        organizationId: input.organizationId,
        actorUserId: crypto.actorUserId ?? null,
        operation: "key_access_denied",
        resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
        targetId: input.telemetrySourceId,
        keyId: "denied",
        outcome: "denied",
        actorService: crypto.callerIdentity?.service,
        correlationId: crypto.correlationId ?? null,
        reasonCode: error.code,
      });
    }
    throw error;
  }

  const source = await getTelemetrySourceById(
    pool,
    input.organizationId,
    input.telemetrySourceId,
  );
  if (!source) {
    return null;
  }

  const authorizedProvider = new AuthorizedKeyProvider(
    crypto.keyProvider,
    crypto.callerIdentity,
  );
  const encryptor = new EnvelopeEncryptor(authorizedProvider);

  try {
    const decrypted = await encryptor.decryptUtf8(source.connectionConfig, {
      organizationId: input.organizationId,
      resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
      purpose: TELEMETRY_CONNECTION_CONFIG_PURPOSE,
    });

    await recordCryptoAuditEvent(pool, {
      organizationId: input.organizationId,
      actorUserId: crypto.actorUserId ?? null,
      operation: "decrypt",
      resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
      targetId: source.id,
      keyId: decrypted.metadata.keyId,
      keyVersion: decrypted.metadata.keyVersion,
      outcome: "success",
      actorService: crypto.callerIdentity.service,
      correlationId: crypto.correlationId ?? null,
    });

    return {
      telemetrySource: source,
      plaintextConnectionConfig: decrypted.plaintext,
      metadata: decrypted.metadata,
    };
  } catch (error) {
    const reasonCode =
      error instanceof Error && "code" in error && typeof error.code === "string"
        ? error.code
        : "decryption_failed";

    await bestEffortRecordCryptoAudit(pool, {
      organizationId: input.organizationId,
      actorUserId: crypto.actorUserId ?? null,
      operation: "decrypt",
      resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
      targetId: source.id,
      keyId: "unknown",
      outcome: "failure",
      actorService: crypto.callerIdentity.service,
      correlationId: crypto.correlationId ?? null,
      reasonCode,
    });

    throw error;
  }
}

export async function rotateTelemetrySourceKeysForTenant(
  pool: pg.Pool,
  input: {
    readonly organizationId: string;
    readonly dryRun?: boolean | undefined;
    readonly correlationId?: string | undefined;
  },
  crypto: TelemetryCryptoContext,
): Promise<TelemetrySourceRotationSummary> {
  assertUuid(input.organizationId, "organizationId");
  const dryRun = input.dryRun ?? false;

  try {
    authorizeKeyOperation(crypto.callerIdentity, {
      operation: "rotate",
      purpose: "encryption_rotation",
      organizationId: input.organizationId,
    });
  } catch (error) {
    if (error instanceof KeyAccessDeniedError) {
      await bestEffortRecordCryptoAudit(pool, {
        organizationId: input.organizationId,
        actorUserId: crypto.actorUserId ?? null,
        operation: "key_access_denied",
        resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
        keyId: "denied",
        outcome: "denied",
        actorService: crypto.callerIdentity?.service,
        correlationId: input.correlationId ?? crypto.correlationId ?? null,
        reasonCode: error.code,
      });
    }
    throw error;
  }

  const authorizedProvider = new AuthorizedKeyProvider(
    crypto.keyProvider,
    crypto.callerIdentity,
  );

  const items: TelemetrySourceRotationItemResult[] = [];
  const pendingAuditEvents: Array<Parameters<typeof recordCryptoAuditEvent>[1]> = [];
  let rotatedCount = 0;
  let wouldRotateCount = 0;
  let skippedCount = 0;
  let failedCount = 0;

  await withTenant(pool, input.organizationId, async (client) => {
    const rowsResult = await client.query<TelemetrySourceRow>(
      `SELECT ${TELEMETRY_SOURCE_COLUMNS}
       FROM public.telemetry_sources
       ORDER BY created_at ASC, id ASC
       FOR UPDATE`,
    );

    for (const row of rowsResult.rows) {
      try {
        const result = await rotateEnvelope({
          envelope: row.connection_config,
          keyProvider: authorizedProvider,
          context: {
            organizationId: input.organizationId,
            resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
            purpose: TELEMETRY_CONNECTION_CONFIG_PURPOSE,
          },
          dryRun,
          correlationId: input.correlationId ?? crypto.correlationId ?? undefined,
          onAuditEvent: (event) => {
            pendingAuditEvents.push({
              organizationId: input.organizationId,
              actorUserId: crypto.actorUserId ?? null,
              operation: "key_rotation",
              resourceType: TELEMETRY_SOURCE_RESOURCE_TYPE,
              targetId: row.id,
              keyId: event.keyId,
              keyVersion: event.newKeyVersion ?? event.oldKeyVersion ?? null,
              outcome: event.outcome,
              actorService: crypto.callerIdentity.service,
              correlationId: event.correlationId ?? null,
              reasonCode: event.reasonCode ?? null,
              dryRun: event.dryRun,
              oldKeyVersion: event.oldKeyVersion,
              newKeyVersion: event.newKeyVersion,
            });
          },
        });

        if (result.status === "rotated") {
          assertEncryptedConnectionConfig(result.envelope);
          await client.query(
            `UPDATE public.telemetry_sources
             SET connection_config = $2,
                 updated_at = now()
             WHERE id = $1::uuid`,
            [row.id, result.envelope],
          );
          rotatedCount += 1;
        } else if (result.status === "would_rotate") {
          wouldRotateCount += 1;
        } else {
          skippedCount += 1;
        }

        items.push({
          telemetrySourceId: row.id,
          status: result.status,
          oldKeyVersion: result.oldKeyVersion,
          newKeyVersion: result.newKeyVersion,
        });
      } catch (error) {
        failedCount += 1;
        const reasonCode =
          error instanceof Error &&
          "code" in error &&
          typeof error.code === "string"
            ? error.code
            : "rotation_failed";
        items.push({
          telemetrySourceId: row.id,
          status: "failed",
          reasonCode,
        });
      }
    }
  });

  for (const auditEvent of pendingAuditEvents) {
    await bestEffortRecordCryptoAudit(pool, auditEvent);
  }

  return {
    organizationId: input.organizationId,
    dryRun,
    totalScanned: rowsResultCount(items),
    rotatedCount,
    wouldRotateCount,
    skippedCount,
    failedCount,
    items,
  };
}

function rowsResultCount(items: readonly TelemetrySourceRotationItemResult[]): number {
  return items.length;
}
