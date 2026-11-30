import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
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

describe("Phase 12.1 Group Direct Messages (MPIM) Integration Tests", () => {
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
    app = await buildApp({
      db: appPool,
      valkey,
      config: testConfig,
    });
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  let ipSeq = 1;
  async function signupUser(name: string) {
    const email = `${name.toLowerCase().replace(/\s+/g, ".")}.${crypto.randomUUID().slice(0, 8)}@test.local`;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      remoteAddress: `127.0.1.${++ipSeq}`,
      headers: { origin: "http://localhost:5173" },
      payload: {
        email,
        password: "StrongPassword123!",
        displayName: name,
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<{ user: { id: string }; accessToken: string }>();
    return { userId: body.user.id, token: body.accessToken };
  }

  async function addMemberToWorkspace(workspaceId: string, userId: string) {
    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role)
       VALUES ($1, $2, 'member')
       ON CONFLICT DO NOTHING`,
      [workspaceId, userId],
    );
  }

  it("creates a Group DM with 3 members, enforces max 9, blocks non-members, adds member with system message, renames, and leaves", async () => {
    const alice = await signupUser("Alice");
    const bob = await signupUser("Bob");
    const charlie = await signupUser("Charlie");
    const dave = await signupUser("Dave");
    const outsider = await signupUser("Outsider");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { authorization: `Bearer ${alice.token}`, origin: "http://localhost:5173" },
      payload: { name: "MPIM Space" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = wsRes.json<{ workspace: { id: string } }>().workspace.id;

    await addMemberToWorkspace(workspaceId, bob.userId);
    await addMemberToWorkspace(workspaceId, charlie.userId);
    await addMemberToWorkspace(workspaceId, dave.userId);
    await addMemberToWorkspace(workspaceId, outsider.userId);

    // 1. Reject > 8 additional members (max 9 total)
    const tooManyIds = Array.from({ length: 9 }, () => crypto.randomUUID());
    const tooManyRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/group-dms`,
      headers: { authorization: `Bearer ${alice.token}`, origin: "http://localhost:5173" },
      payload: { memberIds: tooManyIds },
    });
    expect(tooManyRes.statusCode).toBe(400);

    // 2. Create Group DM with 3 members (Alice + Bob + Charlie)
    const createRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/group-dms`,
      headers: { authorization: `Bearer ${alice.token}`, origin: "http://localhost:5173" },
      payload: {
        memberIds: [bob.userId, charlie.userId],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const createdChannel = createRes.json<{
      channel: {
        id: string;
        type: string;
        isGroupDm: boolean;
        name: string;
        members: Array<{ id: string }>;
      };
    }>().channel;
    expect(createdChannel.type).toBe("dm");
    expect(createdChannel.isGroupDm).toBe(true);
    expect(createdChannel.name).toContain("Alice");
    expect(createdChannel.members).toHaveLength(3);

    // Verify all 3 see it in GET /channels with isGroupDm: true and members
    for (const member of [alice, bob, charlie]) {
      const listRes = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${workspaceId}/channels`,
        headers: { authorization: `Bearer ${member.token}` },
      });
      expect(listRes.statusCode).toBe(200);
      const found = listRes
        .json<{ channels: Array<{ id: string; isGroupDm?: boolean; members?: unknown[] }> }>()
        .channels.find((c) => c.id === createdChannel.id);
      expect(found).toBeDefined();
      expect(found?.isGroupDm).toBe(true);
      expect(found?.members).toHaveLength(3);
    }

    // 3. Non-member cannot read or send messages in Group DM
    const outsiderRead = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${createdChannel.id}/messages`,
      headers: { authorization: `Bearer ${outsider.token}` },
    });
    expect([403, 404]).toContain(outsiderRead.statusCode);

    const outsiderSend = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${createdChannel.id}/messages`,
      headers: { authorization: `Bearer ${outsider.token}`, origin: "http://localhost:5173" },
      payload: { body: "Should be blocked", clientMsgId: crypto.randomUUID() },
    });
    expect([403, 404]).toContain(outsiderSend.statusCode);

    // 4. Add Dave to Group DM and verify system message
    const addRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/group-dms/${createdChannel.id}/members`,
      headers: { authorization: `Bearer ${bob.token}`, origin: "http://localhost:5173" },
      payload: { userId: dave.userId },
    });
    expect(addRes.statusCode).toBe(200);

    const msgsAfterAdd = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${createdChannel.id}/messages`,
      headers: { authorization: `Bearer ${dave.token}` },
    });
    expect(msgsAfterAdd.statusCode).toBe(200);
    const messages = msgsAfterAdd.json<{ messages: Array<{ kind: string; body: string }> }>()
      .messages;
    expect(
      messages.some(
        (m) => m.kind === "system" && m.body.includes(`<@${dave.userId}> was added to the group`),
      ),
    ).toBe(true);

    // 5. Rename Group DM
    const renameRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/group-dms/${createdChannel.id}`,
      headers: { authorization: `Bearer ${charlie.token}`, origin: "http://localhost:5173" },
      payload: { name: "Launch Squad" },
    });
    expect(renameRes.statusCode).toBe(200);
    expect(renameRes.json<{ channel: { name: string } }>().channel.name).toBe("Launch Squad");

    // 6. Leave Group DM and verify member count decreases
    const leaveRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/group-dms/${createdChannel.id}/leave`,
      headers: { authorization: `Bearer ${charlie.token}`, origin: "http://localhost:5173" },
    });
    expect(leaveRes.statusCode).toBe(204);

    const listAfterLeave = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    const updatedGroup = listAfterLeave
      .json<{ channels: Array<{ id: string; members?: unknown[]; name?: string }> }>()
      .channels.find((c) => c.id === createdChannel.id);
    expect(updatedGroup?.name).toBe("Launch Squad");
    expect(updatedGroup?.members).toHaveLength(3);
  });
});
