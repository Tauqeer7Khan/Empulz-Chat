import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import WebSocket from "ws";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
import { hashPassword } from "../auth/argon2.js";
import { generateOpaqueToken, hashRefreshToken } from "../auth/tokens.js";
import { signAccessToken } from "../auth/jwt.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { withTenantContext } from "../security/rls-context.js";
import { presenceKey } from "../realtime/presence.js";
import { advanceChannelLastMessage } from "../messages/routes.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

interface TestUser {
  userId: string;
  sessionId: string;
  token: string;
  email: string;
  displayName: string;
}

class WsTestClient {
  readonly messages: Array<Record<string, unknown>> = [];

  constructor(readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      try {
        this.messages.push(JSON.parse(raw.toString()) as Record<string, unknown>);
      } catch {
        // ignore non-json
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
    timeoutMs = 3000,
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

describe("DC-4a Backend Integration Tests (Unread, Typing & Presence)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: FastifyInstance;
  let wsUrl: string;
  const baseConfig = getConfig();
  const config = { ...baseConfig, VALKEY_URL: testValkeyUrl };

  // Injectable clock & timer state solely for WS/Presence/Typing in tests
  let fakeNow = Date.now();
  let nextTimerId = 1;
  const pendingTimers = new Map<number, { fn: () => void; fireAt: number }>();

  const advanceFakeClock = async (ms: number) => {
    fakeNow += ms;
    for (const [id, entry] of [...pendingTimers.entries()]) {
      if (entry.fireAt <= fakeNow) {
        pendingTimers.delete(id);
        entry.fn();
        await new Promise((r) => setTimeout(r, 30));
      }
    }
  };

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 15 });
    valkey = new Redis(config.VALKEY_URL);

    app = await buildApp(
      { db: appPool, valkey, config },
      {
        logger: false,
        wsOptions: {
          now: () => fakeNow,
          setTimer: (fn, ms) => {
            const id = nextTimerId++;
            pendingTimers.set(id, { fn, fireAt: fakeNow + ms });
            return id;
          },
          clearTimer: (handle) => {
            pendingTimers.delete(handle as number);
          },
        },
      },
    );
    const addr = await app.listen({ port: 0, host: "127.0.0.1" });
    wsUrl = addr.replace(/^http/, "ws") + "/ws";
  });

  afterAll(async () => {
    await adminClient.query(
      "DROP TRIGGER IF EXISTS dc4a_fail_mention_insert_trg ON message_mentions",
    );
    await adminClient.query("DROP FUNCTION IF EXISTS dc4a_fail_mention_insert_fn()");
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    fakeNow = Date.now();
    pendingTimers.clear();
    await adminClient.query(
      "TRUNCATE workspaces, users, workspace_members, audit_logs, sessions, workspace_invites, channels, channel_members, messages, message_edits, message_reactions, message_mentions CASCADE",
    );
    const keys = await valkey.keys("*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  function authed(token: string, hasBody = false) {
    return {
      origin: config.WEB_ORIGIN,
      ...(hasBody ? { "content-type": "application/json" } : {}),
      authorization: `Bearer ${token}`,
    };
  }

  async function createTestUser(email: string, displayName: string): Promise<TestUser> {
    const userId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const passwordHash = await hashPassword("StrongPassword123!");
    const refreshHash = hashRefreshToken(generateOpaqueToken(), config.JWT_REFRESH_SECRET);

    await adminClient.query(
      `INSERT INTO users (id, email, password_hash, display_name, email_verified_at)
       VALUES ($1, $2, $3, $4, now())`,
      [userId, email, passwordHash, displayName],
    );
    await adminClient.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, user_agent, ip_address, expires_at)
       VALUES ($1, $2, $3, 'vitest', '127.0.0.1', now() + interval '7 days')`,
      [sessionId, userId, refreshHash],
    );

    const token = await signAccessToken({ userId, sessionId }, config.JWT_ACCESS_SECRET);

    return { userId, sessionId, token, email, displayName };
  }

  async function issueTicket(accessToken: string): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: authed(accessToken),
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as { ticket: string }).ticket;
  }

  async function connectAndAuth(accessToken: string): Promise<WsTestClient> {
    const ticket = await issueTicket(accessToken);
    const client = await WsTestClient.connect(wsUrl, config.WEB_ORIGIN);
    client.sendJson({ type: "auth", ticket });
    await client.waitForMessage((m) => m.type === "authed");
    return client;
  }

  async function setupWorkspaceWithUsers() {
    const owner = await createTestUser(`owner-${crypto.randomUUID()}@example.com`, "Owner User");
    const member = await createTestUser(`member-${crypto.randomUUID()}@example.com`, "Member User");
    const outsider = await createTestUser(
      `outsider-${crypto.randomUUID()}@example.com`,
      "Outsider User",
    );

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, true),
      payload: { name: "DC4a Test Workspace" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, true),
      payload: { maxUses: 10 },
    });
    const inviteToken = (invRes.json() as { invite: { token: string } }).invite.token;

    await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(member.token, true),
      payload: { token: inviteToken },
    });

    const chListRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token),
    });
    const generalId = (
      chListRes.json() as { channels: Array<{ id: string; name: string }> }
    ).channels.find((c) => c.name === "general")!.id;

    return { owner, member, outsider, workspaceId, generalId };
  }

  it("channels route contains zero COUNT(*) queries over messages", () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const channelsRoutePath = path.resolve(testDir, "../channels/routes.ts");
    const source = fs.readFileSync(channelsRoutePath, "utf8");
    expect(source).not.toMatch(/COUNT\s*\([^)]*\)\s+FROM\s+messages/i);
  });

  it("unread tracking: other messages/mentions mark unread, author & system messages do not, and all join paths start with 0 backlog unread", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceWithUsers();

    // 1. After #general invite redeem + auto-join system message ("joined the channel"),
    //    neither owner nor member should see #general as unread!
    const memberChannelsInitial = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(member.token),
    });
    const memberGeneralInitial = (
      memberChannelsInitial.json() as {
        channels: Array<{ id: string; hasUnread: boolean; mentionCount: number }>;
      }
    ).channels.find((c) => c.id === generalId)!;
    expect(memberGeneralInitial.hasUnread).toBe(false);
    expect(memberGeneralInitial.mentionCount).toBe(0);

    const ownerChannelsInitial = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token),
    });
    const ownerGeneralInitial = (
      ownerChannelsInitial.json() as {
        channels: Array<{ id: string; hasUnread: boolean; mentionCount: number }>;
      }
    ).channels.find((c) => c.id === generalId)!;
    expect(ownerGeneralInitial.hasUnread).toBe(false);
    expect(ownerGeneralInitial.mentionCount).toBe(0);

    // 2. Owner posts message mentioning Member (and mentioning Owner himself)
    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: {
        body: "Hello @member and @self",
        clientMsgId: crypto.randomUUID(),
        mentions: [member.userId, owner.userId],
      },
    });
    expect(msgRes.statusCode).toBe(201);
    const msg1Id = (msgRes.json() as { message: { id: string } }).message.id;

    // Author's channel stays read with 0 mentions
    const ownerAfterMsg = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token),
    });
    const ownerGen = (
      ownerAfterMsg.json() as {
        channels: Array<{ id: string; hasUnread: boolean; mentionCount: number }>;
      }
    ).channels.find((c) => c.id === generalId)!;
    expect(ownerGen.hasUnread).toBe(false);
    expect(ownerGen.mentionCount).toBe(0);

    // Mentioned reader sees hasUnread=true & mentionCount=1
    const memberAfterMsg = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(member.token),
    });
    const memberGen = (
      memberAfterMsg.json() as {
        channels: Array<{ id: string; hasUnread: boolean; mentionCount: number }>;
      }
    ).channels.find((c) => c.id === generalId)!;
    expect(memberGen.hasUnread).toBe(true);
    expect(memberGen.mentionCount).toBe(1);

    // 3. Create public & private channels, post messages BEFORE lateJoiner joins -> lateJoiner starts with hasUnread=false
    const pubRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "public-backlog", type: "public" },
    });
    const pubId = (pubRes.json() as { channel: { id: string } }).channel.id;

    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "private-backlog", type: "private" },
    });
    const privId = (privRes.json() as { channel: { id: string } }).channel.id;

    for (const chId of [pubId, privId]) {
      const mRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${chId}/messages`,
        headers: authed(owner.token, true),
        payload: { body: "Backlog message", clientMsgId: crypto.randomUUID() },
      });
      expect(mRes.statusCode).toBe(201);
    }

    // Late member joins public channel & is added to private channel
    const joinRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${pubId}/join`,
      headers: authed(member.token),
    });
    expect(joinRes.statusCode).toBe(200);

    const addPrivRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/members`,
      headers: authed(owner.token, true),
      payload: { userId: member.userId },
    });
    expect(addPrivRes.statusCode).toBe(201);

    // DM created -> no unread until another message arrives
    const dmRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/dms`,
      headers: authed(owner.token, true),
      payload: { userId: member.userId },
    });
    expect(dmRes.statusCode).toBe(200);
    const dmId = (dmRes.json() as { channel: { id: string } }).channel.id;

    // Check member sees hasUnread=false on public-backlog, private-backlog, and DM (only #general still unread from msg1Id)
    const finalList = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(member.token),
    });
    const channels = (
      finalList.json() as {
        channels: Array<{ id: string; hasUnread: boolean; mentionCount: number }>;
      }
    ).channels;
    expect(channels.find((c) => c.id === pubId)?.hasUnread).toBe(false);
    expect(channels.find((c) => c.id === privId)?.hasUnread).toBe(false);
    expect(channels.find((c) => c.id === dmId)?.hasUnread).toBe(false);
    expect(channels.find((c) => c.id === generalId)?.hasUnread).toBe(true);
    expect(msg1Id).toBeTruthy();
  });

  it("POST /read clears unread, preserves forward-only pointer, works on archived channels, enforces membership/404, and pushes private read.updated only to reader sockets", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceWithUsers();

    // Post two messages with mentions to member
    const m1Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: {
        body: "First @member",
        clientMsgId: crypto.randomUUID(),
        mentions: [member.userId],
      },
    });
    const m1Id = (m1Res.json() as { message: { id: string } }).message.id;

    const m2Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: {
        body: "Second @member",
        clientMsgId: crypto.randomUUID(),
        mentions: [member.userId],
      },
    });
    const m2Id = (m2Res.json() as { message: { id: string } }).message.id;

    // Create a different channel to test wrong-channel messageId -> 404
    const otherChRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "other-ch", type: "public" },
    });
    const otherChId = (otherChRes.json() as { channel: { id: string } }).channel.id;
    const otherMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${otherChId}/messages`,
      headers: authed(owner.token, true),
      payload: { body: "Wrong channel", clientMsgId: crypto.randomUUID() },
    });
    const otherMsgId = (otherMsgRes.json() as { message: { id: string } }).message.id;

    // Wrong channel messageId -> 404
    const wrongChRead = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/read`,
      headers: authed(member.token, true),
      payload: { messageId: otherMsgId },
    });
    expect(wrongChRead.statusCode).toBe(404);

    // Non-member of public other-ch -> 403
    const nonMemberRead = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${otherChId}/read`,
      headers: authed(member.token, true),
      payload: { messageId: otherMsgId },
    });
    expect(nonMemberRead.statusCode).toBe(403);

    // Connect two sockets for Member and one socket for Owner
    const memberSock1 = await connectAndAuth(member.token);
    const memberSock2 = await connectAndAuth(member.token);
    const ownerSock = await connectAndAuth(owner.token);

    try {
      // Partial read at m1Id -> mentionCount drops from 2 to 1
      const partialRead = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/read`,
        headers: authed(member.token, true),
        payload: { messageId: m1Id },
      });
      expect(partialRead.statusCode).toBe(200);
      expect(partialRead.json()).toEqual({
        lastReadMessageId: m1Id,
        mentionCount: 1,
      });

      const readEvt1 = await memberSock1.waitForMessage(
        (m) => m.type === "read.updated" && m.lastReadMessageId === m1Id,
      );
      const readEvt2 = await memberSock2.waitForMessage(
        (m) => m.type === "read.updated" && m.lastReadMessageId === m1Id,
      );
      expect(readEvt1).toEqual({
        v: 1,
        type: "read.updated",
        userId: member.userId,
        workspaceId,
        channelId: generalId,
        lastReadMessageId: m1Id,
        mentionCount: 1,
      });
      expect(readEvt2).toEqual(readEvt1);

      // Full read at m2Id -> mentionCount drops to 0, hasUnread false
      const fullRead = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/read`,
        headers: authed(member.token, true),
        payload: { messageId: m2Id },
      });
      expect(fullRead.statusCode).toBe(200);
      expect(fullRead.json()).toEqual({
        lastReadMessageId: m2Id,
        mentionCount: 0,
      });

      await memberSock1.waitForMessage(
        (m) => m.type === "read.updated" && m.lastReadMessageId === m2Id,
      );

      // Idempotent + forward-only: passing older m1Id keeps m2Id!
      const backwardRead = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/read`,
        headers: authed(member.token, true),
        payload: { messageId: m1Id },
      });
      expect(backwardRead.statusCode).toBe(200);
      expect(backwardRead.json()).toEqual({
        lastReadMessageId: m2Id,
        mentionCount: 0,
      });

      // Verify Owner NEVER received any private read.updated event!
      await new Promise((r) => setTimeout(r, 80));
      expect(ownerSock.messages.some((m) => m.type === "read.updated")).toBe(false);

      // Archived channel allows POST /read
      const privRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels`,
        headers: authed(owner.token, true),
        payload: { name: "arch-read", type: "private" },
      });
      const privId = (privRes.json() as { channel: { id: string } }).channel.id;
      await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/members`,
        headers: authed(owner.token, true),
        payload: { userId: member.userId },
      });
      const archMsg = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/messages`,
        headers: authed(owner.token, true),
        payload: { body: "Before archive", clientMsgId: crypto.randomUUID() },
      });
      const archMsgId = (archMsg.json() as { message: { id: string } }).message.id;
      await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/archive`,
        headers: authed(owner.token),
      });

      const readArchived = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/read`,
        headers: authed(member.token, true),
        payload: { messageId: archMsgId },
      });
      expect(readArchived.statusCode).toBe(200);
      expect(readArchived.json()).toEqual({
        lastReadMessageId: archMsgId,
        mentionCount: 0,
      });
    } finally {
      memberSock1.close();
      memberSock2.close();
      ownerSock.close();
    }
  });

  it("rolled-back transaction leaves channels.last_message_id, author last_read_message_id, and unread_mention_count untouched", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceWithUsers();

    await expect(
      withTenantContext(appPool, { workspaceId, userId: owner.userId }, async (_tx, client) => {
        const bogusId = "ffffffff-ffff-7fff-8fff-ffffffffffff";
        await client.query(
          `UPDATE channels SET last_message_id = $1, last_message_at = now() WHERE id = $2`,
          [bogusId, generalId],
        );
        await client.query(
          `UPDATE channel_members SET unread_mention_count = unread_mention_count + 5
           WHERE channel_id = $1 AND user_id = $2`,
          [generalId, member.userId],
        );
        throw new Error("Simulated rollback after unread mutation");
      }),
    ).rejects.toThrow("Simulated rollback after unread mutation");

    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(member.token),
    });
    const gen = (
      chRes.json() as {
        channels: Array<{
          id: string;
          hasUnread: boolean;
          mentionCount: number;
          lastMessageId: string | null;
        }>;
      }
    ).channels.find((c) => c.id === generalId)!;
    expect(gen.lastMessageId).toBeNull();
    expect(gen.hasUnread).toBe(false);
    expect(gen.mentionCount).toBe(0);
  });

  it("typing indicator: delivered to joined member, NOT to sender sibling socket, NOT to private non-member, 3s throttled, unsubscribed gets error", async () => {
    const { owner, member, outsider, workspaceId, generalId } = await setupWorkspaceWithUsers();

    // Add outsider to workspace only (so they can subscribe, without joining private channel)
    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, true),
      payload: { maxUses: 5 },
    });
    await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(outsider.token, true),
      payload: { token: (invRes.json() as { invite: { token: string } }).invite.token },
    });

    // Private channel containing owner + member, NOT outsider
    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "priv-typing", type: "private" },
    });
    const privId = (privRes.json() as { channel: { id: string } }).channel.id;
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/members`,
      headers: authed(owner.token, true),
      payload: { userId: member.userId },
    });

    const ownerSock1 = await connectAndAuth(owner.token);
    const ownerSock2 = await connectAndAuth(owner.token);
    const memberSock = await connectAndAuth(member.token);
    const outsiderSock = await connectAndAuth(outsider.token);

    try {
      // Unsubscribed socket sending typing -> error frame, no broadcast
      ownerSock1.sendJson({ type: "typing", workspaceId, channelId: generalId });
      const errNotSub = await ownerSock1.waitForMessage(
        (m) => m.type === "error" && m.code === "NOT_SUBSCRIBED",
      );
      expect(errNotSub.code).toBe("NOT_SUBSCRIBED");

      for (const s of [ownerSock1, ownerSock2, memberSock, outsiderSock]) {
        s.sendJson({ type: "subscribe", workspaceId });
        await s.waitForMessage((m) => m.type === "subscribed" && m.workspaceId === workspaceId);
      }

      // Non-member sending typing to private channel -> FORBIDDEN error frame
      outsiderSock.sendJson({ type: "typing", workspaceId, channelId: privId });
      const errForb = await outsiderSock.waitForMessage(
        (m) => m.type === "error" && m.code === "FORBIDDEN",
      );
      expect(errForb.code).toBe("FORBIDDEN");

      // Owner sends typing twice within 1s -> 2nd silently dropped by 3s throttle
      ownerSock1.sendJson({ type: "typing", workspaceId, channelId: privId });
      const firstTyping = await memberSock.waitForMessage(
        (m) => m.type === "typing.started" && m.channelId === privId,
      );
      expect(firstTyping).toMatchObject({
        v: 1,
        type: "typing.started",
        workspaceId,
        channelId: privId,
        data: { userId: owner.userId },
      });

      await advanceFakeClock(500);
      ownerSock1.sendJson({ type: "typing", workspaceId, channelId: privId });
      await new Promise((r) => setTimeout(r, 80));

      // Verify count = 1, ownerSock2 NEVER received echo, outsiderSock NEVER received it
      expect(
        memberSock.messages.filter((m) => m.type === "typing.started" && m.channelId === privId),
      ).toHaveLength(1);
      expect(ownerSock2.messages.some((m) => m.type === "typing.started")).toBe(false);
      expect(outsiderSock.messages.some((m) => m.type === "typing.started")).toBe(false);

      // Advance >= 3s -> next typing delivers a 2nd typing.started
      await advanceFakeClock(2_600);
      ownerSock1.sendJson({ type: "typing", workspaceId, channelId: privId });
      await memberSock.waitForMessage(
        () =>
          memberSock.messages.filter((m) => m.type === "typing.started" && m.channelId === privId)
            .length === 2,
      );
    } finally {
      ownerSock1.close();
      ownerSock2.close();
      memberSock.close();
      outsiderSock.close();
    }
  });

  it("presence: multi-socket close 1 stays online, close both goes offline after 5s fake timer, reconnect cancels flapping, GET /presence + TTL > 0 + cross-workspace isolation", async () => {
    const { owner, member, outsider, workspaceId } = await setupWorkspaceWithUsers();

    // Outsider creates a separate Workspace 2 (Owner is NOT a member of W2)
    const ws2Res = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(outsider.token, true),
      payload: { name: "Isolated Workspace 2" },
    });
    const workspace2Id = (ws2Res.json() as { workspace: { id: string } }).workspace.id;

    // Non-member of Workspace 1 gets 403 on GET /presence
    const nonMemberPresence = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/presence`,
      headers: authed(outsider.token),
    });
    expect(nonMemberPresence.statusCode).toBe(403);

    const memberSock = await connectAndAuth(member.token);
    memberSock.sendJson({ type: "subscribe", workspaceId });
    await memberSock.waitForMessage(
      (m) => m.type === "subscribed" && m.workspaceId === workspaceId,
    );

    const outsiderSock = await connectAndAuth(outsider.token);
    outsiderSock.sendJson({ type: "subscribe", workspaceId: workspace2Id });
    await outsiderSock.waitForMessage(
      (m) => m.type === "subscribed" && m.workspaceId === workspace2Id,
    );

    // Connect Owner Sock 1 -> Member receives presence.changed online=true; Outsider in W2 receives NOTHING for Owner
    const ownerSock1 = await connectAndAuth(owner.token);
    let ownerSock2: WsTestClient | undefined;
    let ownerSock3: WsTestClient | undefined;
    const waitForPendingTimer = async () => {
      for (let i = 0; i < 40; i += 1) {
        if (pendingTimers.size > 0) return;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error("Timed out waiting for grace timer to be scheduled");
    };

    try {
      const onlineEvt = await memberSock.waitForMessage(
        (m) =>
          m.type === "presence.changed" &&
          (m.data as { userId?: string; online?: boolean })?.userId === owner.userId &&
          (m.data as { online?: boolean })?.online === true,
      );
      expect(onlineEvt.workspaceId).toBe(workspaceId);
      expect(onlineEvt.channelId).toBeUndefined();

      // Check ZSET key TTL > 0 on Valkey DB 1
      const ttl = await valkey.ttl(presenceKey(owner.userId));
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(120);

      // Connect Owner Sock 2 -> GET /presence includes both owner & member
      ownerSock2 = await connectAndAuth(owner.token);
      const snapshot1 = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${workspaceId}/presence`,
        headers: authed(member.token),
      });
      expect(snapshot1.statusCode).toBe(200);
      expect((snapshot1.json() as { online: string[] }).online).toEqual(
        expect.arrayContaining([owner.userId, member.userId]),
      );

      // Close Sock 1 -> Sock 2 keeps owner online, zero offline events
      ownerSock1.close();
      await new Promise((r) => setTimeout(r, 80));
      expect(
        memberSock.messages.some(
          (m) =>
            m.type === "presence.changed" &&
            (m.data as { userId?: string; online?: boolean })?.userId === owner.userId &&
            (m.data as { online?: boolean })?.online === false,
        ),
      ).toBe(false);

      // Close Sock 2 -> grace timer starts; reconnect within 3s -> NO flapping
      ownerSock2.close();
      await waitForPendingTimer();
      await advanceFakeClock(3_000);
      ownerSock3 = await connectAndAuth(owner.token);
      await advanceFakeClock(5_000);

      // Verify zero online=false or duplicate online=true events for Owner!
      const ownerPresenceEvents = memberSock.messages.filter(
        (m) =>
          m.type === "presence.changed" && (m.data as { userId?: string })?.userId === owner.userId,
      );
      expect(ownerPresenceEvents).toHaveLength(1);

      // Now close Sock 3 and advance fake clock 5000ms -> presence.changed online=false arrives!
      ownerSock3.close();
      await waitForPendingTimer();
      await advanceFakeClock(5_000);

      const offlineEvt = await memberSock.waitForMessage(
        (m) =>
          m.type === "presence.changed" &&
          (m.data as { userId?: string; online?: boolean })?.userId === owner.userId &&
          (m.data as { online?: boolean })?.online === false,
      );
      expect(offlineEvt.workspaceId).toBe(workspaceId);

      // GET /presence now lists only member
      const snapshot2 = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${workspaceId}/presence`,
        headers: authed(member.token),
      });
      expect((snapshot2.json() as { online: string[] }).online).toEqual([member.userId]);

      // Cross-workspace check: outsider in W2 NEVER received any presence event about Owner
      expect(
        outsiderSock.messages.some(
          (m) =>
            m.type === "presence.changed" &&
            (m.data as { userId?: string })?.userId === owner.userId,
        ),
      ).toBe(false);
    } finally {
      ownerSock1.close();
      ownerSock2?.close();
      ownerSock3?.close();
      memberSock.close();
      outsiderSock.close();
    }
  });

  it("(a) channels.last_message_id and last_message_at remain forward-only when older message id arrives", async () => {
    const { owner, workspaceId, generalId } = await setupWorkspaceWithUsers();

    const newerRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: { body: "Newer message", clientMsgId: crypto.randomUUID() },
    });
    expect(newerRes.statusCode).toBe(201);
    const newerMsgId = (newerRes.json() as { message: { id: string } }).message.id;

    const beforeRes = await adminClient.query<{
      last_message_id: string | null;
      last_message_at: Date | null;
    }>(`SELECT last_message_id, last_message_at FROM channels WHERE id = $1`, [generalId]);
    const newerLastMessageId = beforeRes.rows[0]!.last_message_id;
    const newerLastMessageAt = beforeRes.rows[0]!.last_message_at!;
    expect(newerLastMessageId).toBe(newerMsgId);

    const olderMsgId = "01000000-0000-7000-8000-000000000001";
    const olderAt = new Date("2020-01-01T00:00:00.000Z");
    expect(olderMsgId < newerMsgId).toBe(true);

    await withTenantContext(appPool, { workspaceId, userId: owner.userId }, async (_tx, client) => {
      await advanceChannelLastMessage(client, generalId, olderMsgId, olderAt);
    });

    const afterRes = await adminClient.query<{
      last_message_id: string | null;
      last_message_at: Date | null;
    }>(`SELECT last_message_id, last_message_at FROM channels WHERE id = $1`, [generalId]);
    expect(afterRes.rows[0]!.last_message_id).toBe(newerMsgId);
    expect(afterRes.rows[0]!.last_message_at?.toISOString()).toBe(newerLastMessageAt.toISOString());
  });

  it("(b) author channel_members.last_read_message_id equals posted message id via admin query", async () => {
    const { owner, workspaceId, generalId } = await setupWorkspaceWithUsers();

    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: { body: "Author self read check", clientMsgId: crypto.randomUUID() },
    });
    expect(msgRes.statusCode).toBe(201);
    const postedMsgId = (msgRes.json() as { message: { id: string } }).message.id;

    const memRes = await adminClient.query<{ last_read_message_id: string | null }>(
      `SELECT last_read_message_id FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
      [generalId, owner.userId],
    );
    expect(memRes.rows[0]!.last_read_message_id).toBe(postedMsgId);
  });

  it("(e) invite-redeem #general, public join, and private add initialize last_read_message_id === channels.last_message_id", async () => {
    const owner = await createTestUser(
      `owner-e-${crypto.randomUUID()}@example.com`,
      "Owner Join Check",
    );
    const joiner = await createTestUser(
      `joiner-e-${crypto.randomUUID()}@example.com`,
      "Joiner User",
    );

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, true),
      payload: { name: "Join Init Workspace" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    const chListRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token),
    });
    const generalId = (
      chListRes.json() as { channels: Array<{ id: string; name: string }> }
    ).channels.find((c) => c.name === "general")!.id;

    // 1. Pre-populate #general BEFORE joiner redeems invite
    const genMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: { body: "Pre-existing general msg", clientMsgId: crypto.randomUUID() },
    });
    expect(genMsgRes.statusCode).toBe(201);
    const genMsgId = (genMsgRes.json() as { message: { id: string } }).message.id;

    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, true),
      payload: { maxUses: 5 },
    });
    const inviteToken = (invRes.json() as { invite: { token: string } }).invite.token;

    const redeemRes = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(joiner.token, true),
      payload: { token: inviteToken },
    });
    expect(redeemRes.statusCode).toBe(200);

    // 2. Public channel with pre-existing message
    const pubRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "public-pre", type: "public" },
    });
    const pubId = (pubRes.json() as { channel: { id: string } }).channel.id;
    const pubMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${pubId}/messages`,
      headers: authed(owner.token, true),
      payload: { body: "Public pre msg", clientMsgId: crypto.randomUUID() },
    });
    expect(pubMsgRes.statusCode).toBe(201);
    const pubMsgId = (pubMsgRes.json() as { message: { id: string } }).message.id;

    const pubJoinRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${pubId}/join`,
      headers: authed(joiner.token),
    });
    expect(pubJoinRes.statusCode).toBe(200);

    // 3. Private channel with pre-existing message
    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "private-pre", type: "private" },
    });
    const privId = (privRes.json() as { channel: { id: string } }).channel.id;
    const privMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/messages`,
      headers: authed(owner.token, true),
      payload: { body: "Private pre msg", clientMsgId: crypto.randomUUID() },
    });
    expect(privMsgRes.statusCode).toBe(201);
    const privMsgId = (privMsgRes.json() as { message: { id: string } }).message.id;

    const privAddRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/members`,
      headers: authed(owner.token, true),
      payload: { userId: joiner.userId },
    });
    expect(privAddRes.statusCode).toBe(201);

    // Verify directly via admin query on all three channels
    for (const [channelId, expectedLastId] of [
      [generalId, genMsgId],
      [pubId, pubMsgId],
      [privId, privMsgId],
    ] as const) {
      const checkRes = await adminClient.query<{
        ch_last_id: string | null;
        mem_last_read_id: string | null;
      }>(
        `SELECT c.last_message_id AS ch_last_id,
                cm.last_read_message_id AS mem_last_read_id
         FROM channels c
         JOIN channel_members cm ON cm.channel_id = c.id
         WHERE c.id = $1 AND cm.user_id = $2`,
        [channelId, joiner.userId],
      );
      expect(checkRes.rows).toHaveLength(1);
      expect(checkRes.rows[0]!.ch_last_id).toBe(expectedLastId);
      expect(checkRes.rows[0]!.mem_last_read_id).toBe(expectedLastId);
    }
  });

  it("(g) 105 unread mentions: POST /read recompute at LAST yields 0 and at middle yields min(remaining, 100) (capped at 100)", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceWithUsers();

    // Actual behaviour: POST /read executes SELECT COUNT(*) FROM (SELECT message_id ... LIMIT 100) sub,
    // so unread_mention_count is exact for <= 100 remaining mentions after lastReadMessageId and capped at 100 when > 100 remain.
    const seed105Mentions = async (
      channelId: string,
      batchHexPrefix: string,
    ): Promise<string[]> => {
      const messageIds: string[] = [];
      for (let i = 1; i <= 105; i += 1) {
        const id = `${batchHexPrefix}-0000-7000-8000-${String(i).padStart(12, "0")}`;
        messageIds.push(id);
        const seqRes = await adminClient.query<{ last_seq: string | number }>(
          `UPDATE channels SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq`,
          [channelId],
        );
        await adminClient.query(
          `INSERT INTO messages (id, workspace_id, channel_id, seq, author_id, client_msg_id, kind, body)
           VALUES ($1, $2, $3, $4, $5, $6, 'user', $7)`,
          [
            id,
            workspaceId,
            channelId,
            Number(seqRes.rows[0]!.last_seq),
            owner.userId,
            crypto.randomUUID(),
            `Mention #${i}`,
          ],
        );
        await adminClient.query(
          `INSERT INTO message_mentions (message_id, workspace_id, channel_id, user_id)
           VALUES ($1, $2, $3, $4)`,
          [id, workspaceId, channelId, member.userId],
        );
      }
      await adminClient.query(
        `UPDATE channels SET last_message_id = $1, last_message_at = now() WHERE id = $2`,
        [messageIds[104]!, channelId],
      );
      await adminClient.query(
        `UPDATE channel_members SET unread_mention_count = 105 WHERE channel_id = $1 AND user_id = $2`,
        [channelId, member.userId],
      );
      return messageIds;
    };

    // 1. 105 mentions on #general -> POST /read at LAST message (index 104) => 0 unread mentions
    const genIds = await seed105Mentions(generalId, "01910000");
    const readLastRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/read`,
      headers: authed(member.token, true),
      payload: { messageId: genIds[104]! },
    });
    expect(readLastRes.statusCode).toBe(200);
    expect(readLastRes.json()).toEqual({ lastReadMessageId: genIds[104], mentionCount: 0 });
    const dbLast = await adminClient.query<{ unread_mention_count: number }>(
      `SELECT unread_mention_count FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
      [generalId, member.userId],
    );
    expect(dbLast.rows[0]!.unread_mention_count).toBe(0);
    expect(dbLast.rows[0]!.unread_mention_count).toBeLessThanOrEqual(100);

    // 2. 105 mentions on a second channel -> POST /read at index 2 (102 remaining -> capped at 100), then middle index 52 (52 remaining -> exact 52)
    const ch2Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "mentions-cap-test", type: "public" },
    });
    const ch2Id = (ch2Res.json() as { channel: { id: string } }).channel.id;
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${ch2Id}/join`,
      headers: authed(member.token),
    });

    const ch2Ids = await seed105Mentions(ch2Id, "01920000");

    // 102 mentions remain after index 2 -> LIMIT 100 caps unread_mention_count at 100
    const readEarlyRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${ch2Id}/read`,
      headers: authed(member.token, true),
      payload: { messageId: ch2Ids[2]! },
    });
    expect(readEarlyRes.statusCode).toBe(200);
    expect(readEarlyRes.json()).toEqual({ lastReadMessageId: ch2Ids[2], mentionCount: 100 });
    const dbEarly = await adminClient.query<{ unread_mention_count: number }>(
      `SELECT unread_mention_count FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
      [ch2Id, member.userId],
    );
    expect(dbEarly.rows[0]!.unread_mention_count).toBe(100);
    expect(dbEarly.rows[0]!.unread_mention_count).toBeLessThanOrEqual(100);

    // 52 mentions remain after index 52 (middle) -> exact bounded value 52
    const readMidRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${ch2Id}/read`,
      headers: authed(member.token, true),
      payload: { messageId: ch2Ids[52]! },
    });
    expect(readMidRes.statusCode).toBe(200);
    expect(readMidRes.json()).toEqual({ lastReadMessageId: ch2Ids[52], mentionCount: 52 });
    const dbMid = await adminClient.query<{ unread_mention_count: number }>(
      `SELECT unread_mention_count FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
      [ch2Id, member.userId],
    );
    expect(dbMid.rows[0]!.unread_mention_count).toBe(52);
    expect(dbMid.rows[0]!.unread_mention_count).toBeLessThanOrEqual(100);
  });

  it("(h) real HTTP POST /messages rollback via temporary message_mentions INSERT trigger leaves DB and unread state unchanged", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceWithUsers();

    // Establish non-null baseline message so unchanged pointer & mention count assertions are strict
    const baselineRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: {
        body: "Baseline before trigger failure",
        clientMsgId: crypto.randomUUID(),
        mentions: [member.userId],
      },
    });
    expect(baselineRes.statusCode).toBe(201);
    const baselineMsgId = (baselineRes.json() as { message: { id: string } }).message.id;

    const failedClientMsgId = crypto.randomUUID();
    const triggerName = "dc4a_fail_mention_insert_trg";
    const fnName = "dc4a_fail_mention_insert_fn";

    try {
      await adminClient.query(`
        CREATE OR REPLACE FUNCTION ${fnName}() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'simulated message_mentions insert failure';
        END;
        $$ LANGUAGE plpgsql;
      `);
      await adminClient.query(`
        CREATE TRIGGER ${triggerName}
        BEFORE INSERT ON message_mentions
        FOR EACH ROW EXECUTE FUNCTION ${fnName}();
      `);

      const failRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
        headers: authed(owner.token, true),
        payload: {
          body: "Should roll back everything",
          clientMsgId: failedClientMsgId,
          mentions: [member.userId],
        },
      });
      expect(failRes.statusCode).toBeGreaterThanOrEqual(500);
      expect(failRes.statusCode).toBeLessThan(600);

      // Zero messages stored for failed clientMsgId
      const msgCheck = await adminClient.query(`SELECT 1 FROM messages WHERE client_msg_id = $1`, [
        failedClientMsgId,
      ]);
      expect(msgCheck.rows).toHaveLength(0);

      // channels.last_message_id unchanged
      const chCheck = await adminClient.query<{ last_message_id: string | null }>(
        `SELECT last_message_id FROM channels WHERE id = $1`,
        [generalId],
      );
      expect(chCheck.rows[0]!.last_message_id).toBe(baselineMsgId);

      // Author last_read_message_id unchanged
      const ownerMemCheck = await adminClient.query<{ last_read_message_id: string | null }>(
        `SELECT last_read_message_id FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
        [generalId, owner.userId],
      );
      expect(ownerMemCheck.rows[0]!.last_read_message_id).toBe(baselineMsgId);

      // Mentioned member unread_mention_count unchanged (still 1 from baseline)
      const memberMemCheck = await adminClient.query<{ unread_mention_count: number }>(
        `SELECT unread_mention_count FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
        [generalId, member.userId],
      );
      expect(memberMemCheck.rows[0]!.unread_mention_count).toBe(1);
    } finally {
      await adminClient.query(`DROP TRIGGER IF EXISTS ${triggerName} ON message_mentions`);
      await adminClient.query(`DROP FUNCTION IF EXISTS ${fnName}()`);

      const trgCheck = await adminClient.query(`SELECT tgname FROM pg_trigger WHERE tgname = $1`, [
        triggerName,
      ]);
      expect(trgCheck.rows).toHaveLength(0);
    }
  });
});
