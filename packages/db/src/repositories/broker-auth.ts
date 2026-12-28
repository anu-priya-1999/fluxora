import pg from "pg";
import { withWorkerClient } from "./job.ts";

export type BrokerAuthConsumeOutcome =
  | "consumed"
  | "not_found"
  | "scope_mismatch"
  | "revoked"
  | "expired"
  | "replayed";

export type BrokerAuthRevokeOutcome =
  | "revoked"
  | "not_found"
  | "scope_mismatch"
  | "already_consumed"
  | "already_revoked";

export interface BrokerTaskAuthIssueRecord {
  readonly tokenId: string;
  readonly organizationId: string;
  readonly taskId: string;
  readonly workloadType: string;
  readonly workerId: string;
  readonly nonceHash: string;
  readonly expiresAt: Date;
}

export interface BrokerTaskAuthConsumeQuery {
  readonly tokenId: string;
  readonly organizationId: string;
  readonly taskId: string;
  readonly workloadType: string;
  readonly workerId: string;
  readonly nonceHash: string;
}

export interface BrokerTaskAuthRevokeQuery {
  readonly tokenId: string;
  readonly organizationId: string;
  readonly taskId: string;
  readonly workloadType: string;
  readonly workerId: string;
}

/**
 * Durable PostgreSQL-backed store for BrokerAuthProtocol replay prevention and
 * explicit revocation across worker processes and replicas.
 */
export class PostgresBrokerAuthStore {
  private readonly pool: pg.Pool | (() => pg.Pool) | undefined;

  constructor(pool?: pg.Pool | (() => pg.Pool)) {
    this.pool = pool;
  }

  private resolvePool(): pg.Pool | undefined {
    if (typeof this.pool === "function") {
      return this.pool();
    }
    return this.pool;
  }

  async issue(record: BrokerTaskAuthIssueRecord): Promise<void> {
    await withWorkerClient(this.resolvePool(), async (client) => {
      await client.query(
        `SELECT public.fluxora_issue_broker_task_auth($1, $2, $3, $4, $5, $6, $7)`,
        [
          record.tokenId,
          record.organizationId,
          record.taskId,
          record.workloadType,
          record.workerId,
          record.nonceHash,
          record.expiresAt,
        ],
      );
    });
  }

  async consumeOnce(
    query: BrokerTaskAuthConsumeQuery,
  ): Promise<BrokerAuthConsumeOutcome> {
    return withWorkerClient(this.resolvePool(), async (client) => {
      const result = await client.query<{ outcome: BrokerAuthConsumeOutcome }>(
        `SELECT public.fluxora_consume_broker_task_auth($1, $2, $3, $4, $5, $6) AS outcome`,
        [
          query.tokenId,
          query.organizationId,
          query.taskId,
          query.workloadType,
          query.workerId,
          query.nonceHash,
        ],
      );
      const outcome = result.rows[0]?.outcome;
      if (
        outcome !== "consumed" &&
        outcome !== "not_found" &&
        outcome !== "scope_mismatch" &&
        outcome !== "revoked" &&
        outcome !== "expired" &&
        outcome !== "replayed"
      ) {
        throw new Error("Unexpected broker auth store consume outcome");
      }
      return outcome;
    });
  }

  async revoke(
    query: BrokerTaskAuthRevokeQuery,
  ): Promise<BrokerAuthRevokeOutcome> {
    return withWorkerClient(this.resolvePool(), async (client) => {
      const result = await client.query<{ outcome: BrokerAuthRevokeOutcome }>(
        `SELECT public.fluxora_revoke_broker_task_auth($1, $2, $3, $4, $5) AS outcome`,
        [
          query.tokenId,
          query.organizationId,
          query.taskId,
          query.workloadType,
          query.workerId,
        ],
      );
      const outcome = result.rows[0]?.outcome;
      if (
        outcome !== "revoked" &&
        outcome !== "not_found" &&
        outcome !== "scope_mismatch" &&
        outcome !== "already_consumed" &&
        outcome !== "already_revoked"
      ) {
        throw new Error("Unexpected broker auth store revoke outcome");
      }
      return outcome;
    });
  }
}
