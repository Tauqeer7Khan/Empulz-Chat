import crypto from "node:crypto";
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

describe("Phase 10.2 Role Requests Moderation Queue & Role Mentions Integration Tests", () => {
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
      "TRUNCATE role_requests, member_roles, roles, messages, channel_members, channels, sessions, audit_logs, workspace_invites, workspace_members, users, workspaces CASCADE",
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

  it("handles role request submission, non-admin 403 guards, approve/reject review, and @role mention fan-out", async () => {
    const owner = await signupUser("owner@roles.test", "Owner");
    const alice = await signupUser("alice@roles.test", "Alice");
    const bob = await signupUser("bob@roles.test", "Bob");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "Roles Workspace" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    // Add alice & bob to workspace and #general
    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    const generalId = (
      chRes.json() as { channels: Array<{ id: string; name: string }> }
    ).channels.find((c) => c.name === "general")!.id;

    for (const u of [alice, bob]) {
      await adminClient.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`,
        [workspaceId, u.user.id],
      );
      await adminClient.query(
        `INSERT INTO channel_members (workspace_id, channel_id, user_id) VALUES ($1, $2, $3)`,
        [workspaceId, generalId, u.user.id],
      );
    }

    // Owner creates mentionable role "Backend Team"
    const roleRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/roles`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { name: "Backend Team", color: "#10b981", isMentionable: true },
    });
    expect(roleRes.statusCode).toBe(201);
    const { role } = roleRes.json() as { role: { id: string; name: string } };

    // Alice & Bob submit role requests
    const aliceReqRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/role-requests`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
      payload: { roleId: role.id, reason: "Working on API endpoints" },
    });
    expect(aliceReqRes.statusCode).toBe(201);
    const aliceReqId = (aliceReqRes.json() as { request: { id: string } }).request.id;

    const bobReqRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/role-requests`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${bob.accessToken}` },
      payload: { roleId: role.id, reason: "Want access" },
    });
    expect(bobReqRes.statusCode).toBe(201);
    const bobReqId = (bobReqRes.json() as { request: { id: string } }).request.id;

    // Non-admin cannot list or review role requests (403)
    const nonAdminList = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/role-requests`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    expect(nonAdminList.statusCode).toBe(403);

    const nonAdminReview = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/role-requests/${aliceReqId}/review`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
      payload: { action: "approve" },
    });
    expect(nonAdminReview.statusCode).toBe(403);

    // Owner lists pending requests
    const adminList = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/role-requests?status=pending`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(adminList.statusCode).toBe(200);
    expect((adminList.json() as { items: unknown[] }).items).toHaveLength(2);

    // Owner approves Alice -> assigns member_roles & bumps permissions_version
    const approveRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/role-requests/${aliceReqId}/review`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { action: "approve" },
    });
    expect(approveRes.statusCode).toBe(200);
    expect((approveRes.json() as { request: { status: string } }).request.status).toBe("approved");

    const mrRes = await adminClient.query(
      `SELECT 1 FROM member_roles WHERE workspace_id = $1 AND user_id = $2 AND role_id = $3`,
      [workspaceId, alice.user.id, role.id],
    );
    expect(mrRes.rows.length).toBe(1);

    const permVerRes = await adminClient.query<{ permissions_version: number }>(
      `SELECT permissions_version FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
      [workspaceId, alice.user.id],
    );
    expect(permVerRes.rows[0]!.permissions_version).toBe(2);

    // Owner rejects Bob -> rejected without member_roles row
    const rejectRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/role-requests/${bobReqId}/review`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { action: "reject", reason: "Not in backend team yet" },
    });
    expect(rejectRes.statusCode).toBe(200);
    expect((rejectRes.json() as { request: { status: string } }).request.status).toBe("rejected");

    const bobMrRes = await adminClient.query(
      `SELECT 1 FROM member_roles WHERE workspace_id = $1 AND user_id = $2 AND role_id = $3`,
      [workspaceId, bob.user.id, role.id],
    );
    expect(bobMrRes.rows.length).toBe(0);

    // Role mention @backend-team notifies Alice (role holder) and NOT Bob
    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Paging @backend-team to review PR #42",
      },
    });
    expect(msgRes.statusCode).toBe(201);

    const mentionCountsRes = await adminClient.query<{
      user_id: string;
      unread_mention_count: number;
    }>(`SELECT user_id, unread_mention_count FROM channel_members WHERE channel_id = $1`, [
      generalId,
    ]);
    const aliceCount = mentionCountsRes.rows.find((r) => r.user_id === alice.user.id)!;
    const bobCount = mentionCountsRes.rows.find((r) => r.user_id === bob.user.id)!;
    expect(Number(aliceCount.unread_mention_count)).toBe(1);
    expect(Number(bobCount.unread_mention_count)).toBe(0);
  });
});
