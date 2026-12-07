import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { formatPermissionBits, Permissions } from "@empulz/shared";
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

describe("Message Forwarding & Rich Quote Cards Integration Tests", () => {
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
      "TRUNCATE messages, channels, workspace_members, sessions, audit_logs, users, workspaces CASCADE",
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

  it("forwards messages across public channels with original author attribution", async () => {
    const alice = await signupWithWorkspace("fwd-alice@empulz.test", "Alice");

    const chListRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    const sourceChannel = (chListRes.json() as { channels: Array<{ id: string; name: string }> })
      .channels[0]!;

    const createTargetRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: { name: "announcements-fwd", type: "public" },
    });
    expect(createTargetRes.statusCode).toBe(201);
    const targetChannelId = (createTargetRes.json() as { channel: { id: string } }).channel.id;

    const sendRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${sourceChannel.id}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Deploying WebSocket gateway v2 today at 5 PM.",
      },
    });
    expect(sendRes.statusCode).toBe(201);
    const sourceMsgId = (sendRes.json() as { message: { id: string } }).message.id;

    const fwdRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/messages/${sourceMsgId}/forward`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: {
        targetChannelId,
        comment: "Take a look at this",
      },
    });
    expect(fwdRes.statusCode).toBe(201);
    const fwdMsg = (
      fwdRes.json() as {
        message: {
          body: string;
          forwardedFromMessageId: string;
          forwardedFrom: {
            messageId: string;
            channelId: string;
            channelName: string;
            authorId: string;
            authorName: string;
            originalSnippet: string;
          };
        };
      }
    ).message;

    expect(fwdMsg.body).toBe("Take a look at this");
    expect(fwdMsg.forwardedFromMessageId).toBe(sourceMsgId);
    expect(fwdMsg.forwardedFrom).toMatchObject({
      messageId: sourceMsgId,
      channelId: sourceChannel.id,
      channelName: sourceChannel.name,
      authorId: alice.userId,
      authorName: "Alice",
      originalSnippet: "Deploying WebSocket gateway v2 today at 5 PM.",
    });
  });

  it("enforces source VIEW_CHANNEL, target SEND_MESSAGES, and rejects forwarding one-time secrets", async () => {
    const alice = await signupWithWorkspace("fwd-auth-alice@empulz.test", "Alice");
    const bob = await signupAndJoin(
      "fwd-auth-bob@empulz.test",
      "Bob",
      alice.token,
      alice.workspaceId,
    );

    const chListRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    const publicChannelId = (chListRes.json() as { channels: Array<{ id: string }> }).channels[0]!
      .id;

    // Join Bob to publicChannelId
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${publicChannelId}/join`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${bob.token}` },
      payload: {},
    });

    // Alice creates a private channel Bob is NOT in
    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: { name: "secret-exec", type: "private" },
    });
    expect(privRes.statusCode).toBe(201);
    const privateChannelId = (privRes.json() as { channel: { id: string } }).channel.id;

    const privMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${privateChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Confidential board notes" },
    });
    expect(privMsgRes.statusCode).toBe(201);
    const privMsgId = (privMsgRes.json() as { message: { id: string } }).message.id;

    // 1. Bob lacks VIEW_CHANNEL in privateChannelId -> rejected (403/404)
    const bobFwdPrivRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/messages/${privMsgId}/forward`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${bob.token}` },
      payload: { targetChannelId: publicChannelId },
    });
    expect([403, 404]).toContain(bobFwdPrivRes.statusCode);

    // 2. Alice creates a public channel and denies SEND_MESSAGES for Bob via channel permissions
    const roChannelRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: { name: "read-only-target", type: "public" },
    });
    expect(roChannelRes.statusCode).toBe(201);
    const roChannelId = (roChannelRes.json() as { channel: { id: string } }).channel.id;

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${roChannelId}/join`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${bob.token}` },
      payload: {},
    });

    const owRes = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${roChannelId}/permissions`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: {
        targetType: "user",
        targetId: bob.userId,
        allowPermissions: "0",
        denyPermissions: formatPermissionBits(Permissions.SEND_MESSAGES),
      },
    });
    expect(owRes.statusCode).toBe(200);

    const pubMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${publicChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Public message" },
    });
    const pubMsgId = (pubMsgRes.json() as { message: { id: string } }).message.id;

    const bobFwdRoRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/messages/${pubMsgId}/forward`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${bob.token}` },
      payload: { targetChannelId: roChannelId },
    });
    expect(bobFwdRoRes.statusCode).toBe(403);

    // 3. Reject forwarding one-time secret messages (400 CANNOT_FORWARD_EPHEMERAL)
    const secretMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/channels/${publicChannelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Burn after reading",
        isOneTimeView: true,
      },
    });
    expect(secretMsgRes.statusCode).toBe(201);
    const secretMsgId = (secretMsgRes.json() as { message: { id: string } }).message.id;

    const fwdSecretRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${alice.workspaceId}/messages/${secretMsgId}/forward`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.token}` },
      payload: { targetChannelId: roChannelId },
    });
    expect(fwdSecretRes.statusCode).toBe(400);
    expect(fwdSecretRes.json().error.code).toBe("CANNOT_FORWARD_EPHEMERAL");
  });
});
