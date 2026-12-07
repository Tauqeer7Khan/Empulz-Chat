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
import { purgeExpiredEphemeralMessages } from "../messages/ephemeral-purge.js";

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

describe("Ephemeral & One-Time View Secret Messages Integration Tests", () => {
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
      "TRUNCATE messages, channels, workspace_members, sessions, audit_logs, users, workspaces CASCADE",
    );
    await valkey.flushdb();
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await runtimePool.end();
    await adminPool.end();
  });

  async function setupWorkspaceAndChannel() {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "secret-alice@empulz.test",
        password: "StrongPassword123!",
        displayName: "Alice",
      },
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
      payload: { name: "Privacy WS" },
    });
    expect(wsRes.statusCode).toBe(201);
    const { workspace } = wsRes.json() as { workspace: { id: string } };

    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspace.id}/channels`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(chRes.statusCode).toBe(200);
    const channels = (chRes.json() as { channels: Array<{ id: string }> }).channels;
    const channelId = channels[0]!.id;

    return { token: accessToken, userId: user.id, workspaceId: workspace.id, channelId };
  }

  it("encrypts one-time secret messages, excludes plaintext from body, reveals once, and returns 410 on second view", async () => {
    const { token, workspaceId, channelId } = await setupWorkspaceAndChannel();
    const secretText = "SuperSecretApiKey_12345";

    const sendRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: secretText,
        isOneTimeView: true,
      },
    });
    expect(sendRes.statusCode).toBe(201);
    const { message } = sendRes.json() as {
      message: { id: string; body: string; isOneTimeView: boolean; oneTimeViewedAt: string | null };
    };
    expect(message.isOneTimeView).toBe(true);
    expect(message.body).toBe("");
    expect(message.oneTimeViewedAt).toBeNull();

    // Verify DB row has encrypted payload and empty body (not plaintext)
    const dbRow = await adminPool.query<{
      body: string;
      encrypted_secret_payload: string | null;
      is_one_time_view: boolean;
    }>(`SELECT body, encrypted_secret_payload, is_one_time_view FROM messages WHERE id = $1`, [
      message.id,
    ]);
    expect(dbRow.rows[0]!.body).toBe("");
    expect(dbRow.rows[0]!.is_one_time_view).toBe(true);
    expect(dbRow.rows[0]!.encrypted_secret_payload).toBeTruthy();
    expect(dbRow.rows[0]!.encrypted_secret_payload).not.toContain(secretText);

    // First reveal succeeds with decrypted secret
    const reveal1Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/messages/${message.id}/reveal-secret`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(reveal1Res.statusCode).toBe(200);
    expect(reveal1Res.json()).toEqual({ secretContent: secretText });

    // Second reveal returns 410 Gone
    const reveal2Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/messages/${message.id}/reveal-secret`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(reveal2Res.statusCode).toBe(410);
  });

  it("sets ephemeral_expires_at and purges expired ephemeral messages via purgeExpiredEphemeralMessages", async () => {
    const { token, workspaceId, channelId } = await setupWorkspaceAndChannel();

    // Create an ephemeral message with 60s TTL
    const ephRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "This will self-destruct",
        ephemeralTtlSeconds: 60,
      },
    });
    expect(ephRes.statusCode).toBe(201);
    const ephMsg = (ephRes.json() as { message: { id: string; ephemeralExpiresAt: string | null } })
      .message;
    expect(ephMsg.ephemeralExpiresAt).toBeTruthy();

    // Create a normal non-ephemeral message
    const normalRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "This stays forever",
      },
    });
    expect(normalRes.statusCode).toBe(201);
    const normalMsg = (normalRes.json() as { message: { id: string } }).message;

    // Backdate ephemeral_expires_at into the past to simulate expiration
    await adminPool.query(
      `UPDATE messages SET ephemeral_expires_at = now() - interval '5 minutes' WHERE id = $1`,
      [ephMsg.id],
    );

    const purgeResult = await purgeExpiredEphemeralMessages(runtimePool);
    expect(purgeResult.purgedCount).toBe(1);

    // Expired message is gone; normal message remains
    const checkEph = await adminPool.query(`SELECT id FROM messages WHERE id = $1`, [ephMsg.id]);
    expect(checkEph.rows).toHaveLength(0);

    const checkNormal = await adminPool.query(`SELECT id FROM messages WHERE id = $1`, [
      normalMsg.id,
    ]);
    expect(checkNormal.rows).toHaveLength(1);
  });
});
