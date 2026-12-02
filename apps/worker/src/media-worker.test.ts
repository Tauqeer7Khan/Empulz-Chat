import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import sharp from "sharp";
import { EICAR_TEST_SIGNATURE, processMediaAttachmentJob } from "./media-worker.js";

function createMockDb() {
  const queries: Array<{ text: string; values?: unknown[] }> = [];
  const client = {
    query: vi.fn(async (text: string, values?: unknown[]) => {
      queries.push({ text, values });
      return { rows: [], rowCount: 1 };
    }),
    release: vi.fn(),
  };
  const pool = {
    connect: vi.fn(async () => client),
  } as unknown as Pool;
  return { pool, queries };
}

describe("media-worker (EXIF strip, WebP thumbnails, EICAR AV scan)", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("strips EXIF metadata from JPEG, generates WebP thumbnail <= 400x400, and marks clean", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "empulz-media-test-"));
    tempDirs.push(dir);

    const workspaceId = crypto.randomUUID();
    const attachmentId = crypto.randomUUID();
    const storageKey = `${workspaceId}--${attachmentId}--photo.jpg`;

    // Create 800x600 JPEG with EXIF Copyright metadata
    const jpegWithExif = await sharp({
      create: {
        width: 800,
        height: 600,
        channels: 3,
        background: { r: 64, g: 128, b: 220 },
      },
    })
      .jpeg()
      .withMetadata({ exif: { IFD0: { Copyright: "SecretCameraGPS" } } })
      .toBuffer();

    const originalMeta = await sharp(jpegWithExif).metadata();
    expect(originalMeta.exif).toBeDefined();

    await fs.writeFile(path.join(dir, storageKey), jpegWithExif);

    const { pool, queries } = createMockDb();
    const outcome = await processMediaAttachmentJob(
      {
        attachmentId,
        workspaceId,
        storageKey,
        mimeType: "image/jpeg",
      },
      { db: pool, storageDir: dir },
    );

    expect(outcome).toEqual({
      attachmentId,
      quarantineStatus: "clean",
      thumbnailStorageKey: `${storageKey}_thumb.webp`,
      width: 800,
      height: 600,
    });

    // Verify EXIF was stripped from stored JPEG
    const strippedBytes = await fs.readFile(path.join(dir, storageKey));
    const strippedMeta = await sharp(strippedBytes).metadata();
    expect(strippedMeta.exif).toBeUndefined();

    // Verify WebP thumbnail exists and fits inside 400x400
    const thumbBytes = await fs.readFile(path.join(dir, `${storageKey}_thumb.webp`));
    const thumbMeta = await sharp(thumbBytes).metadata();
    expect(thumbMeta.format).toBe("webp");
    expect(thumbMeta.width).toBe(400);
    expect(thumbMeta.height).toBe(300);

    // Verify DB update set clean status + dimensions + thumbnail key
    const updateQuery = queries.find((q) => q.text.includes("UPDATE attachments"));
    expect(updateQuery).toBeDefined();
    expect(updateQuery?.values).toEqual([
      `${storageKey}_thumb.webp`,
      800,
      600,
      attachmentId,
      workspaceId,
    ]);
  });

  it("quarantines files matching EICAR antivirus test signature as infected", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "empulz-media-eicar-"));
    tempDirs.push(dir);

    const workspaceId = crypto.randomUUID();
    const attachmentId = crypto.randomUUID();
    const storageKey = `${workspaceId}--${attachmentId}--eicar.txt`;

    await fs.writeFile(path.join(dir, storageKey), Buffer.from(EICAR_TEST_SIGNATURE, "utf8"));

    const { pool, queries } = createMockDb();
    const outcome = await processMediaAttachmentJob(
      {
        attachmentId,
        workspaceId,
        storageKey,
        mimeType: "text/plain",
      },
      { db: pool, storageDir: dir },
    );

    expect(outcome).toEqual({
      attachmentId,
      quarantineStatus: "infected",
      thumbnailStorageKey: null,
      width: null,
      height: null,
    });

    const updateQuery = queries.find((q) => q.text.includes("SET quarantine_status = 'infected'"));
    expect(updateQuery).toBeDefined();
    expect(updateQuery?.values).toEqual([attachmentId, workspaceId]);
  });
});
