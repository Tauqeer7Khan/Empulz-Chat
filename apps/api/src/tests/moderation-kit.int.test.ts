import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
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
  JWT_ACCESS_SECRET: "test-access-secret-at-least-32-chars-long-1234",
  JWT_REFRESH_SECRET: "test-refresh-secret-at-least-32-chars-long-5678",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
  STORAGE_DRIVER: "local" as const,
};

describe("Channel Moderation Kit Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testConfig.VALKEY_URL);
    app = await buildApp({ db: appPool, valkey, config: testConfig }, { logger: false });
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE message_reactions, messages, channel_members, channels, sessions, audit_logs, workspace_invites, workspace_members, users, workspaces CASCADE",
    );
    const patterns = ["rl:*", "rl:slowmode:*", "channel:frozen:*", "mod:report:*", "mod:reports:*"];
    for (const pattern of patterns) {
      const keys = await valkey.keys(pattern);
      if (keys.length > 0) {
        await valkey.del(...keys);
      }
    }
  });

  async function signupUser(email: string, displayName: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email, password: "StrongPassword123!", displayName },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { accessToken: string; user: { id: string } };
  }

  async function setupWorkspaceWithMembers() {
    const owner = await signupUser("mod-owner@example.com", "Owner");
    const moderator = await signupUser("mod-moderator@example.com", "Moderator");
    const member = await signupUser("mod-member@example.com", "Member");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "Moderation HQ" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    for (const u of [moderator, member]) {
      const invRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/invites`,
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
        payload: {},
      });
      const token = (invRes.json() as { invite: { token: string } }).invite.token;
      await app.inject({
        method: "POST",
        url: `/api/v1/invites/${token}/accept`,
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${u.accessToken}` },
      });
    }

    await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/members/${moderator.user.id}`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { role: "admin" },
    });

    return { owner, moderator, member, workspaceId };
  }

  it("enforces slow mode cooldown with 429 + Retry-After, allows after TTL expires, and exempts admins", async () => {
    const { owner, member, workspaceId } = await setupWorkspaceWithMembers();

    const chRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "slow-lane", type: "public", slowModeSeconds: 2 },
    });
    expect(chRes.statusCode).toBe(201);
    const channelId = (chRes.json() as { channel: { id: string } }).channel.id;

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/join`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: {},
    });

    // First message succeeds
    const msg1 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "First message" },
    });
    expect(msg1.statusCode).toBe(201);

    // Immediate second message blocked with 429 SLOW_MODE_COOLDOWN
    const msg2 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Too soon" },
    });
    expect(msg2.statusCode).toBe(429);
    expect(Number(msg2.headers["retry-after"])).toBeGreaterThan(0);
    expect(msg2.json()).toMatchObject({
      error: { code: "SLOW_MODE_COOLDOWN" },
    });

    // Admins bypass slow mode
    const adminMsg1 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Admin 1" },
    });
    const adminMsg2 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Admin 2" },
    });
    expect(adminMsg1.statusCode).toBe(201);
    expect(adminMsg2.statusCode).toBe(201);

    // Wait for 2s TTL to expire, then member can send again
    await new Promise((r) => setTimeout(r, 2100));
    const msg3 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "After cooldown" },
    });
    expect(msg3.statusCode).toBe(201);
  });

  it("blocks member sends/reactions/threads when channel is frozen while allowing moderator sends", async () => {
    const { owner, moderator, member, workspaceId } = await setupWorkspaceWithMembers();

    const chRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "freeze-test", type: "public" },
    });
    const channelId = (chRes.json() as { channel: { id: string } }).channel.id;

    for (const u of [moderator, member]) {
      await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/join`,
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${u.accessToken}` },
        payload: {},
      });
    }

    // Seed a message before freezing
    const preFreezeMsg = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Before freeze" },
    });
    expect(preFreezeMsg.statusCode).toBe(201);
    const parentId = (preFreezeMsg.json() as { message: { id: string } }).message.id;

    // Moderator freezes channel
    const freezeRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/freeze`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${moderator.accessToken}` },
      payload: { frozen: true },
    });
    expect(freezeRes.statusCode).toBe(200);
    expect(freezeRes.json()).toMatchObject({ channel: { id: channelId, isFrozen: true } });

    // Member blocked on send, thread reply, and reaction
    const blockedSend = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Blocked" },
    });
    expect(blockedSend.statusCode).toBe(403);
    expect(blockedSend.json()).toMatchObject({ error: { code: "CHANNEL_FROZEN" } });

    const blockedThread = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Blocked reply", parentId },
    });
    expect(blockedThread.statusCode).toBe(403);

    const blockedReact = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages/${parentId}/reactions/%F0%9F%91%8D`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
    });
    expect(blockedReact.statusCode).toBe(403);

    // Moderator can still send in frozen channel
    const modSend = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${moderator.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Moderator notice" },
    });
    expect(modSend.statusCode).toBe(201);
  });

  it("supports message reporting, moderator queue listing, and report resolution", async () => {
    const { owner, moderator, member, workspaceId } = await setupWorkspaceWithMembers();

    const chRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "reports-room", type: "public" },
    });
    const channelId = (chRes.json() as { channel: { id: string } }).channel.id;

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/join`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: {},
    });

    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Suspicious spam link" },
    });
    const messageId = (msgRes.json() as { message: { id: string } }).message.id;

    // Member reports message
    const reportRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/messages/${messageId}/report`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { reason: "spam", details: "Looks like phishing" },
    });
    expect(reportRes.statusCode).toBe(201);
    const reportId = (reportRes.json() as { report: { id: string } }).report.id;

    // Regular member cannot view moderation queue
    const memberListRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/moderation/reports`,
      headers: { authorization: `Bearer ${member.accessToken}` },
    });
    expect(memberListRes.statusCode).toBe(403);

    // Moderator fetches reports
    const modListRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/moderation/reports`,
      headers: { authorization: `Bearer ${moderator.accessToken}` },
    });
    expect(modListRes.statusCode).toBe(200);
    const reports = (modListRes.json() as { reports: Array<{ id: string; status: string }> })
      .reports;
    expect(reports.length).toBe(1);
    expect(reports[0]).toMatchObject({ id: reportId, status: "pending" });

    // Moderator resolves report with delete_and_warn
    const resolveRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/moderation/reports/${reportId}/resolve`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${moderator.accessToken}` },
      payload: { action: "delete_and_warn", note: "Removed spam message" },
    });
    expect(resolveRes.statusCode).toBe(200);
    expect(resolveRes.json()).toMatchObject({
      report: { id: reportId, status: "actioned", resolutionAction: "delete_and_warn" },
    });
  });
});
