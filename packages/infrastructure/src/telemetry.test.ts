import assert from "node:assert/strict";
import type { S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";

const { recordS3OperationSpy, recordRedisOperationSpy } = vi.hoisted(() => ({
  recordS3OperationSpy: vi.fn(),
  recordRedisOperationSpy: vi.fn(),
}));

vi.mock("@fluxora/observability/signals", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@fluxora/observability/signals")>();
  return {
    ...actual,
    recordS3Operation: recordS3OperationSpy,
    recordRedisOperation: recordRedisOperationSpy,
  };
});

import { S3ObjectStorage } from "./object-storage/s3.ts";
import { RedisAdapter } from "./redis/node-redis.ts";

describe("S3 and Redis adapter telemetry (Step 86)", () => {
  afterEach(() => {
    recordS3OperationSpy.mockClear();
    recordRedisOperationSpy.mockClear();
  });

  it("records S3 put, exists (not_found), and error telemetry without sensitive data", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(Object.assign(new Error("NotFound"), { name: "NotFound" }))
      .mockRejectedValueOnce(Object.assign(new Error("AccessDenied"), { Code: "AccessDenied" }));

    const storage = new S3ObjectStorage({
      bucket: "fluxora-test",
      region: "us-east-1",
      client: { send, destroy: vi.fn() } as unknown as S3Client,
    });

    await storage.put("org-1/repo-1/file.ts", new Uint8Array([1, 2, 3]));
    assert.equal(await storage.exists("org-1/repo-1/missing.ts"), false);
    await assert.rejects(
      () => storage.put("org-1/repo-1/denied.ts", new Uint8Array([1])),
      /AccessDenied/,
    );

    expect(recordS3OperationSpy).toHaveBeenNthCalledWith(
      1,
      "put",
      "success",
      expect.any(Number),
    );
    expect(recordS3OperationSpy).toHaveBeenNthCalledWith(
      2,
      "exists",
      "not_found",
      expect.any(Number),
    );
    expect(recordS3OperationSpy).toHaveBeenNthCalledWith(
      3,
      "put",
      "error",
      expect.any(Number),
      "AccessDenied",
    );
  });

  it("records RedisAdapter operations and errors with bounded error types", async () => {
    const adapter = new RedisAdapter({
      url: "redis://localhost:6379",
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fakeClient = (adapter as any).client;
    Object.defineProperty(fakeClient, "isOpen", {
      value: true,
      configurable: true,
    });
    fakeClient.ping = vi.fn().mockResolvedValueOnce("PONG");
    fakeClient.eval = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));

    assert.equal(await adapter.ping(), true);
    await assert.rejects(
      () => adapter.incrementWithWindow("org:org-1:rate:chat", 60),
      /ECONNREFUSED/,
    );

    expect(recordRedisOperationSpy).toHaveBeenNthCalledWith(
      1,
      "ping",
      "success",
      expect.any(Number),
    );
    expect(recordRedisOperationSpy).toHaveBeenNthCalledWith(
      2,
      "increment_with_window",
      "error",
      expect.any(Number),
      "ECONNREFUSED",
    );
  });
});
