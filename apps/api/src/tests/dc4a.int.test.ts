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
});
