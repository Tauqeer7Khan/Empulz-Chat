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
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

describe("Channel Briefs Integration Tests", () => {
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
      "TRUNCATE channel_briefs, channels, workspace_members, sessions, audit_logs, users, workspaces CASCADE",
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

  it("creates, reads, updates, and deletes channel briefs with RBAC enforcement", async () => {
    const alice = await signupWithWorkspace("brief-alice@empulz.test", "Alice");
    const bob = await signupAndJoin("brief-bob@empulz.test", "Bob", alice.token, alice.workspaceId);

    const chListRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    const channelId = (chListRes.json() as { channels: Array<{ id: string }> }).channels[0]!.id;

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${channelId}/join`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${bob.token}` },
      payload: {},
    });

    // 1. Initial GET returns null brief
    const initialGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${channelId}/brief`,
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect(initialGet.statusCode).toBe(200);
    expect(initialGet.json()).toEqual({ brief: null });

    // 2. Bob (non-manager) cannot PUT or DELETE brief -> 403
    const bobPut = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${channelId}/brief`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${bob.token}` },
      payload: { content: "Unauthorized edit" },
    });
    expect(bobPut.statusCode).toBe(403);

    const bobDelete = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${channelId}/brief`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${bob.token}` },
    });
    expect(bobDelete.statusCode).toBe(403);

    // 3. Alice (workspace owner) creates brief -> 200
    const alicePut1 = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${channelId}/brief`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: { content: "• Daily standup at 10:00 AM\n• Check pinned messages" },
    });
    expect(alicePut1.statusCode).toBe(200);
    expect(alicePut1.json().brief).toMatchObject({
      channelId,
      content: "• Daily standup at 10:00 AM\n• Check pinned messages",
      authorName: "Alice",
    });

    // 4. Bob can read the brief
    const bobGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${channelId}/brief`,
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect(bobGet.statusCode).toBe(200);
    expect(bobGet.json().brief.content).toBe(
      "• Daily standup at 10:00 AM\n• Check pinned messages",
    );

    // 5. Alice updates brief
    const alicePut2 = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${channelId}/brief`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: { content: "Updated channel rules" },
    });
    expect(alicePut2.statusCode).toBe(200);
    expect(alicePut2.json().brief.content).toBe("Updated channel rules");

    // 6. Alice deletes brief -> GET returns null again
    const aliceDelete = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${channelId}/brief`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
    });
    expect(aliceDelete.statusCode).toBe(200);

    const afterDeleteGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${channelId}/brief`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(afterDeleteGet.statusCode).toBe(200);
    expect(afterDeleteGet.json()).toEqual({ brief: null });
  });
});
