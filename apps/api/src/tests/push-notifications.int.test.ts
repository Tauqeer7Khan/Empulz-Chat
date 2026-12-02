import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";
import type { PushNotificationJobPayload } from "@empulz/shared";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
import { signAccessToken } from "../auth/jwt.js";
import { presenceKey } from "../realtime/presence.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

describe("Web Push Notifications & Offline Trigger Integration Tests (Phase 4.1)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: FastifyInstance;
  const enqueuedJobs: Array<{
    payload: PushNotificationJobPayload;
    options?: { delayMs?: number; jobId?: string };
  }> = [];
  const baseConfig = getConfig();
  const config = { ...baseConfig, VALKEY_URL: testValkeyUrl };

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 12 });
    valkey = new Redis(config.VALKEY_URL);

    app = await buildApp(
      {
        db: appPool,
        valkey,
        config,
        pushDispatcher: {
          enqueue: async (payload, options) => {
            if (
              options?.jobId &&
              enqueuedJobs.some((existing) => existing.options?.jobId === options.jobId)
            ) {
              return;
            }
            enqueuedJobs.push({ payload, options });
          },
        },
      },
      { logger: false },
    );
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    enqueuedJobs.length = 0;
    await adminClient.query(
      "TRUNCATE workspaces, users, workspace_members, audit_logs, sessions, workspace_invites, channels, channel_members, messages, push_subscriptions CASCADE",
    );
    const presenceKeys = await valkey.keys("presence:u:*");
    if (presenceKeys.length > 0) {
      await valkey.del(...presenceKeys);
    }
  });

  function authed(token?: string, hasBody = false) {
    return {
      origin: config.WEB_ORIGIN,
      ...(hasBody ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
  }

  async function createTestUser(email: string, displayName: string) {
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

  it("returns the VAPID public key and manages push subscriptions (upsert, duplicate key update, unsubscribe)", async () => {
    const keyRes = await app.inject({
      method: "GET",
      url: "/api/v1/push/vapid-public-key",
    });
    expect(keyRes.statusCode).toBe(200);
    expect(typeof keyRes.json().vapidPublicKey).toBe("string");
    expect((keyRes.json().vapidPublicKey as string).length).toBeGreaterThan(20);

    // Subscribe requires authentication
    const unauthRes = await app.inject({
      method: "POST",
      url: "/api/v1/push/subscribe",
      headers: authed(undefined, true),
      payload: {
        endpoint: "https://push.example.com/sub/unauth",
        keys: { p256dh: "key1", auth: "auth1" },
      },
    });
    expect(unauthRes.statusCode).toBe(401);

    const alice = await createTestUser("alice-push@example.com", "Alice Push");
    const bob = await createTestUser("bob-push@example.com", "Bob Push");

    const endpoint = "https://push.example.com/sub/shared-browser";
    const sub1 = await app.inject({
      method: "POST",
      url: "/api/v1/push/subscribe",
      headers: authed(alice.token, true),
      payload: {
        endpoint,
        keys: { p256dh: "p256dh-v1", auth: "auth-v1" },
        userAgent: "Browser/1.0",
      },
    });
    expect(sub1.statusCode).toBe(200);
    expect(sub1.json().ok).toBe(true);

    // Duplicate endpoint for same user updates keys in place
    const sub2 = await app.inject({
      method: "POST",
      url: "/api/v1/push/subscribe",
      headers: authed(alice.token, true),
      payload: {
        endpoint,
        keys: { p256dh: "p256dh-v2", auth: "auth-v2" },
      },
    });
    expect(sub2.statusCode).toBe(200);
    expect(sub2.json().id).toBe(sub1.json().id);

    const dbRow = await adminClient.query<{ user_id: string; p256dh: string; auth: string }>(
      `SELECT user_id, p256dh, auth FROM push_subscriptions WHERE endpoint = $1`,
      [endpoint],
    );
    expect(dbRow.rows).toHaveLength(1);
    expect(dbRow.rows[0]).toMatchObject({
      user_id: alice.userId,
      p256dh: "p256dh-v2",
      auth: "auth-v2",
    });

    // Another user cannot unsubscribe Alice's endpoint
    const bobUnsub = await app.inject({
      method: "POST",
      url: "/api/v1/push/unsubscribe",
      headers: authed(bob.token, true),
      payload: { endpoint },
    });
    expect(bobUnsub.statusCode).toBe(200);
    expect(bobUnsub.json()).toEqual({ ok: true, removed: false });

    // Alice unsubscribing removes the record cleanly
    const aliceUnsub = await app.inject({
      method: "POST",
      url: "/api/v1/push/unsubscribe",
      headers: authed(alice.token, true),
      payload: { endpoint },
    });
    expect(aliceUnsub.statusCode).toBe(200);
    expect(aliceUnsub.json()).toEqual({ ok: true, removed: true });

    const remaining = await adminClient.query(
      `SELECT id FROM push_subscriptions WHERE endpoint = $1`,
      [endpoint],
    );
    expect(remaining.rows).toHaveLength(0);
  });

  it("enqueues send_push ONLY for offline recipients on DM messages and direct @mentions (including thread replies)", async () => {
    const alice = await createTestUser("alice-msg@example.com", "Alice Sender");
    const bob = await createTestUser("bob-offline@example.com", "Bob Offline");
    const charlie = await createTestUser("charlie-online@example.com", "Charlie Online");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(alice.token, true),
      payload: { name: "Push Acme" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = wsRes.json().workspace.id as string;

    for (const member of [bob, charlie]) {
      await adminClient.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
         VALUES ($1, $2, 'member', now())`,
        [workspaceId, member.userId],
      );
    }

    const chRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(alice.token, true),
      payload: { name: "alerts", type: "public" },
    });
    expect(chRes.statusCode).toBe(201);
    const channelId = chRes.json().channel.id as string;

    for (const member of [bob, charlie]) {
      await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/join`,
        headers: authed(member.token),
      });
    }

    // Mark Charlie ONLINE via active WS socket score in Valkey; leave Bob OFFLINE
    await valkey.zadd(presenceKey(charlie.userId), Date.now() + 60_000, "ws-charlie-1");

    // 1. Mention both Bob (offline) and Charlie (online) in #alerts:
    //    Bob gets delayMs=0, Charlie gets delayMs=45000, both get deterministic jobIds
    const mentionClientMsgId = crypto.randomUUID();
    const mentionRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: authed(alice.token, true),
      payload: {
        clientMsgId: mentionClientMsgId,
        body: "Hey @Bob Offline and @Charlie Online please check deploy status",
        mentions: [bob.userId, charlie.userId],
      },
    });
    expect(mentionRes.statusCode).toBe(201);
    const parentMessageId = mentionRes.json().message.id as string;

    expect(enqueuedJobs).toHaveLength(2);
    const bobJob = enqueuedJobs.find((j) => j.payload.userId === bob.userId);
    const charlieJob = enqueuedJobs.find((j) => j.payload.userId === charlie.userId);

    expect(bobJob?.payload).toMatchObject({
      type: "send_push",
      userId: bob.userId,
      title: "Alice Sender mentioned you in #alerts",
      body: "Hey @Bob Offline and @Charlie Online please check deploy status",
      data: {
        url: `/w/${workspaceId}/c/${channelId}`,
        workspaceId,
        channelId,
        messageId: parentMessageId,
      },
    });
    expect(bobJob?.options).toEqual({
      delayMs: 0,
      jobId: `push_${parentMessageId}_${bob.userId}`,
    });

    expect(charlieJob?.payload).toMatchObject({
      type: "send_push",
      userId: charlie.userId,
      title: "Alice Sender mentioned you in #alerts",
    });
    expect(charlieJob?.options).toEqual({
      delayMs: 45_000,
      jobId: `push_${parentMessageId}_${charlie.userId}`,
    });

    // Repeat send with same clientMsgId must NOT create duplicate push jobs
    const repeatRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: authed(alice.token, true),
      payload: {
        clientMsgId: mentionClientMsgId,
        body: "Hey @Bob Offline and @Charlie Online please check deploy status",
        mentions: [bob.userId, charlie.userId],
      },
    });
    expect(repeatRes.statusCode).toBe(200);
    expect(enqueuedJobs).toHaveLength(2);

    // 2. Thread reply mentioning offline Bob ALSO triggers offline push (delay 0) with parentId
    enqueuedJobs.length = 0;
    const replyRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: authed(alice.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Following up @Bob Offline in thread",
        mentions: [bob.userId],
        parentId: parentMessageId,
      },
    });
    expect(replyRes.statusCode).toBe(201);
    expect(enqueuedJobs).toHaveLength(1);
    expect(enqueuedJobs[0]?.payload.data).toMatchObject({
      url: `/w/${workspaceId}/c/${channelId}`,
      parentId: parentMessageId,
    });
    expect(enqueuedJobs[0]?.options?.delayMs).toBe(0);

    // 3. DM between Alice and offline Bob -> pushes Bob with delay 0 without requiring @mention
    const dmRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/dms`,
      headers: authed(alice.token, true),
      payload: { userId: bob.userId },
    });
    expect(dmRes.statusCode).toBe(200);
    const dmChannelId = dmRes.json().channel.id as string;

    enqueuedJobs.length = 0;
    const dmMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${dmChannelId}/messages`,
      headers: authed(alice.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Quick question over DM!",
      },
    });
    expect(dmMsgRes.statusCode).toBe(201);
    expect(enqueuedJobs).toHaveLength(1);
    expect(enqueuedJobs[0]?.payload).toMatchObject({
      type: "send_push",
      userId: bob.userId,
      title: "Message from Alice Sender",
      body: "Quick question over DM!",
      data: {
        url: `/w/${workspaceId}/c/${dmChannelId}`,
        workspaceId,
        channelId: dmChannelId,
      },
    });
    expect(enqueuedJobs[0]?.options?.delayMs).toBe(0);

    // 4. DM between Alice and online Charlie -> enqueues delayed push (45_000ms) with deterministic jobId
    const dmCharlieRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/dms`,
      headers: authed(alice.token, true),
      payload: { userId: charlie.userId },
    });
    expect(dmCharlieRes.statusCode).toBe(200);
    const dmCharlieChannelId = dmCharlieRes.json().channel.id as string;

    enqueuedJobs.length = 0;
    const dmCharlieMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${dmCharlieChannelId}/messages`,
      headers: authed(alice.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Are you here?",
      },
    });
    expect(dmCharlieMsgRes.statusCode).toBe(201);
    const dmCharlieMsgId = dmCharlieMsgRes.json().message.id as string;
    expect(enqueuedJobs).toHaveLength(1);
    expect(enqueuedJobs[0]?.payload).toMatchObject({
      type: "send_push",
      userId: charlie.userId,
      title: "Message from Alice Sender",
      body: "Are you here?",
    });
    expect(enqueuedJobs[0]?.options).toEqual({
      delayMs: 45_000,
      jobId: `push_${dmCharlieMsgId}_${charlie.userId}`,
    });
  });
});
