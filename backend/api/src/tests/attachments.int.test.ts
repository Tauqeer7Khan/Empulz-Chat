import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import sharp from "sharp";
import { Redis } from "ioredis";
import WebSocket from "ws";
import {
  MAX_ATTACHMENT_SIZE_BYTES,
  type AttachmentDto,
  type SearchMessagesResponseDto,
} from "@empulz/shared";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
import { signAccessToken } from "../auth/jwt.js";
import { FILE_SESSION_COOKIE_NAME, signFileCookieToken } from "../auth/cookies.js";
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

class WsTestClient {
  readonly messages: Array<Record<string, unknown>> = [];

  constructor(readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      try {
        this.messages.push(JSON.parse(raw.toString()) as Record<string, unknown>);
      } catch {
        // ignore
      }
    });
  }

  static connect(url: string, origin: string): Promise<WsTestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { Origin: origin } });
      const client = new WsTestClient(ws);
      ws.once("open", () => resolve(client));
      ws.once("error", (err) => reject(err));
    });
  }

  sendJson(payload: unknown): void {
    this.ws.send(JSON.stringify(payload));
  }

  waitForMessage(
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs = 5000,
  ): Promise<Record<string, unknown>> {
    const existing = this.messages.find(predicate);
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.ws.off("message", onMsg);
        reject(
          new Error(`Timed out waiting for WS message. Received: ${JSON.stringify(this.messages)}`),
        );
      }, timeoutMs);

      const onMsg = (raw: WebSocket.RawData) => {
        try {
          const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
          if (predicate(parsed)) {
            clearTimeout(timer);
            this.ws.off("message", onMsg);
            resolve(parsed);
          }
        } catch {
          // ignore
        }
      };

      this.ws.on("message", onMsg);
    });
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      if (this.ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      this.ws.once("close", () => resolve());
      this.ws.close();
    });
  }
}

