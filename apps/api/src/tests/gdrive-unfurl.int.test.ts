import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";
import type { GDriveUnfurlJobPayload, MessageUnfurlDto } from "@empulz/shared";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
import { signAccessToken } from "../auth/jwt.js";
import {
  assertAllowlistedGoogleDriveUrl,
  extractGoogleDriveTargets,
  processGoogleDriveUnfurlJob,
} from "../integrations/gdrive-unfurl.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

describe("Google Drive Link Previews Integration Tests (Phase 8)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: FastifyInstance;
  const gdriveJobs: GDriveUnfurlJobPayload[] = [];
  const baseConfig = getConfig();
  const config = { ...baseConfig, VALKEY_URL: testValkeyUrl };

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 15 });
    valkey = new Redis(config.VALKEY_URL);

    app = await buildApp(
      {
        db: appPool,
        valkey,
        config,
        unfurlDispatcher: {
          enqueue: vi.fn().mockResolvedValue(undefined),
          enqueueGDrive: vi.fn().mockImplementation(async (payload: GDriveUnfurlJobPayload) => {
            gdriveJobs.push(payload);
          }),
        },
      },
      { logger: false },
    );
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    gdriveJobs.length = 0;
    await adminClient.query(
      "TRUNCATE workspaces, users, workspace_members, audit_logs, sessions, workspace_invites, channels, channel_members, messages, link_unfurls CASCADE",
    );
    const rlKeys = await valkey.keys("rl:*");
    if (rlKeys.length > 0) {
      await valkey.del(...rlKeys);
    }
  });

  function authed(token?: string, hasBody = false) {
    return {
      origin: config.WEB_ORIGIN,
      ...(hasBody ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
  }

  async function createTestUser(email: string, displayName: string) {
    const userId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();

    await adminClient.query(
      `INSERT INTO users (id, email, display_name, email_verified_at, created_at)
       VALUES ($1, $2, $3, now(), now())`,
      [userId, email, displayName],
    );
    await adminClient.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, now())`,
      [sessionId, userId, crypto.randomBytes(32).toString("hex"), new Date(Date.now() + 86400000)],
    );

    const token = await signAccessToken({ userId, sessionId }, config.JWT_ACCESS_SECRET);
    return { userId, sessionId, token };
  }

  async function createWorkspace(ownerToken: string, name: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(ownerToken, true),
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    const workspaceId = (res.json() as { workspace: { id: string } }).workspace.id;

    const channelsRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(ownerToken),
    });
    const generalId = (
      channelsRes.json() as { channels: Array<{ id: string; name: string | null }> }
    ).channels.find((c) => c.name === "general")!.id;

    return { workspaceId, generalId };
  }

  it("extracts valid Drive/Docs URLs and blocks SSRF hosts/protocols/traversal", () => {
    const body = [
      "Doc: https://docs.google.com/document/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs/edit?usp=sharing",
      "Sheet: https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit#gid=0",
      "File: https://drive.google.com/file/d/0BwwA4oUTeiV1UVNwOHItT0xfa2M/view",
      "Evil: https://evil.example.com/file/d/123456789/view",
      "Insecure: http://drive.google.com/file/d/123456789/view",
    ].join(" ");

    const targets = extractGoogleDriveTargets(body);
    expect(targets).toHaveLength(3);
    expect(targets.map((t) => t.kind)).toEqual(["gdrive_doc", "gdrive_sheet", "gdrive_file"]);

    expect(() =>
      assertAllowlistedGoogleDriveUrl("https://169.254.169.254/latest/meta-data"),
    ).toThrow(/not allowlisted/i);
    expect(() =>
      assertAllowlistedGoogleDriveUrl("http://www.googleapis.com/drive/v3/files/12345678"),
    ).toThrow(/only https/i);
    expect(() =>
      assertAllowlistedGoogleDriveUrl("https://docs.google.com/document/d/../secret"),
    ).toThrow(/traversal/i);
  });

  it("enqueues gdrive-unfurl on POST /messages, persists API + OpenGraph unfurls with provider='gdrive', and broadcasts WS event", async () => {
    const alice = await createTestUser("alice@gdrive.test", "Alice");
    const { workspaceId, generalId } = await createWorkspace(alice.token, "Drive Co");

    // Check status endpoint
    const statusRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/integrations/gdrive/status`,
      headers: authed(alice.token),
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json()).toEqual({
      configured: Boolean(config.GOOGLE_DRIVE_API_KEY),
      mode: config.GOOGLE_DRIVE_API_KEY ? "api_key" : "opengraph_fallback",
    });

    const docUrl = "https://docs.google.com/document/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs/edit";
    const fileUrl = "https://drive.google.com/file/d/0BwwA4oUTeiV1UVNwOHItT0xfa2M/view";

    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(alice.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: `Review ${docUrl} and ${fileUrl}`,
      },
    });
    expect(msgRes.statusCode).toBe(201);
    const messageId = (msgRes.json() as { message: { id: string } }).message.id;

    expect(gdriveJobs).toHaveLength(1);
    expect(gdriveJobs[0]).toEqual({
      workspaceId,
      channelId: generalId,
      messageId,
      authorId: alice.userId,
      urls: [docUrl, fileUrl],
    });

    // Subscribe to Valkey evt:workspace:<id> to assert WS message.unfurl broadcast
    const sub = new Redis(config.VALKEY_URL);
    await sub.subscribe(`evt:workspace:${workspaceId}`);
    const publishedPayloads: string[] = [];
    sub.on("message", (_ch, msg) => publishedPayloads.push(msg));

    try {
      // 1. Run processor with GOOGLE_DRIVE_API_KEY using Drive API v3 mock
      const apiFetchMock = vi.fn().mockImplementation(async (url: string) => {
        const u = String(url);
        if (u.includes("1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs")) {
          return new Response(
            JSON.stringify({
              id: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs",
              name: "Architecture RFC",
              mimeType: "application/vnd.google-apps.document",
              iconLink:
                "https://drive-thirdparty.googleusercontent.com/16/type/application/vnd.google-apps.document",
              webViewLink: docUrl,
              thumbnailLink: "https://lh3.googleusercontent.com/thumb/doc-rfc",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            id: "0BwwA4oUTeiV1UVNwOHItT0xfa2M",
            name: "System Diagram.pdf",
            mimeType: "application/pdf",
            webViewLink: fileUrl,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      });

      const unfurls = await processGoogleDriveUnfurlJob(gdriveJobs[0]!, {
        db: appPool,
        valkey,
        apiKey: "test-drive-api-key",
        fetchImpl: apiFetchMock as unknown as typeof fetch,
      });

      expect(unfurls).toHaveLength(2);
      expect(unfurls[0]).toMatchObject({
        provider: "gdrive",
        kind: "gdrive_doc",
        title: "Architecture RFC",
        subtitle: "Google Docs",
        metadata: {
          fileId: "1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs",
          title: "Architecture RFC",
          mimeType: "application/vnd.google-apps.document",
          webViewLink: docUrl,
          thumbnailLink: "https://lh3.googleusercontent.com/thumb/doc-rfc",
        },
      });
      expect(unfurls[1]).toMatchObject({
        provider: "gdrive",
        kind: "gdrive_file",
        title: "System Diagram.pdf",
        subtitle: "PDF Document",
      });

      // Verify GET /messages hydrates provider='gdrive'
      const getMsgsRes = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
        headers: authed(alice.token),
      });
      expect(getMsgsRes.statusCode).toBe(200);
      const hydrated = (
        getMsgsRes.json() as { messages: Array<{ id: string; unfurls?: MessageUnfurlDto[] }> }
      ).messages.find((m) => m.id === messageId);
      expect(hydrated?.unfurls).toHaveLength(2);
      expect(hydrated?.unfurls?.[0]?.provider).toBe("gdrive");

      // Wait briefly for Pub/Sub message delivery
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(publishedPayloads.some((p) => p.includes('"type":"message.unfurl"'))).toBe(true);

      // 2. Test OpenGraph fallback when no apiKey is supplied
      const ogFetchMock = vi
        .fn()
        .mockResolvedValue(
          new Response(
            `<html><head><meta property="og:title" content="Public Roadmap - Google Docs" /><meta property="og:image" content="https://lh3.googleusercontent.com/og-preview" /></head></html>`,
            { status: 200, headers: { "content-type": "text/html" } },
          ),
        );

      const ogUnfurls = await processGoogleDriveUnfurlJob(
        {
          ...gdriveJobs[0]!,
          urls: [docUrl],
        },
        {
          db: appPool,
          valkey,
          fetchImpl: ogFetchMock as unknown as typeof fetch,
        },
      );
      expect(ogUnfurls.find((u) => u.url === docUrl)?.title).toBe("Public Roadmap");
    } finally {
      await sub.quit();
    }
  });
});
