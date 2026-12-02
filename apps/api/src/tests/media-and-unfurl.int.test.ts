import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";
import type { AttachmentDto, MediaProcessingJobPayload } from "@empulz/shared";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
import { signAccessToken } from "../auth/jwt.js";
import { withTenantContext } from "../security/rls-context.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

// Minimal valid 1x1 PNG buffer
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

describe("Media Processing & SSRF-Hardened Link Unfurler Integration Tests", () => {
  let pool: pg.Pool;
  let valkey: Redis;
  let app: FastifyInstance;
  let storageDir: string;
  const config = getConfig();
  const origin = config.WEB_ORIGIN;

  const enqueuedMediaJobs: MediaProcessingJobPayload[] = [];
  let userId = "";
  let sessionId = "";
  let accessToken = "";
  let workspaceId = "";
  let channelId = "";

  beforeAll(async () => {
    await setupTestDatabase();
    pool = new pg.Pool({ connectionString: runtimeUrl, max: 5 });
    valkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: 3 });
    storageDir = await fsp.mkdtemp(path.join(os.tmpdir(), "empulz-media-int-"));

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("example.com/article")) {
        const html = `
          <!doctype html>
          <html>
            <head>
              <meta property="og:title" content="Example Engineering Blog" />
              <meta property="og:description" content="Deep dive into distributed systems." />
              <meta property="og:image" content="https://example.com/og-cover.png" />
              <meta property="og:site_name" content="Example" />
              <link rel="icon" href="/favicon.ico" />
            </head>
            <body>Hello</body>
          </html>
        `;
        return new Response(html, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("Not found", { status: 404 });
    };

    app = await buildApp({
      db: pool as unknown as Parameters<typeof buildApp>[0]["db"],
      valkey,
      config,
      storageDir,
      fetchImpl: mockFetch,
      mediaDispatcher: {
        async enqueue(payload) {
          enqueuedMediaJobs.push(payload);
        },
      },
    });
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await pool.end();
    await fsp.rm(storageDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    enqueuedMediaJobs.length = 0;

    const adminPool = new pg.Pool({ connectionString: adminUrl, max: 2 });
    try {
      await adminPool.query(
        "TRUNCATE users, workspaces, workspace_members, sessions, channels, channel_members, messages, attachments, link_unfurls CASCADE",
      );
    } finally {
      await adminPool.end();
    }

    const email = `unfurl-${crypto.randomUUID()}@example.com`;
    const userRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, display_name, password_hash, email_verified_at)
       VALUES ($1, 'Unfurl Tester', 'hash', now())
       RETURNING id`,
      [email],
    );
    userId = userRes.rows[0]!.id;

    const sessRes = await pool.query<{ id: string }>(
      `INSERT INTO sessions (user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, now() + interval '1 day')
       RETURNING id`,
      [userId, crypto.randomUUID()],
    );
    sessionId = sessRes.rows[0]!.id;
    accessToken = await signAccessToken({ userId, sessionId }, config.JWT_ACCESS_SECRET);

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { authorization: `Bearer ${accessToken}`, origin },
      payload: { name: "Media WS" },
    });
    const wsJson = wsRes.json<{ workspace: { id: string } }>();
    workspaceId = wsJson.workspace.id;

    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const chJson = chRes.json<{ channels: Array<{ id: string }> }>();
    channelId = chJson.channels[0]!.id;
  });

  it("a) blocks SSRF targets (127.0.0.1, 169.254.169.254, localhost, 0.0.0.0) with 422 SSRF_BLOCKED", async () => {
    const blockedUrls = [
      "http://127.0.0.1/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://localhost:3000/secret",
      "http://0.0.0.0:8080/internal",
    ];

    for (const targetUrl of blockedUrls) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/unfurl",
        headers: { authorization: `Bearer ${accessToken}`, origin },
        payload: { url: targetUrl },
      });
      expect(res.statusCode).toBe(422);
      const body = res.json<{ error: { code: string } }>();
      expect(body.error.code).toBe("SSRF_BLOCKED");
    }
  });

  it("b) unfurls valid external URL, returns OpenGraph metadata, and stores in link_unfurls", async () => {
    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { authorization: `Bearer ${accessToken}`, origin },
      payload: {
        body: "Check out https://example.com/article",
        clientMsgId: crypto.randomUUID(),
      },
    });
    expect(msgRes.statusCode).toBe(201);
    const messageId = msgRes.json<{ message: { id: string } }>().message.id;

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/unfurl",
      headers: { authorization: `Bearer ${accessToken}`, origin },
      payload: {
        url: "https://example.com/article",
        workspaceId,
        channelId,
        messageId,
      },
    });
    expect(res.statusCode).toBe(200);
    const json = res.json<{
      data: {
        unfurl: {
          url: string;
          title: string;
          description: string | null;
          image: string | null;
          siteName: string | null;
          favicon: string | null;
        };
      };
    }>();
    expect(json.data.unfurl).toEqual({
      url: "https://example.com/article",
      title: "Example Engineering Blog",
      description: "Deep dive into distributed systems.",
      image: "https://example.com/og-cover.png",
      siteName: "Example",
      favicon: "https://example.com/favicon.ico",
    });

    const stored = await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
      const dbRes = await client.query<{ provider: string; kind: string; title: string }>(
        `SELECT provider, kind, title FROM link_unfurls WHERE message_id = $1`,
        [messageId],
      );
      return dbRes.rows[0] ?? null;
    });
    expect(stored).toEqual({
      provider: "generic",
      kind: "generic_link",
      title: "Example Engineering Blog",
    });
  });

  it("c) attachment upload enqueues media_processing job and blocks infected attachments from serving", async () => {
    const presignRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/attachments/presign`,
      headers: { authorization: `Bearer ${accessToken}`, origin },
      payload: {
        fileName: "tiny.png",
        fileSize: TINY_PNG.byteLength,
        mimeType: "image/png",
      },
    });
    expect(presignRes.statusCode).toBe(201);
    const { uploadUrl, attachmentId, storageKey } = presignRes.json<{
      data: { uploadUrl: string; attachmentId: string; storageKey: string };
    }>().data;

    const uploadRes = await app.inject({
      method: "PUT",
      url: uploadUrl,
      headers: { origin, "content-type": "image/png" },
      payload: TINY_PNG,
    });
    expect(uploadRes.statusCode).toBe(200);

    const completeRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/attachments/${attachmentId}/complete`,
      headers: { authorization: `Bearer ${accessToken}`, origin },
    });
    expect(completeRes.statusCode).toBe(200);
    const attachment = completeRes.json<{ data: { attachment: AttachmentDto } }>().data.attachment;
    expect(attachment.id).toBe(attachmentId);
    expect(attachment.quarantineStatus).toBe("pending");

    expect(enqueuedMediaJobs).toHaveLength(1);
    expect(enqueuedMediaJobs[0]).toEqual({
      attachmentId,
      workspaceId,
      storageKey,
      mimeType: "image/png",
    });

    // Clean attachment is served
    const cleanServe = await app.inject({
      method: "GET",
      url: `/api/v1/storage/files/${encodeURIComponent(storageKey)}`,
    });
    expect(cleanServe.statusCode).toBe(200);

    // Mark infected -> serving is blocked with 403 ATTACHMENT_INFECTED
    await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
      await client.query(`UPDATE attachments SET quarantine_status = 'infected' WHERE id = $1`, [
        attachmentId,
      ]);
    });

    const infectedServe = await app.inject({
      method: "GET",
      url: `/api/v1/storage/files/${encodeURIComponent(storageKey)}`,
    });
    expect(infectedServe.statusCode).toBe(403);
    expect(infectedServe.json<{ error: { code: string } }>().error.code).toBe(
      "ATTACHMENT_INFECTED",
    );
  });
});
