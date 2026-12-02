import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { ScheduledMessageDto, ScheduledMessageJobPayload } from "@empulz/shared";
import { buildApp } from "../app.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { processMessageReminderJob } from "../messages/reminder-processor.js";
import { processScheduledMessageJob } from "../messages/scheduled-processor.js";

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

describe("Scheduled Messages & Reminders Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let enqueuedJobs: Array<{ payload: ScheduledMessageJobPayload; delayMs: number }> = [];
  let cancelledIds: string[] = [];
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testConfig.VALKEY_URL);
    app = await buildApp(
      {
        db: appPool,
        valkey,
        config: testConfig,
        scheduledMessageDispatcher: {
          async enqueue(payload, delayMs) {
            enqueuedJobs.push({ payload, delayMs });
          },
          async cancel(id) {
            cancelledIds.push(id);
          },
        },
        reminderDispatcher: {
          async enqueueDelayed() {
            return "mock-reminder-job";
          },
          async cancelJob() {},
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
    enqueuedJobs = [];
    cancelledIds = [];
    await adminClient.query(
      "TRUNCATE scheduled_messages, message_reminders, messages, channel_members, channels, sessions, audit_logs, workspace_invites, workspace_members, users, workspaces CASCADE",
    );
    const keys = await valkey.keys("rl:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  async function signupAndCreateChannel() {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "sched-user@example.com",
        password: "StrongPassword123!",
        displayName: "Scheduler",
      },
    });
    const user = signupRes.json() as { accessToken: string; user: { id: string } };

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${user.accessToken}` },
      payload: { name: "Schedule WS" },
    });
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    const chRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${user.accessToken}` },
      payload: { name: "sched-ch", type: "public" },
    });
    const channelId = (chRes.json() as { channel: { id: string } }).channel.id;

    return { user, workspaceId, channelId };
  }

  it("schedules, lists, cancels, and delivers scheduled messages with gapless seq", async () => {
    const { user, workspaceId, channelId } = await signupAndCreateChannel();

    // Reject <60s in the future
    const tooSoon = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/scheduled-messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${user.accessToken}` },
      payload: {
        body: "Too soon",
        scheduledFor: new Date(Date.now() + 10_000).toISOString(),
      },
    });
    expect(tooSoon.statusCode).toBe(400);

    // Schedule two messages 10 minutes in the future
    const futureIso = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const sched1Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/scheduled-messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${user.accessToken}` },
      payload: { body: "Cancel me later", scheduledFor: futureIso },
    });
    expect(sched1Res.statusCode).toBe(201);
    const sched1 = (sched1Res.json() as { scheduledMessage: ScheduledMessageDto }).scheduledMessage;

    const sched2Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/scheduled-messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${user.accessToken}` },
      payload: { body: "Deliver me on time", scheduledFor: futureIso },
    });
    expect(sched2Res.statusCode).toBe(201);
    const sched2 = (sched2Res.json() as { scheduledMessage: ScheduledMessageDto }).scheduledMessage;
    expect(enqueuedJobs.length).toBe(2);
    expect(enqueuedJobs[1]!.delayMs).toBeGreaterThan(500_000);

    // List pending
    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/scheduled-messages`,
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(
      (listRes.json() as { scheduledMessages: ScheduledMessageDto[] }).scheduledMessages.length,
    ).toBe(2);

    // Cancel first scheduled message
    const cancelRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/scheduled-messages/${sched1.id}`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${user.accessToken}` },
    });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelledIds).toContain(sched1.id);

    // Worker execution on second scheduled message posts live gapless seq message
    const execResult = await processScheduledMessageJob(appPool, valkey, {
      scheduledMessageId: sched2.id,
      workspaceId,
      channelId,
      userId: user.user.id,
    });
    expect(execResult.sent).toBe(true);
    expect(execResult.messageId).toBeTruthy();

    // Verify message appears in channel history
    const msgsRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { authorization: `Bearer ${user.accessToken}` },
    });
    expect(msgsRes.statusCode).toBe(200);
    const messages = (msgsRes.json() as { messages: Array<{ body: string; seq: number }> })
      .messages;
    expect(messages.some((m) => m.body === "Deliver me on time" && m.seq > 0)).toBe(true);
  });

  it("creates and fires a personal message reminder", async () => {
    const { user, workspaceId, channelId } = await signupAndCreateChannel();

    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${user.accessToken}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Follow up on PR" },
    });
    const messageId = (msgRes.json() as { message: { id: string } }).message.id;

    const remRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/messages/${messageId}/remind`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${user.accessToken}` },
      payload: { dueAt: new Date(Date.now() + 20 * 60 * 1000).toISOString() },
    });
    expect(remRes.statusCode).toBe(201);
    const reminderId = (remRes.json() as { reminder: { id: string } }).reminder.id;

    const published: string[] = [];
    const mockValkey = {
      publish: async (_channel: string, msg: string) => {
        published.push(msg);
        return 1;
      },
    };
    const outcome = await processMessageReminderJob(
      { reminderId, workspaceId, userId: user.user.id, messageId },
      { db: appPool, valkey: mockValkey },
    );
    expect(outcome.status).toBe("completed");
    expect(published.length).toBe(1);
    expect(published[0]).toContain("notification.reminder_due");
  });
});
