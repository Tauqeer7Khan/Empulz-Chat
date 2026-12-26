import fs from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import sharp from "sharp";
import { MAX_ATTACHMENT_SIZE_BYTES } from "@empulz/shared";
import { withTenantContext } from "../security/rls-context.js";
import { getDefaultStorageDir, type StorageService } from "./storage-service.js";

// Keep Sharp memory usage minimal on low-RAM hosts (e.g. Render free tier)
sharp.concurrency(1);
sharp.cache(false);

export const EICAR_TEST_SIGNATURE =
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

export const THUMBNAIL_MAX_DIMENSION = 400;
export const THUMBNAIL_WEBP_QUALITY = 80;
export const MAX_INLINE_IMAGE_PIXELS = 25_000_000; // 25 megapixels
export const MAX_INLINE_IMAGE_BYTES = MAX_ATTACHMENT_SIZE_BYTES;

export const PROCESSABLE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

export interface MediaProcessorLogger {
  warn?: (obj: unknown, msg: string) => void;
  error?: (obj: unknown, msg: string) => void;
}

export interface ProcessMediaInput {
  attachmentId: string;
  workspaceId: string;
  storageKey: string;
  mimeType: string;
}

export interface ProcessMediaDeps {
  db: Pool;
  storageDir?: string;
  storageService?: StorageService;
  logger?: MediaProcessorLogger;
}

export interface ProcessMediaOutcome {
  attachmentId: string;
  quarantineStatus: "clean" | "infected";
  thumbnailStorageKey: string | null;
  width: number | null;
  height: number | null;
}

let imageProcessingQueue: Promise<unknown> = Promise.resolve();

/**
 * Serializes image processing to one image at a time to bound peak memory.
 */
