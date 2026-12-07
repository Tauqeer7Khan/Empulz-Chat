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
import { withTenantContext } from "../security/rls-context.js";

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

describe("Phase 16 Admin Analytics Integration Tests", () => {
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
         analytics_daily_rollups,
         messages,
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

  it("Test 1: workspace admin can refresh and query GET /analytics/overview for aggregated stats", async () => {
    const owner = await signupWithWorkspace("an-owner@empulz.test", "Analytics Owner");

    const channelsRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(channelsRes.statusCode).toBe(200);
    const general = (
      channelsRes.json() as { channels: Array<{ id: string; name: string }> }
    ).channels.find((c) => c.name === "general");
    expect(general).toBeDefined();

    // Post 2 messages in #general
    for (const body of ["First analytics message", "Second analytics message"]) {
      const msgRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${owner.workspaceId}/channels/${general!.id}/messages`,
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
        payload: { clientMsgId: crypto.randomUUID(), body },
      });
      expect(msgRes.statusCode).toBe(201);
    }

    // Trigger on-demand rollup for today
    const refreshRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/analytics/refresh`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: {},
    });
    expect(refreshRes.statusCode).toBe(200);
    expect(refreshRes.json().ok).toBe(true);

    // Query GET /analytics/overview
    const overviewRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/analytics/overview?days=14`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(overviewRes.statusCode).toBe(200);
    const overview = overviewRes.json() as {
      summary: {
        totalMessages: number;
        activeUsersAvg: number;
        filesShared: number;
        activeChannelsCount: number;
      };
      timeSeries: Array<{ date: string; totalMessages: number; activeUsers: number }>;
      topChannels: Array<{ channelId: string; name: string; messageCount: number }>;
    };

    expect(overview.summary.totalMessages).toBeGreaterThanOrEqual(2);
    expect(overview.summary.activeUsersAvg).toBeGreaterThanOrEqual(1);
    expect(overview.summary.activeChannelsCount).toBeGreaterThanOrEqual(1);
    expect(overview.timeSeries.length).toBeGreaterThanOrEqual(1);
    expect(overview.topChannels[0]).toMatchObject({
      channelId: general!.id,
      name: "general",
    });
    expect(overview.topChannels[0]!.messageCount).toBeGreaterThanOrEqual(2);
  });

  it("Test 2: regular member receives 403 FORBIDDEN on analytics endpoints", async () => {
    const owner = await signupWithWorkspace("an-owner2@empulz.test", "Analytics Owner 2");
    const member = await signupAndJoin(
      "an-member@empulz.test",
      "Regular Member",
      owner.token,
      owner.workspaceId,
    );

    const overviewRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/analytics/overview?days=7`,
      headers: { authorization: `Bearer ${member.token}` },
    });
    expect(overviewRes.statusCode).toBe(403);

    const refreshRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/analytics/refresh`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.token}` },
      payload: {},
    });
    expect(refreshRes.statusCode).toBe(403);
  });

  it("Test 3: multi-tenant RLS isolation prevents Workspace A admin from viewing Workspace B analytics", async () => {
    const wsA = await signupWithWorkspace("an-wsa@empulz.test", "WS A");
    const wsB = await signupWithWorkspace("an-wsb@empulz.test", "WS B");

    // Post message in WS B and roll up
    const chBRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsB.workspaceId}/channels`,
      headers: { authorization: `Bearer ${wsB.token}` },
    });
    const generalB = (
      chBRes.json() as { channels: Array<{ id: string; name: string }> }
    ).channels.find((c) => c.name === "general");

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsB.workspaceId}/channels/${generalB!.id}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${wsB.token}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Secret WS B message" },
    });

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsB.workspaceId}/analytics/refresh`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${wsB.token}` },
      payload: {},
    });

    // WS A admin cannot access WS B analytics API
    const crossApiRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsB.workspaceId}/analytics/overview?days=7`,
      headers: { authorization: `Bearer ${wsA.token}` },
    });
    expect(crossApiRes.statusCode).toBe(403);

    // Direct RLS query under WS A context returns 0 rows from WS B
    const rlsRows = await withTenantContext(
      runtimePool,
      { workspaceId: wsA.workspaceId, userId: wsA.userId },
      async (_tx, client) => {
        const res = await client.query<{ workspace_id: string }>(
          `SELECT workspace_id FROM analytics_daily_rollups`,
        );
        return res.rows;
      },
    );
    expect(rlsRows.every((r) => r.workspace_id === wsA.workspaceId)).toBe(true);
    expect(rlsRows.some((r) => r.workspace_id === wsB.workspaceId)).toBe(false);
  });
});
