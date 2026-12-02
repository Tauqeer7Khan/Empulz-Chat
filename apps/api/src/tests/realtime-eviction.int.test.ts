import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import WebSocket from "ws";
import type { FastifyInstance } from "fastify";
import { Permissions, formatPermissionBits } from "@empulz/shared";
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

  async waitFor(predicate: (msg: Record<string, unknown>) => boolean, timeoutMs = 3000) {
    const existing = this.messages.find(predicate);
    if (existing) return existing;

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.ws.off("message", onMsg);
        reject(new Error("Timed out waiting for WS frame"));
      }, timeoutMs);

      const onMsg = () => {
        const match = this.messages.find(predicate);
        if (match) {
          clearTimeout(timer);
          this.ws.off("message", onMsg);
          resolve(match);
        }
      };

      this.ws.on("message", onMsg);
    });
  }
}

describe("Real-Time Permission Eviction & Guest Restrictions Integration Tests", () => {
  let pool: pg.Pool;
  let valkey: Redis;
  let app: FastifyInstance;
  let baseUrl = "";
  let wsUrl = "";
  const config = getConfig();
  const origin = config.WEB_ORIGIN;

  let ownerId = "";
  let ownerToken = "";
  let memberId = "";
  let memberToken = "";
  let workspaceId = "";
  let generalChannelId = "";
  let modChannelId = "";
  let everyoneRoleId = "";
  let modRoleId = "";

  async function createUserAndToken(label: string) {
    const email = `${label}-${crypto.randomUUID()}@example.com`;
    const uRes = await pool.query<{ id: string }>(
      `INSERT INTO users (email, display_name, password_hash, email_verified_at)
       VALUES ($1, $2, 'hash', now())
       RETURNING id`,
      [email, label],
    );
    const uid = uRes.rows[0]!.id;
    const sRes = await pool.query<{ id: string }>(
      `INSERT INTO sessions (user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, now() + interval '1 day')
       RETURNING id`,
      [uid, crypto.randomUUID()],
    );
    const token = await signAccessToken(
      { userId: uid, sessionId: sRes.rows[0]!.id },
      config.JWT_ACCESS_SECRET,
    );
    return { userId: uid, token };
  }

  async function connectWs(token: string, wsId: string): Promise<WsTestClient> {
    const ticketRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: { authorization: `Bearer ${token}`, origin },
    });
    const { ticket } = ticketRes.json<{ ticket: string }>();

    const ws = new WebSocket(wsUrl, { headers: { origin } });
    const client = new WsTestClient(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", (e) => reject(e));
    });

    ws.send(JSON.stringify({ v: 1, type: "auth", ticket }));
    await client.waitFor((m) => m.type === "authed");

    ws.send(JSON.stringify({ v: 1, type: "subscribe", workspaceId: wsId }));
    await client.waitFor((m) => m.type === "subscribed" && m.workspaceId === wsId);
    return client;
  }

  beforeAll(async () => {
    await setupTestDatabase();
    pool = new pg.Pool({ connectionString: runtimeUrl, max: 5 });
    valkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: 3 });

    app = await buildApp({
      db: pool as unknown as Parameters<typeof buildApp>[0]["db"],
      valkey,
      config,
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await pool.end();
  });

  beforeEach(async () => {
    const adminPool = new pg.Pool({ connectionString: adminUrl, max: 2 });
    try {
      await adminPool.query(
        "TRUNCATE users, workspaces, workspace_members, sessions, channels, channel_members, roles, member_roles, channel_permission_overwrites, messages CASCADE",
      );
    } finally {
      await adminPool.end();
    }

    const owner = await createUserAndToken("Owner");
    ownerId = owner.userId;
    ownerToken = owner.token;

    const member = await createUserAndToken("Member");
    memberId = member.userId;
    memberToken = member.token;

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: { name: "Eviction WS" },
    });
    workspaceId = wsRes.json<{ workspace: { id: string } }>().workspace.id;

    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    generalChannelId = chRes.json<{ channels: Array<{ id: string }> }>().channels[0]!.id;

    const modChRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: { name: "mod-only", type: "public" },
    });
    modChannelId = modChRes.json<{ channel: { id: string } }>().channel.id;

    await withTenantContext(pool, { workspaceId, userId: ownerId }, async (_tx, client) => {
      await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`,
        [workspaceId, memberId],
      );
      await client.query(
        `INSERT INTO channel_members (workspace_id, channel_id, user_id) VALUES ($1, $2, $3), ($1, $4, $3)`,
        [workspaceId, generalChannelId, memberId, modChannelId],
      );
    });

    const evRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/roles`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: {
        name: "@everyone",
        permissionsBitwise: formatPermissionBits(
          Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES,
        ),
      },
    });
    everyoneRoleId = evRes.json<{ role: { id: string } }>().role.id;

    const mRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/roles`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: { name: "Moderator", permissionsBitwise: "0" },
    });
    modRoleId = mRes.json<{ role: { id: string } }>().role.id;

    // Deny VIEW_CHANNEL for @everyone on modChannelId, allow for @Moderator
    await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${modChannelId}/permissions`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: {
        targetType: "role",
        targetId: everyoneRoleId,
        allowPermissions: "0",
        denyPermissions: formatPermissionBits(Permissions.VIEW_CHANNEL),
      },
    });
    await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${modChannelId}/permissions`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: {
        targetType: "role",
        targetId: modRoleId,
        allowPermissions: formatPermissionBits(Permissions.VIEW_CHANNEL),
        denyPermissions: "0",
      },
    });

    await withTenantContext(pool, { workspaceId, userId: ownerId }, async (_tx, client) => {
      await client.query(
        `INSERT INTO member_roles (workspace_id, user_id, role_id) VALUES ($1, $2, $3)`,
        [workspaceId, memberId, modRoleId],
      );
    });
  });

  it("a) role removal triggers WS eviction frame and b) revoked user stops receiving WS broadcasts", async () => {
    expect(baseUrl).toBeTruthy();
    const wsClient = await connectWs(memberToken, workspaceId);
    try {
      // Remove Moderator role from member
      const delRes = await app.inject({
        method: "DELETE",
        url: `/api/v1/workspaces/${workspaceId}/members/${memberId}/roles/${modRoleId}`,
        headers: { authorization: `Bearer ${ownerToken}`, origin },
      });
      expect(delRes.statusCode).toBe(200);

      // Should receive member.evicted (reason: role_removed) and channel.access_updated (allowed: false)
      const evictedFrame = await wsClient.waitFor(
        (m) => m.type === "member.evicted" && m.channelId === modChannelId,
      );
      expect(evictedFrame.reason).toBe("role_removed");

      const accessFrame = await wsClient.waitFor(
        (m) => m.type === "channel.access_updated" && m.channelId === modChannelId,
      );
      expect(accessFrame.allowed).toBe(false);

      // Owner posts message to modChannelId; revoked member must NOT receive message.created
      const beforeMsgCount = wsClient.messages.length;
      const postRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${modChannelId}/messages`,
        headers: { authorization: `Bearer ${ownerToken}`, origin },
        payload: { body: "Secret after eviction", clientMsgId: crypto.randomUUID() },
      });
      expect(postRes.statusCode).toBe(201);

      await new Promise((r) => setTimeout(r, 250));
      const newMessages = wsClient.messages.slice(beforeMsgCount);
      expect(
        newMessages.some((m) => m.type === "message.created" && m.channelId === modChannelId),
      ).toBe(false);
    } finally {
      wsClient.ws.close();
    }
  });

  it("c) Guest persona (is_guest = true) only sees channels with explicit user overwrite", async () => {
    // Mark member as guest
    await withTenantContext(pool, { workspaceId, userId: ownerId }, async (_tx, client) => {
      await client.query(
        `UPDATE workspace_members SET is_guest = true WHERE workspace_id = $1 AND user_id = $2`,
        [workspaceId, memberId],
      );
    });

    // Guest should see 0 channels initially (even #general is hidden without explicit user overwrite)
    const listBefore = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(listBefore.statusCode).toBe(200);
    expect(listBefore.json<{ channels: unknown[] }>().channels).toHaveLength(0);

    // Grant explicit user overwrite on generalChannelId for guest
    await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalChannelId}/permissions`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: {
        targetType: "user",
        targetId: memberId,
        allowPermissions: formatPermissionBits(Permissions.VIEW_CHANNEL),
        denyPermissions: "0",
      },
    });

    const listAfter = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(listAfter.statusCode).toBe(200);
    const channelsAfter = listAfter.json<{ channels: Array<{ id: string }> }>().channels;
    expect(channelsAfter).toHaveLength(1);
    expect(channelsAfter[0]!.id).toBe(generalChannelId);
  });
});
