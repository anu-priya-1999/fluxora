import { PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { afterEach, test } from "vitest";

import {
  assertProductionTlsEnabled,
  bootstrapSecretsClient,
  CachedSecretsClient,
  EnvSecretsProvider,
  FilesystemObjectStorage,
  InMemoryRedisAdapter,
  ProductionSecurityError,
  RedisAdapter,
  RedisTlsConfigurationError,
  S3ConfigurationError,
  S3ObjectStorage,
  cacheKey,
  organizationRedisKey,
  snapshotObjectKey,
  validateRedisConnectionUrl,
} from "./index.ts";

const originalNodeEnv = process.env.NODE_ENV;
const originalRedisCa = process.env.REDIS_TLS_CA;
const originalRedisCaPath = process.env.REDIS_TLS_CA_PATH;

afterEach(() => {
  if (originalNodeEnv === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = originalNodeEnv;
  }
  if (originalRedisCa === undefined) {
    delete process.env.REDIS_TLS_CA;
  } else {
    process.env.REDIS_TLS_CA = originalRedisCa;
  }
  if (originalRedisCaPath === undefined) {
    delete process.env.REDIS_TLS_CA_PATH;
  } else {
    process.env.REDIS_TLS_CA_PATH = originalRedisCaPath;
  }
});

test("redis key helpers create tenant-scoped keys", () => {
  assert.equal(
    organizationRedisKey("org-1", "cache", "repo-1"),
    "org:org-1:cache:repo-1",
  );

  assert.equal(cacheKey("org-1", "repo-1"), "org:org-1:cache:repo-1");

  assert.throws(
    () => organizationRedisKey("", "cache", "key"),
    /organizationId is required/,
  );
});

test("in-memory redis supports TTL and set-if-absent", async () => {
  const redis = new InMemoryRedisAdapter();

  assert.equal(await redis.ping(), true);

  assert.equal(await redis.setIfAbsent("lock:test", "first"), true);

  assert.equal(await redis.setIfAbsent("lock:test", "second"), false);

  assert.equal(await redis.get("lock:test"), "first");

  await redis.set("counter", "10");

  assert.equal(await redis.increment("counter"), 11);

  assert.equal(await redis.delete("counter"), true);

  assert.equal(await redis.get("counter"), null);

  await redis.close();
});

test("snapshot object keys are tenant scoped", () => {
  assert.equal(
    snapshotObjectKey("org-1", "repo-1", "snapshot-1", "source/index.ts"),
    "org-1/repo-1/snapshot-1/source/index.ts",
  );

  assert.throws(
    () =>
      snapshotObjectKey("org-1", "repo-1", "snapshot-1", "../../secret.txt"),
    /invalid path/,
  );
});

test("filesystem object storage writes, reads, checks and deletes", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fluxora-storage-"));

  try {
    const storage = new FilesystemObjectStorage({
      rootDirectory: root,
    });

    const key = snapshotObjectKey(
      "org-1",
      "repo-1",
      "snapshot-1",
      "source/index.ts",
    );

    const body = new TextEncoder().encode("export const value = 42;");

    assert.equal(await storage.exists(key), false);

    await storage.put(key, body, {
      contentType: "text/typescript",
    });

    assert.equal(await storage.exists(key), true);

    const result = await storage.get(key);

    assert.equal(new TextDecoder().decode(result), "export const value = 42;");

    assert.equal(await storage.delete(key), true);
    assert.equal(await storage.exists(key), false);
    assert.equal(await storage.delete(key), false);

    await storage.close();
  } finally {
    await rm(root, {
      recursive: true,
      force: true,
    });
  }
});

test("filesystem object storage rejects path traversal", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "fluxora-storage-"));

  try {
    const storage = new FilesystemObjectStorage({
      rootDirectory: root,
    });

    await assert.rejects(
      () =>
        storage.put("../../outside.txt", new TextEncoder().encode("blocked")),
      /invalid object key/,
    );

    await storage.close();
  } finally {
    await rm(root, {
      recursive: true,
      force: true,
    });
  }
});

test("environment secrets provider reads configured secrets", async () => {
  const provider = new EnvSecretsProvider({
    FLUXORA_TEST_SECRET: "secret-value",
  });

  assert.deepEqual(await provider.getSecret("FLUXORA_TEST_SECRET"), {
    value: "secret-value",
  });

  await assert.rejects(
    () => provider.getSecret("MISSING_SECRET"),
    /not configured/,
  );
});

