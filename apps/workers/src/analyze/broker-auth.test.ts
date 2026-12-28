import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  assertNoObsoleteTaskTokenEnv,
  BrokerAuthError,
  BrokerAuthProtocol,
  InMemoryBrokerAuthStore,
  sha256Hex,
  verifyAuthorizationAndSignWorkloadProof,
  type BrokerAuthStore,
} from "./broker-auth.ts";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "99999999-9999-4999-8999-999999999999";
const TASK_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TASK_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("BrokerAuthProtocol security tests (Step 82 Remediation A)", () => {
  it("completes mutual authentication and atomic single-use consumption", async () => {
    const store = new InMemoryBrokerAuthStore();
    const broker = new BrokerAuthProtocol({
      brokerId: "broker-1",
      workerId: "worker-analysis-1",
      store,
    });

    const bootstrap = broker.getBootstrapContext("phase3.static_analyze");
    const envelope = await broker.issueTaskAuthorization({
      organizationId: ORG_A,
      taskId: TASK_1,
      workloadType: "analysis",
      permittedOperations: ["phase3.static_analyze"],
      ttlMs: 30_000,
    });

    const verified = verifyAuthorizationAndSignWorkloadProof({
      bootstrap,
      auth: envelope,
      expectedOrganizationId: ORG_A,
      expectedTaskId: TASK_1,
    });

    const digest = sha256Hex('{"ok":true}');
    const proof = verified.buildProof(digest);

    await broker.verifyAndConsumeWorkloadResult({
      issuedEnvelope: envelope,
      proof,
      expectedOrganizationId: ORG_A,
      expectedTaskId: TASK_1,
      expectedResultDigestSha256: digest,
    });
  });

  it("1. rejects forged worker/broker identity", async () => {
    const store = new InMemoryBrokerAuthStore();
    const broker = new BrokerAuthProtocol({
      brokerId: "broker-1",
      workerId: "worker-1",
      store,
    });
    const rogueBroker = new BrokerAuthProtocol({
      brokerId: "rogue-broker",
      workerId: "rogue-worker",
      store,
    });

    const envelope = await rogueBroker.issueTaskAuthorization({
      organizationId: ORG_A,
      taskId: TASK_1,
    });

    // Workload rejects envelope signed by rogueBroker against trusted broker bootstrap
    expect(() =>
      verifyAuthorizationAndSignWorkloadProof({
        bootstrap: broker.getBootstrapContext(),
        auth: envelope,
        expectedOrganizationId: ORG_A,
        expectedTaskId: TASK_1,
      }),
    ).toThrow(BrokerAuthError);

    // Trusted broker rejects forged workload proof
    const validEnvelope = await broker.issueTaskAuthorization({
      organizationId: ORG_A,
      taskId: TASK_1,
    });
    const digest = sha256Hex("result");
    await assert.rejects(
      () =>
        broker.verifyAndConsumeWorkloadResult({
          issuedEnvelope: validEnvelope,
          proof: {
            tokenId: validEnvelope.claims.tokenId,
            workloadNonce: "forged-nonce",
            resultDigestSha256: digest,
            hmacSha256B64: "AAAA",
          },
          expectedOrganizationId: ORG_A,
          expectedTaskId: TASK_1,
          expectedResultDigestSha256: digest,
        }),
      (err: unknown) =>
        err instanceof BrokerAuthError && err.code === "forged_workload",
    );
  });

  it("2. rejects forged task identity", async () => {
    const store = new InMemoryBrokerAuthStore();
    const broker = new BrokerAuthProtocol({
      brokerId: "broker-1",
      workerId: "worker-1",
      store,
    });
    const envelope = await broker.issueTaskAuthorization({
      organizationId: ORG_A,
      taskId: TASK_1,
    });

    expect(() =>
      verifyAuthorizationAndSignWorkloadProof({
        bootstrap: broker.getBootstrapContext(),
        auth: envelope,
        expectedOrganizationId: ORG_A,
        expectedTaskId: TASK_2,
      }),
    ).toThrowError(expect.objectContaining({ code: "task_mismatch" }));
  });

  it("3. prevents cross-tenant task access", async () => {
    const store = new InMemoryBrokerAuthStore();
    const broker = new BrokerAuthProtocol({
      brokerId: "broker-1",
      workerId: "worker-1",
      store,
    });
    const envelope = await broker.issueTaskAuthorization({
      organizationId: ORG_A,
      taskId: TASK_1,
    });

    expect(() =>
      verifyAuthorizationAndSignWorkloadProof({
        bootstrap: broker.getBootstrapContext(),
        auth: envelope,
        expectedOrganizationId: ORG_B,
        expectedTaskId: TASK_1,
      }),
    ).toThrowError(expect.objectContaining({ code: "cross_tenant_mismatch" }));

    const verified = verifyAuthorizationAndSignWorkloadProof({
      bootstrap: broker.getBootstrapContext(),
      auth: envelope,
      expectedOrganizationId: ORG_A,
      expectedTaskId: TASK_1,
    });
    const digest = sha256Hex("ok");
    await assert.rejects(
      () =>
        broker.verifyAndConsumeWorkloadResult({
          issuedEnvelope: envelope,
          proof: verified.buildProof(digest),
          expectedOrganizationId: ORG_B,
          expectedTaskId: TASK_1,
          expectedResultDigestSha256: digest,
        }),
      (err: unknown) =>
        err instanceof BrokerAuthError && err.code === "cross_tenant_mismatch",
    );
  });

  it("4. rejects wrong workload identity", async () => {
    const store = new InMemoryBrokerAuthStore();
    const broker = new BrokerAuthProtocol({
      brokerId: "broker-1",
      workerId: "worker-1",
      store,
    });
    const envelope = await broker.issueTaskAuthorization({
      organizationId: ORG_A,
      taskId: TASK_1,
    });

    const tampered = {
      ...envelope,
      claims: {
        ...envelope.claims,
        workloadType: "ingest" as unknown as "analysis",
      },
    };

    expect(() =>
      verifyAuthorizationAndSignWorkloadProof({
        bootstrap: broker.getBootstrapContext(),
        auth: tampered,
        expectedOrganizationId: ORG_A,
        expectedTaskId: TASK_1,
      }),
    ).toThrowError(expect.objectContaining({ code: "workload_mismatch" }));
  });

  it("5. rejects unauthorized operations", async () => {
    const store = new InMemoryBrokerAuthStore();
    const broker = new BrokerAuthProtocol({
      brokerId: "broker-1",
      workerId: "worker-1",
      store,
    });
    const envelope = await broker.issueTaskAuthorization({
      organizationId: ORG_A,
      taskId: TASK_1,
      permittedOperations: [],
    });

    expect(() =>
      verifyAuthorizationAndSignWorkloadProof({
        bootstrap: broker.getBootstrapContext("phase3.static_analyze"),
        auth: envelope,
        expectedOrganizationId: ORG_A,
        expectedTaskId: TASK_1,
      }),
    ).toThrowError(expect.objectContaining({ code: "unauthorized_operation" }));
  });

  it("6. prevents credential replay", async () => {
    const store = new InMemoryBrokerAuthStore();
    const broker = new BrokerAuthProtocol({
      brokerId: "broker-1",
      workerId: "worker-1",
      store,
    });
    const envelope = await broker.issueTaskAuthorization({
      organizationId: ORG_A,
      taskId: TASK_1,
    });
    const verified = verifyAuthorizationAndSignWorkloadProof({
      bootstrap: broker.getBootstrapContext(),
      auth: envelope,
      expectedOrganizationId: ORG_A,
      expectedTaskId: TASK_1,
    });
    const digest = sha256Hex("res");
    const proof = verified.buildProof(digest);

    await broker.verifyAndConsumeWorkloadResult({
      issuedEnvelope: envelope,
      proof,
      expectedOrganizationId: ORG_A,
      expectedTaskId: TASK_1,
      expectedResultDigestSha256: digest,
    });

    await assert.rejects(
      () =>
        broker.verifyAndConsumeWorkloadResult({
          issuedEnvelope: envelope,
          proof,
          expectedOrganizationId: ORG_A,
          expectedTaskId: TASK_1,
          expectedResultDigestSha256: digest,
        }),
      (err: unknown) =>
        err instanceof BrokerAuthError && err.code === "replayed",
    );
  });

  it("7. rejects expired credentials", async () => {
    let nowMs = 1_700_000_000_000;
    const store = new InMemoryBrokerAuthStore();
    const broker = new BrokerAuthProtocol({
      brokerId: "broker-1",
      workerId: "worker-1",
      store,
      now: () => nowMs,
    });
    const envelope = await broker.issueTaskAuthorization({
      organizationId: ORG_A,
      taskId: TASK_1,
      ttlMs: 1_000,
    });

    nowMs += 2_000;
    const digest = sha256Hex("res");
    await assert.rejects(
      () =>
        broker.verifyAndConsumeWorkloadResult({
          issuedEnvelope: envelope,
          proof: {
            tokenId: envelope.claims.tokenId,
            workloadNonce: "n",
            resultDigestSha256: digest,
            hmacSha256B64: "m",
          },
          expectedOrganizationId: ORG_A,
          expectedTaskId: TASK_1,
          expectedResultDigestSha256: digest,
        }),
      (err: unknown) =>
        err instanceof BrokerAuthError && err.code === "expired",
    );
  });

  it("8. rejects explicitly revoked credentials", async () => {
    const store = new InMemoryBrokerAuthStore();
    const broker = new BrokerAuthProtocol({
      brokerId: "broker-1",
      workerId: "worker-1",
      store,
    });
    const envelope = await broker.issueTaskAuthorization({
      organizationId: ORG_A,
      taskId: TASK_1,
    });
    const verified = verifyAuthorizationAndSignWorkloadProof({
      bootstrap: broker.getBootstrapContext(),
      auth: envelope,
      expectedOrganizationId: ORG_A,
      expectedTaskId: TASK_1,
    });
    const digest = sha256Hex("res");
    const proof = verified.buildProof(digest);

    const revoked = await broker.revokeTaskAuthorization({
      tokenId: envelope.claims.tokenId,
      organizationId: ORG_A,
      taskId: TASK_1,
      workloadType: "analysis",
    });
    assert.equal(revoked, "revoked");

    await assert.rejects(
      () =>
        broker.verifyAndConsumeWorkloadResult({
          issuedEnvelope: envelope,
          proof,
          expectedOrganizationId: ORG_A,
          expectedTaskId: TASK_1,
          expectedResultDigestSha256: digest,
        }),
      (err: unknown) =>
        err instanceof BrokerAuthError && err.code === "revoked",
    );
  });

  it("9. rejects missing or invalid authentication bootstrap and obsolete FLUXORA_TASK_TOKEN", () => {
    expect(() =>
      verifyAuthorizationAndSignWorkloadProof({
        bootstrap: undefined,
        auth: undefined,
        expectedOrganizationId: ORG_A,
        expectedTaskId: TASK_1,
      }),
    ).toThrowError(expect.objectContaining({ code: "missing_bootstrap" }));

    const { publicKey } = generateKeyPairSync("ed25519");
    expect(() =>
      verifyAuthorizationAndSignWorkloadProof({
        bootstrap: {
          brokerPublicKeyPem: publicKey
            .export({ type: "spki", format: "pem" })
            .toString(),
          expectedAudience: "fluxora.analysis.sandbox",
          expectedWorkloadType: "analysis",
          requiredOperation: "phase3.static_analyze",
        },
        auth: undefined,
        expectedOrganizationId: ORG_A,
        expectedTaskId: TASK_1,
      }),
    ).toThrowError(expect.objectContaining({ code: "missing_bootstrap" }));

    expect(() =>
      assertNoObsoleteTaskTokenEnv({ FLUXORA_TASK_TOKEN: "reusable-secret" }),
    ).toThrowError(expect.objectContaining({ code: "malformed_credential" }));
  });

  it("10. allows only one winner on concurrent attempts to consume the same authorization", async () => {
    const store = new InMemoryBrokerAuthStore();
    const broker = new BrokerAuthProtocol({
      brokerId: "broker-1",
      workerId: "worker-1",
      store,
    });
    const envelope = await broker.issueTaskAuthorization({
      organizationId: ORG_A,
      taskId: TASK_1,
    });
    const verified = verifyAuthorizationAndSignWorkloadProof({
      bootstrap: broker.getBootstrapContext(),
      auth: envelope,
      expectedOrganizationId: ORG_A,
      expectedTaskId: TASK_1,
    });
    const digest = sha256Hex("concurrent-res");
    const proof = verified.buildProof(digest);

    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        broker.verifyAndConsumeWorkloadResult({
          issuedEnvelope: envelope,
          proof,
          expectedOrganizationId: ORG_A,
          expectedTaskId: TASK_1,
          expectedResultDigestSha256: digest,
        }),
      ),
    );

    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    const rejected = outcomes.filter((o) => o.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 4);
    for (const r of rejected) {
      assert.ok(r.reason instanceof BrokerAuthError);
      assert.equal(r.reason.code, "replayed");
    }
  });

  it("fails closed when the durable store is unavailable", async () => {
    const failingStore: BrokerAuthStore = {
      async issue() {},
      async consumeOnce() {
        throw new Error("connection refused");
      },
      async revoke() {
        throw new Error("connection refused");
      },
    };
    const broker = new BrokerAuthProtocol({
      brokerId: "broker-1",
      workerId: "worker-1",
      store: failingStore,
    });
    const envelope = await broker.issueTaskAuthorization({
      organizationId: ORG_A,
      taskId: TASK_1,
    });
    const verified = verifyAuthorizationAndSignWorkloadProof({
      bootstrap: broker.getBootstrapContext(),
      auth: envelope,
      expectedOrganizationId: ORG_A,
      expectedTaskId: TASK_1,
    });
    const digest = sha256Hex("res");
    await assert.rejects(
      () =>
        broker.verifyAndConsumeWorkloadResult({
          issuedEnvelope: envelope,
          proof: verified.buildProof(digest),
          expectedOrganizationId: ORG_A,
          expectedTaskId: TASK_1,
          expectedResultDigestSha256: digest,
        }),
      (err: unknown) =>
        err instanceof BrokerAuthError && err.code === "store_unavailable",
    );

    await assert.rejects(
      () =>
        broker.revokeTaskAuthorization({
          tokenId: envelope.claims.tokenId,
          organizationId: ORG_A,
          taskId: TASK_1,
          workloadType: "analysis",
        }),
      (err: unknown) =>
        err instanceof BrokerAuthError && err.code === "store_unavailable",
    );
  });

  describe("scoped revocation regression tests", () => {
    it("denies revocation for wrong organization, task, workload, or worker while keeping token consumable", async () => {
      const store = new InMemoryBrokerAuthStore();
      const broker = new BrokerAuthProtocol({
        brokerId: "broker-1",
        workerId: "worker-analysis-1",
        store,
      });
      const envelope = await broker.issueTaskAuthorization({
        organizationId: ORG_A,
        taskId: TASK_1,
        workloadType: "analysis",
      });

      // Wrong organization
      assert.equal(
        await store.revoke({
          tokenId: envelope.claims.tokenId,
          organizationId: ORG_B,
          taskId: TASK_1,
          workloadType: "analysis",
          workerId: "worker-analysis-1",
        }),
        "scope_mismatch",
      );

      // Wrong task
      assert.equal(
        await store.revoke({
          tokenId: envelope.claims.tokenId,
          organizationId: ORG_A,
          taskId: TASK_2,
          workloadType: "analysis",
          workerId: "worker-analysis-1",
        }),
        "scope_mismatch",
      );

      // Wrong workload
      assert.equal(
        await store.revoke({
          tokenId: envelope.claims.tokenId,
          organizationId: ORG_A,
          taskId: TASK_1,
          workloadType: "ingest",
          workerId: "worker-analysis-1",
        }),
        "scope_mismatch",
      );

      // Wrong worker
      assert.equal(
        await store.revoke({
          tokenId: envelope.claims.tokenId,
          organizationId: ORG_A,
          taskId: TASK_1,
          workloadType: "analysis",
          workerId: "worker-analysis-rogue",
        }),
        "scope_mismatch",
      );

      // Another tenant's token remains consumable after failed revocation attempts
      const verified = verifyAuthorizationAndSignWorkloadProof({
        bootstrap: broker.getBootstrapContext(),
        auth: envelope,
        expectedOrganizationId: ORG_A,
        expectedTaskId: TASK_1,
      });
      const digest = sha256Hex("still-valid");
      await broker.verifyAndConsumeWorkloadResult({
        issuedEnvelope: envelope,
        proof: verified.buildProof(digest),
        expectedOrganizationId: ORG_A,
        expectedTaskId: TASK_1,
        expectedResultDigestSha256: digest,
      });

      // Already-consumed tokens cannot be revoked
      assert.equal(
        await broker.revokeTaskAuthorization({
          tokenId: envelope.claims.tokenId,
          organizationId: ORG_A,
          taskId: TASK_1,
          workloadType: "analysis",
        }),
        "already_consumed",
      );
    });

    it("serializes concurrent consume and revoke safely", async () => {
      const store = new InMemoryBrokerAuthStore();
      const broker = new BrokerAuthProtocol({
        brokerId: "broker-1",
        workerId: "worker-analysis-1",
        store,
      });
      const envelope = await broker.issueTaskAuthorization({
        organizationId: ORG_A,
        taskId: TASK_1,
      });
      const verified = verifyAuthorizationAndSignWorkloadProof({
        bootstrap: broker.getBootstrapContext(),
        auth: envelope,
        expectedOrganizationId: ORG_A,
        expectedTaskId: TASK_1,
      });
      const digest = sha256Hex("race");
      const proof = verified.buildProof(digest);

      const [consumeRes, revokeRes] = await Promise.all([
        broker
          .verifyAndConsumeWorkloadResult({
            issuedEnvelope: envelope,
            proof,
            expectedOrganizationId: ORG_A,
            expectedTaskId: TASK_1,
            expectedResultDigestSha256: digest,
          })
          .then(
            () => "consumed" as const,
            (e: unknown) =>
              e instanceof BrokerAuthError ? e.code : "unexpected",
          ),
        broker.revokeTaskAuthorization({
          tokenId: envelope.claims.tokenId,
          organizationId: ORG_A,
          taskId: TASK_1,
        }),
      ]);

      const validOutcome =
        (consumeRes === "consumed" && revokeRes === "already_consumed") ||
        (consumeRes === "revoked" && revokeRes === "revoked");
      assert.equal(
        validOutcome,
        true,
        `unexpected concurrent outcome: consume=${consumeRes}, revoke=${revokeRes}`,
      );
    });
  });
});
