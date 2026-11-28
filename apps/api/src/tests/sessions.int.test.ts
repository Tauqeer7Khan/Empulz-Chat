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
import { CTRL_SESSION_CHANNEL } from "../realtime/events.js";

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

describe("Phase 1.3 Active Sessions Management Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let subscriber: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testConfig.VALKEY_URL);
    subscriber = new Redis(testConfig.VALKEY_URL);
    await subscriber.subscribe(CTRL_SESSION_CHANNEL);

    app = await buildApp({ db: appPool, valkey, config: testConfig }, { logger: false });
  });

  afterAll(async () => {
    await app.close();
    await subscriber.quit();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE sessions, audit_logs, workspace_members, users, workspaces CASCADE",
    );
    const keys = await valkey.keys("rl:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  async function signupAndLoginSession(params: {
    email: string;
    displayName: string;
    userAgent: string;
    createAccount?: boolean;
  }): Promise<{ userId: string; accessToken: string }> {
    const password = "StrongPassword123!";
    if (params.createAccount !== false) {
      const signupRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: { origin: testConfig.WEB_ORIGIN, "user-agent": params.userAgent },
        payload: { email: params.email, password, displayName: params.displayName },
      });
      expect(signupRes.statusCode).toBe(201);
      const signupBody = signupRes.json() as { user: { id: string }; accessToken: string };
      return { userId: signupBody.user.id, accessToken: signupBody.accessToken };
    }

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN, "user-agent": params.userAgent },
      payload: { email: params.email, password },
    });
    expect(loginRes.statusCode).toBe(200);
    const body = loginRes.json() as { user: { id: string }; accessToken: string };
    return { userId: body.user.id, accessToken: body.accessToken };
  }

  it("lists active sessions, identifies isCurrent, revokes specific session, and blocks revoked JWT on /me", async () => {
    const sessionA = await signupAndLoginSession({
      email: "alice@example.com",
      displayName: "Alice",
      userAgent: "Mozilla/5.0 Chrome/125.0",
    });
    const sessionB = await signupAndLoginSession({
      email: "alice@example.com",
      displayName: "Alice",
      userAgent: "Mozilla/5.0 Firefox/126.0",
      createAccount: false,
    });
    const otherUser = await signupAndLoginSession({
      email: "bob@example.com",
      displayName: "Bob",
      userAgent: "curl/8.7.1",
    });

    const listRes = await app.inject({
      method: "GET",
      url: "/api/v1/auth/sessions",
      headers: { authorization: `Bearer ${sessionA.accessToken}` },
    });
    expect(listRes.statusCode).toBe(200);

    const { sessions } = listRes.json() as {
      sessions: Array<{
        id: string;
        userAgent: string | null;
        ipAddress: string | null;
        createdAt: string;
        lastActiveAt: string;
        isCurrent: boolean;
      }>;
    };

    expect(sessions).toHaveLength(2);
    const currentSession = sessions.find((s) => s.isCurrent);
    const otherSession = sessions.find((s) => !s.isCurrent);
    expect(currentSession).toBeDefined();
    expect(otherSession).toBeDefined();
    expect(currentSession?.userAgent).toBe("Mozilla/5.0 Chrome/125.0");
    expect(otherSession?.userAgent).toBe("Mozilla/5.0 Firefox/126.0");

    // Current session cannot be revoked via DELETE /auth/sessions/:id
    const selfRevokeRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/auth/sessions/${currentSession!.id}`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${sessionA.accessToken}`,
      },
    });
    expect(selfRevokeRes.statusCode).toBe(400);

    // Other user cannot revoke Alice's session
    const crossUserRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/auth/sessions/${otherSession!.id}`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${otherUser.accessToken}`,
      },
    });
    expect(crossUserRes.statusCode).toBe(404);

    // Capture CTRL_SESSION_CHANNEL broadcast
    const receivedEvents: Array<{ type: string; sessionId: string; userId: string }> = [];
    const onMessage = (channel: string, raw: string) => {
      if (channel === CTRL_SESSION_CHANNEL) {
        receivedEvents.push(JSON.parse(raw));
      }
    };
    subscriber.on("message", onMessage);

    try {
      const revokeRes = await app.inject({
        method: "DELETE",
        url: `/api/v1/auth/sessions/${otherSession!.id}`,
        headers: {
          origin: testConfig.WEB_ORIGIN,
          authorization: `Bearer ${sessionA.accessToken}`,
        },
      });
      expect(revokeRes.statusCode).toBe(200);
      expect(revokeRes.json()).toEqual({
        ok: true,
        message: "Session revoked successfully",
      });

      await new Promise((r) => setTimeout(r, 50));
      expect(receivedEvents).toContainEqual({
        type: "session.revoked",
        sessionId: otherSession!.id,
        userId: sessionA.userId,
      });
    } finally {
      subscriber.off("message", onMessage);
    }

    // Revoked session JWT immediately fails /me
    const revokedMeRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${sessionB.accessToken}` },
    });
    expect(revokedMeRes.statusCode).toBe(401);

    // Current session remains active
    const currentMeRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${sessionA.accessToken}` },
    });
    expect(currentMeRes.statusCode).toBe(200);

    // Audit log recorded
    const auditRes = await adminClient.query(
      "SELECT action, metadata FROM audit_logs WHERE actor_id = $1 AND action = 'auth.session_revoked'",
      [sessionA.userId],
    );
    expect(auditRes.rows).toHaveLength(1);
    expect(auditRes.rows[0].metadata).toEqual({ sessionId: otherSession!.id });
  });

  it("revokes all other sessions while preserving the current session", async () => {
    const s1 = await signupAndLoginSession({
      email: "multi@example.com",
      displayName: "Multi",
      userAgent: "Device-1",
    });
    const s2 = await signupAndLoginSession({
      email: "multi@example.com",
      displayName: "Multi",
      userAgent: "Device-2",
      createAccount: false,
    });
    const s3 = await signupAndLoginSession({
      email: "multi@example.com",
      displayName: "Multi",
      userAgent: "Device-3",
      createAccount: false,
    });

    const receivedEvents: Array<{ type: string; sessionId: string; userId: string }> = [];
    const onMessage = (channel: string, raw: string) => {
      if (channel === CTRL_SESSION_CHANNEL) {
        receivedEvents.push(JSON.parse(raw));
      }
    };
    subscriber.on("message", onMessage);

    try {
      const revokeOtherRes = await app.inject({
        method: "DELETE",
        url: "/api/v1/auth/sessions/other",
        headers: {
          origin: testConfig.WEB_ORIGIN,
          authorization: `Bearer ${s1.accessToken}`,
        },
      });
      expect(revokeOtherRes.statusCode).toBe(200);
      expect(revokeOtherRes.json()).toEqual({
        ok: true,
        revokedCount: 2,
        message: "All other sessions revoked",
      });

      await new Promise((r) => setTimeout(r, 50));
      expect(receivedEvents).toHaveLength(2);
    } finally {
      subscriber.off("message", onMessage);
    }

    // Other sessions fail /me immediately
    const s2Me = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${s2.accessToken}` },
    });
    expect(s2Me.statusCode).toBe(401);

    const s3Me = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${s3.accessToken}` },
    });
    expect(s3Me.statusCode).toBe(401);

    // Current session stays valid and sees only 1 active session
    const s1Sessions = await app.inject({
      method: "GET",
      url: "/api/v1/auth/sessions",
      headers: { authorization: `Bearer ${s1.accessToken}` },
    });
    expect(s1Sessions.statusCode).toBe(200);
    const { sessions } = s1Sessions.json() as {
      sessions: Array<{ isCurrent: boolean; userAgent: string }>;
    };
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.isCurrent).toBe(true);
    expect(sessions[0]!.userAgent).toBe("Device-1");

    const auditRes = await adminClient.query(
      "SELECT action, metadata FROM audit_logs WHERE actor_id = $1 AND action = 'auth.sessions_other_revoked'",
      [s1.userId],
    );
    expect(auditRes.rows).toHaveLength(1);
    expect(auditRes.rows[0].metadata).toEqual({ revokedCount: 2 });
  });
});
