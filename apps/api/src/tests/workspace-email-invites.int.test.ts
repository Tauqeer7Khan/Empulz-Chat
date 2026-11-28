import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { buildApp } from "../app.js";
import type { EmailDispatcher } from "../auth/email-queue.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { workspaceEventChannel } from "../realtime/events.js";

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

describe("Phase 2.1 Workspace Email Invites Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let subscriber: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;

  const enqueuedJobs: unknown[] = [];
  const mockEmailDispatcher: EmailDispatcher = {
    enqueue: vi.fn(async (payload) => {
      enqueuedJobs.push(payload);
    }),
  };

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testConfig.VALKEY_URL);
    subscriber = new Redis(testConfig.VALKEY_URL);

    app = await buildApp(
      {
        db: appPool,
        valkey,
        config: testConfig,
        emailDispatcher: mockEmailDispatcher,
      },
      { logger: false },
    );
  });

  afterAll(async () => {
    await app.close();
    await subscriber.quit();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    enqueuedJobs.length = 0;
    vi.clearAllMocks();
    await adminClient.query(
      "TRUNCATE sessions, audit_logs, workspace_invites, channel_members, channels, workspace_members, users, workspaces CASCADE",
    );
    const keys = await valkey.keys("rl:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  it("sends email invite, exposes public metadata, accepts into default channels, broadcasts WS event, and rejects duplicate accept", async () => {
    const ownerRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "owner@example.com",
        password: "OwnerPassword123!",
        displayName: "Workspace Owner",
      },
    });
    expect(ownerRes.statusCode).toBe(201);
    const ownerToken = (ownerRes.json() as { accessToken: string }).accessToken;

    const inviteeRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "invitee@example.com",
        password: "InviteePassword123!",
        displayName: "Invitee User",
      },
    });
    expect(inviteeRes.statusCode).toBe(201);
    const inviteeData = inviteeRes.json() as { accessToken: string; user: { id: string } };

    const strangerRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "stranger@example.com",
        password: "StrangerPassword123!",
        displayName: "Stranger User",
      },
    });
    const strangerToken = (strangerRes.json() as { accessToken: string }).accessToken;

    // Create workspace and #random channel
    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: { name: "Acme Phase 2" },
    });
    expect(wsRes.statusCode).toBe(201);
    const ws = (wsRes.json() as { workspace: { id: string; slug: string } }).workspace;

    const randRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: { name: "random", type: "public" },
    });
    expect(randRes.statusCode).toBe(201);
    const randomChannelId = (randRes.json() as { channel: { id: string } }).channel.id;

    // Inviting existing member -> 400 ALREADY_MEMBER
    const alreadyMemberRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/invites`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: { email: "owner@example.com", role: "member" },
    });
    expect(alreadyMemberRes.statusCode).toBe(400);
    expect(alreadyMemberRes.json().error.code).toBe("ALREADY_MEMBER");

    // Admin/Owner sends email invite -> 201 + BullMQ email job enqueued
    const sendRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${ws.id}/invites`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: { email: "Invitee@Example.com", role: "admin" },
    });
    expect(sendRes.statusCode).toBe(201);
    const sendJson = sendRes.json() as {
      ok: boolean;
      invite: { id: string; email: string; role: string; expiresAt: string };
    };
    expect(sendJson.ok).toBe(true);
    expect(sendJson.invite.email).toBe("invitee@example.com");
    expect(sendJson.invite.role).toBe("admin");

    expect(enqueuedJobs).toHaveLength(1);
    const jobPayload = enqueuedJobs[0] as {
      type: string;
      email: string;
      workspaceName: string;
      inviterName: string;
      role: string;
      token: string;
      inviteUrl: string;
    };
    expect(jobPayload).toMatchObject({
      type: "workspace_invite",
      email: "invitee@example.com",
      workspaceName: "Acme Phase 2",
      inviterName: "Workspace Owner",
      role: "admin",
    });
    expect(jobPayload.inviteUrl).toBe(`${testConfig.WEB_ORIGIN}/invite/${jobPayload.token}`);

    // Public inspect returns workspace metadata
    const inspectRes = await app.inject({
      method: "GET",
      url: `/api/v1/invites/${jobPayload.token}`,
    });
    expect(inspectRes.statusCode).toBe(200);
    expect(inspectRes.json()).toEqual({
      workspace: { id: ws.id, name: "Acme Phase 2", slug: ws.slug },
      inviter: { displayName: "Workspace Owner" },
      role: "admin",
      email: "invitee@example.com",
    });

    // Wrong user email -> 403 EMAIL_MISMATCH
    const mismatchRes = await app.inject({
      method: "POST",
      url: `/api/v1/invites/${jobPayload.token}/accept`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${strangerToken}` },
    });
    expect(mismatchRes.statusCode).toBe(403);
    expect(mismatchRes.json().error.code).toBe("EMAIL_MISMATCH");

    // Subscribe to workspace event channel before accepting
    const wsEventChannel = workspaceEventChannel(ws.id);
    await subscriber.subscribe(wsEventChannel);
    const wsEvents: Array<{ type: string; data: unknown }> = [];
    const onMessage = (channel: string, raw: string) => {
      if (channel === wsEventChannel) {
        wsEvents.push(JSON.parse(raw));
      }
    };
    subscriber.on("message", onMessage);

    try {
      const acceptRes = await app.inject({
        method: "POST",
        url: `/api/v1/invites/${jobPayload.token}/accept`,
        headers: {
          origin: testConfig.WEB_ORIGIN,
          authorization: `Bearer ${inviteeData.accessToken}`,
        },
      });
      expect(acceptRes.statusCode).toBe(200);
      expect(acceptRes.json()).toEqual({
        ok: true,
        workspaceId: ws.id,
        workspaceSlug: ws.slug,
      });

      await new Promise((r) => setTimeout(r, 50));
      expect(wsEvents.some((e) => e.type === "workspace.member_added")).toBe(true);
    } finally {
      subscriber.off("message", onMessage);
      await subscriber.unsubscribe(wsEventChannel);
    }

    // Invitee now has role 'admin' and joined both #general and #random
    const memberDb = await adminClient.query(
      `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
      [ws.id, inviteeData.user.id],
    );
    expect(memberDb.rows[0]?.role).toBe("admin");

    const channelsJoinedDb = await adminClient.query(
      `SELECT c.name FROM channel_members cm
       JOIN channels c ON c.id = cm.channel_id
       WHERE cm.workspace_id = $1 AND cm.user_id = $2
       ORDER BY c.name ASC`,
      [ws.id, inviteeData.user.id],
    );
    expect(channelsJoinedDb.rows.map((r) => r.name)).toEqual(["general", "random"]);
    expect(randomChannelId).toBeTruthy();

    // Duplicate accept fails with 400 INVITE_ALREADY_ACCEPTED, and inspect returns 404
    const dupAcceptRes = await app.inject({
      method: "POST",
      url: `/api/v1/invites/${jobPayload.token}/accept`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${inviteeData.accessToken}`,
      },
    });
    expect(dupAcceptRes.statusCode).toBe(400);
    expect(dupAcceptRes.json().error.code).toBe("INVITE_ALREADY_ACCEPTED");

    const afterInspectRes = await app.inject({
      method: "GET",
      url: `/api/v1/invites/${jobPayload.token}`,
    });
    expect(afterInspectRes.statusCode).toBe(404);
  });
});
