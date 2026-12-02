import fs from "node:fs/promises";
import path from "node:path";
import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import sharp from "sharp";
import {
  MEDIA_PROCESSING_QUEUE_NAME,
  mediaProcessingJobSchema,
  type MediaProcessingJobPayload,
  type ServerEnv,
} from "@empulz/shared";
import {
  createStorageService,
  getDefaultStorageDir,
  withTenantContext,
  type StorageService,
} from "@empulz/api/integrations";
import { BULLMQ_LOW_OVERHEAD_WORKER_OPTIONS } from "./bullmq.js";
import type { WorkerLogger } from "./worker.js";

export const EICAR_TEST_SIGNATURE =
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

export const THUMBNAIL_MAX_DIMENSION = 400;
export const THUMBNAIL_WEBP_QUALITY = 80;

const PROCESSABLE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

export interface ProcessMediaDeps {
  db: Pool;
  storageDir?: string;
  storageService?: StorageService;
  logger?: WorkerLogger;
}

export interface ProcessMediaOutcome {
  attachmentId: string;
  quarantineStatus: "clean" | "infected";
  thumbnailStorageKey: string | null;
  width: number | null;
  height: number | null;
}

export interface CreateMediaProcessingWorkerOptions extends ProcessMediaDeps {
  connection: Redis;
  config?: ServerEnv;
  valkey?: Pick<Redis, "set" | "getdel" | "eval">;
  concurrency?: number;
  autorun?: boolean;
}

async function readStorageBytes(
  storageKey: string,
  deps: ProcessMediaDeps,
): Promise<Buffer | null> {
  if (deps.storageService) {
    const dl = await deps.storageService.openDownload(storageKey);
    if (!dl) return null;
    const chunks: Buffer[] = [];
    for await (const chunk of dl.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    return Buffer.concat(chunks);
  }

  const dir = path.resolve(deps.storageDir ?? getDefaultStorageDir());
  const filePath = path.resolve(dir, storageKey);
  if (path.dirname(filePath) !== dir) {
    throw new Error("Invalid storageKey path");
  }
  try {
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
  const pipeline = sharp(buffer).rotate();
  if (mimeType === "image/png") {
    return pipeline.png().toBuffer();
  }
  if (mimeType === "image/webp") {
    return pipeline.webp({ quality: 90 }).toBuffer();
  }
  return pipeline.jpeg({ quality: 92 }).toBuffer();
}

/**
 * Processes an uploaded attachment:
 * 1. Scans payload for EICAR antivirus test signature -> marks quarantine_status = 'infected'.
 * 2. For supported images (PNG/JPEG/WebP), strips EXIF/GPS metadata, generates a max 400x400
 *    WebP thumbnail at `${storageKey}_thumb.webp`, and updates width/height/thumbnail_storage_key.
 * 3. Marks clean attachments with quarantine_status = 'clean'.
 */
export async function processMediaAttachmentJob(
  rawPayload: MediaProcessingJobPayload,
  deps: ProcessMediaDeps,
): Promise<ProcessMediaOutcome> {
  const payload = mediaProcessingJobSchema.parse(rawPayload);
  const bytes = await readStorageBytes(payload.storageKey, deps);
  if (!bytes) {
    throw new Error(`Attachment file not found for storageKey: ${payload.storageKey}`);
  }

  if (bytes.includes(EICAR_TEST_SIGNATURE)) {
    await withTenantContext(deps.db, { workspaceId: payload.workspaceId }, async (_tx, client) => {
      await client.query(
        `UPDATE attachments
         SET quarantine_status = 'infected'
         WHERE id = $1 AND workspace_id = $2`,
        [payload.attachmentId, payload.workspaceId],
      );
    });

    deps.logger?.warn?.(
      { attachmentId: payload.attachmentId, workspaceId: payload.workspaceId },
      "Attachment quarantined due to EICAR signature match",
    );

    return {
      attachmentId: payload.attachmentId,
      quarantineStatus: "infected",
      thumbnailStorageKey: null,
      width: null,
      height: null,
    };
  }

  let thumbnailStorageKey: string | null = null;
  let width: number | null = null;
  let height: number | null = null;

  if (PROCESSABLE_IMAGE_MIMES.has(payload.mimeType)) {
    const strippedBuffer = await reencodeStrippedImage(bytes, payload.mimeType);
    const meta = await sharp(strippedBuffer).metadata();
    width = meta.width ?? null;
    height = meta.height ?? null;

    // Overwrite original with EXIF-stripped image bytes
    await writeStorageBytes(
      {
        storageKey: payload.storageKey,
        body: strippedBuffer,
        mimeType: payload.mimeType,
        fileName: payload.storageKey,
      },
      deps,
    );

    const thumbBuffer = await sharp(strippedBuffer)
      .resize(THUMBNAIL_MAX_DIMENSION, THUMBNAIL_MAX_DIMENSION, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: THUMBNAIL_WEBP_QUALITY })
      .toBuffer();

    thumbnailStorageKey = `${payload.storageKey}_thumb.webp`;
    await writeStorageBytes(
      {
        storageKey: thumbnailStorageKey,
        body: thumbBuffer,
        mimeType: "image/webp",
        fileName: `${payload.attachmentId}_thumb.webp`,
      },
      deps,
    );
  }

  await withTenantContext(deps.db, { workspaceId: payload.workspaceId }, async (_tx, client) => {
    await client.query(
      `UPDATE attachments
       SET thumbnail_storage_key = $1,
           width = $2,
           height = $3,
           quarantine_status = 'clean'
       WHERE id = $4 AND workspace_id = $5`,
      [thumbnailStorageKey, width, height, payload.attachmentId, payload.workspaceId],
    );
  });

  return {
    attachmentId: payload.attachmentId,
    quarantineStatus: "clean",
    thumbnailStorageKey,
    width,
    height,
  };
}

/**
 * Builds the BullMQ worker that processes uploaded attachments (AV scan, EXIF strip, WebP thumbnails).
 */
export function createMediaProcessingWorker(
  options: CreateMediaProcessingWorkerOptions,
): Worker<MediaProcessingJobPayload> {
  const storageService =
    options.storageService ??
    (options.config && options.valkey
      ? createStorageService({
          config: options.config,
          storageDir: options.storageDir,
          valkey: options.valkey,
        })
      : undefined);

  const worker = new Worker<MediaProcessingJobPayload>(
    MEDIA_PROCESSING_QUEUE_NAME,
    async (job: Job<MediaProcessingJobPayload>) => {
      return processMediaAttachmentJob(job.data, {
        db: options.db,
        storageDir: options.storageDir,
        storageService,
        logger: options.logger,
      });
    },
    {
      ...BULLMQ_LOW_OVERHEAD_WORKER_OPTIONS,
      connection: options.connection,
      concurrency: options.concurrency ?? 3,
      autorun: options.autorun ?? true,
    },
  );

  worker.on("failed", (job, err) => {
    options.logger?.error(
      { jobId: job?.id, attachmentId: job?.data?.attachmentId, err },
      "Media processing BullMQ job failed",
    );
  });

  return worker;
}
