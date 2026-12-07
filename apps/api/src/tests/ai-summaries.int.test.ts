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
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

describe("Phase 22 AI Summaries & Search Synthesis Integration Tests", () => {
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
         ai_summaries,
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

    const channelsRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspace.id}/channels`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(channelsRes.statusCode).toBe(200);
    const { channels } = channelsRes.json() as { channels: Array<{ id: string; name: string }> };

    return {
      token: accessToken,
      userId: user.id,
      workspaceId: workspace.id,
      generalChannelId: channels[0]!.id,
    };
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

  it("Test 1: Workspace member with VIEW_CHANNEL fetches GET /ai/summary and receives structured digest", async () => {
    const owner = await signupWithWorkspace("ai-summary@example.com", "Alice Lead");

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${owner.generalChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "We decided to ship PostgreSQL RLS for tenant isolation.",
      },
    });

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${owner.generalChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "I will deploy the migration script tomorrow.",
      },
    });

    const summaryRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${owner.generalChannelId}/ai/summary?since=24h`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(summaryRes.statusCode).toBe(200);
    const { summary } = summaryRes.json() as {
      summary: {
        messageCount: number;
        summaryMarkdown: string;
        keyDecisions: string[];
        actionItems: Array<{ task: string; assignee?: string }>;
        provider: string;
      };
    };

    expect(summary.messageCount).toBe(2);
    expect(summary.summaryMarkdown).toContain("Catch-Up Summary");
    expect(summary.keyDecisions.length).toBeGreaterThanOrEqual(1);
    expect(summary.keyDecisions[0]).toContain("PostgreSQL RLS");
    expect(summary.actionItems.length).toBeGreaterThanOrEqual(1);
    expect(summary.actionItems[0]!.task).toContain("deploy");
  });

  it("Test 2: Ephemeral messages and one-time secret payloads are strictly excluded from AI transcripts", async () => {
    const owner = await signupWithWorkspace("ai-privacy@example.com", "Privacy User");

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${owner.generalChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Regular public note: release v2.4 is green.",
      },
    });

    // Ephemeral message
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${owner.generalChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "TOP_SECRET_EPHEMERAL_TOKEN_XYZ",
        ephemeralTtlSeconds: 300,
      },
    });

    // One-time secret message
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${owner.generalChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "ONE_TIME_SECRET_PASSWORD_999",
        isOneTimeView: true,
      },
    });

    const summaryRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${owner.generalChannelId}/ai/summary?since=24h`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(summaryRes.statusCode).toBe(200);
    const { summary } = summaryRes.json() as {
      summary: { messageCount: number; summaryMarkdown: string };
    };

    expect(summary.messageCount).toBe(1);
    expect(summary.summaryMarkdown).toContain("release v2.4 is green");
    expect(summary.summaryMarkdown).not.toContain("TOP_SECRET_EPHEMERAL_TOKEN_XYZ");
    expect(summary.summaryMarkdown).not.toContain("ONE_TIME_SECRET_PASSWORD_999");
  });

  it("Test 3: Member without VIEW_CHANNEL is rejected with 403 FORBIDDEN", async () => {
    const owner = await signupWithWorkspace("ai-rbac-owner@example.com", "Owner");
    const member = await signupAndJoin(
      "ai-rbac-member@example.com",
      "Member",
      owner.token,
      owner.workspaceId,
    );

    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { name: "exec-private", type: "private" },
    });
    expect(privRes.statusCode).toBe(201);
    const { channel } = privRes.json() as { channel: { id: string } };

    const summaryRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${channel.id}/ai/summary`,
      headers: { authorization: `Bearer ${member.token}` },
    });
    expect(summaryRes.statusCode).toBe(403);
  });

  it("Test 4: Search synthesis POST /ai/search-synthesis returns cited answer based on accessible messages", async () => {
    const owner = await signupWithWorkspace("ai-search-owner@example.com", "Owner");
    const member = await signupAndJoin(
      "ai-search-member@example.com",
      "Member",
      owner.token,
      owner.workspaceId,
    );

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${owner.generalChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Our deployment freeze window starts Friday at 18:00 UTC.",
      },
    });

    // Private channel inaccessible to member
    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { name: "secret-ops", type: "private" },
    });
    expect(privRes.statusCode).toBe(201);
    const { channel: privCh } = privRes.json() as { channel: { id: string } };

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels/${privCh.id}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "HIDDEN_PRIVATE_FREEZE_SECRET",
      },
    });

    const synRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/ai/search-synthesis`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.token}` },
      payload: { query: "freeze" },
    });
    expect(synRes.statusCode).toBe(200);
    const body = synRes.json() as {
      answer: string;
      citations: Array<{ index: number; excerpt: string }>;
    };

    expect(body.citations).toHaveLength(1);
    expect(body.citations[0]!.index).toBe(1);
    expect(body.citations[0]!.excerpt).toContain("deployment freeze window");
    expect(body.answer).toContain("[1]");
    expect(body.answer).not.toContain("HIDDEN_PRIVATE_FREEZE_SECRET");
  });
});
