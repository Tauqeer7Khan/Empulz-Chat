import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { MessageReminderJobPayload } from "@empulz/shared";
import { buildApp } from "../app.js";
import { processMessageReminderJob } from "../messages/reminder-processor.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { CTRL_USER_CHANNEL } from "../realtime/events.js";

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

describe("Phase 11.1 Saved Messages & Message Reminders Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let subscriber: Redis;
  let enqueuedReminders: Array<{ payload: MessageReminderJobPayload; delayMs: number }> = [];
  let cancelledJobs: string[] = [];
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testConfig.VALKEY_URL);
    subscriber = new Redis(testConfig.VALKEY_URL);
    await subscriber.subscribe(CTRL_USER_CHANNEL);

    app = await buildApp(
      {
        db: appPool,
        valkey,
        config: testConfig,
        reminderDispatcher: {
          async enqueueDelayed(payload, delayMs) {
            enqueuedReminders.push({ payload, delayMs });
            return `reminder:${payload.reminderId}`;
          },
          async cancelJob(jobId) {
            cancelledJobs.push(jobId);
          },
        },
      },
      { logger: false },
    );
  });

  afterAll(async () => {
    await app.close();
    await subscriber.quit();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    enqueuedReminders = [];
    cancelledJobs = [];
    await adminClient.query(
      "TRUNCATE message_reminders, saved_messages, messages, channel_members, channels, sessions, audit_logs, workspace_invites, workspace_members, users, workspaces CASCADE",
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

  it("saves, paginates with keyset cursor, unsaves messages, and isolates per-user saved items", async () => {
    const alice = await signupUser("alice@saved.test", "Alice");
    const bob = await signupUser("bob@saved.test", "Bob");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
      payload: { name: "Bookmarks Org" },
    });
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    const generalId = (
      chRes.json() as { channels: Array<{ id: string; name: string }> }
    ).channels.find((c) => c.name === "general")!.id;

    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`,
      [workspaceId, bob.user.id],
    );
    await adminClient.query(
      `INSERT INTO channel_members (workspace_id, channel_id, user_id) VALUES ($1, $2, $3)`,
      [workspaceId, generalId, bob.user.id],
    );

    const msgIds: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const mRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
        payload: { clientMsgId: crypto.randomUUID(), body: `Bookmarkable message #${i}` },
      });
      expect(mRes.statusCode).toBe(201);
      msgIds.push((mRes.json() as { message: { id: string } }).message.id);
    }

    // Save all 3 messages as Alice
    for (const [idx, msgId] of msgIds.entries()) {
      const saveRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/messages/${msgId}/save`,
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
        payload: { note: `Note ${idx + 1}` },
      });
      expect(saveRes.statusCode).toBe(201);
    }

    // Keyset pagination: limit=2
    const page1 = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/saved-messages?limit=2`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    expect(page1.statusCode).toBe(200);
    const p1Body = page1.json() as { items: Array<{ id: string }>; nextCursor: string | null };
    expect(p1Body.items).toHaveLength(2);
    expect(p1Body.nextCursor).not.toBeNull();

    const page2 = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/saved-messages?limit=2&cursor=${p1Body.nextCursor}`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    expect(page2.statusCode).toBe(200);
    const p2Body = page2.json() as { items: Array<{ id: string }>; nextCursor: string | null };
    expect(p2Body.items).toHaveLength(1);
    expect(p2Body.nextCursor).toBeNull();

    // Bob sees 0 saved messages (user isolation)
    const bobList = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/saved-messages`,
      headers: { authorization: `Bearer ${bob.accessToken}` },
    });
    expect(bobList.statusCode).toBe(200);
    expect((bobList.json() as { items: unknown[] }).items).toHaveLength(0);

    // Unsave first message
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/messages/${msgIds[0]}/save`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
    });
    expect(delRes.statusCode).toBe(204);
  });

  it("schedules delayed reminders, cancels pending reminders, and delivers reminder_due events", async () => {
    const alice = await signupUser("alice@remind.test", "Alice");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
      payload: { name: "Reminders Org" },
    });
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    const generalId = (
      chRes.json() as { channels: Array<{ id: string; name: string }> }
    ).channels.find((c) => c.name === "general")!.id;

    const mRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Follow up on deployment" },
    });
    const messageId = (mRes.json() as { message: { id: string } }).message.id;

    // Schedule reminder #1 and #2
    const rem1Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/messages/${messageId}/remind`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
      payload: { delaySeconds: 1200 },
    });
    expect(rem1Res.statusCode).toBe(201);
    const rem1 = (rem1Res.json() as { reminder: { id: string; bullmqJobId: string } }).reminder;
    expect(enqueuedReminders).toHaveLength(1);
    expect(enqueuedReminders[0]!.delayMs).toBeGreaterThan(1_100_000);

    const rem2Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/messages/${messageId}/remind`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
      payload: { delaySeconds: 300 },
    });
    expect(rem2Res.statusCode).toBe(201);
    const rem2 = (rem2Res.json() as { reminder: { id: string; bullmqJobId: string } }).reminder;

    // Cancel reminder #1
    const cancelRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/reminders/${rem1.id}`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
    });
    expect(cancelRes.statusCode).toBe(204);
    expect(cancelledJobs).toEqual([rem1.bullmqJobId]);

    // Active reminders list contains only rem2
    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/reminders`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    const items = (listRes.json() as { items: Array<{ id: string }> }).items;
    expect(items.map((r) => r.id)).toEqual([rem2.id]);

    // Deliver reminder #2 via worker processor
    const receivedEvents: Array<{ type: string; reminderId: string }> = [];
    subscriber.on("message", (_ch, raw) => {
      try {
        const evt = JSON.parse(raw) as { type: string; reminderId: string };
        if (evt.type === "notification.reminder_due") {
          receivedEvents.push(evt);
        }
      } catch {
        // ignore
      }
    });

    const outcome = await processMessageReminderJob(
      { reminderId: rem2.id, workspaceId, userId: alice.user.id, messageId },
      { db: appPool, valkey },
    );
    expect(outcome.status).toBe("completed");

    await new Promise((r) => setTimeout(r, 50));
    expect(receivedEvents).toHaveLength(1);
    expect(receivedEvents[0]!.reminderId).toBe(rem2.id);
  });
});
