import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Redis } from "ioredis";
import { MAX_ATTACHMENT_SIZE_BYTES, type ServerEnv } from "@empulz/shared";
import { createS3StorageService } from "./s3-storage.js";

export const STORAGE_UPLOAD_KEY_PREFIX = "storage:upload:";
export const STORAGE_UPLOAD_TTL_SECONDS = 300;
const SAFE_STORAGE_KEY_REGEX = /^[A-Za-z0-9._-]+$/;

export interface PresignedUploadPayload {
  attachmentId: string;
  workspaceId: string;
  uploaderId: string;
  storageKey: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
}

export class StoragePayloadTooLargeError extends Error {
  readonly code = "PAYLOAD_TOO_LARGE";
  readonly statusCode = 413;

  constructor(maxBytes: number) {
    super(`Uploaded file exceeds maximum allowed size of ${maxBytes} bytes`);
    this.name = "StoragePayloadTooLargeError";
  }
}

export class StorageEmptyPayloadError extends Error {
  readonly code = "EMPTY_UPLOAD";
  readonly statusCode = 400;

  constructor() {
    super("Uploaded file cannot be empty");
    this.name = "StorageEmptyPayloadError";
  }
}

export function buildAttachmentUrl(storageKey: string): string {
  return `/api/v1/storage/files/${encodeURIComponent(storageKey)}`;
}

export function createSafeStorageKey(
  workspaceId: string,
  uniqueId: string,
  fileName: string,
): string {
  const base = path.basename(fileName).replace(/[^A-Za-z0-9._-]/g, "_");
  const trimmed = base.replace(/^\.+/, "").slice(0, 80) || "file";
  return `${workspaceId}--${uniqueId}--${trimmed}`;
}

export function getDefaultStorageDir(): string {
  const cwd = process.cwd();
  const base = path.basename(cwd);
  if ((base === "api" || base === "worker") && path.basename(path.dirname(cwd)) === "apps") {
    return path.resolve(cwd, "../../.storage");
  }
  return path.resolve(cwd, ".storage");
}

interface StoredFileMeta {
  mimeType: string;
  fileName: string;
  size: number;
}

export interface StorageService {
  readonly driver: "local" | "s3";
  readonly storageDir?: string;
  createUploadPresignedUrl(payload: PresignedUploadPayload): Promise<{
    uploadToken: string;
    uploadUrl: string;
  }>;
  createDownloadPresignedUrl(storageKey: string): Promise<string | null>;
  createPresignedUpload(payload: PresignedUploadPayload): Promise<{
    uploadToken: string;
    uploadUrl: string;
  }>;
  consumeUploadToken(uploadToken: string): Promise<PresignedUploadPayload | null>;
  writeUploadStream(
    payload: PresignedUploadPayload,
    stream: Readable,
  ): Promise<{ bytesWritten: number }>;
  writeObject?(params: {
    storageKey: string;
    body: Buffer;
    mimeType: string;
    fileName: string;
  }): Promise<{ bytesWritten: number }>;
  fileExists(storageKey: string): Promise<boolean>;
  openDownload(storageKey: string): Promise<{
    stream: Readable;
    mimeType: string;
    fileName: string;
    size: number;
  } | null>;
}

