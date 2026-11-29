import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import WebSocket from "ws";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
import { signAccessToken } from "../auth/jwt.js";
import { presenceKey } from "../realtime/presence.js";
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

describe("User Mentions & Broadcast Mentions Integration Tests (Phase 3.3)", () => {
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
    const presenceKeys = await valkey.keys("presence:u:*");
    if (presenceKeys.length > 0) {
      await valkey.del(...presenceKeys);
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

    const expiresAt = new Date(Date.now() + 30 * 86400000);
    await adminClient.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, now())`,
      [sessionId, userId, crypto.randomBytes(32).toString("hex"), expiresAt],
    );

    const token = await signAccessToken({ userId, sessionId }, config.JWT_ACCESS_SECRET);
    return { userId, sessionId, token, email, displayName };
  }

  async function setupWorkspaceAndChannel() {
    const alice = await createTestUser("alice@example.com", "Alice Owner");
    const bob = await createTestUser("bob@example.com", "Bob Builder");
    const charlie = await createTestUser("charlie@example.com", "Charlie Ops");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(alice.token, true),
      payload: { name: "Mentions Acme" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = wsRes.json().workspace.id as string;

    for (const member of [bob, charlie]) {
      await adminClient.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
         VALUES ($1, $2, 'member', now())`,
        [workspaceId, member.userId],
      );
    }

    const chRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(alice.token, true),
      payload: { name: "deployments", type: "public" },
    });
    expect(chRes.statusCode).toBe(201);
    const channelId = chRes.json().channel.id as string;

    for (const member of [bob, charlie]) {
      const joinRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/join`,
        headers: authed(member.token),
      });
      expect(joinRes.statusCode).toBe(200);
    }

    return { alice, bob, charlie, workspaceId, channelId };
  }

  async function getMentionCounts(channelId: string): Promise<Map<string, number>> {
    const res = await adminClient.query<{ user_id: string; unread_mention_count: number }>(
      `SELECT user_id, unread_mention_count
         FROM channel_members
        WHERE channel_id = $1`,
      [channelId],
    );
    return new Map(res.rows.map((r) => [r.user_id, Number(r.unread_mention_count)]));
  }

  it("increments unread_mention_count only for mentioned users and includes parsedMentions on normal mentions", async () => {
    const { alice, bob, charlie, workspaceId, channelId } = await setupWorkspaceAndChannel();

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: authed(alice.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Hey @Bob Builder, please check the build logs",
        mentions: [bob.userId],
      },
    });
    expect(res.statusCode).toBe(201);
    const msg = res.json().message as Record<string, unknown>;
    expect(msg.mentions).toEqual([bob.userId]);
    expect(msg.specialMentions).toEqual([]);
    expect(msg.parsedMentions).toEqual([{ type: "user", id: bob.userId, name: "Bob Builder" }]);

    const counts = await getMentionCounts(channelId);
    expect(counts.get(alice.userId)).toBe(0);
    expect(counts.get(bob.userId)).toBe(1);
    expect(counts.get(charlie.userId)).toBe(0);
  });

  it("increments unread_mention_count (+1 max per member) on @channel and broadcasts specialMentions + parsedMentions via WS", async () => {
    const { alice, bob, charlie, workspaceId, channelId } = await setupWorkspaceAndChannel();

    const ticketRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: authed(bob.token),
    });
    const wsClient = await WsTestClient.connect(wsUrl, config.WEB_ORIGIN);

    try {
      wsClient.sendJson({ v: 1, type: "auth", ticket: ticketRes.json().ticket });
      await wsClient.waitForMessage((m) => m.type === "authed");
      wsClient.sendJson({ v: 1, type: "subscribe", workspaceId });
      await wsClient.waitForMessage((m) => m.type === "subscribed");

      // Post combining @Bob Builder + @channel: Bob should only get +1 (deduplicated)
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
        headers: authed(alice.token, true),
        payload: {
          clientMsgId: crypto.randomUUID(),
          body: "Heads up @channel — @Bob Builder is shipping v2",
          mentions: [bob.userId],
        },
      });
      expect(res.statusCode).toBe(201);
      const created = res.json().message as Record<string, unknown>;
      expect(created.mentions).toEqual([bob.userId]);
      expect(created.specialMentions).toEqual(["channel"]);
      expect(created.parsedMentions).toEqual([
        { type: "user", id: bob.userId, name: "Bob Builder" },
        { type: "broadcast", handle: "channel" },
      ]);

      const wsEvt = await wsClient.waitForMessage(
        (m) => m.type === "message.created" && m.channelId === channelId,
      );
      expect(wsEvt.data).toMatchObject({
        id: created.id,
        mentions: [bob.userId],
        specialMentions: ["channel"],
        parsedMentions: [
          { type: "user", id: bob.userId, name: "Bob Builder" },
          { type: "broadcast", handle: "channel" },
        ],
      });

      const counts = await getMentionCounts(channelId);
      expect(counts.get(alice.userId)).toBe(0);
      expect(counts.get(bob.userId)).toBe(1);
      expect(counts.get(charlie.userId)).toBe(1);
    } finally {
      wsClient.close();
    }
  });

  it("increments unread_mention_count ONLY for currently online channel members on @here", async () => {
    const { alice, bob, charlie, workspaceId, channelId } = await setupWorkspaceAndChannel();

    // Also add an expired-presence member Dave
    const dave = await createTestUser("dave@example.com", "Dave Idle");
    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'member', now())`,
      [workspaceId, dave.userId],
    );
    const joinDave = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/join`,
      headers: authed(dave.token),
    });
    expect(joinDave.statusCode).toBe(200);

    // Bob is actively online in Valkey presence; Charlie has no key; Dave has an expired member score
    const now = Date.now();
    await valkey.zadd(presenceKey(bob.userId), now + 60_000, "conn-bob-active");
    await valkey.zadd(presenceKey(dave.userId), now - 10_000, "conn-dave-stale");

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: authed(alice.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "@here anyone available to pair on tests?",
      },
    });
    expect(res.statusCode).toBe(201);
    const msg = res.json().message as Record<string, unknown>;
    expect(msg.mentions).toEqual([]);
    expect(msg.specialMentions).toEqual(["here"]);
    expect(msg.parsedMentions).toEqual([{ type: "broadcast", handle: "here" }]);

    const counts = await getMentionCounts(channelId);
    expect(counts.get(alice.userId)).toBe(0);
    expect(counts.get(bob.userId)).toBe(1);
    expect(counts.get(charlie.userId)).toBe(0);
    expect(counts.get(dave.userId)).toBe(0);

    // Reloading via GET messages preserves parsedMentions and specialMentions
    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: authed(bob.token),
    });
    expect(listRes.statusCode).toBe(200);
    const listedMsg = (listRes.json().messages as Array<Record<string, unknown>>).find(
      (m) => m.id === msg.id,
    );
    expect(listedMsg?.specialMentions).toEqual(["here"]);
    expect(listedMsg?.parsedMentions).toEqual([{ type: "broadcast", handle: "here" }]);
  });
});
