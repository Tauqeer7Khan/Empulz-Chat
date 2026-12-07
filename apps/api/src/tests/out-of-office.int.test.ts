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
import { encryptOAuthToken } from "../integrations/google/crypto.js";
import { syncUserCalendar } from "../integrations/google/sync-service.js";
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

describe("Out-of-Office Auto-Reply & GCal Sync Integration Tests", () => {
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
      "TRUNCATE calendar_events_cache, user_calendar_connections, user_out_of_office, messages, channels, workspace_members, sessions, audit_logs, users, workspaces CASCADE",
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

  it("triggers OOO auto-reply once per 24h in 1-on-1 DMs and prevents duplicate replies", async () => {
    const alice = await signupWithWorkspace("alice-ooo@empulz.test", "Alice");
    const bob = await signupAndJoin("bob-ooo@empulz.test", "Bob", alice.token, alice.workspaceId);

    // Bob enables Out of Office
    const oooPutRes = await app.inject({
      method: "PUT",
      url: "/api/v1/users/me/out-of-office",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${bob.token}` },
      payload: {
        enabled: true,
        message: "On vacation until Monday!",
        statusEmoji: "🌴",
        autoSyncGcal: true,
      },
    });
    expect(oooPutRes.statusCode).toBe(200);
    expect(oooPutRes.json()).toMatchObject({
      enabled: true,
      message: "On vacation until Monday!",
      statusEmoji: "🌴",
      autoSyncGcal: true,
    });

    // Alice opens a 1-on-1 DM with Bob
    const dmRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/dms`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: { userId: bob.userId },
    });
    expect(dmRes.statusCode).toBe(200);
    const dmChannelId = (dmRes.json() as { channel: { id: string } }).channel.id;

    // 1. Alice sends first DM -> Bob's OOO auto-reply triggers
    const msg1Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${dmChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: { body: "Hey Bob, quick question!", clientMsgId: crypto.randomUUID() },
    });
    expect(msg1Res.statusCode).toBe(201);

    const list1Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${dmChannelId}/messages`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(list1Res.statusCode).toBe(200);
    const msgs1 = (
      list1Res.json() as { messages: Array<{ kind: string; body: string; authorId: string }> }
    ).messages;
    const oooReplies1 = msgs1.filter(
      (m) => m.kind === "system" && m.body.startsWith("[Out of Office]:"),
    );
    expect(oooReplies1).toHaveLength(1);
    expect(oooReplies1[0]!.body).toBe("[Out of Office]: On vacation until Monday!");
    expect(oooReplies1[0]!.authorId).toBe(bob.userId);

    // Confirm Valkey rate-limit key exists with ~24h TTL
    const rlKey = `rl:ooo_reply:${bob.userId}:${alice.userId}`;
    const ttl = await valkey.ttl(rlKey);
    expect(ttl).toBeGreaterThan(86_000);

    // 2. Alice sends second DM -> 24h rate limit prevents duplicate auto-reply
    const msg2Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${dmChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: { body: "Following up!", clientMsgId: crypto.randomUUID() },
    });
    expect(msg2Res.statusCode).toBe(201);

    const list2Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${dmChannelId}/messages`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    const msgs2 = (list2Res.json() as { messages: Array<{ kind: string; body: string }> }).messages;
    const oooReplies2 = msgs2.filter(
      (m) => m.kind === "system" && m.body.startsWith("[Out of Office]:"),
    );
    expect(oooReplies2).toHaveLength(1);
  });

  it("detects Google Calendar OOO events and toggles user_out_of_office automatically", async () => {
    const alice = await signupWithWorkspace("alice-gcal-ooo@empulz.test", "Alice");

    // Ensure user_out_of_office row exists with autoSyncGcal: true and enabled: false
    const putRes = await app.inject({
      method: "PUT",
      url: "/api/v1/users/me/out-of-office",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: {
        enabled: false,
        message: "Auto OOO",
        autoSyncGcal: true,
      },
    });
    expect(putRes.statusCode).toBe(200);

    // Seed a Google Calendar connection for Alice
    const connectionId = await withTenantContext(
      runtimePool,
      { userId: alice.userId },
      async (_tx, client) => {
        const res = await client.query<{ id: string }>(
          `INSERT INTO user_calendar_connections (
             user_id, google_email, encrypted_refresh_token, encrypted_access_token, token_expires_at
           )
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id`,
          [
            alice.userId,
            "alice@gmail.com",
            encryptOAuthToken("refresh-tok"),
            encryptOAuthToken("access-tok"),
            new Date("2026-12-06T23:59:59.000Z"),
          ],
        );
        return res.rows[0]!.id;
      },
    );

    const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
    const eventEndIso = "2026-12-06T18:00:00.000Z";

    // 1. Sync with active OOO event -> enables OOO + sets 🌴 + end_time
    const fetchActiveOoo: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              id: "evt-ooo-1",
              status: "confirmed",
              eventType: "outOfOffice",
              summary: "Out of Office - Vacation",
              start: { dateTime: "2026-12-06T09:00:00.000Z" },
              end: { dateTime: eventEndIso },
            },
          ],
          nextSyncToken: "sync-tok-1",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    await syncUserCalendar(runtimePool, alice.userId, connectionId, {
      fetchImpl: fetchActiveOoo,
      now: () => nowMs,
    });

    const getAfterEnable = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/out-of-office",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(getAfterEnable.statusCode).toBe(200);
    expect(getAfterEnable.json()).toMatchObject({
      enabled: true,
      statusEmoji: "🌴",
      endTime: eventEndIso,
    });

    // Verify workspace_members custom_status_emoji was synced to 🌴
    const membersRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${alice.workspaceId}/members`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(membersRes.statusCode).toBe(200);
    const members = (
      membersRes.json() as { members: Array<{ id: string; customStatusEmoji?: string | null }> }
    ).members;
    const aliceMember = members.find((m) => m.id === alice.userId);
    expect(aliceMember?.customStatusEmoji).toBe("🌴");

    // 2. Sync after event ends (no active OOO event) -> toggles enabled: false
    const fetchNoOoo: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          items: [],
          nextSyncToken: "sync-tok-2",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    await syncUserCalendar(runtimePool, alice.userId, connectionId, {
      fetchImpl: fetchNoOoo,
      now: () => Date.parse("2026-12-06T19:00:00.000Z"),
    });

    const getAfterEnd = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/out-of-office",
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(getAfterEnd.statusCode).toBe(200);
    expect(getAfterEnd.json()).toMatchObject({
      enabled: false,
    });
  });
});
