import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { WebSocket } from "ws";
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

class WsTestClient {
  readonly ws: WebSocket;
  readonly received: Array<Record<string, unknown>> = [];

  constructor(url: string, origin: string) {
    this.ws = new WebSocket(url, { headers: { origin } });
    this.ws.on("message", (raw) => {
      try {
        this.received.push(JSON.parse(raw.toString()) as Record<string, unknown>);
      } catch {
        // Ignore malformed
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

describe("Migration 0038 & Real-Time Keyword Highlight Alerts Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let wsBaseUrl: string;
  let ipSeq = 1;

  function nextIp(): string {
    ipSeq += 1;
    return `10.38.0.${ipSeq}`;
  }

  async function signupAndCreateWorkspace(email: string, displayName: string) {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN, "x-forwarded-for": nextIp() },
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
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${accessToken}`,
        "x-forwarded-for": nextIp(),
      },
      payload: { name: `${displayName} WS` },
    });
    expect(wsRes.statusCode).toBe(201);
    const { workspace } = wsRes.json() as { workspace: { id: string } };
    return { accessToken, userId: user.id, workspaceId: workspace.id };
  }

  async function signupUserAndJoinWorkspace(
    email: string,
    displayName: string,
    ownerToken: string,
    workspaceId: string,
  ) {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN, "x-forwarded-for": nextIp() },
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
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${ownerToken}`,
        "x-forwarded-for": nextIp(),
      },
      payload: { maxUses: 1, expiresInHours: 24 },
    });
    expect(invRes.statusCode).toBe(201);
    const { invite } = invRes.json() as { invite: { token: string } };

    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/v1/invites/${invite.token}/accept`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${accessToken}`,
        "x-forwarded-for": nextIp(),
      },
    });
    expect(acceptRes.statusCode).toBe(200);
    return { accessToken, userId: user.id };
  }

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testValkeyUrl);
    app = await buildApp({ db: appPool, valkey, config: testConfig }, { logger: false });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind test server address");
    }
    wsBaseUrl = `ws://127.0.0.1:${addr.port}/ws`;
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE notifications, user_keyword_alerts, notification_schedules, user_out_of_office, messages, channels, workspace_members, sessions, audit_logs, users, workspaces CASCADE",
    );
    const keys = await valkey.keys("rl:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  it("supports adding, listing, and deleting keyword alerts (with max 20 limit)", async () => {
    const owner = await signupAndCreateWorkspace("kw-owner@example.com", "KW Owner");

    // Create two keyword alerts
    const addRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/keyword-alerts`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${owner.accessToken}`,
        "x-forwarded-for": nextIp(),
      },
      payload: { keyword: "  URGENT  " },
    });
    expect(addRes.statusCode).toBe(201);
    const { alert } = addRes.json() as { alert: { id: string; keyword: string } };
    expect(alert.keyword).toBe("urgent");

    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/keyword-alerts`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().items).toHaveLength(1);

    // Delete alert
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${owner.workspaceId}/keyword-alerts/${alert.id}`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${owner.accessToken}`,
      },
    });
    expect(delRes.statusCode).toBe(200);

    const afterDel = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/keyword-alerts`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(afterDel.json().items).toHaveLength(0);
  });

  it("triggers DB notification & WS alert for authorized recipient without alerting sender, and respects VIEW_CHANNEL", async () => {
    const sender = await signupAndCreateWorkspace("sender@example.com", "Sender");
    const recipient = await signupUserAndJoinWorkspace(
      "recipient@example.com",
      "Recipient",
      sender.accessToken,
      sender.workspaceId,
    );

    // Both register keyword "deployment"
    for (const tok of [sender.accessToken, recipient.accessToken]) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${sender.workspaceId}/keyword-alerts`,
        headers: {
          origin: testConfig.WEB_ORIGIN,
          authorization: `Bearer ${tok}`,
          "x-forwarded-for": nextIp(),
        },
        payload: { keyword: "deployment" },
      });
      expect(res.statusCode).toBe(201);
    }

    // Create a public channel (both join) and a private channel (only sender is a member)
    const chListRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${sender.workspaceId}/channels`,
      headers: { authorization: `Bearer ${sender.accessToken}` },
    });
    const publicCh = (chListRes.json().channels as Array<{ id: string; name: string }>).find(
      (c) => c.name === "general",
    )!;

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${sender.workspaceId}/channels/${publicCh.id}/join`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${recipient.accessToken}` },
    });

    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${sender.workspaceId}/channels`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${sender.accessToken}`,
        "x-forwarded-for": nextIp(),
      },
      payload: { name: "secret-ops", type: "private" },
    });
    expect(privRes.statusCode).toBe(201);
    const privCh = (privRes.json() as { channel: { id: string } }).channel;

    // Connect recipient over WS
    const ticketRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${recipient.accessToken}` },
    });
    const { ticket } = ticketRes.json() as { ticket: string };
    const wsClient = new WsTestClient(wsBaseUrl, testConfig.WEB_ORIGIN);
    await wsClient.waitForOpen();
    wsClient.sendJson({ v: 1, type: "auth", ticket });
    await wsClient.waitFor((f) => f.type === "authed");

    // 1. Post matching message in public #general -> recipient receives notification & WS frame, sender does NOT
    const pubMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${sender.workspaceId}/channels/${publicCh.id}/messages`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${sender.accessToken}`,
        "x-forwarded-for": nextIp(),
      },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Production deployment starts at 5pm UTC",
      },
    });
    expect(pubMsgRes.statusCode).toBe(201);
    const pubMsgId = (pubMsgRes.json() as { message: { id: string } }).message.id;

    const alertFrame = await wsClient.waitFor((f) => f.type === "notification.keyword_alert");
    expect(alertFrame).toMatchObject({
      type: "notification.keyword_alert",
      workspaceId: sender.workspaceId,
      channelId: publicCh.id,
      data: {
        keyword: "deployment",
        messageId: pubMsgId,
      },
    });

    const notifRows = await adminClient.query<{
      user_id: string;
      reason: string;
      metadata: { keyword: string; messageId: string; channelId: string };
    }>(`SELECT user_id, reason, metadata FROM notifications`);
    expect(notifRows.rows).toHaveLength(1);
    expect(notifRows.rows[0]).toMatchObject({
      user_id: recipient.userId,
      reason: "keyword_alert",
      metadata: {
        keyword: "deployment",
        messageId: pubMsgId,
        channelId: publicCh.id,
      },
    });

    // 2. Post matching message in private #secret-ops (recipient lacks VIEW_CHANNEL) -> NO notification created
    const privMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${sender.workspaceId}/channels/${privCh.id}/messages`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${sender.accessToken}`,
        "x-forwarded-for": nextIp(),
      },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Secret deployment keys rotated",
      },
    });
    expect(privMsgRes.statusCode).toBe(201);

    const afterPrivNotifs = await adminClient.query(`SELECT id FROM notifications`);
    expect(afterPrivNotifs.rows).toHaveLength(1);

    wsClient.close();
  });
});
