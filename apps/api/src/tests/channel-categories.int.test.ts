import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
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
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

describe("Phase 10.1 Channel Categories, Announcement Channels & Slow Mode Integration Tests", () => {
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
      "TRUNCATE messages, channel_members, channels, channel_categories, sessions, audit_logs, workspace_invites, workspace_members, users, workspaces CASCADE",
    );
    const keys = [...(await valkey.keys("slowmode:*")), ...(await valkey.keys("rl:slowmode:*"))];
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
    const rlKeys = await valkey.keys("rl:*");
    if (rlKeys.length > 0) {
      await valkey.del(...rlKeys);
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

  async function createWorkspaceWithMember() {
    const owner = await signupUser("owner@cat.test", "Owner");
    const member = await signupUser("member@cat.test", "Member");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "Categories Org" },
    });
    expect(wsRes.statusCode).toBe(201);
    const { workspace } = wsRes.json() as { workspace: { id: string } };

    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`,
      [workspace.id, member.user.id],
    );

    return { owner, member, workspaceId: workspace.id };
  }

  it("enforces admin-only category CRUD, links/unlinks channels, and returns categories in GET /channels", async () => {
    const { owner, member, workspaceId } = await createWorkspaceWithMember();

    // Non-admin cannot create category
    const forbiddenRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/categories`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { name: "Engineering", position: 1 },
    });
    expect(forbiddenRes.statusCode).toBe(403);

    // Admin creates category
    const createRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/categories`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "Engineering", position: 1, isCollapsedDefault: false },
    });
    expect(createRes.statusCode).toBe(201);
    const { category } = createRes.json() as { category: { id: string; name: string } };
    expect(category.name).toBe("Engineering");

    // Duplicate name rejected (409)
    const dupRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/categories`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "Engineering", position: 2 },
    });
    expect(dupRes.statusCode).toBe(409);

    // Create channel inside category
    const chRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "backend-ops", type: "public", categoryId: category.id, position: 3 },
    });
    expect(chRes.statusCode).toBe(201);
    const { channel } = chRes.json() as {
      channel: { id: string; categoryId: string | null; position: number };
    };
    expect(channel.categoryId).toBe(category.id);
    expect(channel.position).toBe(3);

    // Rename category
    const patchCatRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/categories/${category.id}`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "Platform Eng", isCollapsedDefault: true },
    });
    expect(patchCatRes.statusCode).toBe(200);
    expect(
      (patchCatRes.json() as { category: { name: string; isCollapsedDefault: boolean } }).category,
    ).toMatchObject({ name: "Platform Eng", isCollapsedDefault: true });

    // GET /channels returns both channels & categories
    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${member.accessToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    const listBody = listRes.json() as {
      channels: Array<{ id: string; categoryId: string | null }>;
      categories: Array<{ id: string; name: string }>;
    };
    expect(listBody.categories.map((c) => c.name)).toEqual(["Platform Eng"]);
    expect(listBody.channels.find((c) => c.id === channel.id)?.categoryId).toBe(category.id);

    // Delete category unlinks channels (categoryId = null)
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/categories/${category.id}`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
    });
    expect(delRes.statusCode).toBe(200);

    const listAfterDel = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${member.accessToken}` },
    });
    const afterBody = listAfterDel.json() as {
      channels: Array<{ id: string; categoryId: string | null }>;
      categories: Array<{ id: string }>;
    };
    expect(afterBody.categories).toEqual([]);
    expect(afterBody.channels.find((c) => c.id === channel.id)?.categoryId).toBeNull();
  });

  it("restricts posting in announcement channels to admins/owners and enforces slow mode cooldown for members", async () => {
    const { owner, member, workspaceId } = await createWorkspaceWithMember();

    // 1. Announcement channel
    const annRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "announcements", type: "public", isAnnouncement: true },
    });
    expect(annRes.statusCode).toBe(201);
    const annChannelId = (annRes.json() as { channel: { id: string } }).channel.id;

    // Member joins announcement channel
    const joinAnnRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${annChannelId}/join`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: {},
    });
    expect(joinAnnRes.statusCode).toBe(200);

    // Member cannot post in announcement channel -> 403 ANNOUNCEMENT_CHANNEL_RESTRICTED
    const memberPostAnn = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${annChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Can I post?" },
    });
    expect(memberPostAnn.statusCode).toBe(403);
    expect((memberPostAnn.json() as { error: { code: string } }).error.code).toBe(
      "ANNOUNCEMENT_CHANNEL_RESTRICTED",
    );

    // Owner CAN post in announcement channel
    const ownerPostAnn = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${annChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Official announcement" },
    });
    expect(ownerPostAnn.statusCode).toBe(201);

    // 2. Slow mode channel (15s)
    const slowRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "slow-chat", type: "public", slowModeSeconds: 15 },
    });
    expect(slowRes.statusCode).toBe(201);
    const slowChannelId = (slowRes.json() as { channel: { id: string } }).channel.id;

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${slowChannelId}/join`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: {},
    });

    // Member first message succeeds
    const firstMsg = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${slowChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "First slow message" },
    });
    expect(firstMsg.statusCode).toBe(201);

    // Immediate second message from member is rate-limited (429 + Retry-After)
    const secondMsg = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${slowChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Too fast!" },
    });
    expect(secondMsg.statusCode).toBe(429);
    expect(Number(secondMsg.headers["retry-after"])).toBeGreaterThan(0);

    // Admin bypasses slow mode
    const adminMsg1 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${slowChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Admin 1" },
    });
    const adminMsg2 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${slowChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Admin 2" },
    });
    expect(adminMsg1.statusCode).toBe(201);
    expect(adminMsg2.statusCode).toBe(201);
  });
});
