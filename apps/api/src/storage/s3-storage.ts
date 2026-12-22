import { Readable } from "node:stream";
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { MAX_ATTACHMENT_SIZE_BYTES } from "@empulz/shared";
import type { PresignedUploadPayload, StorageService } from "./storage-service.js";
import { StorageEmptyPayloadError, StoragePayloadTooLargeError } from "./storage-service.js";

export const S3_UPLOAD_EXPIRES_IN_SECONDS = 900; // 15 minutes
export const S3_DOWNLOAD_EXPIRES_IN_SECONDS = 3600; // 1 hour

export interface S3StorageConfig {
  endpoint?: string;
  region?: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}

export type S3PresignerFn = (
  client: S3Client,
  command: PutObjectCommand | GetObjectCommand,
  options: { expiresIn: number },
) => Promise<string>;

const SAFE_S3_KEY_REGEX = /^[A-Za-z0-9._-]+$/;

function isValidStorageKey(storageKey: string): boolean {
  return Boolean(
    storageKey &&
    SAFE_S3_KEY_REGEX.test(storageKey) &&
    !storageKey.includes("..") &&
    !storageKey.endsWith(".meta.json"),
  );
}

function isNotFoundS3Error(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e.name === "NotFound" || e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404;
}

/**
 * Builds an S3ClientConfig supporting AWS S3, Cloudflare R2, MinIO, and Supabase Storage
 * (`https://<project-ref>.supabase.co/storage/v1/s3`) with path-style URLs for custom endpoints.
 */
export function buildS3ClientConfig(config: S3StorageConfig): S3ClientConfig {
  const endpoint = config.endpoint?.trim().replace(/\/+$/, "");
  return {
    region: config.region ?? "auto",
    ...(endpoint
      ? {
          endpoint,
          forcePathStyle: config.forcePathStyle ?? true,
          requestChecksumCalculation: "WHEN_REQUIRED" as const,
        }
      : config.forcePathStyle !== undefined
        ? { forcePathStyle: config.forcePathStyle }
        : {}),
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  };
}

/**
 * Creates an S3 / Cloudflare R2 / Supabase Storage compatible StorageService generating presigned PutObject/GetObject URLs.
 */
export function createS3StorageService(
  config: S3StorageConfig,
  deps?: {
    s3Client?: S3Client;
    presignFn?: S3PresignerFn;
  },
): StorageService {
  const client = deps?.s3Client ?? new S3Client(buildS3ClientConfig(config));

  const presign: S3PresignerFn = deps?.presignFn ?? ((c, cmd, opts) => getSignedUrl(c, cmd, opts));

  return {
    driver: "s3",
    storageDir: "",

    async createPresignedUpload(payload: PresignedUploadPayload) {
      return this.createUploadPresignedUrl(payload);
    },

    async createUploadPresignedUrl(payload: PresignedUploadPayload) {
      if (!isValidStorageKey(payload.storageKey)) {
        throw new Error("Invalid storageKey");
      }
      if (payload.fileSize <= 0) {
        throw new StorageEmptyPayloadError();
      }
      if (payload.fileSize > MAX_ATTACHMENT_SIZE_BYTES) {
        throw new StoragePayloadTooLargeError(MAX_ATTACHMENT_SIZE_BYTES);
      }

      const command = new PutObjectCommand({
        Bucket: config.bucket,
        Key: payload.storageKey,
        ContentType: payload.mimeType,
        ContentLength: payload.fileSize,
      });

      const uploadUrl = await presign(client, command, {
        expiresIn: S3_UPLOAD_EXPIRES_IN_SECONDS,
      });

      return { uploadToken: "", uploadUrl };
    },

    async createDownloadPresignedUrl(storageKey: string) {
      if (!isValidStorageKey(storageKey)) {
        return null;
      }

      const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: storageKey,
      });

      return presign(client, command, {
        expiresIn: S3_DOWNLOAD_EXPIRES_IN_SECONDS,
      });
    },

    async consumeUploadToken() {
      return null;
    },

    async writeUploadStream() {
      throw new Error("Direct API stream upload is disabled when STORAGE_DRIVER=s3");
    },

    async writeObject({ storageKey, body, mimeType }) {
      if (!isValidStorageKey(storageKey)) {
        throw new Error("Invalid storageKey");
      }
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: storageKey,
          Body: body,
          ContentType: mimeType,
          ContentLength: body.byteLength,
        }),
      );
      return { bytesWritten: body.byteLength };
    },

    async fileExists(storageKey: string) {
      if (!isValidStorageKey(storageKey)) {
        return false;
      }
      try {
        await client.send(
          new HeadObjectCommand({
            Bucket: config.bucket,
            Key: storageKey,
          }),
        );
        return true;
      } catch (err) {
        if (isNotFoundS3Error(err)) {
          return false;
        }
        throw err;
      }
    },

    async openDownload(storageKey: string) {
      if (!isValidStorageKey(storageKey)) {
        return null;
      }
      try {
        const res = await client.send(
          new GetObjectCommand({
            Bucket: config.bucket,
            Key: storageKey,
          }),
        );
        if (!res.Body) {
          return null;
        }
        const stream =
          res.Body instanceof Readable
            ? res.Body
            : Readable.fromWeb(res.Body.transformToWebStream() as never);
        return {
          stream,
          mimeType: res.ContentType ?? "application/octet-stream",
          fileName: storageKey,
          size: typeof res.ContentLength === "number" ? res.ContentLength : 0,
        };
      } catch (err) {
        if (isNotFoundS3Error(err)) {
          return null;
        }
        throw err;
      }
    },
  };
}
