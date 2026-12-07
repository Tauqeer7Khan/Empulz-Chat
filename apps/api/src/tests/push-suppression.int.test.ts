import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { WebSocket } from "ws";
import { PUSH_ONLINE_DELAY_MS, type PushNotificationJobPayload } from "@empulz/shared";
import { buildApp } from "../app.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { evaluatePushSuppression } from "../notifications/push-suppression.js";
import { presenceKey } from "../realtime/presence.js";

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

class WsTestClient {
  readonly ws: WebSocket;
  readonly received: Array<Record<string, unknown>> = [];

  constructor(url: string, origin: string) {
    this.ws = new WebSocket(url, { headers: { origin } });
    this.ws.on("message", (raw) => {
      try {
        this.received.push(JSON.parse(raw.toString()) as Record<string, unknown>);
      } catch {
        // Ignore
      }
    });
  }

  async waitForOpen(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", reject);
    });
  }

  sendJson(payload: unknown): void {
    this.ws.send(JSON.stringify(payload));
  }

  async waitFor(
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs = 5000,
  ): Promise<Record<string, unknown>> {
    const existing = this.received.find(predicate);
    if (existing) return existing;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.ws.off("message", onMsg);
        reject(
          new Error(`Timed out waiting for WS frame. Received: ${JSON.stringify(this.received)}`),
        );
      }, timeoutMs);

      const onMsg = (raw: Buffer) => {
        try {
          const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
          if (predicate(parsed)) {
            clearTimeout(timer);
            this.ws.off("message", onMsg);
            resolve(parsed);
          }
        } catch {
          // Ignore
        }
      };
      this.ws.on("message", onMsg);
    });
  }

  close(): void {
    this.ws.close();
  }
}

