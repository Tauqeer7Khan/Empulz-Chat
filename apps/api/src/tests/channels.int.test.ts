import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
import { signAccessToken } from "../auth/jwt.js";
import { withTenantContext } from "../security/rls-context.js";
import { canAccessChannel } from "../authz/channel-access.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

describe("Channels & DMs Integration Tests (DC-2b)", () => {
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

  interface ChannelListItem {
    id: string;
    name: string | null;
    type: string;
    isMember?: boolean;
  }

  function authed(token?: string, extra?: Record<string, string>, hasBody = false) {
    return {
      origin: config.WEB_ORIGIN,
      ...(hasBody ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...extra,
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

  async function createWorkspaceWithGeneral(ownerToken: string, name = "Acme Corp") {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(ownerToken, undefined, true),
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    return body.workspace as { id: string; name: string; slug: string; role: string };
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

  // 1. public visible+joinable
  it("public visible+joinable", async () => {
    const owner = await createTestUser("owner-pub@example.com", "Owner");
    const member = await createTestUser("member-pub@example.com", "Member");
    const ws = await createWorkspaceWithGeneral(owner.token);
    await addMemberToWorkspace(ws.id, member.userId);

    // Owner creates public channel "announcements"
    const createRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(owner.token, undefined, true),
      payload: { name: "announcements", type: "public", topic: "Company announcements" },
    });
    expect(createRes.statusCode).toBe(201);
    const channelId = createRes.json().channel.id;

    // Member lists channels: sees announcements with isMember: false
    const listBefore = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(member.token),
    });
    expect(listBefore.statusCode).toBe(200);
    const chans1 = listBefore.json().channels as ChannelListItem[];
    const annBefore = chans1.find((c) => c.name === "announcements");
    expect(annBefore).toBeDefined();
    expect(annBefore?.isMember).toBe(false);

    // Member joins public channel
    const joinRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/join`,
      headers: authed(member.token),
    });
    expect(joinRes.statusCode).toBe(200);
    expect(joinRes.json().status).toBe("ok");

    // Member lists channels again: isMember is now true
    const listAfter = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(member.token),
    });
    const chansAfter = listAfter.json().channels as ChannelListItem[];
    const annAfter = chansAfter.find((c) => c.name === "announcements");
    expect(annAfter?.isMember).toBe(true);
  });

  // 2. private invisible in list and GET/join -> 404 for non-members
  it("private invisible in list and GET/join -> 404 for non-members", async () => {
    const owner = await createTestUser("owner-priv@example.com", "Owner");
    const nonMember = await createTestUser("nonmem-priv@example.com", "Non Member");
    const ws = await createWorkspaceWithGeneral(owner.token);
    await addMemberToWorkspace(ws.id, nonMember.userId);

    // Owner creates private channel
    const createRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(owner.token, undefined, true),
      payload: { name: "leadership-confidential", type: "private" },
    });
    expect(createRes.statusCode).toBe(201);
    const privateChannelId = createRes.json().channel.id;

    // Non-member lists channels: leadership-confidential is completely invisible
    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(nonMember.token),
    });
    expect(listRes.statusCode).toBe(200);
    const chans = listRes.json().channels as ChannelListItem[];
    const names = chans.map((c) => c.name);
    expect(names).not.toContain("leadership-confidential");

    // Non-member calls GET /channels/:id -> 404 (zero existence leak)
    const getRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels/${privateChannelId}`,
      headers: authed(nonMember.token),
    });
    expect(getRes.statusCode).toBe(404);
    expect(getRes.json().error.code).toBe("NOT_FOUND");

    // Non-member calls POST /channels/:id/join -> 404
    const joinRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${privateChannelId}/join`,
      headers: authed(nonMember.token),
    });
    expect(joinRes.statusCode).toBe(404);
    expect(joinRes.json().error.code).toBe("NOT_FOUND");
  });

  // 3. non-workspace-member -> 403
  it("non-workspace-member -> 403", async () => {
    const owner = await createTestUser("owner-outsider@example.com", "Owner");
    const outsider = await createTestUser("outsider@example.com", "Outsider");
    const ws = await createWorkspaceWithGeneral(owner.token);

    // Outsider attempts channel creation -> 403
    const postRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(outsider.token, undefined, true),
      payload: { name: "hacked", type: "public" },
    });
    expect(postRes.statusCode).toBe(403);
    expect(postRes.json().error.code).toBe("FORBIDDEN");

    // Outsider attempts channel listing -> 403
    const getRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(outsider.token),
    });
    expect(getRes.statusCode).toBe(403);
    expect(getRes.json().error.code).toBe("FORBIDDEN");

    // Outsider attempts DM creation -> 403
    const dmRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/dms`,
      headers: authed(outsider.token, undefined, true),
      payload: { userId: owner.userId },
    });
    expect(dmRes.statusCode).toBe(403);
    expect(dmRes.json().error.code).toBe("FORBIDDEN");
  });

  // 4. DM idempotent: 5 PARALLEL POST /dms for same pair -> exactly 1 row
  it("DM idempotent: 5 PARALLEL POST /dms for same pair -> exactly 1 row", async () => {
    const userA = await createTestUser("user-a-dm@example.com", "User A");
    const userB = await createTestUser("user-b-dm@example.com", "User B");
    const ws = await createWorkspaceWithGeneral(userA.token);
    await addMemberToWorkspace(ws.id, userB.userId);

    // 5 parallel requests creating DM for same pair
    const requests = Array.from({ length: 5 }, () =>
      app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${ws.id}/dms`,
        headers: authed(userA.token, undefined, true),
        payload: { userId: userB.userId },
      }),
    );

    const responses = await Promise.all(requests);
    for (const res of responses) {
      expect(res.statusCode).toBe(200);
    }

    const firstChannelId = responses[0]!.json().channel.id;
    for (const res of responses) {
      expect(res.json().channel.id).toBe(firstChannelId);
      expect(res.json().channel.type).toBe("dm");
    }

    // Verify in database: exactly 1 channel row exists
    const dbCount = await adminClient.query(
      `SELECT count(*)::int as count FROM channels WHERE workspace_id = $1 AND type = 'dm'`,
      [ws.id],
    );
    expect(dbCount.rows[0].count).toBe(1);

    // Exactly 2 member rows (userA and userB)
    const memCount = await adminClient.query(
      `SELECT count(*)::int as count FROM channel_members WHERE channel_id = $1`,
      [firstChannelId],
    );
    expect(memCount.rows[0].count).toBe(2);
  });

  // 5. DM not accessible to third user (404)
  it("DM not accessible to third user (404)", async () => {
    const userA = await createTestUser("user-a-dm3@example.com", "User A");
    const userB = await createTestUser("user-b-dm3@example.com", "User B");
    const userC = await createTestUser("user-c-dm3@example.com", "User C");
    const ws = await createWorkspaceWithGeneral(userA.token);
    await addMemberToWorkspace(ws.id, userB.userId);
    await addMemberToWorkspace(ws.id, userC.userId);

    // Create DM between A and B
    const dmRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/dms`,
      headers: authed(userA.token, undefined, true),
      payload: { userId: userB.userId },
    });
    expect(dmRes.statusCode).toBe(200);
    const dmChannelId = dmRes.json().channel.id;

    // User C calls GET /channels/:id -> 404
    const getRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels/${dmChannelId}`,
      headers: authed(userC.token),
    });
    expect(getRes.statusCode).toBe(404);
    expect(getRes.json().error.code).toBe("NOT_FOUND");

    // User C calls GET /channels/:id/members -> 404
    const memRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels/${dmChannelId}/members`,
      headers: authed(userC.token),
    });
    expect(memRes.statusCode).toBe(404);
    expect(memRes.json().error.code).toBe("NOT_FOUND");
  });

  // 6. self-DM works
  it("self-DM works", async () => {
    const userA = await createTestUser("self-dm@example.com", "Self Dm User");
    const ws = await createWorkspaceWithGeneral(userA.token);

    const res1 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/dms`,
      headers: authed(userA.token, undefined, true),
      payload: { userId: userA.userId },
    });
    expect(res1.statusCode).toBe(200);
    const body1 = res1.json();
    expect(body1.channel.type).toBe("dm");
    expect(body1.channel.otherUser.id).toBe(userA.userId);
    expect(body1.channel.otherUser.displayName).toBe(userA.displayName);

    // Second call returns the same channel
    const res2 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/dms`,
      headers: authed(userA.token, undefined, true),
      payload: { userId: userA.userId },
    });
    expect(res2.statusCode).toBe(200);
    expect(res2.json().channel.id).toBe(body1.channel.id);
  });

  // 7. duplicate channel name (case-insensitive) -> 409
  it("duplicate channel name (case-insensitive) -> 409", async () => {
    const owner = await createTestUser("dup-test@example.com", "Owner");
    const ws = await createWorkspaceWithGeneral(owner.token);

    const res1 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(owner.token, undefined, true),
      payload: { name: "marketing", type: "public" },
    });
    expect(res1.statusCode).toBe(201);

    // Duplicate channel with same lowercase name
    const res2 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(owner.token, undefined, true),
      payload: { name: "marketing", type: "public" },
    });
    expect(res2.statusCode).toBe(409);
    expect(res2.json().error.code).toBe("CONFLICT");
  });

  // 8. invalid names -> 400
  it("invalid names -> 400", async () => {
    const owner = await createTestUser("invalid-names@example.com", "Owner");
    const ws = await createWorkspaceWithGeneral(owner.token);

    const invalidNames = [
      "-starts-with-dash",
      "_starts-with-underscore",
      "UPPERCASE",
      "has spaces",
      "has$symbols",
      "",
      "a".repeat(81),
    ];

    for (const badName of invalidNames) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${ws.id}/channels`,
        headers: authed(owner.token, undefined, true),
        payload: { name: badName, type: "public" },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe("VALIDATION_ERROR");
    }
  });

  // 9. channel id from workspace B used under workspace A path -> 404
  it("channel id from workspace B used under workspace A path -> 404", async () => {
    const user = await createTestUser("multi-ws-user@example.com", "Multi WS User");
    const wsA = await createWorkspaceWithGeneral(user.token, "Workspace A");
    const wsB = await createWorkspaceWithGeneral(user.token, "Workspace B");

    // Create channel in Workspace B
    const createResB = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsB.id}/channels`,
      headers: authed(user.token, undefined, true),
      payload: { name: "workspace-b-only", type: "public" },
    });
    const channelBId = createResB.json().channel.id;

    // Use channelBId under workspace A path -> 404
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsA.id}/channels/${channelBId}`,
      headers: authed(user.token),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("NOT_FOUND");
  });

  // 10. composite FK: direct insert of channel_members with mismatched workspace_id fails
  it("composite FK: direct insert of channel_members with mismatched workspace_id fails", async () => {
    const user = await createTestUser("fk-user@example.com", "FK User");
    const wsA = await createWorkspaceWithGeneral(user.token, "Workspace A");
    const wsB = await createWorkspaceWithGeneral(user.token, "Workspace B");

    const chRes = await adminClient.query(
      `INSERT INTO channels (id, workspace_id, type, name, created_by)
       VALUES (uuidv7(), $1, 'public', 'chan-a', $2)
       RETURNING id`,
      [wsA.id, user.userId],
    );
    const channelAId = chRes.rows[0].id;

    // Attempting to insert a channel_member with channelAId (wsA) but workspaceId of wsB
    let fkError: { code?: string } | undefined;
    try {
      await adminClient.query(
        `INSERT INTO channel_members (channel_id, workspace_id, user_id)
         VALUES ($1, $2, $3)`,
        [channelAId, wsB.id, user.userId],
      );
    } catch (err: unknown) {
      fkError = err as { code?: string };
    }

    expect(fkError).toBeDefined();
    expect(fkError?.code).toBe("23503"); // foreign_key_violation
  });

  // 11. archived: post denied via canAccessChannel, read allowed
  it("archived: post denied via canAccessChannel, read allowed", async () => {
    const owner = await createTestUser("owner-arch@example.com", "Owner");
    const ws = await createWorkspaceWithGeneral(owner.token);

    const createRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(owner.token, undefined, true),
      payload: { name: "archived-test", type: "public" },
    });
    const channelId = createRes.json().channel.id;

    // Archive channel
    const archRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${channelId}/archive`,
      headers: authed(owner.token),
    });
    expect(archRes.statusCode).toBe(200);

    // Verify via canAccessChannel
    await withTenantContext(
      appPool,
      { workspaceId: ws.id, userId: owner.userId },
      async (_tx, client) => {
        const readAccess = await canAccessChannel(
          client,
          { userId: owner.userId, workspaceRole: "member" },
          channelId,
          "read",
        );
        expect(readAccess.allowed).toBe(true);

        const postAccess = await canAccessChannel(
          client,
          { userId: owner.userId, workspaceRole: "member" },
          channelId,
          "post",
        );
        expect(postAccess.allowed).toBe(false);
        expect(postAccess.reason).toBe("CHANNEL_ARCHIVED");
      },
    );
  });

  // 12. #general cannot be left/archived/renamed
  it("#general cannot be left/archived/renamed", async () => {
    const owner = await createTestUser("owner-general@example.com", "Owner");
    const ws = await createWorkspaceWithGeneral(owner.token);

    // Find general channel id
    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(owner.token),
    });
    const chans = listRes.json().channels as ChannelListItem[];
    const genChannel = chans.find((c) => c.name === "general");
    expect(genChannel).toBeDefined();

    // 1. Cannot leave #general -> 400
    const leaveRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${genChannel!.id}/leave`,
      headers: authed(owner.token),
    });
    expect(leaveRes.statusCode).toBe(400);
    expect(leaveRes.json().error.message).toContain("Cannot leave #general");

    // 2. Cannot archive #general -> 400
    const archRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${genChannel!.id}/archive`,
      headers: authed(owner.token),
    });
    expect(archRes.statusCode).toBe(400);
    expect(archRes.json().error.message).toContain("Cannot archive #general");

    // 3. Cannot rename #general -> 400
    const renameRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${ws.id}/channels/${genChannel!.id}`,
      headers: authed(owner.token, undefined, true),
      payload: { name: "renamed-general" },
    });
    expect(renameRes.statusCode).toBe(400);
    expect(renameRes.json().error.message).toContain("Cannot rename #general");

    // Updating topic on #general IS allowed
    const topicRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${ws.id}/channels/${genChannel!.id}`,
      headers: authed(owner.token, undefined, true),
      payload: { topic: "Updated general topic" },
    });
    expect(topicRes.statusCode).toBe(200);
    expect(topicRes.json().channel.topic).toBe("Updated general topic");
  });

  // 13. workspace member removal deletes channel_members (non-DM)
  it("workspace member removal deletes channel_members (non-DM)", async () => {
    const owner = await createTestUser("owner-del@example.com", "Owner");
    const member = await createTestUser("member-del@example.com", "Member");
    const ws = await createWorkspaceWithGeneral(owner.token);
    await addMemberToWorkspace(ws.id, member.userId);

    // Member joins public channel
    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(owner.token),
    });
    const delChans = listRes.json().channels as ChannelListItem[];
    const genChannel = delChans.find((c) => c.name === "general");
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${genChannel!.id}/join`,
      headers: authed(member.token),
    });

    // Owner creates private channel and adds member
    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(owner.token, undefined, true),
      payload: { name: "private-team", type: "private" },
    });
    const privId = privRes.json().channel.id;
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${privId}/members`,
      headers: authed(owner.token, undefined, true),
      payload: { userId: member.userId },
    });

    // Create DM between owner and member
    const dmRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/dms`,
      headers: authed(owner.token, undefined, true),
      payload: { userId: member.userId },
    });
    const dmChannelId = dmRes.json().channel.id;

    // Verify member is in 3 channels initially
    const beforeCount = await adminClient.query(
      `SELECT count(*)::int as count FROM channel_members WHERE workspace_id = $1 AND user_id = $2`,
      [ws.id, member.userId],
    );
    expect(beforeCount.rows[0].count).toBe(3);

    // Remove member from workspace
    const removeRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${ws.id}/members/${member.userId}`,
      headers: authed(owner.token),
    });
    expect(removeRes.statusCode).toBe(200);

    // Verify: non-DM rows are deleted; DM row remains!
    const afterRows = await adminClient.query(
      `SELECT cm.channel_id, c.type 
       FROM channel_members cm 
       JOIN channels c ON c.id = cm.channel_id 
       WHERE cm.workspace_id = $1 AND cm.user_id = $2`,
      [ws.id, member.userId],
    );
    expect(afterRows.rows.length).toBe(1);
    expect(afterRows.rows[0].type).toBe("dm");
    expect(afterRows.rows[0].channel_id).toBe(dmChannelId);
  });

  // 14. Pub/Sub publish on leave/removal
  it("Pub/Sub publish on leave/removal", async () => {
    const owner = await createTestUser("owner-ps@example.com", "Owner");
    const member = await createTestUser("member-ps@example.com", "Member");
    const ws = await createWorkspaceWithGeneral(owner.token);
    await addMemberToWorkspace(ws.id, member.userId);

    // Owner creates private channel and adds member
    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: authed(owner.token, undefined, true),
      payload: { name: "secret-squad", type: "private" },
    });
    const privId = privRes.json().channel.id;
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${privId}/members`,
      headers: authed(owner.token, undefined, true),
      payload: { userId: member.userId },
    });

    // Set up Valkey subscriber to monitor ctrl:membership events
    const sub = new Redis(config.VALKEY_URL);
    await sub.subscribe("ctrl:membership");

    const receivedMessages: Array<{
      type: string;
      workspaceId: string;
      channelId?: string;
      userId: string;
    }> = [];
    sub.on("message", (_channel, message) => {
      receivedMessages.push(JSON.parse(message));
    });

    // Member leaves the private channel
    const leaveRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels/${privId}/leave`,
      headers: authed(member.token),
    });
    expect(leaveRes.statusCode).toBe(200);

    // Give Pub/Sub a moment to deliver
    await new Promise((resolve) => setTimeout(resolve, 50));

    const leaveEvent = receivedMessages.find(
      (m) =>
        m.type === "channel.member_removed" &&
        m.workspaceId === ws.id &&
        m.channelId === privId &&
        m.userId === member.userId,
    );
    expect(leaveEvent).toBeDefined();

    await sub.quit();
  });

  // 15. RLS proofs for channels + channel_members
  it("RLS proofs for channels + channel_members", async () => {
    const userA = await createTestUser("user-a-proof@example.com", "User A");
    const userB = await createTestUser("user-b-proof@example.com", "User B");
    const wsA = await createWorkspaceWithGeneral(userA.token, "Proof Workspace A");
    const wsB = await createWorkspaceWithGeneral(userB.token, "Proof Workspace B");

    // Under Tenant A, only channels belonging to Tenant A are returned
    await withTenantContext(
      appPool,
      { workspaceId: wsA.id, userId: userA.userId },
      async (_tx, client) => {
        const res = await client.query("SELECT workspace_id FROM channels");
        expect(res.rows.length).toBeGreaterThan(0);
        for (const row of res.rows) {
          expect(row.workspace_id).toBe(wsA.id);
        }
      },
    );

    // Under Tenant B, only channels belonging to Tenant B are returned
    await withTenantContext(
      appPool,
      { workspaceId: wsB.id, userId: userB.userId },
      async (_tx, client) => {
        const res = await client.query("SELECT workspace_id FROM channels");
        expect(res.rows.length).toBeGreaterThan(0);
        for (const row of res.rows) {
          expect(row.workspace_id).toBe(wsB.id);
        }
      },
    );

    // Without tenant context: exactly 0 rows returned
    await withTenantContext(appPool, {}, async (_tx, client) => {
      const chRes = await client.query("SELECT * FROM channels");
      expect(chRes.rows).toEqual([]);

      const memRes = await client.query("SELECT * FROM channel_members");
      expect(memRes.rows).toEqual([]);
    });

    // Cross-tenant channel insert fails with RLS policy violation
    await withTenantContext(
      appPool,
      { workspaceId: wsA.id, userId: userA.userId },
      async (_tx, client) => {
        let insertErr: { code?: string } | undefined;
        try {
          await client.query(
            `INSERT INTO channels (id, workspace_id, type, name, created_by)
           VALUES (uuidv7(), $1, 'public', 'cross-tenant', $2)`,
            [wsB.id, userA.userId],
          );
        } catch (err: unknown) {
          insertErr = err as { code?: string };
        }
        expect(insertErr).toBeDefined();
        expect(insertErr?.code).toBe("42501");
      },
    );
  });
});
