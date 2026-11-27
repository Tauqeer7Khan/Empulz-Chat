import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
import { signAccessToken } from "../auth/jwt.js";
import { withTenantContext, withInviteLookup } from "../security/rls-context.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

describe("Workspaces, Invites & Roles Integration Tests (DC-2a)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: FastifyInstance;
  const baseConfig = getConfig();
  const config = { ...baseConfig, VALKEY_URL: testValkeyUrl };

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(config.VALKEY_URL);

    app = await buildApp({ db: appPool, valkey, config }, { logger: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE workspaces, users, workspace_members, audit_logs, sessions, workspace_invites CASCADE",
    );
    // Flush rate limits in test valkey
    const keys = await valkey.keys("rl:invite_redeem:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  function authed(token?: string, extra?: Record<string, string>, hasBody = false) {
    return {
      origin: config.WEB_ORIGIN,
      ...(hasBody ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...extra,
    };
  }

  async function createTestUser(email: string, displayName = "Test User") {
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
    return { userId, sessionId, token };
  }

  // 1. create -> creator is owner
  it("create -> creator is owner", async () => {
    const user = await createTestUser("creator@example.com", "Creator");

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(user.token, undefined, true),
      payload: { name: "Acme Corp" },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.workspace).toBeDefined();
    expect(body.workspace.name).toBe("Acme Corp");
    expect(body.workspace.role).toBe("owner");
    expect(body.workspace.id).toBeDefined();

    // Verify in DB under admin client
    const memberRes = await adminClient.query(
      `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
      [body.workspace.id, user.userId],
    );
    expect(memberRes.rows[0]?.role).toBe("owner");

    // Verify audit log
    const auditRes = await adminClient.query(
      `SELECT action, workspace_id, actor_id FROM audit_logs WHERE workspace_id = $1`,
      [body.workspace.id],
    );
    expect(auditRes.rows[0]?.action).toBe("workspace.created");
    expect(auditRes.rows[0]?.actor_id).toBe(user.userId);
  });

  // 2. non-member GET workspace -> 403
  it("non-member GET workspace -> 403", async () => {
    const owner = await createTestUser("owner-ws@example.com", "Owner");
    const otherUser = await createTestUser("other-ws@example.com", "Other");

    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "Private Workspace" },
    });
    const workspaceId = createRes.json().workspace.id;

    // Non-member attempts GET
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}`,
      headers: authed(otherUser.token),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
  });

  // 3. nonexistent id -> same 403
  it("nonexistent id -> same 403", async () => {
    const user = await createTestUser("random-user@example.com");
    const fakeId = "01936b80-0000-7000-8000-999999999999";

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${fakeId}`,
      headers: authed(user.token),
    });

    // Identical 403 response: zero existence leak
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
  });

  // 4. header/query/body workspace override ignored
  it("header/query/body workspace override ignored", async () => {
    const user = await createTestUser("override-tester@example.com");
    const fakeId = "01936b80-0000-7000-8000-111111111111";

    // 1. Proving body.workspaceId is ignored during workspace creation
    const createResA = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(user.token, undefined, true),
      payload: { name: "Workspace A", workspaceId: fakeId },
    });
    expect(createResA.statusCode).toBe(201);
    const wsA = createResA.json().workspace.id;
    expect(wsA).not.toBe(fakeId);

    const createResB = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(user.token, undefined, true),
      payload: { name: "Workspace B" },
    });
    const wsB = createResB.json().workspace.id;

    // 2. Proving X-Workspace-Id header and ?workspaceId= query are ignored on GET
    const getRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsA}?workspaceId=${wsB}`,
      headers: authed(user.token, { "x-workspace-id": wsB }),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json().workspace.id).toBe(wsA);
    expect(getRes.json().workspace.id).not.toBe(wsB);

    // 3. Proving X-Workspace-Id, query, and body.workspaceId are ignored on invite creation
    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/invites?workspaceId=${wsB}`,
      headers: authed(user.token, { "x-workspace-id": wsB }, true),
      payload: {
        workspaceId: wsB,
        expiresInHours: 24,
      },
    });

    expect(invRes.statusCode).toBe(201);
    const inviteId = invRes.json().invite.id;

    // Check DB: invite was strictly bound to wsA, completely ignoring wsB
    const checkDb = await adminClient.query(
      `SELECT workspace_id FROM workspace_invites WHERE id = $1`,
      [inviteId],
    );
    expect(checkDb.rows[0]?.workspace_id).toBe(wsA);
    expect(checkDb.rows[0]?.workspace_id).not.toBe(wsB);
  });

  // 5. user A listing memberships never sees B's rows (also at SQL level under user ctx)
  it("user A listing memberships never sees B's rows (also at SQL level under user ctx)", async () => {
    const userA = await createTestUser("user-a@example.com");
    const userB = await createTestUser("user-b@example.com");

    const wsARes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(userA.token, undefined, true),
      payload: { name: "Workspace A" },
    });
    const wsA = wsARes.json().workspace.id;

    const wsBRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(userB.token, undefined, true),
      payload: { name: "Workspace B" },
    });
    const wsB = wsBRes.json().workspace.id;

    // API level
    const listResA = await app.inject({
      method: "GET",
      url: "/api/v1/workspaces",
      headers: authed(userA.token),
    });
    const listA = listResA.json().workspaces;
    expect(listA.length).toBe(1);
    expect(listA[0].id).toBe(wsA);

    // SQL level under user A's tenant context
    await withTenantContext(appPool, { userId: userA.userId }, async (_tx, client) => {
      const res = await client.query("SELECT workspace_id FROM workspace_members");
      expect(res.rows.length).toBe(1);
      expect(res.rows[0].workspace_id).toBe(wsA);
      expect(res.rows[0].workspace_id).not.toBe(wsB);
    });
  });

  // 6. member cannot create invite (403)
  it("member cannot create invite (403)", async () => {
    const owner = await createTestUser("ws-owner@example.com");
    const member = await createTestUser("regular-member@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "Invites Workspace" },
    });
    const workspaceId = wsRes.json().workspace.id;

    // Add member with 'member' role
    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'member', now())`,
      [workspaceId, member.userId],
    );

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(member.token, undefined, true),
      payload: { expiresInHours: 48 },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
  });

  // 7. invite: happy path
  it("invite: happy path", async () => {
    const owner = await createTestUser("owner-happy@example.com");
    const joiner = await createTestUser("joiner-happy@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "Happy Path WS" },
    });
    const workspaceId = wsRes.json().workspace.id;

    // Create invite as owner
    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, undefined, true),
      payload: { maxUses: 5, expiresInHours: 24 },
    });

    expect(invRes.statusCode).toBe(201);
    const rawToken = invRes.json().invite.token;
    expect(typeof rawToken).toBe("string");

    // Joiner redeems invite
    const redeemRes = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(joiner.token, undefined, true),
      payload: { token: rawToken },
    });

    expect(redeemRes.statusCode).toBe(200);
    expect(redeemRes.json().workspaceId).toBe(workspaceId);

    // Verify joiner is now a member with role 'member'
    const memberRes = await adminClient.query(
      `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
      [workspaceId, joiner.userId],
    );
    expect(memberRes.rows[0]?.role).toBe("member");

    // Verify use_count incremented
    const invDb = await adminClient.query(`SELECT use_count FROM workspace_invites WHERE id = $1`, [
      invRes.json().invite.id,
    ]);
    expect(invDb.rows[0]?.use_count).toBe(1);

    // Verify audit log
    const auditRes = await adminClient.query(
      `SELECT action, actor_id FROM audit_logs WHERE workspace_id = $1 AND action = 'invite.redeemed'`,
      [workspaceId],
    );
    expect(auditRes.rows[0]?.actor_id).toBe(joiner.userId);
  });

  // 8. invite: expired
  it("invite: expired", async () => {
    const owner = await createTestUser("owner-expired@example.com");
    const joiner = await createTestUser("joiner-expired@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "Expired WS" },
    });
    const workspaceId = wsRes.json().workspace.id;

    const rawToken = "expired-token-123";
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

    // Insert expired invite (expired 1 hour ago)
    await adminClient.query(
      `INSERT INTO workspace_invites (workspace_id, token_hash, created_by, expires_at, max_uses, created_at)
       VALUES ($1, $2, $3, now() - interval '1 hour', 5, now())`,
      [workspaceId, tokenHash, owner.userId],
    );

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(joiner.token, undefined, true),
      payload: { token: rawToken },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("NOT_FOUND");
  });

  // 9. invite: revoked
  it("invite: revoked", async () => {
    const owner = await createTestUser("owner-revoked@example.com");
    const joiner = await createTestUser("joiner-revoked@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "Revoked WS" },
    });
    const workspaceId = wsRes.json().workspace.id;

    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, undefined, true),
      payload: { expiresInHours: 24 },
    });
    const inviteId = invRes.json().invite.id;
    const rawToken = invRes.json().invite.token;

    // Owner revokes invite
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/invites/${inviteId}`,
      headers: authed(owner.token),
    });
    expect(delRes.statusCode).toBe(200);

    // Joiner attempts redeem -> 404
    const redeemRes = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(joiner.token, undefined, true),
      payload: { token: rawToken },
    });

    expect(redeemRes.statusCode).toBe(404);
    expect(redeemRes.json().error.code).toBe("NOT_FOUND");
  });

  // 10. invite: max_uses exhausted
  it("invite: max_uses exhausted", async () => {
    const owner = await createTestUser("owner-exhausted@example.com");
    const joiner1 = await createTestUser("joiner1-ex@example.com");
    const joiner2 = await createTestUser("joiner2-ex@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "Max Uses WS" },
    });
    const workspaceId = wsRes.json().workspace.id;

    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, undefined, true),
      payload: { maxUses: 1, expiresInHours: 24 },
    });
    const rawToken = invRes.json().invite.token;

    // Joiner 1 redeems -> 200
    const res1 = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(joiner1.token, undefined, true),
      payload: { token: rawToken },
    });
    expect(res1.statusCode).toBe(200);

    // Joiner 2 redeems -> 404
    const res2 = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(joiner2.token, undefined, true),
      payload: { token: rawToken },
    });
    expect(res2.statusCode).toBe(404);
    expect(res2.json().error.code).toBe("NOT_FOUND");
  });

  // 11. invite: same user twice (idempotent)
  it("invite: same user twice (idempotent)", async () => {
    const owner = await createTestUser("owner-idem@example.com");
    const joiner = await createTestUser("joiner-idem@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "Idempotent WS" },
    });
    const workspaceId = wsRes.json().workspace.id;

    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, undefined, true),
      payload: { maxUses: 10, expiresInHours: 24 },
    });
    const rawToken = invRes.json().invite.token;

    // First redemption
    const res1 = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(joiner.token, undefined, true),
      payload: { token: rawToken },
    });
    expect(res1.statusCode).toBe(200);

    // Second redemption by same user
    const res2 = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(joiner.token, undefined, true),
      payload: { token: rawToken },
    });
    expect(res2.statusCode).toBe(200);
    expect(res2.json().workspaceId).toBe(workspaceId);

    // Use count must be exactly 1, not 2
    const invDb = await adminClient.query(`SELECT use_count FROM workspace_invites WHERE id = $1`, [
      invRes.json().invite.id,
    ]);
    expect(invDb.rows[0]?.use_count).toBe(1);
  });

  // 12. invite: token stored hashed only (no plaintext in DB)
  it("invite: token stored hashed only (no plaintext in DB)", async () => {
    const owner = await createTestUser("owner-hashcheck@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "Hash Check WS" },
    });
    const workspaceId = wsRes.json().workspace.id;

    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, undefined, true),
      payload: { expiresInHours: 24 },
    });
    const rawToken = invRes.json().invite.token;

    // Check DB for rawToken
    const searchRes = await adminClient.query(
      `SELECT * FROM workspace_invites WHERE token_hash LIKE $1`,
      [`%${rawToken}%`],
    );
    expect(searchRes.rows.length).toBe(0);

    // Check token_hash is exact sha256
    const expectedHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const rowRes = await adminClient.query(
      `SELECT token_hash FROM workspace_invites WHERE id = $1`,
      [invRes.json().invite.id],
    );
    expect(rowRes.rows[0]?.token_hash).toBe(expectedHash);
  });

  // 13. invite GUC lookup: with GUC returns exactly 1 row, without GUC returns 0, wrong hash returns 0
  it("invite GUC lookup: with GUC returns exactly 1 row, without GUC returns 0, wrong hash returns 0", async () => {
    const owner = await createTestUser("owner-guctest@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "GUC Test WS" },
    });
    const workspaceId = wsRes.json().workspace.id;

    const rawToken = "my-secret-test-token-1234";
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
    const wrongHash = crypto.createHash("sha256").update("invalid-hash").digest("hex");

    await adminClient.query(
      `INSERT INTO workspace_invites (workspace_id, token_hash, created_by, expires_at, max_uses, created_at)
       VALUES ($1, $2, $3, now() + interval '24 hours', 5, now())`,
      [workspaceId, tokenHash, owner.userId],
    );

    // 1. With correct GUC -> exactly 1 row
    const lookupRow = await withInviteLookup(appPool, tokenHash, async (_tx, client) => {
      const res = await client.query("SELECT * FROM workspace_invites");
      return res.rows;
    });
    expect(lookupRow.length).toBe(1);
    expect(lookupRow[0].token_hash).toBe(tokenHash);

    // 2. Without GUC -> 0 rows
    const noGucRow = await withTenantContext(appPool, {}, async (_tx, client) => {
      const res = await client.query("SELECT * FROM workspace_invites");
      return res.rows;
    });
    expect(noGucRow.length).toBe(0);

    // 3. With wrong hash -> 0 rows
    const wrongGucRow = await withInviteLookup(appPool, wrongHash, async (_tx, client) => {
      const res = await client.query("SELECT * FROM workspace_invites");
      return res.rows;
    });
    expect(wrongGucRow.length).toBe(0);
  });

  // 14. admin cannot remove owner
  it("admin cannot remove owner", async () => {
    const owner = await createTestUser("owner-hier@example.com");
    const admin = await createTestUser("admin-hier@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "Hierarchy WS" },
    });
    const workspaceId = wsRes.json().workspace.id;

    // Add admin
    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'admin', now())`,
      [workspaceId, admin.userId],
    );

    // Admin attempts to remove owner -> 403
    const res = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/members/${owner.userId}`,
      headers: authed(admin.token),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
  });

  // 15. admin cannot remove another admin
  it("admin cannot remove another admin", async () => {
    const owner = await createTestUser("owner-peer@example.com");
    const admin1 = await createTestUser("admin1-peer@example.com");
    const admin2 = await createTestUser("admin2-peer@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "Peer Admins WS" },
    });
    const workspaceId = wsRes.json().workspace.id;

    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'admin', now()), ($1, $3, 'admin', now())`,
      [workspaceId, admin1.userId, admin2.userId],
    );

    // Admin 1 attempts to remove Admin 2 -> 403
    const res = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/members/${admin2.userId}`,
      headers: authed(admin1.token),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
  });

  // 16. last owner cannot leave/demote
  it("last owner cannot leave/demote", async () => {
    const owner = await createTestUser("sole-owner@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "Sole Owner WS" },
    });
    const workspaceId = wsRes.json().workspace.id;

    // 1. Last owner attempts to demote self
    const demoteRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/members/${owner.userId}`,
      headers: authed(owner.token, undefined, true),
      payload: { role: "member" },
    });

    expect(demoteRes.statusCode).toBe(400);
    expect(demoteRes.json().error.code).toBe("CANNOT_DEMOTE_LAST_OWNER");

    // 2. Last owner attempts to leave
    const leaveRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/members/me`,
      headers: authed(owner.token),
    });

    expect(leaveRes.statusCode).toBe(400);
    expect(leaveRes.json().error.code).toBe("CANNOT_LEAVE_AS_LAST_OWNER");
  });

  // 17. role change only by owner
  it("role change only by owner", async () => {
    const owner = await createTestUser("owner-rolechange@example.com");
    const admin = await createTestUser("admin-rolechange@example.com");
    const member = await createTestUser("member-rolechange@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "Role Change WS" },
    });
    const workspaceId = wsRes.json().workspace.id;

    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'admin', now()), ($1, $3, 'member', now())`,
      [workspaceId, admin.userId, member.userId],
    );

    // Admin attempts role change -> 403
    const adminAttempt = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/members/${member.userId}`,
      headers: authed(admin.token, undefined, true),
      payload: { role: "admin" },
    });
    expect(adminAttempt.statusCode).toBe(403);

    // Owner role change -> 200
    const ownerSuccess = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/members/${member.userId}`,
      headers: authed(owner.token, undefined, true),
      payload: { role: "admin" },
    });
    expect(ownerSuccess.statusCode).toBe(200);
    expect(ownerSuccess.json().member.role).toBe("admin");

    // Check DB
    const dbRole = await adminClient.query(
      `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
      [workspaceId, member.userId],
    );
    expect(dbRole.rows[0]?.role).toBe("admin");
  });

  // 18. Pub/Sub publish on remove (subscribe in test)
  it("Pub/Sub publish on remove (subscribe in test)", async () => {
    const owner = await createTestUser("owner-pubsub@example.com");
    const member = await createTestUser("member-pubsub@example.com");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, undefined, true),
      payload: { name: "PubSub WS" },
    });
    const workspaceId = wsRes.json().workspace.id;

    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'member', now())`,
      [workspaceId, member.userId],
    );

    // Setup subscriber
    const subClient = new Redis(config.VALKEY_URL);
    await subClient.subscribe("ctrl:membership");

    const messagePromise = new Promise<{ type: string; workspaceId: string; userId: string }>(
      (resolve) => {
        subClient.on("message", (channel, message) => {
          if (channel === "ctrl:membership") {
            resolve(JSON.parse(message));
          }
        });
      },
    );

    // Owner removes member
    const removeRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/members/${member.userId}`,
      headers: authed(owner.token),
    });
    expect(removeRes.statusCode).toBe(200);

    const received = await messagePromise;
    expect(received).toEqual({
      type: "member.removed",
      workspaceId,
      userId: member.userId,
    });

    await subClient.unsubscribe("ctrl:membership");
    await subClient.quit();
  });

  // 19. rate limit 429 on redeem
  it("rate limit 429 on redeem", async () => {
    const user = await createTestUser("ratelimit-redeem@example.com");

    // Limit is 20 per hour. Send 20 requests:
    for (let i = 0; i < 20; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/invites/redeem",
        headers: authed(user.token, undefined, true),
        payload: { token: `attempt-${i}` },
      });
      // Invalid tokens return 404
      expect(res.statusCode).toBe(404);
    }

    // 21st request must trigger 429
    const blockedRes = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(user.token, undefined, true),
      payload: { token: "attempt-21" },
    });

    expect(blockedRes.statusCode).toBe(429);
    expect(blockedRes.json().error.code).toBe("TOO_MANY_REQUESTS");
    expect(blockedRes.headers["retry-after"]).toBeDefined();
    expect(blockedRes.headers["x-ratelimit-limit"]).toBe("20");
    expect(blockedRes.headers["x-ratelimit-remaining"]).toBe("0");
  });
});