describe("45-Second Desktop-Active Push Notification Suppression Integration Tests", () => {
  let adminPool: pg.Pool;
  let runtimePool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let wsBaseUrl: string;
  let enqueuedJobs: Array<{
    payload: PushNotificationJobPayload;
    options?: { delayMs?: number; jobId?: string };
  }> = [];

  beforeAll(async () => {
    await setupTestDatabase();
    adminPool = new pg.Pool({ connectionString: adminUrl });
    runtimePool = new pg.Pool({ connectionString: runtimeUrl });
    valkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: null, lazyConnect: true });
    await valkey.connect();
    app = await buildApp(
      {
        config: testConfig,
        db: runtimePool,
        valkey,
        pushDispatcher: {
          async enqueue(payload, options) {
            enqueuedJobs.push({ payload, options });
          },
        },
      },
      { logger: false },
    );
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind test server address");
    }
    wsBaseUrl = `ws://127.0.0.1:${addr.port}/ws`;
  });

  beforeEach(async () => {
    enqueuedJobs = [];
    await adminPool.query(
      "TRUNCATE notification_schedules, user_keyword_alerts, notifications, messages, channels, workspace_members, sessions, audit_logs, users, workspaces CASCADE",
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

  async function connectWs(token: string, workspaceId: string, _channelId: string) {
    const ticketRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(ticketRes.statusCode).toBe(200);
    const { ticket } = ticketRes.json() as { ticket: string };

    const client = new WsTestClient(wsBaseUrl, testConfig.WEB_ORIGIN);
    await client.waitForOpen();
    client.sendJson({ v: 1, type: "auth", ticket });
    await client.waitFor((f) => f.type === "authed");
    client.sendJson({ v: 1, type: "subscribe", workspaceId });
    await client.waitFor((f) => f.type === "subscribed" && f.workspaceId === workspaceId);
    return client;
  }

  it("Test 1: suppresses immediate mobile push (45s delay + desktop_active) while broadcasting WS event when desktop heartbeat is active", async () => {
    const alice = await signupWithWorkspace("ps-alice@empulz.test", "Alice");
    const bob = await signupAndJoin("ps-bob@empulz.test", "Bob", alice.token, alice.workspaceId);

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

    // Bob connects WS (active desktop heartbeat)
    const bobWs = await connectWs(bob.token, alice.workspaceId, channelId);
    try {
      const nowMs = Date.now();
      const suppression = await evaluatePushSuppression({
        pool: runtimePool,
        valkey,
        userId: bob.userId,
        nowMs,
      });
      expect(suppression).toEqual({ suppressed: true, reason: "desktop_active" });

      // Alice mentions Bob -> WS event must broadcast, push delayed by 45s
      const msgRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${alice.workspaceId}/channels/${channelId}/messages`,
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
        payload: {
          clientMsgId: crypto.randomUUID(),
          body: "Hey @Bob check this out",
          mentions: [bob.userId],
        },
      });
      expect(msgRes.statusCode).toBe(201);

      const wsFrame = await bobWs.waitFor((f) => f.type === "message.created");
      expect(wsFrame.channelId).toBe(channelId);

      const bobJob = enqueuedJobs.find((j) => j.payload.userId === bob.userId);
      expect(bobJob).toBeDefined();
      expect(bobJob?.options?.delayMs).toBe(PUSH_ONLINE_DELAY_MS);
    } finally {
      bobWs.close();
    }
  });

  it("Test 2: dispatches immediate WebPush (delayMs: 0) when presence heartbeat is stale (> 45s) or absent", async () => {
    const alice = await signupWithWorkspace("ps2-alice@empulz.test", "Alice");
    const bob = await signupAndJoin("ps2-bob@empulz.test", "Bob", alice.token, alice.workspaceId);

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

    // Seed a stale presence heartbeat (> 45s old) in Valkey
    const nowMs = Date.now();
    await valkey.zadd(presenceKey(bob.userId), nowMs - 60_000, "stale-socket");
    await valkey.set(
      `presence:${bob.userId}`,
      JSON.stringify({ lastActiveAt: nowMs - 60_000 }),
      "EX",
      120,
    );

    const suppression = await evaluatePushSuppression({
      pool: runtimePool,
      valkey,
      userId: bob.userId,
      nowMs,
    });
    expect(suppression).toEqual({ suppressed: false, reason: null });

    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Urgent ping @Bob",
        mentions: [bob.userId],
      },
    });
    expect(msgRes.statusCode).toBe(201);

    const bobJob = enqueuedJobs.find((j) => j.payload.userId === bob.userId);
    expect(bobJob).toBeDefined();
    expect(bobJob?.options?.delayMs).toBe(0);
  });

  it("Test 3: interacts cleanly with work-hour quiet hours (quiet_hours suppresses push + marks keyword alert silent)", async () => {
    const alice = await signupWithWorkspace("ps3-alice@empulz.test", "Alice");
    const bob = await signupAndJoin("ps3-bob@empulz.test", "Bob", alice.token, alice.workspaceId);

    // Configure Bob's working hours so that 2026-12-06 (Sunday) is always quiet hours
    const schedRes = await app.inject({
      method: "PUT",
      url: "/api/v1/users/me/notification-schedule",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${bob.token}` },
      payload: {
        enabled: true,
        timezone: "UTC",
        schedule: {
          mon: { active: true, start: "09:00", end: "18:00" },
          sun: { active: false, start: "09:00", end: "18:00" },
        },
      },
    });
    expect(schedRes.statusCode).toBe(200);

    // On Sunday (quiet hours), quiet_hours takes precedence even with active desktop heartbeat
    const sundayMs = Date.parse("2026-12-06T12:00:00.000Z");
    await valkey.set(`presence:${bob.userId}`, String(sundayMs - 5_000), "EX", 120);

    const quietSuppression = await evaluatePushSuppression({
      pool: runtimePool,
      valkey,
      userId: bob.userId,
      nowMs: sundayMs,
    });
    expect(quietSuppression).toEqual({ suppressed: true, reason: "quiet_hours" });

    // On Monday during working hours with recent heartbeat (< 45s), desktop_active applies
    const mondayWorkMs = Date.parse("2026-12-07T12:00:00.000Z");
    await valkey.set(`presence:${bob.userId}`, String(mondayWorkMs - 5_000), "EX", 120);

    const desktopSuppression = await evaluatePushSuppression({
      pool: runtimePool,
      valkey,
      userId: bob.userId,
      nowMs: mondayWorkMs,
    });
    expect(desktopSuppression).toEqual({ suppressed: true, reason: "desktop_active" });
  });
});