test("cached secrets client caches values until TTL expires", async () => {
  let calls = 0;

  const source = new EnvSecretsProvider({
    FLUXORA_TEST_SECRET: "secret-value",
  });

  const countingSource = {
    async getSecret(name: string) {
      calls += 1;
      return source.getSecret(name);
    },
  };

  const cached = new CachedSecretsClient(countingSource, {
    ttlSeconds: 60,
  });

  await cached.getSecret("FLUXORA_TEST_SECRET");
  await cached.getSecret("FLUXORA_TEST_SECRET");

  assert.equal(calls, 1);

  cached.clearSecret("FLUXORA_TEST_SECRET");

  await cached.getSecret("FLUXORA_TEST_SECRET");

  assert.equal(calls, 2);
});

test("in-memory redis incrementWithWindow atomically increments and preserves TTL", async () => {
  const redis = new InMemoryRedisAdapter();

  const first = await redis.incrementWithWindow("org:org-1:rate-limit:chat_query", 60);
  assert.equal(first.count, 1);
  assert.equal(first.ttlSeconds, 60);

  const concurrent = await Promise.all(
    Array.from({ length: 5 }, () =>
      redis.incrementWithWindow("org:org-1:rate-limit:chat_query", 60),
    ),
  );
  assert.deepEqual(
    concurrent.map((r) => r.count),
    [2, 3, 4, 5, 6],
  );
  assert.ok(concurrent.every((r) => r.ttlSeconds > 0 && r.ttlSeconds <= 60));

  await assert.rejects(
    () => redis.incrementWithWindow("org:org-1:rate-limit:chat_query", 0),
    /positive integer/,
  );

  await redis.close();
});