function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = imageProcessingQueue.then(fn, fn);
  imageProcessingQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function readStorageBytes(
  storageKey: string,
  deps: ProcessMediaDeps,
): Promise<Buffer | null> {
  if (deps.storageService) {
    const dl = await deps.storageService.openDownload(storageKey);
    if (!dl) return null;
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of dl.stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      total += buf.byteLength;
      if (total > MAX_INLINE_IMAGE_BYTES) {
        throw new Error(`Attachment exceeds maximum size of ${MAX_INLINE_IMAGE_BYTES} bytes`);
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks);
  }

  const dir = path.resolve(deps.storageDir ?? getDefaultStorageDir());
  const filePath = path.resolve(dir, storageKey);
  if (path.dirname(filePath) !== dir) {
    throw new Error("Invalid storageKey path");
  }
  try {
    const stat = await fs.stat(filePath);
    if (stat.size > MAX_INLINE_IMAGE_BYTES) {
      throw new Error(`Attachment exceeds maximum size of ${MAX_INLINE_IMAGE_BYTES} bytes`);
    }
    return await fs.readFile(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

async function writeStorageBytes(
  params: {
    storageKey: string;
    body: Buffer;
    mimeType: string;
    fileName: string;
  },
  deps: ProcessMediaDeps,
): Promise<void> {
  if (deps.storageService?.writeObject) {
    await deps.storageService.writeObject(params);
    return;
  }

  const dir = path.resolve(deps.storageDir ?? getDefaultStorageDir());
  const filePath = path.resolve(dir, params.storageKey);
  if (path.dirname(filePath) !== dir) {
    throw new Error("Invalid storageKey path");
  }
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(filePath, params.body);
  await fs.writeFile(
    `${filePath}.meta.json`,
    JSON.stringify({
      mimeType: params.mimeType,
      fileName: params.fileName,
      size: params.body.byteLength,
    }),
    "utf8",
  );
}

async function reencodeStrippedImage(buffer: Buffer, mimeType: string): Promise<Buffer> {
  const pipeline = sharp(buffer, { limitInputPixels: MAX_INLINE_IMAGE_PIXELS }).rotate();
  if (mimeType === "image/png") {
    return pipeline.png().toBuffer();
  }
  if (mimeType === "image/webp") {
    return pipeline.webp({ quality: 90 }).toBuffer();
  }
  return pipeline.jpeg({ quality: 92 }).toBuffer();
}

/** Square WebP for a profile picture, without metadata. Null when the bytes aren't a usable image. */
export function createAvatarImage(bytes: Buffer): Promise<Buffer | null> {
  return runSerialized(async () => {
    try {
      const image = sharp(bytes, { limitInputPixels: MAX_INLINE_IMAGE_PIXELS });
      // The bytes decide, not the Content-Type header: SVG and other formats stay out
      const { format } = await image.metadata();
      if (!PROCESSABLE_IMAGE_MIMES.has(`image/${format}`)) return null;
      return await image.rotate().resize(256, 256).webp({ quality: 82 }).toBuffer();
    } catch {
      return null;
    }
  });
}

/**
 * Runs EICAR antivirus scan and, for PNG/JPEG/WebP images, strips EXIF/GPS metadata
 * and generates a 400x400 WebP thumbnail. Serialized to 1 image at a time.
 */
export function processMediaAttachment(
  input: ProcessMediaInput,
  deps: ProcessMediaDeps,
): Promise<ProcessMediaOutcome> {
  return runSerialized(async () => {
    const bytes = await readStorageBytes(input.storageKey, deps);
    if (!bytes) {
      throw new Error(`Attachment file not found for storageKey: ${input.storageKey}`);
    }

    if (bytes.includes(EICAR_TEST_SIGNATURE)) {
      await withTenantContext(deps.db, { workspaceId: input.workspaceId }, async (_tx, client) => {
        await client.query(
          `UPDATE attachments
           SET quarantine_status = 'infected'
           WHERE id = $1 AND workspace_id = $2`,
          [input.attachmentId, input.workspaceId],
        );
      });

      deps.logger?.warn?.(
        { attachmentId: input.attachmentId, workspaceId: input.workspaceId },
        "Attachment quarantined due to EICAR signature match",
      );

      return {
        attachmentId: input.attachmentId,
        quarantineStatus: "infected",
        thumbnailStorageKey: null,
        width: null,
        height: null,
      };
    }

    let thumbnailStorageKey: string | null = null;
    let width: number | null = null;
    let height: number | null = null;

    if (PROCESSABLE_IMAGE_MIMES.has(input.mimeType)) {
      const strippedBuffer = await reencodeStrippedImage(bytes, input.mimeType);
      const meta = await sharp(strippedBuffer, {
        limitInputPixels: MAX_INLINE_IMAGE_PIXELS,
      }).metadata();
      width = meta.width ?? null;
      height = meta.height ?? null;

      await writeStorageBytes(
        {
          storageKey: input.storageKey,
          body: strippedBuffer,
          mimeType: input.mimeType,
          fileName: input.storageKey,
        },
        deps,
      );

      const thumbBuffer = await sharp(strippedBuffer, {
        limitInputPixels: MAX_INLINE_IMAGE_PIXELS,
      })
        .resize(THUMBNAIL_MAX_DIMENSION, THUMBNAIL_MAX_DIMENSION, {
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp({ quality: THUMBNAIL_WEBP_QUALITY })
        .toBuffer();

      thumbnailStorageKey = `${input.storageKey}_thumb.webp`;
      await writeStorageBytes(
        {
          storageKey: thumbnailStorageKey,
          body: thumbBuffer,
          mimeType: "image/webp",
          fileName: `${input.attachmentId}_thumb.webp`,
        },
        deps,
      );
    }

    await withTenantContext(deps.db, { workspaceId: input.workspaceId }, async (_tx, client) => {
      await client.query(
        `UPDATE attachments
         SET thumbnail_storage_key = $1,
             width = $2,
             height = $3,
             quarantine_status = 'clean'
         WHERE id = $4 AND workspace_id = $5`,
        [thumbnailStorageKey, width, height, input.attachmentId, input.workspaceId],
      );
    });

    return {
      attachmentId: input.attachmentId,
      quarantineStatus: "clean",
      thumbnailStorageKey,
      width,
      height,
    };
  });
}
