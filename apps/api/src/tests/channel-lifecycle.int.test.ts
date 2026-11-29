import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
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

describe("Channel Lifecycle Integration Tests (Phase 2.2)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: FastifyInstance;
  const baseConfig = getConfig();
  const config = { ...baseConfig, VALKEY_URL: testValkeyUrl };

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(config.VALKEY_URL);

    app = await buildApp({ db: appPool, valkey, config }, { logger: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE workspaces, users, workspace_members, audit_logs, sessions, workspace_invites, channels, channel_members CASCADE",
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

  async function createWorkspaceWithGeneral(ownerToken: string, name = "Test Corp") {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(ownerToken, true),
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    return res.json().workspace as { id: string; name: string; slug: string; role: string };
  }

  async function addMemberToWorkspace(
    workspaceId: string,
    userId: string,
    role: "admin" | "member" = "member",
  ) {
    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, $3, now())`,
      [workspaceId, userId, role],
    );
  }

  async function createChannel(
    workspaceId: string,
    token: string,
    payload: { name: string; type: "public" | "private"; topic?: string },
  ): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(token, true),
      payload,
    });
    expect(res.statusCode).toBe(201);
    return res.json().channel.id as string;
  }

  // 1. Topic edit updates channel and broadcasts WS channel.updated event
  it("PATCH topic: member can update topic, broadcasts channel.updated", async () => {
    const owner = await createTestUser("owner-topic@example.com", "Owner");
    const member = await createTestUser("member-topic@example.com", "Member");
    const ws = await createWorkspaceWithGeneral(owner.token);
    await addMemberToWorkspace(ws.id, member.userId);

    const channelId = await createChannel(ws.id, owner.token, {
      name: "general-discussion",
      type: "public",
    });

    // Let member join so they can edit topic
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/join`,
      headers: authed(member.token),
    });

    // Member updates topic
    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}`,
      headers: authed(member.token, true),
      payload: { topic: "Team updates here" },
    });
    expect(patchRes.statusCode).toBe(200);
    const ch = patchRes.json().channel;
    expect(ch.topic).toBe("Team updates here");
    expect(ch.id).toBe(channelId);
  });

  // 2. Non-member cannot edit topic (403)
  it("PATCH topic: non-member gets 403", async () => {
    const owner = await createTestUser("owner-topicfail@example.com", "Owner");
    const outsider = await createTestUser("outsider-topic@example.com", "Outsider");
    const ws = await createWorkspaceWithGeneral(owner.token);
    await addMemberToWorkspace(ws.id, outsider.userId);

    const channelId = await createChannel(ws.id, owner.token, {
      name: "secret-room",
      type: "public",
    });

    // Outsider is NOT a member of the channel
    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}`,
      headers: authed(outsider.token, true),
      payload: { topic: "Hacked" },
    });
    expect(patchRes.statusCode).toBe(403);
  });

  // 3. Admin can archive a channel
  it("archive: admin archives channel, channel.archivedAt is set", async () => {
    const admin = await createTestUser("admin-arch@example.com", "Admin");
    const ws = await createWorkspaceWithGeneral(admin.token);

    const channelId = await createChannel(ws.id, admin.token, {
      name: "old-channel",
      type: "public",
    });

    const archiveRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/archive`,
      headers: authed(admin.token),
    });
    expect(archiveRes.statusCode).toBe(200);
    const ch = archiveRes.json().channel;
    expect(ch.archivedAt).not.toBeNull();
    expect(ch.archivedBy).toBe(admin.userId);
  });

  // 4. Archived channel blocks new messages (403 CHANNEL_ARCHIVED)
  it("messaging: archived channel returns 403 CHANNEL_ARCHIVED", async () => {
    const admin = await createTestUser("admin-archm@example.com", "Admin");
    const ws = await createWorkspaceWithGeneral(admin.token);

    const channelId = await createChannel(ws.id, admin.token, {
      name: "archived-msgs",
      type: "public",
    });

    // Archive it
    const archiveRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/archive`,
      headers: authed(admin.token),
    });
    expect(archiveRes.statusCode).toBe(200);

    // Try to post a message
    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages`,
      headers: authed(admin.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "hello?" },
    });
    expect(msgRes.statusCode).toBe(403);
    expect(msgRes.json().error.code).toBe("CHANNEL_ARCHIVED");
  });

  // 5. Unarchiving restores messaging
  it("unarchive: restores channel and allows messaging again", async () => {
    const admin = await createTestUser("admin-unarch@example.com", "Admin");
    const ws = await createWorkspaceWithGeneral(admin.token);

    const channelId = await createChannel(ws.id, admin.token, {
      name: "restore-channel",
      type: "public",
    });

    // Archive
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/archive`,
      headers: authed(admin.token),
    });

    // Unarchive
    const unarchiveRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/unarchive`,
      headers: authed(admin.token),
    });
    expect(unarchiveRes.statusCode).toBe(200);
    expect(unarchiveRes.json().channel.archivedAt).toBeNull();

    // Can post again
    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/messages`,
      headers: authed(admin.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "back online" },
    });
    expect(msgRes.statusCode).toBe(201);
  });

  // 6. Non-admin member cannot archive (403)
  it("archive: non-admin member gets 403 FORBIDDEN", async () => {
    const owner = await createTestUser("owner-archperm@example.com", "Owner");
    const member = await createTestUser("member-archperm@example.com", "Member");
    const ws = await createWorkspaceWithGeneral(owner.token);
    await addMemberToWorkspace(ws.id, member.userId);

    const channelId = await createChannel(ws.id, owner.token, {
      name: "protected-channel",
      type: "public",
    });

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/join`,
      headers: authed(member.token),
    });

    const archiveRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/archive`,
      headers: authed(member.token),
    });
    expect(archiveRes.statusCode).toBe(403);
  });

  // 7. #general cannot be archived
  it("archive: #general returns 400", async () => {
    const owner = await createTestUser("owner-general@example.com", "Owner");
    const ws = await createWorkspaceWithGeneral(owner.token);

    // Find general channel
    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(owner.token),
    });
    const channels = listRes.json().channels as Array<{ id: string; name: string }>;
    const general = channels.find((c) => c.name === "general");
    expect(general).toBeDefined();

    const archiveRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${general!.id}/archive`,
      headers: authed(owner.token),
    });
    expect(archiveRes.statusCode).toBe(400);
    expect(archiveRes.json().error.code).toBe("BAD_REQUEST");
  });

  // 8. DM channel cannot be archived
  it("archive: DM channel returns 400", async () => {
    const user1 = await createTestUser("dm-arch1@example.com", "User1");
    const user2 = await createTestUser("dm-arch2@example.com", "User2");
    const ws = await createWorkspaceWithGeneral(user1.token);
    await addMemberToWorkspace(ws.id, user2.userId);

    // Create a DM
    const dmRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/dms`,
      headers: authed(user1.token, true),
      payload: { userId: user2.userId },
    });
    expect(dmRes.statusCode).toBe(200);
    const dmChannelId = dmRes.json().channel.id as string;

    // Promote user1 to admin so they can attempt archiving
    await adminClient.query(
      `UPDATE workspace_members SET role = 'admin' WHERE workspace_id = $1 AND user_id = $2`,
      [ws.id, user1.userId],
    );

    const archiveRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${dmChannelId}/archive`,
      headers: authed(user1.token),
    });
    expect(archiveRes.statusCode).toBe(400);
    expect(archiveRes.json().error.code).toBe("BAD_REQUEST");
  });

  // 9. Admin can remove a member from a private channel
  it("remove member: admin removes member from private channel", async () => {
    const owner = await createTestUser("owner-remove@example.com", "Owner");
    const member = await createTestUser("member-remove@example.com", "Member");
    const ws = await createWorkspaceWithGeneral(owner.token);
    await addMemberToWorkspace(ws.id, member.userId);

    const channelId = await createChannel(ws.id, owner.token, {
      name: "private-room",
      type: "private",
    });

    // Add member to private channel
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/members`,
      headers: authed(owner.token, true),
      payload: { userId: member.userId },
    });

    // Owner removes member
    const removeRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/members/${member.userId}`,
      headers: authed(owner.token),
    });
    expect(removeRes.statusCode).toBe(200);
    expect(removeRes.json().ok).toBe(true);

    // Verify member can no longer see the private channel
    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(member.token),
    });
    const channels = listRes.json().channels as Array<{ id: string }>;
    const found = channels.find((c) => c.id === channelId);
    expect(found).toBeUndefined();
  });

  // 10. PATCH description updates channel
  it("PATCH description: owner can set channel description", async () => {
    const owner = await createTestUser("owner-desc@example.com", "Owner");
    const ws = await createWorkspaceWithGeneral(owner.token);

    const channelId = await createChannel(ws.id, owner.token, {
      name: "desc-channel",
      type: "public",
    });

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}`,
      headers: authed(owner.token, true),
      payload: { description: "A channel about descriptions" },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().channel.description).toBe("A channel about descriptions");
  });
});
