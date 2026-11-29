import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import WebSocket from "ws";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
import { signAccessToken } from "../auth/jwt.js";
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
    timeoutMs = 2500,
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

  close(): void {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close();
    }
  }
}

describe("Message Threads Integration Tests (Phase 3.1)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: FastifyInstance;
  let wsUrl: string;
  const baseConfig = getConfig();
  const config = { ...baseConfig, VALKEY_URL: testValkeyUrl };

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 12 });
    valkey = new Redis(config.VALKEY_URL);

    app = await buildApp({ db: appPool, valkey, config }, { logger: false });
    const addr = await app.listen({ port: 0, host: "127.0.0.1" });
    wsUrl = addr.replace(/^http/, "ws") + "/ws";
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE workspaces, users, workspace_members, audit_logs, sessions, workspace_invites, channels, channel_members, messages CASCADE",
    );
  });

  function authed(token?: string, hasBody = false) {
    return {
      origin: config.WEB_ORIGIN,
      ...(hasBody ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
  }

  async function createTestUser(email: string, displayName = "Test User") {
    const userId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();

    await adminClient.query(
      `INSERT INTO users (id, email, display_name, email_verified_at, created_at)
       VALUES ($1, $2, $3, now(), now())`,
      [userId, email, displayName],
    );

    const expiresAt = new Date(Date.now() + 30 * 86400000);
    await adminClient.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, now())`,
      [sessionId, userId, crypto.randomBytes(32).toString("hex"), expiresAt],
    );

    const token = await signAccessToken({ userId, sessionId }, config.JWT_ACCESS_SECRET);
    return { userId, sessionId, token, email, displayName };
  }

  async function createWorkspace(ownerToken: string, name = "Thread Corp") {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(ownerToken, true),
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    return res.json().workspace as { id: string; name: string };
  }

  async function createChannel(
    workspaceId: string,
    token: string,
    name: string,
    type: "public" | "private" = "public",
  ) {
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(token, true),
      payload: { name, type },
    });
    expect(res.statusCode).toBe(201);
    return res.json().channel.id as string;
  }

  it("posting thread reply increments parent reply_count, updates last_reply_at, and excludes reply from main GET /messages", async () => {
    const owner = await createTestUser("owner-thread@example.com", "Owner");
    const ws = await createWorkspace(owner.token);
    const channelId = await createChannel(ws.id, owner.token, "threads-main");

    // Post parent message
    const parentRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Root parent message" },
    });
    expect(parentRes.statusCode).toBe(201);
    const parentMsg = parentRes.json().message as {
      id: string;
      replyCount: number;
      lastReplyAt: string | null;
    };
    expect(parentMsg.replyCount).toBe(0);
    expect(parentMsg.lastReplyAt).toBeNull();

    // Post reply
    const replyRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages`,
      headers: authed(owner.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "First thread reply",
        parentId: parentMsg.id,
      },
    });
    expect(replyRes.statusCode).toBe(201);
    const replyMsg = replyRes.json().message as { id: string; parentId: string | null };
    expect(replyMsg.parentId).toBe(parentMsg.id);

    // Verify DB parent updated & channel.last_message_id still points to parentMsg
    const dbCheck = await adminClient.query<{
      reply_count: number;
      last_reply_at: Date | null;
    }>(`SELECT reply_count, last_reply_at FROM messages WHERE id = $1`, [parentMsg.id]);
    expect(dbCheck.rows[0]?.reply_count).toBe(1);
    expect(dbCheck.rows[0]?.last_reply_at).not.toBeNull();

    const chCheck = await adminClient.query<{ last_message_id: string | null }>(
      `SELECT last_message_id FROM channels WHERE id = $1`,
      [channelId],
    );
    expect(chCheck.rows[0]?.last_message_id).toBe(parentMsg.id);

    // Main channel GET /messages returns parent with replyCount=1, and excludes replyMsg
    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages`,
      headers: authed(owner.token),
    });
    expect(listRes.statusCode).toBe(200);
    const listed = listRes.json().messages as Array<{ id: string; replyCount: number }>;
    expect(listed.some((m) => m.id === replyMsg.id)).toBe(false);
    const listedParent = listed.find((m) => m.id === parentMsg.id);
    expect(listedParent?.replyCount).toBe(1);
  });

  it("rejects nested threads with 400 CANNOT_NEST_THREADS and cross-channel parents with 404", async () => {
    const owner = await createTestUser("owner-nest@example.com", "Owner");
    const ws = await createWorkspace(owner.token);
    const chA = await createChannel(ws.id, owner.token, "channel-a");
    const chB = await createChannel(ws.id, owner.token, "channel-b");

    const parentRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${chA}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Root in A" },
    });
    const parentId = parentRes.json().message.id as string;

    const replyRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${chA}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Reply 1", parentId },
    });
    const replyId = replyRes.json().message.id as string;

    // Nested reply on replyId -> 400 CANNOT_NEST_THREADS
    const nestedRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${chA}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Nested", parentId: replyId },
    });
    expect(nestedRes.statusCode).toBe(400);
    expect(nestedRes.json().error.code).toBe("CANNOT_NEST_THREADS");

    // Cross-channel parentId -> 404 NOT_FOUND
    const crossRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${chB}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Cross channel", parentId },
    });
    expect(crossRes.statusCode).toBe(404);
  });

  it("GET /messages/:messageId/thread retrieves parent + paginated replies via keyset cursor", async () => {
    const owner = await createTestUser("owner-page@example.com", "Owner");
    const ws = await createWorkspace(owner.token);
    const channelId = await createChannel(ws.id, owner.token, "thread-page");

    const parentRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Parent thread" },
    });
    const parentId = parentRes.json().message.id as string;

    const replyIds: string[] = [];
    for (const text of ["Reply 1", "Reply 2", "Reply 3"]) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages`,
        headers: authed(owner.token, true),
        payload: { clientMsgId: crypto.randomUUID(), body: text, parentId },
      });
      expect(res.statusCode).toBe(201);
      replyIds.push(res.json().message.id as string);
    }

    // Page 1 (limit=2)
    const page1Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages/${parentId}/thread?limit=2`,
      headers: authed(owner.token),
    });
    expect(page1Res.statusCode).toBe(200);
    const p1 = page1Res.json() as {
      parentMessage: { id: string; replyCount: number };
      replies: Array<{ id: string; body: string }>;
      nextCursor: string | null;
    };
    expect(p1.parentMessage.id).toBe(parentId);
    expect(p1.parentMessage.replyCount).toBe(3);
    expect(p1.replies.map((r) => r.body)).toEqual(["Reply 1", "Reply 2"]);
    expect(p1.nextCursor).toBe(replyIds[1]);

    // Page 2 (cursor = p1.nextCursor)
    const page2Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages/${parentId}/thread?limit=2&cursor=${p1.nextCursor}`,
      headers: authed(owner.token),
    });
    expect(page2Res.statusCode).toBe(200);
    const p2 = page2Res.json() as {
      replies: Array<{ id: string; body: string }>;
      nextCursor: string | null;
    };
    expect(p2.replies.map((r) => r.body)).toEqual(["Reply 3"]);
    expect(p2.nextCursor).toBeNull();
  });

  it("real-time WS fanout delivers message.created (with parentId) and message.thread_reply to channel members only", async () => {
    const owner = await createTestUser("owner-ws-t@example.com", "Owner");
    const member = await createTestUser("member-ws-t@example.com", "Member");
    const outsider = await createTestUser("outsider-ws-t@example.com", "Outsider");
    const ws = await createWorkspace(owner.token);

    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'member', now()), ($1, $3, 'member', now())`,
      [ws.id, member.userId, outsider.userId],
    );

    const privChannelId = await createChannel(ws.id, owner.token, "private-threads", "private");

    // Add member (NOT outsider) to private channel
    const addRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${privChannelId}/members`,
      headers: authed(owner.token, true),
      payload: { userId: member.userId },
    });
    expect(addRes.statusCode).toBe(201);

    const parentRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${privChannelId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Private root" },
    });
    const parentId = parentRes.json().message.id as string;

    // Connect member and outsider to WS
    const getTicket = async (token: string) => {
      const r = await app.inject({
        method: "POST",
        url: "/api/v1/auth/ws-ticket",
        headers: authed(token),
      });
      return r.json().ticket as string;
    };

    const memberSock = await WsTestClient.connect(wsUrl, config.WEB_ORIGIN);
    const outsiderSock = await WsTestClient.connect(wsUrl, config.WEB_ORIGIN);
    try {
      memberSock.sendJson({ v: 1, type: "auth", ticket: await getTicket(member.token) });
      await memberSock.waitForMessage((m) => m.type === "authed");
      memberSock.sendJson({ v: 1, type: "subscribe", workspaceId: ws.id });
      await memberSock.waitForMessage((m) => m.type === "subscribed");

      outsiderSock.sendJson({ v: 1, type: "auth", ticket: await getTicket(outsider.token) });
      await outsiderSock.waitForMessage((m) => m.type === "authed");
      outsiderSock.sendJson({ v: 1, type: "subscribe", workspaceId: ws.id });
      await outsiderSock.waitForMessage((m) => m.type === "subscribed");

      // Owner posts a thread reply
      const replyRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${ws.id}/channels/${privChannelId}/messages`,
        headers: authed(owner.token, true),
        payload: {
          clientMsgId: crypto.randomUUID(),
          body: "WS thread reply",
          parentId,
        },
      });
      expect(replyRes.statusCode).toBe(201);
      const replyId = replyRes.json().message.id as string;

      const createdEvt = await memberSock.waitForMessage(
        (m) => m.type === "message.created" && (m.data as { id?: string }).id === replyId,
      );
      expect((createdEvt.data as { parentId?: string }).parentId).toBe(parentId);

      const threadEvt = await memberSock.waitForMessage(
        (m) =>
          m.type === "message.thread_reply" &&
          (m.data as { parentId?: string }).parentId === parentId,
      );
      expect(threadEvt.data).toMatchObject({
        parentId,
        replyCount: 1,
        reply: { id: replyId, body: "WS thread reply" },
      });

      // Wait briefly to confirm outsider received neither event
      await new Promise((r) => setTimeout(r, 150));
      expect(
        outsiderSock.messages.some(
          (m) => m.type === "message.thread_reply" || m.type === "message.created",
        ),
      ).toBe(false);
    } finally {
      memberSock.close();
      outsiderSock.close();
    }
  });
});
