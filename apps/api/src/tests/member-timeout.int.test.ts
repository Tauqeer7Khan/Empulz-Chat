import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { Permissions } from "@empulz/shared";
import { buildApp } from "../app.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

const testConfig = {
  NODE_ENV: "test" as const,
  PORT: 4000,
  LOG_LEVEL: "info" as const,
  WEB_ORIGIN: "http://localhost:5173",
  DATABASE_URL: runtimeUrl,
  DATABASE_MIGRATION_URL: adminUrl,
  VALKEY_URL: testValkeyUrl,
  AUTO_VERIFY_EMAIL: true,
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

describe("Phase 12 User Timeout / Mute Integration Tests", () => {
  let adminPool: pg.Pool;
  let runtimePool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await setupTestDatabase();
    adminPool = new pg.Pool({ connectionString: adminUrl });
    runtimePool = new pg.Pool({ connectionString: runtimeUrl });
    valkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: null, lazyConnect: true });
    await valkey.connect();
    app = await buildApp({
      config: testConfig,
      db: runtimePool,
      valkey,
    });
    await app.ready();
  });

  beforeEach(async () => {
    await adminPool.query(
      `TRUNCATE
         moderation_actions,
         message_reactions,
         messages,
         member_roles,
         roles,
         channel_members,
         channels,
         workspace_invites,
         workspace_members,
         sessions,
         audit_logs,
         users,
         workspaces
       CASCADE`,
    );
    await valkey.flushdb();
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await runtimePool.end();
    await adminPool.end();
  });

  async function signupWithWorkspace(email: string, displayName: string) {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email, password: "StrongPassword123!", displayName },
    });
    expect(signupRes.statusCode).toBe(201);
    const { accessToken, user } = signupRes.json() as {
      accessToken: string;
      user: { id: string };
    };

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: { name: `${displayName} WS` },
    });
    expect(wsRes.statusCode).toBe(201);
    const { workspace } = wsRes.json() as { workspace: { id: string } };
    return { token: accessToken, userId: user.id, workspaceId: workspace.id };
  }

  async function signupAndJoin(
    email: string,
    displayName: string,
    ownerToken: string,
    workspaceId: string,
  ) {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email, password: "StrongPassword123!", displayName },
    });
    expect(signupRes.statusCode).toBe(201);
    const { accessToken, user } = signupRes.json() as {
      accessToken: string;
      user: { id: string };
    };

    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: { maxUses: 1, expiresInHours: 24 },
    });
    expect(invRes.statusCode).toBe(201);
    const { invite } = invRes.json() as { invite: { token: string } };

    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/v1/invites/${invite.token}/accept`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: {},
    });
    expect(acceptRes.statusCode).toBe(200);
    return { token: accessToken, userId: user.id };
  }

  async function setupModerator(
    ownerToken: string,
    workspaceId: string,
    email: string,
    displayName: string,
  ) {
    const mod = await signupAndJoin(email, displayName, ownerToken, workspaceId);
    const roleRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/roles`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: {
        name: "Moderator",
        color: "#f59e0b",
        permissionsBitwise: Permissions.TIMEOUT_MEMBERS.toString(10),
      },
    });
    expect(roleRes.statusCode).toBe(201);
    const roleId = roleRes.json().role.id as string;

    await adminPool.query(
      `INSERT INTO member_roles (workspace_id, user_id, role_id) VALUES ($1, $2, $3)`,
      [workspaceId, mod.userId, roleId],
    );
    return mod;
  }

  async function getGeneralChannelId(token: string, workspaceId: string): Promise<string> {
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const general = (res.json() as { channels: Array<{ id: string; name: string }> }).channels.find(
      (c) => c.name === "general",
    );
    expect(general).toBeDefined();
    return general!.id;
  }

  it("Test 1: moderator with TIMEOUT_MEMBERS can timeout member; target gets 403 USER_IS_TIMED_OUT on POST /messages", async () => {
    const owner = await signupWithWorkspace("to-owner1@empulz.test", "Owner 1");
    const mod = await setupModerator(
      owner.token,
      owner.workspaceId,
      "to-mod1@empulz.test",
      "Mod 1",
    );
    const target = await signupAndJoin(
      "to-target1@empulz.test",
      "Target 1",
      owner.token,
      owner.workspaceId,
    );
    const channelId = await getGeneralChannelId(owner.token, owner.workspaceId);

    const timeoutRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/members/${target.userId}/timeout`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${mod.token}` },
      payload: { durationSeconds: 300, reason: "Spamming" },
    });
    expect(timeoutRes.statusCode).toBe(200);
    expect(timeoutRes.json().ok).toBe(true);
    expect(timeoutRes.json().member.timeoutUntil).toBeTruthy();

    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${target.token}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Should be blocked" },
    });
    expect(msgRes.statusCode).toBe(403);
    expect(msgRes.json().error.code).toBe("USER_IS_TIMED_OUT");
    expect(msgRes.json().error.timeoutUntil).toBeTruthy();

    // Moderation history contains the action
    const histRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/moderation/history?targetUserId=${target.userId}`,
      headers: { authorization: `Bearer ${mod.token}` },
    });
    expect(histRes.statusCode).toBe(200);
    expect(histRes.json().items).toHaveLength(1);
    expect(histRes.json().items[0].actionType).toBe("timeout");
  });

  it("Test 2: role hierarchy prevents Moderator from timing out Admin or Owner (403 ROLE_HIERARCHY_VIOLATION)", async () => {
    const owner = await signupWithWorkspace("to-owner2@empulz.test", "Owner 2");
    const mod = await setupModerator(
      owner.token,
      owner.workspaceId,
      "to-mod2@empulz.test",
      "Mod 2",
    );
    const adminUser = await signupAndJoin(
      "to-admin2@empulz.test",
      "Admin 2",
      owner.token,
      owner.workspaceId,
    );

    const promoteRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${owner.workspaceId}/members/${adminUser.userId}`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { role: "admin" },
    });
    expect(promoteRes.statusCode).toBe(200);

    const vsOwner = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/members/${owner.userId}/timeout`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${mod.token}` },
      payload: { durationSeconds: 300 },
    });
    expect(vsOwner.statusCode).toBe(403);
    expect(vsOwner.json().error.code).toBe("ROLE_HIERARCHY_VIOLATION");

    const vsAdmin = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/members/${adminUser.userId}/timeout`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${mod.token}` },
      payload: { durationSeconds: 300 },
    });
    expect(vsAdmin.statusCode).toBe(403);
    expect(vsAdmin.json().error.code).toBe("ROLE_HIERARCHY_VIOLATION");
  });

  it("Test 3: clearing timeout (durationSeconds: null) allows target member to send messages again", async () => {
    const owner = await signupWithWorkspace("to-owner3@empulz.test", "Owner 3");
    const target = await signupAndJoin(
      "to-target3@empulz.test",
      "Target 3",
      owner.token,
      owner.workspaceId,
    );
    const channelId = await getGeneralChannelId(owner.token, owner.workspaceId);

    const applyRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/members/${target.userId}/timeout`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { durationSeconds: 3600 },
    });
    expect(applyRes.statusCode).toBe(200);

    const blockedRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${target.token}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Blocked while muted" },
    });
    expect(blockedRes.statusCode).toBe(403);

    const clearRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/members/${target.userId}/timeout`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { durationSeconds: null },
    });
    expect(clearRes.statusCode).toBe(200);
    expect(clearRes.json().member.timeoutUntil).toBeNull();

    const allowedRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${target.token}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Unmuted now!" },
    });
    expect(allowedRes.statusCode).toBe(201);
  });

  it("Test 4: timed out member is blocked from adding reactions (PUT /reactions)", async () => {
    const owner = await signupWithWorkspace("to-owner4@empulz.test", "Owner 4");
    const target = await signupAndJoin(
      "to-target4@empulz.test",
      "Target 4",
      owner.token,
      owner.workspaceId,
    );
    const channelId = await getGeneralChannelId(owner.token, owner.workspaceId);

    const ownerMsg = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "React to this" },
    });
    expect(ownerMsg.statusCode).toBe(201);
    const messageId = ownerMsg.json().message.id as string;

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/members/${target.userId}/timeout`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { durationSeconds: 600 },
    });

    const reactRes = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent("👍")}`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${target.token}` },
    });
    expect(reactRes.statusCode).toBe(403);
    expect(reactRes.json().error.code).toBe("USER_IS_TIMED_OUT");
  });
});
