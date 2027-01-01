import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

import type {
  ObjectMetadata,
  ObjectStorageClient,
} from "./client.ts";

export class S3ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "S3ConfigurationError";
  }
}

export interface S3ObjectStorageOptions {
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle?: boolean;
  kmsKeyId?: string;
  requireKms?: boolean;
  client?: S3Client;
}

export class S3ObjectStorage implements ObjectStorageClient {
  private readonly bucket: string;
  private readonly kmsKeyId: string | undefined;
  private readonly client: S3Client;

  constructor(options: S3ObjectStorageOptions) {
    if (!options.bucket.trim()) {
      throw new Error("S3 bucket is required");
    }

    if (!options.region.trim() && !options.client) {
      throw new Error("S3 region is required");
    }

    const isProduction =
      process.env.NODE_ENV?.trim().toLowerCase() === "production";
    if (isProduction && process.env.NODE_TLS_REJECT_UNAUTHORIZED?.trim() === "0") {
      throw new S3ConfigurationError(
        "NODE_TLS_REJECT_UNAUTHORIZED=0 is prohibited in NODE_ENV=production.",
      );
    }
    const requireKms = isProduction || options.requireKms === true;

    const normalizedKmsKeyId =
      options.kmsKeyId !== undefined ? options.kmsKeyId.trim() : undefined;
    if (options.kmsKeyId !== undefined && !normalizedKmsKeyId) {
      throw new S3ConfigurationError("S3 kmsKeyId must not be empty.");
    }

    if (requireKms && !normalizedKmsKeyId) {
      throw new S3ConfigurationError(
        "S3 kmsKeyId is required in production for aws:kms server-side encryption.",
      );
    }

    if (options.endpoint !== undefined) {
      const trimmedEndpoint = options.endpoint.trim();
      if (!trimmedEndpoint) {
        throw new S3ConfigurationError("S3 endpoint must not be empty.");
      }
      let parsedEndpoint: URL;
      try {
        parsedEndpoint = new URL(trimmedEndpoint);
      } catch {
        throw new S3ConfigurationError("S3 endpoint is not a valid URL.");
      }
      if (requireKms && parsedEndpoint.protocol !== "https:") {
        throw new S3ConfigurationError(
          "S3 endpoint must use https:// in production.",
        );
      }
    }

    this.bucket = options.bucket;
    this.kmsKeyId = normalizedKmsKeyId;

    this.client =
      options.client ??
      new S3Client({
        region: options.region,
        ...(options.endpoint
          ? {
              endpoint: options.endpoint,
              forcePathStyle: options.forcePathStyle ?? false,
            }
          : {}),
      });
  }

  async put(
    key: string,
    body: Uint8Array,
    options?: ObjectMetadata,
  ): Promise<void> {
    if (!key.trim()) {
      throw new Error("object key is required");
    }

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: options?.contentType,
        Metadata: options?.metadata,
        ...(this.kmsKeyId !== undefined
          ? {
              ServerSideEncryption: "aws:kms",
              SSEKMSKeyId: this.kmsKeyId,
            }
          : {}),
      }),
    );
  }

  async get(key: string): Promise<Uint8Array> {
    if (!key.trim()) {
      throw new Error("object key is required");
    }

    const response = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );

    if (!response.Body) {
      throw new Error(`Object body is missing for key: ${key}`);
    }

    return response.Body.transformToByteArray();
  }

  async exists(key: string): Promise<boolean> {
    if (!key.trim()) {
      throw new Error("object key is required");
    }

    try {
      await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );

      return true;
    } catch (error) {
      if (this.isNotFound(error)) {
        return false;
      }

      throw error;
    }
  }

  async delete(key: string): Promise<boolean> {
    if (!key.trim()) {
      throw new Error("object key is required");
    }

    const existed = await this.exists(key);

    if (!existed) {
      return false;
    }

    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );

    return true;
  }

  async close(): Promise<void> {
    this.client.destroy();
  }

  private isNotFound(error: unknown): boolean {
    if (!error || typeof error !== "object") {
      return false;
    }

    const candidate = error as {
      name?: string;
      $metadata?: {
        httpStatusCode?: number;
      };
    };

    return (
      candidate.name === "NotFound" ||
      candidate.name === "NoSuchKey" ||
      candidate.$metadata?.httpStatusCode === 404
    );
  }
}