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

describe("Pinned Messages Integration Tests (Phase 3.2)", () => {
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

  async function createWorkspace(ownerToken: string, name = "Pins Corp") {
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

  async function postTestMessage(
    workspaceId: string,
    channelId: string,
    token: string,
    body: string,
  ) {
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: authed(token, true),
      payload: { clientMsgId: crypto.randomUUID(), body },
    });
    expect(res.statusCode).toBe(201);
    return res.json().message as { id: string; body: string };
  }

  it("pinning and unpinning updates DB + audit log and broadcasts WS message.pinned & message.unpinned", async () => {
    const owner = await createTestUser("owner-pin@example.com", "Alice Owner");
    const member = await createTestUser("member-pin@example.com", "Bob Member");
    const ws = await createWorkspace(owner.token);

    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'member', now())`,
      [ws.id, member.userId],
    );

    const channelId = await createChannel(ws.id, owner.token, "pin-ws-test");
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/join`,
      headers: authed(member.token),
    });

    const msg = await postTestMessage(ws.id, channelId, owner.token, "Important announcement");

    const ticketRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: authed(member.token),
    });
    const wsClient = await WsTestClient.connect(wsUrl, config.WEB_ORIGIN);

    try {
      wsClient.sendJson({ v: 1, type: "auth", ticket: ticketRes.json().ticket });
      await wsClient.waitForMessage((m) => m.type === "authed");
      wsClient.sendJson({ v: 1, type: "subscribe", workspaceId: ws.id });
      await wsClient.waitForMessage((m) => m.type === "subscribed");

      // Owner pins the message
      const pinRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages/${msg.id}/pin`,
        headers: authed(owner.token),
      });
      expect(pinRes.statusCode).toBe(200);
      expect(pinRes.json().ok).toBe(true);
      expect(pinRes.json().message.pinnedAt).not.toBeNull();
      expect(pinRes.json().message.pinnedBy).toBe(owner.userId);
      expect(pinRes.json().message.pinnedByName).toBe("Alice Owner");

      const pinnedEvt = await wsClient.waitForMessage(
        (m) => m.type === "message.pinned" && m.channelId === channelId,
      );
      expect(pinnedEvt.data).toMatchObject({
        channelId,
        message: { id: msg.id, pinnedByName: "Alice Owner" },
        pinnedBy: { id: owner.userId, displayName: "Alice Owner" },
      });

      // Another non-admin member cannot unpin owner's pin (403)
      const memberUnpinRes = await app.inject({
        method: "DELETE",
        url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages/${msg.id}/pin`,
        headers: authed(member.token),
      });
      expect(memberUnpinRes.statusCode).toBe(403);

      // Owner unpins the message
      const unpinRes = await app.inject({
        method: "DELETE",
        url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages/${msg.id}/pin`,
        headers: authed(owner.token),
      });
      expect(unpinRes.statusCode).toBe(200);
      expect(unpinRes.json()).toEqual({ ok: true, messageId: msg.id });

      const unpinnedEvt = await wsClient.waitForMessage(
        (m) => m.type === "message.unpinned" && m.channelId === channelId,
      );
      expect(unpinnedEvt.data).toEqual({ messageId: msg.id, channelId });

      // Audit logs recorded both actions
      const auditRes = await adminClient.query<{ action: string }>(
        `SELECT action FROM audit_logs WHERE workspace_id = $1 AND action IN ('message.pinned', 'message.unpinned') ORDER BY created_at ASC`,
        [ws.id],
      );
      expect(auditRes.rows.map((r) => r.action)).toEqual(["message.pinned", "message.unpinned"]);
    } finally {
      wsClient.close();
    }
  });

  it("GET /pins returns pinned messages ordered by pinned_at DESC and rejects 51st pin", async () => {
    const owner = await createTestUser("owner-order@example.com", "Owner");
    const ws = await createWorkspace(owner.token);
    const channelId = await createChannel(ws.id, owner.token, "pin-order");

    const msg1 = await postTestMessage(ws.id, channelId, owner.token, "First pinned");
    const msg2 = await postTestMessage(ws.id, channelId, owner.token, "Second pinned");

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages/${msg1.id}/pin`,
      headers: authed(owner.token),
    });
    await new Promise((r) => setTimeout(r, 15));
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages/${msg2.id}/pin`,
      headers: authed(owner.token),
    });

    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/pins`,
      headers: authed(owner.token),
    });
    expect(listRes.statusCode).toBe(200);
    const pinned = listRes.json().pinnedMessages as Array<{ id: string; body: string }>;
    expect(pinned.map((m) => m.id)).toEqual([msg2.id, msg1.id]);

    // Seed 48 more pinned messages directly to reach 50, then confirm 51st fails with 400 PIN_LIMIT_REACHED
    for (let i = 0; i < 48; i++) {
      const seqRes = await adminClient.query<{ last_seq: string | number }>(
        `UPDATE channels SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq`,
        [channelId],
      );
      await adminClient.query(
        `INSERT INTO messages (workspace_id, channel_id, seq, author_id, client_msg_id, kind, body, pinned_at, pinned_by)
         VALUES ($1, $2, $3, $4, $5, 'user', $6, now(), $4)`,
        [
          ws.id,
          channelId,
          Number(seqRes.rows[0]!.last_seq),
          owner.userId,
          crypto.randomUUID(),
          `Extra pin ${i}`,
        ],
      );
    }

    const msg51 = await postTestMessage(ws.id, channelId, owner.token, "Pin 51");
    const limitRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages/${msg51.id}/pin`,
      headers: authed(owner.token),
    });
    expect(limitRes.statusCode).toBe(400);
    expect(limitRes.json().error.code).toBe("PIN_LIMIT_REACHED");
  });

  it("enforces 403 for non-members on pin/unpin/list and 404 on private channels", async () => {
    const owner = await createTestUser("owner-perm@example.com", "Owner");
    const unjoinedWsMember = await createTestUser("unjoined@example.com", "Unjoined");
    const outsider = await createTestUser("outsider-ws@example.com", "Outsider");
    const ws = await createWorkspace(owner.token);

    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'member', now())`,
      [ws.id, unjoinedWsMember.userId],
    );

    const pubChannelId = await createChannel(ws.id, owner.token, "pub-pins", "public");
    const privChannelId = await createChannel(ws.id, owner.token, "priv-pins", "private");

    const pubMsg = await postTestMessage(ws.id, pubChannelId, owner.token, "Pub message");
    const privMsg = await postTestMessage(ws.id, privChannelId, owner.token, "Priv message");

    // Non-workspace user gets 403 across all pin endpoints
    for (const [method, url] of [
      ["POST", `/api/v1/workspaces/${ws.id}/channels/${pubChannelId}/messages/${pubMsg.id}/pin`],
      ["DELETE", `/api/v1/workspaces/${ws.id}/channels/${pubChannelId}/messages/${pubMsg.id}/pin`],
      ["GET", `/api/v1/workspaces/${ws.id}/channels/${pubChannelId}/pins`],
    ] as const) {
      const res = await app.inject({ method, url, headers: authed(outsider.token) });
      expect(res.statusCode).toBe(403);
    }

    // Unjoined workspace member gets 403 NOT_CHANNEL_MEMBER on public pin/unpin
    const unjoinedPinRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${pubChannelId}/messages/${pubMsg.id}/pin`,
      headers: authed(unjoinedWsMember.token),
    });
    expect(unjoinedPinRes.statusCode).toBe(403);
    expect(unjoinedPinRes.json().error.code).toBe("NOT_CHANNEL_MEMBER");

    const unjoinedUnpinRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${ws.id}/channels/${pubChannelId}/messages/${pubMsg.id}/pin`,
      headers: authed(unjoinedWsMember.token),
    });
    expect(unjoinedUnpinRes.statusCode).toBe(403);

    // Private channel non-member gets 404 (no existence leak)
    const privListRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels/${privChannelId}/pins`,
      headers: authed(unjoinedWsMember.token),
    });
    expect(privListRes.statusCode).toBe(404);

    const privPinRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${privChannelId}/messages/${privMsg.id}/pin`,
      headers: authed(unjoinedWsMember.token),
    });
    expect(privPinRes.statusCode).toBe(404);
  });
});
