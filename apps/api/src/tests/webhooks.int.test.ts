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

describe("Phase 11.2 Incoming Webhooks Engine Integration Tests", () => {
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
      "TRUNCATE incoming_webhooks, messages, channel_members, channels, sessions, audit_logs, workspace_invites, workspace_members, users, workspaces CASCADE",
    );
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

  it("enforces admin permissions, generates whk_live_ tokens, ingests messages without Origin, respects inactive/rate-limit", async () => {
    const owner = await signupUser("owner@hooks.test", "Owner");
    const member = await signupUser("member@hooks.test", "Member");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "Webhooks Org" },
    });
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`,
      [workspaceId, member.user.id],
    );

    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    const generalId = (
      chRes.json() as { channels: Array<{ id: string; name: string }> }
    ).channels.find((c) => c.name === "general")!.id;

    // 1. Non-admin cannot create webhook (403)
    const forbiddenCreate = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/webhooks`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
      payload: { name: "CI Hook", channelId: generalId },
    });
    expect(forbiddenCreate.statusCode).toBe(403);

    // 2. Admin creates webhook
    const createRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/webhooks`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "GitHub Actions CI", channelId: generalId },
    });
    expect(createRes.statusCode).toBe(201);
    const { webhook } = createRes.json() as {
      webhook: { id: string; token: string; tokenPrefix: string; webhookUrl: string };
    };
    expect(webhook.token.startsWith("whk_live_")).toBe(true);
    expect(webhook.token.length).toBe(73);
    expect(webhook.tokenPrefix).toBe(webhook.token.slice(0, 12));
    expect(webhook.webhookUrl).toContain(`/api/v1/webhooks/incoming/${webhook.token}`);

    // 3. Public ingestion without Origin header posts message & updates lastUsedAt
    const ingestRes = await app.inject({
      method: "POST",
      url: `/api/v1/webhooks/incoming/${webhook.token}`,
      payload: { text: "Deploy #42 succeeded!", username: "DeployBot" },
    });
    expect(ingestRes.statusCode).toBe(201);
    const ingested = ingestRes.json() as { id: string; channelId: string };
    expect(ingested.channelId).toBe(generalId);

    const msgRow = await adminClient.query<{
      body: string;
      metadata: { is_webhook?: boolean; webhook_name?: string };
    }>(`SELECT body, metadata FROM messages WHERE id = $1`, [ingested.id]);
    expect(msgRow.rows[0]!.body).toBe("Deploy #42 succeeded!");
    expect(msgRow.rows[0]!.metadata).toMatchObject({
      is_webhook: true,
      webhook_name: "DeployBot",
    });

    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/webhooks`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    const listed = (
      listRes.json() as { webhooks: Array<{ id: string; lastUsedAt: string | null }> }
    ).webhooks;
    expect(listed[0]!.lastUsedAt).not.toBeNull();

    // 4. Rate limit: 29 more requests succeed (total 30), 31st returns 429
    for (let i = 0; i < 29; i++) {
      const r = await app.inject({
        method: "POST",
        url: `/api/v1/webhooks/incoming/${webhook.token}`,
        payload: { text: `Batch ping ${i}` },
      });
      expect(r.statusCode).toBe(201);
    }
    const rateLimited = await app.inject({
      method: "POST",
      url: `/api/v1/webhooks/incoming/${webhook.token}`,
      payload: { text: "Over limit" },
    });
    expect(rateLimited.statusCode).toBe(429);

    // Clear rate limit key, deactivate webhook, verify 404
    const rlKeys = await valkey.keys("rl:*");
    if (rlKeys.length > 0) await valkey.del(...rlKeys);

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/webhooks/${webhook.id}`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { isActive: false },
    });
    expect(patchRes.statusCode).toBe(200);

    const inactiveIngest = await app.inject({
      method: "POST",
      url: `/api/v1/webhooks/incoming/${webhook.token}`,
      payload: { text: "Should 404" },
    });
    expect(inactiveIngest.statusCode).toBe(404);

    // 5. Non-admin cannot delete, admin can delete
    const forbiddenDel = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/webhooks/${webhook.id}`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.accessToken}` },
    });
    expect(forbiddenDel.statusCode).toBe(403);

    const adminDel = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/webhooks/${webhook.id}`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
    });
    expect(adminDel.statusCode).toBe(204);
  });
});