describe("Attachments Presigned Upload & Message Linking Integration Tests (DC-S4a)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let storageDir: string;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let baseHttpUrl: string;
  let wsUrl: string;
  const baseConfig = getConfig();
  const config = { ...baseConfig, VALKEY_URL: testValkeyUrl };

  beforeAll(async () => {
    await setupTestDatabase();

    storageDir = await fsp.mkdtemp(path.join(os.tmpdir(), "empulz-storage-test-"));
    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 15 });
    valkey = new Redis(config.VALKEY_URL);

    app = await buildApp({ db: appPool, valkey, config, storageDir }, { logger: false });
    baseHttpUrl = await app.listen({ port: 0, host: "127.0.0.1" });
    wsUrl = `${baseHttpUrl.replace(/^http/, "ws")}/ws`;
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
    await fsp.rm(storageDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE workspaces, users, workspace_members, audit_logs, sessions, workspace_invites, channels, channel_members, messages, message_edits, message_reactions, message_mentions, attachments CASCADE",
    );
    const rlKeys = await valkey.keys("rl:*");
    if (rlKeys.length > 0) {
      await valkey.del(...rlKeys);
    }
    const entries = await fsp.readdir(storageDir);
    for (const entry of entries) {
      await fsp.rm(path.join(storageDir, entry), { recursive: true, force: true });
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
    const fileCookie = `${FILE_SESSION_COOKIE_NAME}=${signFileCookieToken({ userId, sessionId }, config.JWT_ACCESS_SECRET)}`;
    return { userId, sessionId, token, fileCookie, email, displayName };
  }

  async function createWorkspace(ownerToken: string, name: string) {
    const ownerSub = (
      JSON.parse(Buffer.from(ownerToken.split(".")[1]!, "base64url").toString()) as { sub: string }
    ).sub;
    await adminClient.query(`UPDATE users SET is_super_admin = (id = $1)`, [ownerSub]);
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(ownerToken, true),
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    const workspaceId = (res.json() as { workspace: { id: string } }).workspace.id;

    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(ownerToken),
    });
    const generalId = (
      chRes.json() as { channels: Array<{ id: string; name: string | null }> }
    ).channels.find((c) => c.name === "general")!.id;

    return { workspaceId, generalId };
  }

  async function addMember(workspaceId: string, ownerToken: string, userToken: string) {
    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(ownerToken, true),
      payload: { maxUses: 5 },
    });
    const token = (invRes.json() as { invite: { token: string } }).invite.token;
    const redeemRes = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(userToken, true),
      payload: { token },
    });
    expect(redeemRes.statusCode).toBe(200);
  }

  async function uploadAndComplete(
    workspaceId: string,
    token: string,
    fileName: string,
    mimeType: string,
    content: Buffer,
  ): Promise<{ attachmentId: string; storageKey: string; attachment: AttachmentDto }> {
    const presignRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/attachments/presign`,
      headers: authed(token, true),
      payload: { fileName, fileSize: content.byteLength, mimeType },
    });
    expect(presignRes.statusCode).toBe(201);
    const { uploadUrl, attachmentId, storageKey } = (
      presignRes.json() as { data: { uploadUrl: string; attachmentId: string; storageKey: string } }
    ).data;

    const putRes = await fetch(`${baseHttpUrl}${uploadUrl}`, {
      method: "PUT",
      headers: {
        origin: config.WEB_ORIGIN,
        "content-type": mimeType,
      },
      body: new Uint8Array(content),
    });
    expect(putRes.status).toBe(200);

    const completeRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/attachments/${attachmentId}/complete`,
      headers: authed(token),
    });
    expect(completeRes.statusCode).toBe(200);
    const attachment = (completeRes.json() as { data: { attachment: AttachmentDto } }).data
      .attachment;

    return { attachmentId, storageKey, attachment };
  }

  it("POST /presign validates allowlisted MIME types and 10MB file size cap", async () => {
    const alice = await createTestUser("alice@att-val.test", "Alice");
    const { workspaceId } = await createWorkspace(alice.token, "Att Validation");

    const badMime = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/attachments/presign`,
      headers: authed(alice.token, true),
      payload: {
        fileName: "payload.exe",
        fileSize: 512,
        mimeType: "application/x-msdownload",
      },
    });
    expect(badMime.statusCode).toBe(400);

    const zeroSize = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/attachments/presign`,
      headers: authed(alice.token, true),
      payload: {
        fileName: "empty.txt",
        fileSize: 0,
        mimeType: "text/plain",
      },
    });
    expect(zeroSize.statusCode).toBe(400);

    const over10Mb = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/attachments/presign`,
      headers: authed(alice.token, true),
      payload: {
        fileName: "oversized.zip",
        fileSize: MAX_ATTACHMENT_SIZE_BYTES + 1,
        mimeType: "application/zip",
      },
    });
    expect(over10Mb.statusCode).toBe(400);

    const okRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/attachments/presign`,
      headers: authed(alice.token, true),
      payload: {
        fileName: "screenshot.png",
        fileSize: 1024,
        mimeType: "image/png",
      },
    });
    expect(okRes.statusCode).toBe(201);
  });

  it("streams direct PUT upload to .storage/, enforces single-use token, marks ready on /complete, and serves download", async () => {
    const alice = await createTestUser("alice@att-up.test", "Alice");
    const { workspaceId } = await createWorkspace(alice.token, "Att Storage");

    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
    const presignRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/attachments/presign`,
      headers: authed(alice.token, true),
      payload: { fileName: "diagram.png", fileSize: pngHeader.byteLength, mimeType: "image/png" },
    });
    expect(presignRes.statusCode).toBe(201);
    const { uploadUrl, attachmentId, storageKey } = (
      presignRes.json() as { data: { uploadUrl: string; attachmentId: string; storageKey: string } }
    ).data;

    // Cannot complete before uploading binary payload
    const prematureComplete = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/attachments/${attachmentId}/complete`,
      headers: authed(alice.token),
    });
    expect(prematureComplete.statusCode).toBe(400);

    // Direct streaming PUT to presigned URL
    const putRes = await fetch(`${baseHttpUrl}${uploadUrl}`, {
      method: "PUT",
      headers: {
        origin: config.WEB_ORIGIN,
        "content-type": "image/png",
      },
      body: new Uint8Array(pngHeader),
    });
    expect(putRes.status).toBe(200);
    expect(fs.existsSync(path.join(storageDir, storageKey))).toBe(true);

    // Replaying single-use upload token fails with 404
    const replayPut = await fetch(`${baseHttpUrl}${uploadUrl}`, {
      method: "PUT",
      headers: {
        origin: config.WEB_ORIGIN,
        "content-type": "image/png",
      },
      body: new Uint8Array(pngHeader),
    });
    expect(replayPut.status).toBe(404);

    // Complete marks ready in DB and returns download URL
    const completeRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/attachments/${attachmentId}/complete`,
      headers: authed(alice.token),
    });
    expect(completeRes.statusCode).toBe(200);
    const completed = (completeRes.json() as { data: { attachment: AttachmentDto } }).data
      .attachment;
    expect(completed.url).toBe(`/api/v1/storage/files/${encodeURIComponent(storageKey)}`);

    const dbRow = await adminClient.query<{ status: string }>(
      `SELECT status FROM attachments WHERE id = $1`,
      [attachmentId],
    );
    expect(dbRow.rows[0]!.status).toBe("ready");

    // Download serves exact bytes + nosniff
    const dlRes = await app.inject({
      method: "GET",
      url: completed.url,
      headers: { cookie: alice.fileCookie },
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.headers["content-type"]).toBe("image/png");
    expect(dlRes.headers["x-content-type-options"]).toBe("nosniff");
    expect(Buffer.compare(dlRes.rawPayload, pngHeader)).toBe(0);
  });

  it("links attachments on POST /messages, broadcasts attachments via WS, and hydrates GET /messages + Search", async () => {
    const alice = await createTestUser("alice@att-msg.test", "Alice");
    const bob = await createTestUser("bob@att-msg.test", "Bob");
    const { workspaceId, generalId } = await createWorkspace(alice.token, "Att Messaging");
    await addMember(workspaceId, alice.token, bob.token);

    const payloadBytes = Buffer.from("Architecture specification notes for quarterly release.");
    const { attachmentId, attachment } = await uploadAndComplete(
      workspaceId,
      alice.token,
      "arch-spec.txt",
      "text/plain",
      payloadBytes,
    );

    // Connect Bob over WS
    const ticketRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: authed(bob.token),
    });
    const ticket = (ticketRes.json() as { ticket: string }).ticket;
    const bobSock = await WsTestClient.connect(wsUrl, config.WEB_ORIGIN);
    bobSock.sendJson({ v: 1, type: "auth", ticket });
    await bobSock.waitForMessage((m) => m.type === "authed");
    bobSock.sendJson({ v: 1, type: "subscribe", workspaceId });
    await bobSock.waitForMessage((m) => m.type === "subscribed");

    try {
      const postRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
        headers: authed(alice.token, true),
        payload: {
          clientMsgId: crypto.randomUUID(),
          body: "Attached the quarterly architecture spec",
          attachmentIds: [attachmentId],
        },
      });
      expect(postRes.statusCode).toBe(201);
      const created = (postRes.json() as { message: { id: string; attachments: AttachmentDto[] } })
        .message;
      expect(created.attachments).toHaveLength(1);
      expect(created.attachments[0]).toMatchObject({
        id: attachmentId,
        fileName: "arch-spec.txt",
        fileSize: payloadBytes.byteLength,
        mimeType: "text/plain",
        url: attachment.url,
      });

      // WS message.created includes attachments
      const wsFrame = await bobSock.waitForMessage(
        (m) => m.type === "message.created" && (m.data as { id?: string })?.id === created.id,
      );
      expect((wsFrame.data as { attachments: AttachmentDto[] }).attachments).toHaveLength(1);

      // GET /messages hydrates attachments
      const listRes = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
        headers: authed(bob.token),
      });
      expect(listRes.statusCode).toBe(200);
      const msgs = (
        listRes.json() as { messages: Array<{ id: string; attachments: AttachmentDto[] }> }
      ).messages;
      expect(msgs.find((m) => m.id === created.id)?.attachments).toHaveLength(1);

      // Search hydrates attachments
      const searchRes = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${workspaceId}/messages/search?q=quarterly`,
        headers: authed(bob.token),
      });
      expect(searchRes.statusCode).toBe(200);
      const searchBody = searchRes.json() as SearchMessagesResponseDto;
      expect(searchBody.data.items[0]!.attachments).toHaveLength(1);
      expect(searchBody.data.items[0]!.attachments![0]!.id).toBe(attachmentId);

      // Files list: of every own server, only from joined channels, gone with a one-time message
      const files = async (token: string, query = "") => {
        const res = await app.inject({
          method: "GET",
          url: `/api/v1/files${query}`,
          headers: authed(token),
        });
        expect(res.statusCode).toBe(200);
        return res.json<{
          items: Array<{
            messageId: string;
            workspaceName: string;
            links: string[];
            file: { fileName: string } | null;
          }>;
          nextCursor: string | null;
        }>();
      };
      expect((await files(bob.token)).items).toMatchObject([
        { messageId: created.id, workspaceName: "Att Messaging", file: { id: attachmentId } },
      ]);
      expect((await files(alice.token, "?mine=true")).items).toHaveLength(1);
      expect((await files(bob.token, "?mine=true")).items).toHaveLength(0);
      expect((await files(bob.token, "?type=docs")).items).toHaveLength(1);
      expect((await files(bob.token, "?type=photos")).items).toHaveLength(0);

      const second = await createWorkspace(alice.token, "Second Server");
      const upload = await uploadAndComplete(
        second.workspaceId,
        alice.token,
        "second.txt",
        "text/plain",
        payloadBytes,
      );
      await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${second.workspaceId}/channels/${second.generalId}/messages`,
        headers: authed(alice.token, true),
        payload: {
          clientMsgId: crypto.randomUUID(),
          body: "See https://empulz.test/plan.\nhttps://media.test/party.gif",
          attachmentIds: [upload.attachmentId],
        },
      });
      const names = async (query: string) =>
        (await files(alice.token, query)).items.map((item) => item.file?.fileName);
      expect(await names("?sort=latest")).toEqual(["second.txt", "arch-spec.txt"]);
      expect(await names("?sort=oldest")).toEqual(["arch-spec.txt", "second.txt"]);
      expect(await names(`?workspaceId=${workspaceId}`)).toEqual(["arch-spec.txt"]);
      const firstPage = await files(alice.token, "?limit=1");
      expect(await names(`?limit=1&cursor=${firstPage.nextCursor}`)).toEqual(["arch-spec.txt"]);
      expect((await files(alice.token, "?type=links")).items).toMatchObject([
        { workspaceName: "Second Server", links: ["https://empulz.test/plan"], file: null },
      ]);
      expect((await files(bob.token)).items).toHaveLength(1);
      expect((await files(bob.token, `?workspaceId=${second.workspaceId}`)).items).toHaveLength(0);

      await adminClient.query(
        "DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2",
        [generalId, bob.userId],
      );
      expect((await files(bob.token)).items).toHaveLength(0);
      await adminClient.query("UPDATE messages SET is_one_time_view = true WHERE id = $1", [
        created.id,
      ]);
      expect((await files(alice.token, `?workspaceId=${workspaceId}`)).items).toHaveLength(0);
    } finally {
      await bobSock.close();
    }
  });

  it("prevents cross-user, cross-workspace, unready, and double-linked attachment hijacking", async () => {
    const alice = await createTestUser("alice@att-sec.test", "Alice");
    const bob = await createTestUser("bob@att-sec.test", "Bob");
    const wsA = await createWorkspace(alice.token, "Sec WS A");
    const wsB = await createWorkspace(bob.token, "Sec WS B");
    await addMember(wsA.workspaceId, alice.token, bob.token);

    // Alice uploads & completes file1 in WS A
    const file1 = await uploadAndComplete(
      wsA.workspaceId,
      alice.token,
      "alice-secret.txt",
      "text/plain",
      Buffer.from("secret"),
    );

    // Alice presigns file2 in WS A (pending, never completed)
    const pendingRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/attachments/presign`,
      headers: authed(alice.token, true),
      payload: { fileName: "pending.txt", fileSize: 10, mimeType: "text/plain" },
    });
    const pendingId = (pendingRes.json() as { data: { attachmentId: string } }).data.attachmentId;

    // 1. Bob cannot complete Alice's attachment
    const stealComplete = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/attachments/${pendingId}/complete`,
      headers: authed(bob.token),
    });
    expect(stealComplete.statusCode).toBe(404);

    // 2. Bob cannot attach Alice's ready attachment in WS A
    const stealAttach = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${wsA.generalId}/messages`,
      headers: authed(bob.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Hijack attempt",
        attachmentIds: [file1.attachmentId],
      },
    });
    expect(stealAttach.statusCode).toBe(400);

    // 3. Alice cannot attach pending attachment
    const pendingAttach = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${wsA.generalId}/messages`,
      headers: authed(alice.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Pending attach",
        attachmentIds: [pendingId],
      },
    });
    expect(pendingAttach.statusCode).toBe(400);

    // 4. Bob uploads in WS B, cannot attach WS B's attachment into WS A
    const bobWsBFile = await uploadAndComplete(
      wsB.workspaceId,
      bob.token,
      "wsb.txt",
      "text/plain",
      Buffer.from("wsb"),
    );
    const crossWsAttach = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${wsA.generalId}/messages`,
      headers: authed(bob.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Cross workspace",
        attachmentIds: [bobWsBFile.attachmentId],
      },
    });
    expect(crossWsAttach.statusCode).toBe(400);

    // 5. Alice links file1 once, cannot re-link file1 to a second message
    const firstPost = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${wsA.generalId}/messages`,
      headers: authed(alice.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "First message",
        attachmentIds: [file1.attachmentId],
      },
    });
    expect(firstPost.statusCode).toBe(201);

    const secondPost = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${wsA.generalId}/messages`,
      headers: authed(alice.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Reuse attempt",
        attachmentIds: [file1.attachmentId],
      },
    });
    expect(secondPost.statusCode).toBe(400);
  });

  it("stores a profile picture as a small WebP, shows it to signed-in users only, and removes it", async () => {
    const alice = await createTestUser("photo-alice@acme.test", "Alice");
    const bob = await createTestUser("photo-bob@acme.test", "Bob");
    const upload = (contentType: string, payload: Buffer) =>
      app.inject({
        method: "POST",
        url: "/api/v1/me/avatar",
        headers: { ...authed(alice.token), "content-type": contentType },
        payload,
      });

    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    expect((await upload("image/png", svg)).statusCode).toBe(422);

    const png = await sharp({ create: { width: 900, height: 500, channels: 3, background: "red" } })
      .png()
      .toBuffer();
    const saved = await upload("image/png", png);
    expect(saved.statusCode).toBe(200);
    const { avatarUrl } = saved.json<{ avatarUrl: string }>();

    const view = (cookie?: string) =>
      app.inject({ method: "GET", url: avatarUrl, headers: cookie ? { cookie } : {} });
    expect((await view()).statusCode).toBe(404);
    const seen = await view(bob.fileCookie);
    expect(seen.statusCode).toBe(200);
    expect(await sharp(seen.rawPayload).metadata()).toMatchObject({
      format: "webp",
      width: 256,
      height: 256,
    });

    const removed = await app.inject({
      method: "PATCH",
      url: "/api/v1/me",
      headers: authed(alice.token, true),
      payload: { avatarUrl: null },
    });
    expect(removed.statusCode).toBe(200);
    expect((await view(bob.fileCookie)).statusCode).toBe(404);
  });

  it("enforces PostgreSQL FORCE RLS and minimal grants on attachments table", async () => {
    const alice = await createTestUser("alice@att-rls.test", "Alice");
    const bob = await createTestUser("bob@att-rls.test", "Bob");
    const wsA = await createWorkspace(alice.token, "RLS WS A");
    const wsB = await createWorkspace(bob.token, "RLS WS B");

    const fileA = await uploadAndComplete(
      wsA.workspaceId,
      alice.token,
      "a.txt",
      "text/plain",
      Buffer.from("aaa"),
    );
    await uploadAndComplete(wsB.workspaceId, bob.token, "b.txt", "text/plain", Buffer.from("bbb"));

    // Runtime pool (empulz_app) without context returns 0 rows
    const noCtxRes = await appPool.query<{ id: string }>(`SELECT id FROM attachments`);
    expect(noCtxRes.rows).toHaveLength(0);

    // WS B context sees only WS B attachment, zero WS A rows
    const wsBVisible = await withTenantContext(
      appPool,
      { workspaceId: wsB.workspaceId, userId: bob.userId },
      async (_tx, client) => {
        const res = await client.query<{ id: string }>(`SELECT id FROM attachments`);
        return res.rows.map((r) => r.id);
      },
    );
    expect(wsBVisible).toHaveLength(1);
    expect(wsBVisible).not.toContain(fileA.attachmentId);

    // empulz_app minimal grants check
    const privRes = await adminClient.query<{ priv: string; allowed: boolean }>(
      `SELECT p.priv, has_table_privilege('empulz_app', 'attachments', p.priv) AS allowed
       FROM (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) AS p(priv)`,
    );
    const privMap = Object.fromEntries(privRes.rows.map((r) => [r.priv, r.allowed]));
    expect(privMap).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: true,
      DELETE: false,
      TRUNCATE: false,
    });
  });
});