test("Step 84: RedisAdapter enforces rediss:// in production and rejects certificate bypasses", async () => {
  const prodUrl = "redis://:super_secret_token@valkey.internal:6379";

  assert.throws(
    () =>
      validateRedisConnectionUrl(prodUrl, {
        env: { NODE_ENV: "production" },
      }),
    (err: unknown) => {
      assert.ok(err instanceof RedisTlsConfigurationError);
      assert.ok(!err.message.includes("super_secret_token"));
      assert.ok(!err.message.includes("valkey.internal"));
      return true;
    },
  );

  assert.throws(
    () =>
      validateRedisConnectionUrl(
        "rediss://:super_secret_token@valkey.internal:6379?rejectUnauthorized=false",
        { env: { NODE_ENV: "production" } },
      ),
    RedisTlsConfigurationError,
  );

  assert.throws(
    () =>
      validateRedisConnectionUrl(
        "rediss://:super_secret_token@valkey.internal:6379",
        {
          env: {
            NODE_ENV: "production",
            NODE_TLS_REJECT_UNAUTHORIZED: "0",
          },
        },
      ),
    RedisTlsConfigurationError,
  );

  assert.throws(
    () =>
      validateRedisConnectionUrl(
        "redis://localhost:6379",
        { requireTls: true, env: { NODE_ENV: "test" } },
      ),
    RedisTlsConfigurationError,
  );

  const validProd = validateRedisConnectionUrl(
    "rediss://:super_secret_token@valkey.internal:6379",
    { env: { NODE_ENV: "production" } },
  );
  assert.equal(validProd.useTls, true);

  const validDev = validateRedisConnectionUrl("redis://localhost:6379", {
    env: { NODE_ENV: "development" },
  });
  assert.equal(validDev.useTls, false);

  process.env.NODE_ENV = "production";
  assert.throws(
    () => new RedisAdapter({ url: prodUrl }),
    RedisTlsConfigurationError,
  );

  process.env.REDIS_TLS_CA_PATH = "/nonexistent/valkey-ca.pem";
  assert.throws(
    () =>
      new RedisAdapter({
        url: "rediss://:super_secret_token@valkey.internal:6379",
      }),
    RedisTlsConfigurationError,
  );

  const dir = await mkdtemp(path.join(os.tmpdir(), "fluxora-redis-ca-"));
  const caPath = path.join(dir, "valkey-ca.pem");
  await writeFile(
    caPath,
    "-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtest\n-----END CERTIFICATE-----\n",
    "utf8",
  );
  try {
    process.env.REDIS_TLS_CA_PATH = caPath;
    const adapter = new RedisAdapter({
      url: "rediss://:super_secret_token@valkey.internal:6379",
    });
    await adapter.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Step 84: S3ObjectStorage enforces aws:kms + SSEKMSKeyId and https endpoints in production", async () => {
  const sentCommands: unknown[] = [];
  const mockClient = {
    async send(command: unknown) {
      sentCommands.push(command);
      return {};
    },
    destroy() {},
  } as unknown as S3Client;

  const kmsStorage = new S3ObjectStorage({
    bucket: "fluxora-prod-snapshots",
    region: "us-east-1",
    kmsKeyId: "arn:aws:kms:us-east-1:123456789012:key/test-key-id",
    client: mockClient,
  });

  await kmsStorage.put(
    "org-1/repo-1/snap-1/snapshot.tar.gz",
    new TextEncoder().encode("payload"),
    { contentType: "application/gzip" },
  );

  assert.equal(sentCommands.length, 1);
  const putCommand = sentCommands[0] as PutObjectCommand;
  assert.ok(putCommand instanceof PutObjectCommand);
  assert.equal(putCommand.input.ServerSideEncryption, "aws:kms");
  assert.equal(
    putCommand.input.SSEKMSKeyId,
    "arn:aws:kms:us-east-1:123456789012:key/test-key-id",
  );

  assert.throws(
    () =>
      new S3ObjectStorage({
        bucket: "fluxora-prod-snapshots",
        region: "us-east-1",
        requireKms: true,
        client: mockClient,
      }),
    S3ConfigurationError,
  );

  assert.throws(
    () =>
      new S3ObjectStorage({
        bucket: "fluxora-prod-snapshots",
        region: "us-east-1",
        kmsKeyId: "arn:aws:kms:us-east-1:123456789012:key/test-key-id",
        endpoint: "http://minio.internal:9000",
        requireKms: true,
        client: mockClient,
      }),
    S3ConfigurationError,
  );

  process.env.NODE_ENV = "production";
  assert.throws(
    () =>
      new S3ObjectStorage({
        bucket: "fluxora-prod-snapshots",
        region: "us-east-1",
        client: mockClient,
      }),
    S3ConfigurationError,
  );

  assert.throws(
    () =>
      new S3ObjectStorage({
        bucket: "fluxora-prod-snapshots",
        region: "us-east-1",
        kmsKeyId: "arn:aws:kms:us-east-1:123456789012:key/test-key-id",
        endpoint: "http://minio.internal:9000",
        client: mockClient,
      }),
    S3ConfigurationError,
  );

  assert.throws(
    () =>
      new FilesystemObjectStorage({
        rootDirectory: os.tmpdir(),
      }),
    /prohibited in NODE_ENV=production/,
  );

  const prodStorage = new S3ObjectStorage({
    bucket: "fluxora-prod-snapshots",
    region: "us-east-1",
    kmsKeyId: "arn:aws:kms:us-east-1:123456789012:key/test-key-id",
    endpoint: "https://s3.us-east-1.amazonaws.com",
    client: mockClient,
  });
  await prodStorage.close();
});

test("Step 84: assertProductionTlsEnabled and bootstrapSecretsClient reject NODE_TLS_REJECT_UNAUTHORIZED=0 in production", () => {
  assert.throws(
    () =>
      assertProductionTlsEnabled({
        NODE_ENV: "production",
        NODE_TLS_REJECT_UNAUTHORIZED: "0",
      }),
    ProductionSecurityError,
  );

  // Non-production permits local override
  assertProductionTlsEnabled({
    NODE_ENV: "development",
    NODE_TLS_REJECT_UNAUTHORIZED: "0",
  });

  const prevRole = process.env.FLUXORA_SERVICE_ROLE;
  const prevPool = process.env.FLUXORA_WORKER_POOL;
  const prevTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  try {
    delete process.env.FLUXORA_WORKER_POOL;
    process.env.FLUXORA_SERVICE_ROLE = "api";
    process.env.NODE_ENV = "production";
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    assert.throws(
      () => bootstrapSecretsClient({ provider: "aws_secrets_manager" }),
      ProductionSecurityError,
    );
  } finally {
    if (prevRole === undefined) {
      delete process.env.FLUXORA_SERVICE_ROLE;
    } else {
      process.env.FLUXORA_SERVICE_ROLE = prevRole;
    }
    if (prevPool === undefined) {
      delete process.env.FLUXORA_WORKER_POOL;
    } else {
      process.env.FLUXORA_WORKER_POOL = prevPool;
    }
    if (prevTls === undefined) {
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    } else {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevTls;
    }
  }
});
