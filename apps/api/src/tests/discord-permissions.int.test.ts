import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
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

describe("Discord-Grade Permission Bitfield & Channel Overwrites Integration Tests", () => {
  let pool: pg.Pool;
  let valkey: Redis;
  let app: FastifyInstance;
  const config = getConfig();
  const origin = config.WEB_ORIGIN;

  let ownerId = "";
  let ownerToken = "";
  let memberId = "";
  let memberToken = "";
  let outsiderToken = "";
  let workspaceId = "";
  let publicChannelId = "";
  let privateChannelId = "";
  let everyoneRoleId = "";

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

  beforeAll(async () => {
    await setupTestDatabase();
    pool = new pg.Pool({ connectionString: runtimeUrl, max: 5 });
    valkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: 3 });

    app = await buildApp({
      db: pool as unknown as Parameters<typeof buildApp>[0]["db"],
      valkey,
      config,
    });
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
        "TRUNCATE users, workspaces, workspace_members, sessions, channels, channel_members, channel_categories, roles, member_roles, channel_permission_overwrites, messages CASCADE",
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

    const outsider = await createUserAndToken("Outsider");
    outsiderToken = outsider.token;

    // Create workspace as owner
    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: { name: "Perm WS" },
    });
    workspaceId = wsRes.json<{ workspace: { id: string } }>().workspace.id;

    // Public general channel
    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    publicChannelId = chRes.json<{ channels: Array<{ id: string }> }>().channels[0]!.id;

    // Add member directly to workspace and general channel
    await withTenantContext(pool, { workspaceId, userId: ownerId }, async (_tx, client) => {
      await client.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`,
        [workspaceId, memberId],
      );
      await client.query(
        `INSERT INTO channel_members (workspace_id, channel_id, user_id) VALUES ($1, $2, $3)`,
        [workspaceId, publicChannelId, memberId],
      );
    });

    // Private channel (member is NOT added)
    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: { name: "secret-exec", type: "private" },
    });
    privateChannelId = privRes.json<{ channel: { id: string } }>().channel.id;

    // Create @everyone role
    const evRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/roles`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: {
        name: "@everyone",
        permissionsBitwise: formatPermissionBits(
          Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES | Permissions.ATTACH_FILES,
        ),
      },
    });
    everyoneRoleId = evRes.json<{ role: { id: string } }>().role.id;
  });

  it("1. ADMINISTRATOR role accesses private channels and bypasses all deny overwrites", async () => {
    // Member cannot read private channel initially -> 404
    const beforeRead = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privateChannelId}/messages`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(beforeRead.statusCode).toBe(404);

    // Deny VIEW_CHANNEL and SEND_MESSAGES for @everyone on private channel
    await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privateChannelId}/permissions`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: {
        targetType: "role",
        targetId: everyoneRoleId,
        allowPermissions: "0",
        denyPermissions: formatPermissionBits(Permissions.VIEW_CHANNEL | Permissions.SEND_MESSAGES),
      },
    });

    // Create Admin custom role with ADMINISTRATOR bit and assign to member
    const roleRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/roles`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: {
        name: "SuperAdmin",
        permissionsBitwise: formatPermissionBits(Permissions.ADMINISTRATOR),
      },
    });
    const adminRoleId = roleRes.json<{ role: { id: string } }>().role.id;

    await withTenantContext(pool, { workspaceId, userId: ownerId }, async (_tx, client) => {
      await client.query(
        `INSERT INTO member_roles (workspace_id, user_id, role_id) VALUES ($1, $2, $3)`,
        [workspaceId, memberId, adminRoleId],
      );
    });

    // Member with ADMINISTRATOR can read & post in private channel despite deny overwrites
    const readRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privateChannelId}/messages`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(readRes.statusCode).toBe(200);

    const postRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privateChannelId}/messages`,
      headers: { authorization: `Bearer ${memberToken}`, origin },
      payload: { body: "Admin override message", clientMsgId: crypto.randomUUID() },
    });
    expect(postRes.statusCode).toBe(201);
  });

  it("2. Denying VIEW_CHANNEL for @everyone hides channel; allowing for @Moderator exposes it", async () => {
    const modRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/roles`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: { name: "Moderator", permissionsBitwise: "0" },
    });
    const modRoleId = modRes.json<{ role: { id: string } }>().role.id;

    // Deny VIEW_CHANNEL for @everyone on publicChannelId
    const denyRes = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/permissions`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: {
        targetType: "role",
        targetId: everyoneRoleId,
        allowPermissions: "0",
        denyPermissions: formatPermissionBits(Permissions.VIEW_CHANNEL),
      },
    });
    expect(denyRes.statusCode).toBe(200);

    // Channel is hidden from member in GET /channels and GET /messages -> 404
    const listHidden = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(
      listHidden
        .json<{ channels: Array<{ id: string }> }>()
        .channels.some((c) => c.id === publicChannelId),
    ).toBe(false);

    const readHidden = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/messages`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(readHidden.statusCode).toBe(404);

    // Allow VIEW_CHANNEL for @Moderator and assign @Moderator to member
    await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/permissions`,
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

    // Now channel is exposed again
    const listExposed = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(
      listExposed
        .json<{ channels: Array<{ id: string }> }>()
        .channels.some((c) => c.id === publicChannelId),
    ).toBe(true);

    const readExposed = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/messages`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(readExposed.statusCode).toBe(200);
  });

  it("3. Denying SEND_MESSAGES allows reading but returns 403 on POST /messages", async () => {
    await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/permissions`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: {
        targetType: "role",
        targetId: everyoneRoleId,
        allowPermissions: "0",
        denyPermissions: formatPermissionBits(Permissions.SEND_MESSAGES),
      },
    });

    const readRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/messages`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(readRes.statusCode).toBe(200);

    const postRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/messages`,
      headers: { authorization: `Bearer ${memberToken}`, origin },
      payload: { body: "Should be forbidden", clientMsgId: crypto.randomUUID() },
    });
    expect(postRes.statusCode).toBe(403);
  });

  it("4. Channel overwrite overrides Category overwrite", async () => {
    // Create a category and assign publicChannelId to it
    const catRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/categories`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: { name: "Locked Category" },
    });
    const categoryId = catRes.json<{ category: { id: string } }>().category.id;

    await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: { categoryId },
    });

    // Category denies SEND_MESSAGES for @everyone
    await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/permissions`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: {
        targetType: "role",
        targetId: everyoneRoleId,
        categoryId,
        allowPermissions: "0",
        denyPermissions: formatPermissionBits(Permissions.SEND_MESSAGES),
      },
    });

    // Member is blocked by category overwrite
    const blockedRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/messages`,
      headers: { authorization: `Bearer ${memberToken}`, origin },
      payload: { body: "Blocked by category", clientMsgId: crypto.randomUUID() },
    });
    expect(blockedRes.statusCode).toBe(403);

    // Channel overwrite allows SEND_MESSAGES for @everyone -> overrides category
    await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/permissions`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: {
        targetType: "role",
        targetId: everyoneRoleId,
        allowPermissions: formatPermissionBits(Permissions.SEND_MESSAGES),
        denyPermissions: "0",
      },
    });

    const allowedRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/messages`,
      headers: { authorization: `Bearer ${memberToken}`, origin },
      payload: { body: "Allowed by channel override", clientMsgId: crypto.randomUUID() },
    });
    expect(allowedRes.statusCode).toBe(201);
  });

  it("5. Keyset pagination and cross-tenant RLS isolation on channel_permission_overwrites", async () => {
    // Post 2 messages and verify keyset pagination works for authorized member
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/messages`,
      headers: { authorization: `Bearer ${memberToken}`, origin },
      payload: { body: "msg 1", clientMsgId: crypto.randomUUID() },
    });
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/messages`,
      headers: { authorization: `Bearer ${memberToken}`, origin },
      payload: { body: "msg 2", clientMsgId: crypto.randomUUID() },
    });

    const page1 = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/messages?limit=1`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(page1.statusCode).toBe(200);
    const p1Json = page1.json<{ messages: Array<{ id: string }>; hasMore: boolean }>();
    expect(p1Json.messages).toHaveLength(1);
    expect(p1Json.hasMore).toBe(true);

    const page2 = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/messages?limit=1&before=${p1Json.messages[0]!.id}`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(page2.statusCode).toBe(200);
    expect(page2.json<{ messages: Array<{ id: string }> }>().messages).toHaveLength(1);

    // Outsider (not in workspace) cannot read or set overwrites -> 403
    const outsiderGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/permissions`,
      headers: { authorization: `Bearer ${outsiderToken}` },
    });
    expect(outsiderGet.statusCode).toBe(403);

    const outsiderPut = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/permissions`,
      headers: { authorization: `Bearer ${outsiderToken}`, origin },
      payload: {
        targetType: "role",
        targetId: everyoneRoleId,
        allowPermissions: "0",
        denyPermissions: formatPermissionBits(Permissions.VIEW_CHANNEL),
      },
    });
    expect(outsiderPut.statusCode).toBe(403);

    // Direct DB RLS check with different workspace context returns 0 rows
    const otherWsId = crypto.randomUUID();
    await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicChannelId}/permissions`,
      headers: { authorization: `Bearer ${ownerToken}`, origin },
      payload: {
        targetType: "role",
        targetId: everyoneRoleId,
        allowPermissions: formatPermissionBits(Permissions.SEND_MESSAGES),
        denyPermissions: "0",
      },
    });

    const rlsRows = await withTenantContext(
      pool,
      { workspaceId: otherWsId },
      async (_tx, client) => {
        const res = await client.query(`SELECT id FROM channel_permission_overwrites`);
        return res.rows;
      },
    );
    expect(rlsRows).toHaveLength(0);
  });
});
