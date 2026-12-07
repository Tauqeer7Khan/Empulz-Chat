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
import { purgeExpiredGuestMemberships } from "../workspaces/guest-expiry.js";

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

describe("Phase 15 Domain Governance Integration Tests", () => {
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
      `TRUNCATE
         email_domain_rules,
         invite_allowlist,
         workspace_onboarding_steps,
         user_onboarding_progress,
         member_roles,
         roles,
         channel_members,
         channels,
         workspace_invites,
         workspace_members,
         sessions,
         audit_logs,
         users,
         workspaces
       CASCADE`,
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

  it("Test 1: domain auto-join rule allows verified @acme.com user to auto-join with default role", async () => {
    const owner = await signupWithWorkspace("owner@empulz.test", "Owner");

    // Create a custom role to assign on auto-join
    const roleRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/roles`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { name: "Acme Member", color: "#10b981", permissionsBitwise: "0" },
    });
    expect(roleRes.statusCode).toBe(201);
    const { role } = roleRes.json() as { role: { id: string; name: string } };

    // Add domain rule for acme.com
    const ruleRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/governance/domain-rules`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: {
        domain: "acme.com",
        autoJoinEnabled: true,
        defaultRoleId: role.id,
      },
    });
    expect(ruleRes.statusCode).toBe(200);

    // Sign up & login as verified alice@acme.com
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "alice@acme.com",
        password: "StrongPassword123!",
        displayName: "Alice Acme",
      },
    });
    expect(signupRes.statusCode).toBe(201);
    const { user: aliceUser } = signupRes.json() as { user: { id: string } };

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "alice@acme.com",
        password: "StrongPassword123!",
      },
    });
    expect(loginRes.statusCode).toBe(200);

    // Verify Alice is now a workspace member with the assigned default role
    const membersRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/members`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(membersRes.statusCode).toBe(200);
    const { members } = membersRes.json() as {
      members: Array<{ id: string; customRoles?: Array<{ id: string; name: string }> }>;
    };
    const aliceMember = members.find((m) => m.id === aliceUser.id);
    expect(aliceMember).toBeDefined();
    expect(aliceMember?.customRoles?.some((r) => r.id === role.id)).toBe(true);

    // Verify audit log recorded
    const auditRes = await adminPool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE workspace_id = $1 AND action = 'workspace.member_auto_joined'`,
      [owner.workspaceId],
    );
    expect(auditRes.rows).toHaveLength(1);
  });

  it("Test 2: invite allowlist blocks creating or accepting invites for non-allowlisted emails", async () => {
    const owner = await signupWithWorkspace("owner2@empulz.test", "Owner Two");

    const allowRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/governance/allowlist`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { domainOrEmail: "@allowed.com" },
    });
    expect(allowRes.statusCode).toBe(201);

    // 1. Direct email invite to blocked domain -> 403 INVITE_EMAIL_NOT_ALLOWLISTED
    const blockedEmailInv = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/invites`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { email: "outsider@blocked.com", role: "member" },
    });
    expect(blockedEmailInv.statusCode).toBe(403);
    expect(blockedEmailInv.json().error.code).toBe("INVITE_EMAIL_NOT_ALLOWLISTED");

    // 2. Link invite accepted by blocked user -> 403 INVITE_EMAIL_NOT_ALLOWLISTED
    const linkInv = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/invites`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { maxUses: 5, expiresInHours: 24 },
    });
    expect(linkInv.statusCode).toBe(201);
    const { invite } = linkInv.json() as { invite: { token: string } };

    const outsiderSignup = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "outsider@blocked.com",
        password: "StrongPassword123!",
        displayName: "Outsider",
      },
    });
    expect(outsiderSignup.statusCode).toBe(201);
    const outsiderToken = outsiderSignup.json().accessToken as string;

    const blockedAccept = await app.inject({
      method: "POST",
      url: `/api/v1/invites/${invite.token}/accept`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${outsiderToken}` },
      payload: {},
    });
    expect(blockedAccept.statusCode).toBe(403);
    expect(blockedAccept.json().error.code).toBe("INVITE_EMAIL_NOT_ALLOWLISTED");

    // 3. Allowlisted user can accept
    const allowedSignup = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "bob@allowed.com",
        password: "StrongPassword123!",
        displayName: "Bob Allowed",
      },
    });
    expect(allowedSignup.statusCode).toBe(201);
    const allowedToken = allowedSignup.json().accessToken as string;

    const allowedAccept = await app.inject({
      method: "POST",
      url: `/api/v1/invites/${invite.token}/accept`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${allowedToken}` },
      payload: {},
    });
    expect(allowedAccept.statusCode).toBe(200);
  });

  it("Test 3: expired guest member is purged by purgeExpiredGuestMemberships and loses channel access", async () => {
    const owner = await signupWithWorkspace("owner3@empulz.test", "Owner Three");

    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/invites`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { maxUses: 1, expiresInHours: 24 },
    });
    const { invite } = invRes.json() as { invite: { token: string } };

    const guestSignup = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "guest@partner.com",
        password: "StrongPassword123!",
        displayName: "Guest User",
      },
    });
    const { accessToken: guestToken, user: guestUser } = guestSignup.json() as {
      accessToken: string;
      user: { id: string };
    };

    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/v1/invites/${invite.token}/accept`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${guestToken}` },
      payload: {},
    });
    expect(acceptRes.statusCode).toBe(200);

    // Set guest_expires_at to 1 minute in the past
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const expiryRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${owner.workspaceId}/members/${guestUser.id}/guest-expiry`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.token}` },
      payload: { guestExpiresAt: pastIso },
    });
    expect(expiryRes.statusCode).toBe(200);
    expect(expiryRes.json().member.isGuest).toBe(true);

    // Run purge worker function
    const purgeResult = await purgeExpiredGuestMemberships(runtimePool, valkey);
    expect(purgeResult.revokedCount).toBe(1);

    // Guest now gets 403 when accessing workspace channels
    const channelsRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/channels`,
      headers: { authorization: `Bearer ${guestToken}` },
    });
    expect(channelsRes.statusCode).toBe(403);

    // Verify audit log recorded workspace.guest_expired
    const auditRes = await adminPool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE workspace_id = $1 AND action = 'workspace.guest_expired'`,
      [owner.workspaceId],
    );
    expect(auditRes.rows).toHaveLength(1);
  });
});
