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

describe("Phase 1.4 Password Change & Workspace Audit Log Viewer Integration Tests", () => {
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
      "TRUNCATE sessions, audit_logs, workspace_invites, channels, workspace_members, users, workspaces CASCADE",
    );
    const keys = await valkey.keys("rl:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  it("changes password with currentPassword check, rejects invalid currentPassword (400), and revokes other sessions when requested", async () => {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "alice@example.com",
        password: "InitialPassword123!",
        displayName: "Alice",
      },
    });
    expect(signupRes.statusCode).toBe(201);
    const { accessToken: tokenA, user } = signupRes.json() as {
      accessToken: string;
      user: { id: string };
    };

    const loginBRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "alice@example.com",
        password: "InitialPassword123!",
      },
    });
    expect(loginBRes.statusCode).toBe(200);
    const { accessToken: tokenB } = loginBRes.json() as { accessToken: string };

    // Wrong current password -> 400 INVALID_CREDENTIALS
    const badRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/change-password",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${tokenA}`,
      },
      payload: {
        currentPassword: "WrongPassword999!",
        newPassword: "UpdatedPassword123!",
        revokeOtherSessions: true,
      },
    });
    expect(badRes.statusCode).toBe(400);
    expect(badRes.json().error.code).toBe("INVALID_CREDENTIALS");

    // Reusing same password -> 400
    const sameRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/change-password",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${tokenA}`,
      },
      payload: {
        currentPassword: "InitialPassword123!",
        newPassword: "InitialPassword123!",
      },
    });
    expect(sameRes.statusCode).toBe(400);

    // Valid change with revokeOtherSessions=true
    const okRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/change-password",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${tokenA}`,
      },
      payload: {
        currentPassword: "InitialPassword123!",
        newPassword: "UpdatedPassword123!",
        revokeOtherSessions: true,
      },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json()).toEqual({
      ok: true,
      message: "Password updated successfully",
    });

    // Current session stays valid
    const meARes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(meARes.statusCode).toBe(200);

    // Other session was revoked immediately
    const meBRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(meBRes.statusCode).toBe(401);

    // Old password rejected, new password succeeds
    const oldLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "alice@example.com", password: "InitialPassword123!" },
    });
    expect(oldLogin.statusCode).toBe(401);

    const newLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "alice@example.com", password: "UpdatedPassword123!" },
    });
    expect(newLogin.statusCode).toBe(200);
    const { accessToken: tokenC } = newLogin.json() as { accessToken: string };

    // Change again with revokeOtherSessions=false keeps tokenA alive
    const keepRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/change-password",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${tokenC}`,
      },
      payload: {
        currentPassword: "UpdatedPassword123!",
        newPassword: "ThirdPassword123!",
        revokeOtherSessions: false,
      },
    });
    expect(keepRes.statusCode).toBe(200);

    const meAStillValid = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${tokenA}` },
    });
    expect(meAStillValid.statusCode).toBe(200);

    const auditRes = await adminClient.query(
      "SELECT action FROM audit_logs WHERE actor_id = $1 AND action = 'auth.password_changed'",
      [user.id],
    );
    expect(auditRes.rows).toHaveLength(2);
  });

  it("enforces Admin/Owner RBAC on GET /workspaces/:id/audit-logs, filters by action, and paginates via before cursor", async () => {
    const ownerSignup = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "owner@example.com",
        password: "OwnerPassword123!",
        displayName: "Owner User",
      },
    });
    const { accessToken: ownerToken } = ownerSignup.json() as { accessToken: string };

    const memberSignup = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "member@example.com",
        password: "MemberPassword123!",
        displayName: "Regular Member",
      },
    });
    const { accessToken: memberToken, user: memberUser } = memberSignup.json() as {
      accessToken: string;
      user: { id: string };
    };

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: { name: "Audit Co" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    // Generate invite + redeem by member so audit logs have multiple entries & actor info
    const inviteRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    expect(inviteRes.statusCode).toBe(201);
    const inviteToken = (inviteRes.json() as { invite: { token: string } }).invite.token;

    const redeemRes = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${memberToken}` },
      payload: { token: inviteToken },
    });
    expect(redeemRes.statusCode).toBe(200);

    // Create 2 channels to produce additional audit entries
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: { name: "eng-audit", type: "public" },
    });
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: { name: "sec-audit", type: "private" },
    });

    // Regular member is forbidden (403)
    const memberDenied = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/audit-logs`,
      headers: { authorization: `Bearer ${memberToken}` },
    });
    expect(memberDenied.statusCode).toBe(403);

    // Owner paginates limit=2 -> page 1 then before=nextCursor -> page 2
    const page1Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/audit-logs?limit=2`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(page1Res.statusCode).toBe(200);
    const page1 = page1Res.json() as {
      auditLogs: Array<{
        id: string;
        action: string;
        actorId: string | null;
        actorName: string | null;
        actorEmail: string | null;
      }>;
      nextCursor: string | null;
    };
    expect(page1.auditLogs).toHaveLength(2);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/audit-logs?limit=2&before=${page1.nextCursor}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(page2Res.statusCode).toBe(200);
    const page2 = page2Res.json() as typeof page1;
    expect(page2.auditLogs.length).toBeGreaterThan(0);

    const page1Ids = new Set(page1.auditLogs.map((l) => l.id));
    for (const item of page2.auditLogs) {
      expect(page1Ids.has(item.id)).toBe(false);
    }

    // Filter by action=channel.created & actorId
    const filteredRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/audit-logs?action=invite.redeemed&actorId=${memberUser.id}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(filteredRes.statusCode).toBe(200);
    const filtered = filteredRes.json() as typeof page1;
    expect(filtered.auditLogs).toHaveLength(1);
    expect(filtered.auditLogs[0]!.action).toBe("invite.redeemed");
    expect(filtered.auditLogs[0]!.actorName).toBe("Regular Member");
    expect(filtered.auditLogs[0]!.actorEmail).toBe("member@example.com");
  });
});