export function createLocalStorageService(params: {
  storageDir?: string;
  valkey: Pick<Redis, "set" | "getdel" | "eval">;
}): StorageService {
  const storageDir = path.resolve(params.storageDir ?? getDefaultStorageDir());

  function resolveSafePath(storageKey: string): string | null {
    if (
      !storageKey ||
      !SAFE_STORAGE_KEY_REGEX.test(storageKey) ||
      storageKey.includes("..") ||
      storageKey.endsWith(".meta.json")
    ) {
      return null;
    }
    const target = path.resolve(storageDir, storageKey);
    if (path.dirname(target) !== storageDir) {
      return null;
    }
    return target;
  }

  return {
    driver: "local",
    storageDir,

    async createUploadPresignedUrl(payload) {
      return this.createPresignedUpload(payload);
    },

    async createDownloadPresignedUrl(storageKey) {
      if (!resolveSafePath(storageKey)) return null;
      return buildAttachmentUrl(storageKey);
    },

    async createPresignedUpload(payload) {
      const uploadToken = crypto.randomBytes(24).toString("base64url");
      await params.valkey.set(
        `${STORAGE_UPLOAD_KEY_PREFIX}${uploadToken}`,
        JSON.stringify(payload),
        "EX",
        STORAGE_UPLOAD_TTL_SECONDS,
      );
      return {
        uploadToken,
        uploadUrl: `/api/v1/storage/upload/${uploadToken}`,
      };
    },

    async consumeUploadToken(uploadToken) {
      if (!uploadToken || !/^[A-Za-z0-9_-]{16,128}$/.test(uploadToken)) {
        return null;
      }
      const key = `${STORAGE_UPLOAD_KEY_PREFIX}${uploadToken}`;
      let raw: string | null;
      if (typeof params.valkey.getdel === "function") {
        raw = await params.valkey.getdel(key);
      } else {
        const res = await params.valkey.eval(
          `local v = redis.call("GET", KEYS[1]); if v then redis.call("DEL", KEYS[1]); end; return v;`,
          1,
          key,
        );
        raw = typeof res === "string" ? res : null;
      }
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw) as Partial<PresignedUploadPayload>;
        if (
          parsed &&
          typeof parsed.attachmentId === "string" &&
          typeof parsed.workspaceId === "string" &&
          typeof parsed.uploaderId === "string" &&
          typeof parsed.storageKey === "string" &&
          typeof parsed.fileName === "string" &&
          typeof parsed.fileSize === "number" &&
          typeof parsed.mimeType === "string"
        ) {
          return parsed as PresignedUploadPayload;
        }
        return null;
      } catch {
        return null;
      }
    },

    async writeUploadStream(payload, stream) {
      const targetPath = resolveSafePath(payload.storageKey);
      if (!targetPath) {
        throw new Error("Invalid storageKey");
      }

      await fsp.mkdir(storageDir, { recursive: true });
      const tmpPath = `${targetPath}.${crypto.randomUUID()}.part`;
      const maxAllowed = Math.min(payload.fileSize, MAX_ATTACHMENT_SIZE_BYTES);
      let bytesWritten = 0;

      const limiter = new Transform({
        transform(chunk: Buffer, _encoding, cb) {
          bytesWritten += chunk.byteLength;
          if (bytesWritten > maxAllowed) {
            cb(new StoragePayloadTooLargeError(maxAllowed));
            return;
          }
          cb(null, chunk);
        },
      });

      const writeStream = fs.createWriteStream(tmpPath, { flags: "wx" });
      try {
        await pipeline(stream, limiter, writeStream);
        if (bytesWritten <= 0) {
          throw new StorageEmptyPayloadError();
        }
        await fsp.rename(tmpPath, targetPath);
        const meta: StoredFileMeta = {
          mimeType: payload.mimeType,
          fileName: payload.fileName,
          size: bytesWritten,
        };
        await fsp.writeFile(`${targetPath}.meta.json`, JSON.stringify(meta), "utf8");
        return { bytesWritten };
      } catch (err) {
        await fsp.unlink(tmpPath).catch(() => undefined);
        throw err;
      }
    },

    async writeObject({ storageKey, body, mimeType, fileName }) {
      const targetPath = resolveSafePath(storageKey);
      if (!targetPath) {
        throw new Error("Invalid storageKey");
      }
      await fsp.mkdir(storageDir, { recursive: true });
      const tmpPath = `${targetPath}.${crypto.randomUUID()}.part`;
      try {
        await fsp.writeFile(tmpPath, body);
        await fsp.rename(tmpPath, targetPath);
        const meta: StoredFileMeta = {
          mimeType,
          fileName,
          size: body.byteLength,
        };
        await fsp.writeFile(`${targetPath}.meta.json`, JSON.stringify(meta), "utf8");
        return { bytesWritten: body.byteLength };
      } catch (err) {
        await fsp.unlink(tmpPath).catch(() => undefined);
        throw err;
      }
    },

    async fileExists(storageKey) {
      const targetPath = resolveSafePath(storageKey);
      if (!targetPath) return false;
      try {
        const st = await fsp.stat(targetPath);
        return st.isFile() && st.size > 0;
      } catch {
        return false;
      }
    },

    async openDownload(storageKey) {
      const targetPath = resolveSafePath(storageKey);
      if (!targetPath) return null;
      let st: fs.Stats;
      try {
        st = await fsp.stat(targetPath);
      } catch {
        return null;
      }
      if (!st.isFile()) return null;

      let meta: StoredFileMeta = {
        mimeType: "application/octet-stream",
        fileName: storageKey,
        size: st.size,
      };
      try {
        const rawMeta = await fsp.readFile(`${targetPath}.meta.json`, "utf8");
        const parsed = JSON.parse(rawMeta) as Partial<StoredFileMeta>;
        if (typeof parsed.mimeType === "string" && typeof parsed.fileName === "string") {
          meta = {
            mimeType: parsed.mimeType,
            fileName: parsed.fileName,
            size: typeof parsed.size === "number" ? parsed.size : st.size,
          };
        }
      } catch {
        // fallback metadata
      }

      return {
        stream: fs.createReadStream(targetPath),
        mimeType: meta.mimeType,
        fileName: meta.fileName,
        size: meta.size,
      };
    },
  };
}

/**
 * Selects and constructs the configured StorageService (`local` or `s3`).
 */
export function createStorageService(params: {
  config: Pick<
    ServerEnv,
    | "STORAGE_DRIVER"
    | "S3_ENDPOINT"
    | "S3_REGION"
    | "S3_BUCKET"
    | "S3_ACCESS_KEY_ID"
    | "S3_SECRET_ACCESS_KEY"
  > & { S3_FORCE_PATH_STYLE?: boolean };
  storageDir?: string;
  valkey: Pick<Redis, "set" | "getdel" | "eval">;
}): StorageService {
  const driver = params.config.STORAGE_DRIVER ?? "local";
  if (driver === "s3") {
    if (
      !params.config.S3_BUCKET ||
      !params.config.S3_ACCESS_KEY_ID ||
      !params.config.S3_SECRET_ACCESS_KEY
    ) {
      throw new Error(
        "S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY are required when STORAGE_DRIVER=s3",
      );
    }
    return createS3StorageService({
      endpoint: params.config.S3_ENDPOINT,
      region: params.config.S3_REGION ?? "auto",
      bucket: params.config.S3_BUCKET,
      accessKeyId: params.config.S3_ACCESS_KEY_ID,
      secretAccessKey: params.config.S3_SECRET_ACCESS_KEY,
      ...(params.config.S3_FORCE_PATH_STYLE ? { forcePathStyle: true } : {}),
    });
  }

  return createLocalStorageService({
    storageDir: params.storageDir,
    valkey: params.valkey,
  });
}
