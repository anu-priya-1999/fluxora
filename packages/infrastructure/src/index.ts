export type {
  RedisClient,
  RedisRateLimitIncrementResult,
  RedisSetOptions,
} from "./redis/client.ts";

export { InMemoryRedisAdapter } from "./redis/in-memory.ts";

export {
  organizationRedisKey,
  cacheKey,
  lockKey,
  rateLimitKey,
} from "./redis/keys.ts";

export {
  RedisAdapter,
  RedisTlsConfigurationError,
  validateRedisConnectionUrl,
} from "./redis/node-redis.ts";

export type {
  RedisAdapterOptions,
} from "./redis/node-redis.ts";

export type {
  ObjectMetadata,
  ObjectStorageClient,
} from "./object-storage/client.ts";

export { snapshotObjectKey } from "./object-storage/paths.ts";

export { FilesystemObjectStorage } from "./object-storage/filesystem.ts";

export type {
  FilesystemObjectStorageOptions,
} from "./object-storage/filesystem.ts";

export {
  S3ConfigurationError,
  S3ObjectStorage,
} from "./object-storage/s3.ts";

export { assertProductionTlsEnabled } from "./tls.ts";

export type {
  S3ObjectStorageOptions,
} from "./object-storage/s3.ts";

export type {
  SecretValue,
  SecretsClient,
} from "./secrets/client.ts";

export { EnvSecretsProvider } from "./secrets/env.ts";

export { CachedSecretsClient } from "./secrets/cached.ts";

export type {
  CachedSecretsClientOptions,
} from "./secrets/cached.ts";

export { SecretsManagerProvider } from "./secrets/aws-secrets-manager.ts";

export type {
  SecretsManagerProviderOptions,
} from "./secrets/aws-secrets-manager.ts";

export {
  DEFAULT_SECRETS_CACHE_TTL_SECONDS,
  MAX_SECRETS_CACHE_TTL_SECONDS,
  RUNTIME_SECRET_ALLOWLISTS,
  SecretsAccessDeniedError,
  SecretsBootstrapError,
  bootstrapSecretsClient,
  resolveRequiredSecret,
  type SecretsBootstrapOptions,
  type SecretsProviderKind,
  type SecretsRuntimeScope,
} from "./secrets/bootstrap.ts";

export { ScopedSecretsClient } from "./secrets/scoped.ts";

export {
  AES_256_KEY_BYTES,
  ENVELOPE_ALGORITHM,
  ENVELOPE_FORMAT_VERSION,
  ENVELOPE_PREFIX,
  EnvelopeDecryptionError,
  EnvelopeFormatError,
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  KeyAccessDeniedError,
  KeyProviderError,
  KmsError,
  ProductionSecurityError,
  type DecryptDataKeyInput,
  type DecryptResult,
  type EncryptResult,
  type EncryptionAadContext,
  type EnvelopeContext,
  type EnvelopeMetadata,
  type GeneratedDataKey,
  type KeyMetadata,
  type KeyOperationContext,
  type KeyProvider,
  type ParsedEnvelope,
} from "./kms/types.ts";

export { buildCanonicalAad, validateAadContext } from "./kms/aad.ts";

export {
  EnvelopeEncryptor,
  parseEnvelope,
  serializeEnvelope,
  type DecryptEnvelopeOptions,
} from "./kms/envelope.ts";

export {
  LocalTestKeyProvider,
  type LocalTestKeyMaterial,
  type LocalTestKeyProviderOptions,
} from "./kms/local-test-key-provider.ts";

export {
  AuthorizedKeyProvider,
  authorizeKeyOperation,
  isAnalysisIdentity,
  type KeyAuthorizationRequest,
  type KeyCallerService,
  type KeyOperation,
  type KeyPurpose,
  type TrustedKeyCallerIdentity,
} from "./kms/authorization.ts";

export {
  createApiKeyIdentity,
  createIngestWorkerKeyIdentity,
  createRotationCliKeyIdentity,
} from "./kms/bootstrap.ts";

export {
  UnsupportedEnvelopeForRotationError,
  rotateEnvelope,
  type RotateEnvelopeInput,
  type RotateEnvelopeResult,
  type RotationAuditEvent,
  type RotationOutcome,
} from "./kms/rotation.ts";