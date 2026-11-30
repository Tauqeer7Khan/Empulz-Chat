import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { EMPTY_CANVAS_CONTENT, CANVAS_MAX_TEXT_LENGTH } from "@empulz/shared";
import { buildApp } from "../app.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { withTenantContext } from "../security/rls-context.js";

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

describe("Phase 13.1 Channel Canvas Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let ipSeq = 1;

  function nextIp(): string {
    ipSeq += 1;
    return `10.28.0.${ipSeq}`;
  }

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
      "TRUNCATE canvas_versions, channel_canvases, messages, channel_members, channels, sessions, audit_logs, workspace_invites, workspace_members, users, workspaces CASCADE",
    );
    const rlKeys = await valkey.keys("rl:*");
    if (rlKeys.length > 0) {
      await valkey.del(...rlKeys);
    }
  });

  async function signupUser(name: string) {
    const email = `${name.toLowerCase().replace(/\s+/g, ".")}.${crypto.randomUUID().slice(0, 8)}@canvas.test`;
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email, password: "StrongPassword123!", displayName: name },
    });
    expect(res.statusCode).toBe(201);
    return res.json<{ accessToken: string; user: { id: string } }>();
  }

  async function createWorkspaceWithGeneral(token: string, name = "Canvas Org") {
    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: { name },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = wsRes.json<{ workspace: { id: string } }>().workspace.id;

    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${token}` },
    });
    expect(chRes.statusCode).toBe(200);
    const generalId = chRes
      .json<{ channels: Array<{ id: string; name: string }> }>()
      .channels.find((c) => c.name === "general")!.id;
    return { workspaceId, generalId };
  }

  async function addWorkspaceMember(
    workspaceId: string,
    userId: string,
    role: "member" | "admin" = "member",
  ) {
    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)`,
      [workspaceId, userId, role],
    );
  }

  async function addChannelMember(workspaceId: string, channelId: string, userId: string) {
    await adminClient.query(
      `INSERT INTO channel_members (workspace_id, channel_id, user_id) VALUES ($1, $2, $3)`,
      [workspaceId, channelId, userId],
    );
  }

  it("returns default empty canvas v0, creates/updates with optimistic concurrency, detects conflicts, and paginates history", async () => {
    const alice = await signupUser("Alice");
    const { workspaceId, generalId } = await createWorkspaceWithGeneral(alice.accessToken);
    const token = alice.accessToken;

    // GET with no canvas -> version 0 + empty content
    const emptyGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${token}` },
    });
    expect(emptyGet.statusCode).toBe(200);
    expect(emptyGet.json()).toEqual({
      canvas: {
        channelId: generalId,
        content: EMPTY_CANVAS_CONTENT,
        version: 0,
        updatedBy: null,
        updatedAt: null,
      },
    });

    const emptyHist = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas/history`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${token}` },
    });
    expect(emptyHist.statusCode).toBe(200);
    expect(emptyHist.json()).toEqual({ items: [], nextCursor: null });

    // First PUT (expectedVersion 0 -> version 1)
    const secretText = "Canvas top-secret onboarding text";
    const put1 = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        content: { format: "markdown-lite", text: secretText },
        expectedVersion: 0,
      },
    });
    expect(put1.statusCode).toBe(200);
    expect(put1.json<{ canvas: { version: number; updatedBy: string } }>().canvas.version).toBe(1);
    expect(put1.json<{ canvas: { updatedBy: string } }>().canvas.updatedBy).toBe(alice.user.id);

    // PUT expectedVersion 0 when canvas already exists -> 409 VERSION_CONFLICT
    const dupCreate = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        content: { format: "markdown-lite", text: "Overwrite attempt" },
        expectedVersion: 0,
      },
    });
    expect(dupCreate.statusCode).toBe(409);
    expect(
      dupCreate.json<{ error: { code: string; currentVersion: number } }>().error,
    ).toMatchObject({
      code: "VERSION_CONFLICT",
      currentVersion: 1,
    });

    // Second PUT (expectedVersion 1 -> version 2)
    const put2 = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        content: { format: "markdown-lite", text: "Second version text" },
        expectedVersion: 1,
      },
    });
    expect(put2.statusCode).toBe(200);
    expect(put2.json<{ canvas: { version: number } }>().canvas.version).toBe(2);

    // Stale expectedVersion (1 when current is 2) -> 409 VERSION_CONFLICT
    const stalePut = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        content: { format: "markdown-lite", text: "Stale update" },
        expectedVersion: 1,
      },
    });
    expect(stalePut.statusCode).toBe(409);
    expect(
      stalePut.json<{ error: { code: string; currentVersion: number } }>().error,
    ).toMatchObject({
      code: "VERSION_CONFLICT",
      currentVersion: 2,
    });

    // Audit log row canvas.updated exists and does NOT contain canvas text
    const auditRes = await adminClient.query<{ action: string; metadata: Record<string, unknown> }>(
      `SELECT action, metadata FROM audit_logs
       WHERE workspace_id = $1 AND action = 'canvas.updated'
       ORDER BY id ASC`,
      [workspaceId],
    );
    expect(auditRes.rows).toHaveLength(2);
    expect(auditRes.rows[0]!.metadata).toEqual({ channelId: generalId, version: 1 });
    expect(JSON.stringify(auditRes.rows)).not.toContain(secretText);
    expect(JSON.stringify(auditRes.rows)).not.toContain("Second version text");

    // History returns newest-first & keyset pagination with limit=1 walks all pages without duplicates
    const seenIds = new Set<string>();
    const seenVersions: number[] = [];
    let cursor: string | null = null;
    do {
      const url: string = cursor
        ? `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas/history?limit=1&cursor=${cursor}`
        : `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas/history?limit=1`;
      const pageRes = await app.inject({
        method: "GET",
        url,
        remoteAddress: nextIp(),
        headers: { authorization: `Bearer ${token}` },
      });
      expect(pageRes.statusCode).toBe(200);
      const body = pageRes.json() as {
        items: Array<{ id: string; version: number }>;
        nextCursor: string | null;
      };
      expect(body.items).toHaveLength(1);
      const item = body.items[0]!;
      expect(seenIds.has(item.id)).toBe(false);
      seenIds.add(item.id);
      seenVersions.push(item.version);
      cursor = body.nextCursor;
    } while (cursor !== null);
    expect(seenVersions).toEqual([2, 1]);
  });

  it("resolves concurrent create and update races cleanly (exactly one 200 and one 409)", async () => {
    const alice = await signupUser("RaceAlice");
    const bob = await signupUser("RaceBob");
    const { workspaceId, generalId } = await createWorkspaceWithGeneral(
      alice.accessToken,
      "Race Org",
    );
    await addWorkspaceMember(workspaceId, bob.user.id, "member");
    await addChannelMember(workspaceId, generalId, bob.user.id);

    // Concurrent create race (both expectedVersion: 0)
    const createRace = await Promise.all([
      app.inject({
        method: "PUT",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
        remoteAddress: nextIp(),
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
        payload: { content: { format: "markdown-lite", text: "Alice create" }, expectedVersion: 0 },
      }),
      app.inject({
        method: "PUT",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
        remoteAddress: nextIp(),
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${bob.accessToken}` },
        payload: { content: { format: "markdown-lite", text: "Bob create" }, expectedVersion: 0 },
      }),
    ]);
    const createStatuses = createRace.map((r) => r.statusCode).sort((a, b) => a - b);
    expect(createStatuses).toEqual([200, 409]);

    // Concurrent update race (both expectedVersion: 1)
    const updateRace = await Promise.all([
      app.inject({
        method: "PUT",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
        remoteAddress: nextIp(),
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
        payload: { content: { format: "markdown-lite", text: "Alice update" }, expectedVersion: 1 },
      }),
      app.inject({
        method: "PUT",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
        remoteAddress: nextIp(),
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${bob.accessToken}` },
        payload: { content: { format: "markdown-lite", text: "Bob update" }, expectedVersion: 1 },
      }),
    ]);
    const updateStatuses = updateRace.map((r) => r.statusCode).sort((a, b) => a - b);
    expect(updateStatuses).toEqual([200, 409]);
  });

  it("rejects invalid content payloads with 400 VALIDATION_ERROR", async () => {
    const alice = await signupUser("Validator");
    const { workspaceId, generalId } = await createWorkspaceWithGeneral(alice.accessToken);

    const invalidPayloads = [
      { content: { format: "html", text: "nope" }, expectedVersion: 0 },
      {
        content: { format: "markdown-lite", text: "x".repeat(CANVAS_MAX_TEXT_LENGTH + 1) },
        expectedVersion: 0,
      },
      { content: { format: "markdown-lite", text: "bad\u0000nul" }, expectedVersion: 0 },
    ];

    for (const payload of invalidPayloads) {
      const res = await app.inject({
        method: "PUT",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
        remoteAddress: nextIp(),
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${alice.accessToken}` },
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json<{ error: { code: string } }>().error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("enforces private channel 404, cross-tenant RLS isolation, archived 403, announcement 403, and DM 400", async () => {
    const ownerA = await signupUser("OwnerA");
    const memberA = await signupUser("MemberA");
    const ownerB = await signupUser("OwnerB");
    const charlie = await signupUser("Charlie");

    const wsA = await createWorkspaceWithGeneral(ownerA.accessToken, "Tenant A");
    const wsB = await createWorkspaceWithGeneral(ownerB.accessToken, "Tenant B");
    await addWorkspaceMember(wsA.workspaceId, memberA.user.id, "member");
    await addChannelMember(wsA.workspaceId, wsA.generalId, memberA.user.id);
    await addWorkspaceMember(wsA.workspaceId, charlie.user.id, "member");

    // Seed a canvas in Tenant A's #general
    const seedPut = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${wsA.generalId}/canvas`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerA.accessToken}` },
      payload: {
        content: { format: "markdown-lite", text: "Tenant A secret" },
        expectedVersion: 0,
      },
    });
    expect(seedPut.statusCode).toBe(200);

    // Cross-tenant HTTP & direct DB RLS checks
    const crossGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${wsA.generalId}/canvas`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${ownerB.accessToken}` },
    });
    expect([403, 404]).toContain(crossGet.statusCode);

    const crossPut = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${wsA.generalId}/canvas`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerB.accessToken}` },
      payload: { content: { format: "markdown-lite", text: "Hack" }, expectedVersion: 1 },
    });
    expect([403, 404]).toContain(crossPut.statusCode);

    const rlsCheck = await withTenantContext(
      appPool,
      { workspaceId: wsB.workspaceId, userId: ownerB.user.id },
      async (_tx, client) => {
        const canvases = await client.query(`SELECT id FROM channel_canvases`);
        const versions = await client.query(`SELECT id FROM canvas_versions`);
        return { canvases: canvases.rows.length, versions: versions.rows.length };
      },
    );
    expect(rlsCheck).toEqual({ canvases: 0, versions: 0 });

    // Private channel non-member -> 404 on GET, PUT, history
    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerA.accessToken}` },
      payload: { name: "secret-canvas", type: "private" },
    });
    expect(privRes.statusCode).toBe(201);
    const privId = privRes.json<{ channel: { id: string } }>().channel.id;

    for (const reqSpec of [
      {
        method: "GET" as const,
        url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${privId}/canvas`,
      },
      {
        method: "GET" as const,
        url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${privId}/canvas/history`,
      },
      {
        method: "PUT" as const,
        url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${privId}/canvas`,
        payload: { content: EMPTY_CANVAS_CONTENT, expectedVersion: 0 },
      },
    ]) {
      const r = await app.inject({
        ...reqSpec,
        remoteAddress: nextIp(),
        headers: {
          ...(reqSpec.method === "PUT" ? { origin: testConfig.WEB_ORIGIN } : {}),
          authorization: `Bearer ${memberA.accessToken}`,
        },
      });
      expect(r.statusCode).toBe(404);
    }

    // Archived channel: GET works, PUT -> 403 CHANNEL_ARCHIVED
    const archChRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerA.accessToken}` },
      payload: { name: "old-notes", type: "public" },
    });
    const archChId = archChRes.json<{ channel: { id: string } }>().channel.id;
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${archChId}/archive`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerA.accessToken}` },
    });

    const archGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${archChId}/canvas`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${memberA.accessToken}` },
    });
    expect(archGet.statusCode).toBe(200);

    const archPut = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${archChId}/canvas`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerA.accessToken}` },
      payload: { content: { format: "markdown-lite", text: "Archived edit" }, expectedVersion: 0 },
    });
    expect(archPut.statusCode).toBe(403);
    expect(archPut.json<{ error: { code: string } }>().error.code).toBe("CHANNEL_ARCHIVED");

    // Announcement channel: regular member PUT -> 403 ANNOUNCEMENT_CHANNEL_RESTRICTED, admin PUT -> 200, member GET -> 200
    const annRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerA.accessToken}` },
      payload: { name: "announcements", type: "public", isAnnouncement: true },
    });
    const annId = annRes.json<{ channel: { id: string } }>().channel.id;
    await addChannelMember(wsA.workspaceId, annId, memberA.user.id);

    const memAnnPut = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${annId}/canvas`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${memberA.accessToken}` },
      payload: { content: { format: "markdown-lite", text: "Member edit" }, expectedVersion: 0 },
    });
    expect(memAnnPut.statusCode).toBe(403);
    expect(memAnnPut.json<{ error: { code: string } }>().error.code).toBe(
      "ANNOUNCEMENT_CHANNEL_RESTRICTED",
    );

    const adminAnnPut = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${annId}/canvas`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerA.accessToken}` },
      payload: { content: { format: "markdown-lite", text: "Official rules" }, expectedVersion: 0 },
    });
    expect(adminAnnPut.statusCode).toBe(200);

    const memAnnGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${annId}/canvas`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${memberA.accessToken}` },
    });
    expect(memAnnGet.statusCode).toBe(200);

    // DM and Group DM -> 400 CANVAS_NOT_SUPPORTED
    const dmRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/dms`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerA.accessToken}` },
      payload: { userId: memberA.user.id },
    });
    expect(dmRes.statusCode).toBe(200);
    const dmId = dmRes.json<{ channel: { id: string } }>().channel.id;

    const gdmRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/group-dms`,
      remoteAddress: nextIp(),
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerA.accessToken}` },
      payload: { memberIds: [memberA.user.id, charlie.user.id] },
    });
    expect(gdmRes.statusCode).toBe(201);
    const gdmId = gdmRes.json<{ channel: { id: string } }>().channel.id;

    for (const targetChannelId of [dmId, gdmId]) {
      const dmGet = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${targetChannelId}/canvas`,
        remoteAddress: nextIp(),
        headers: { authorization: `Bearer ${ownerA.accessToken}` },
      });
      expect(dmGet.statusCode).toBe(400);
      expect(dmGet.json<{ error: { code: string } }>().error.code).toBe("CANVAS_NOT_SUPPORTED");

      const dmPut = await app.inject({
        method: "PUT",
        url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${targetChannelId}/canvas`,
        remoteAddress: nextIp(),
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerA.accessToken}` },
        payload: { content: EMPTY_CANVAS_CONTENT, expectedVersion: 0 },
      });
      expect(dmPut.statusCode).toBe(400);
      expect(dmPut.json<{ error: { code: string } }>().error.code).toBe("CANVAS_NOT_SUPPORTED");

      const dmHist = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${wsA.workspaceId}/channels/${targetChannelId}/canvas/history`,
        remoteAddress: nextIp(),
        headers: { authorization: `Bearer ${ownerA.accessToken}` },
      });
      expect(dmHist.statusCode).toBe(400);
      expect(dmHist.json<{ error: { code: string } }>().error.code).toBe("CANVAS_NOT_SUPPORTED");
    }

    // OpenAPI spec includes the 3 new paths
    const docRes = await app.inject({ method: "GET", url: "/docs/json" });
    expect(docRes.statusCode).toBe(200);
    const spec = docRes.json<{
      paths: Record<string, Record<string, unknown>>;
    }>();
    expect(
      spec.paths["/api/v1/workspaces/{workspaceId}/channels/{channelId}/canvas"]?.get,
    ).toBeDefined();
    expect(
      spec.paths["/api/v1/workspaces/{workspaceId}/channels/{channelId}/canvas"]?.put,
    ).toBeDefined();
    expect(
      spec.paths["/api/v1/workspaces/{workspaceId}/channels/{channelId}/canvas/history"]?.get,
    ).toBeDefined();
  });

  it("enforces 429 rate limit with TOO_MANY_REQUESTS and Retry-After on 11+ PUTs in 10s", async () => {
    const isolatedIp = "10.28.1.10";
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      remoteAddress: isolatedIp,
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: `rate.canvas.${crypto.randomUUID().slice(0, 8)}@canvas.test`,
        password: "StrongPassword123!",
        displayName: "Rate Canvas User",
      },
    });
    expect(signupRes.statusCode).toBe(201);
    const { accessToken } = signupRes.json<{ accessToken: string }>();

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      remoteAddress: isolatedIp,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: { name: "Rate Canvas Org" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = wsRes.json<{ workspace: { id: string } }>().workspace.id;

    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      remoteAddress: isolatedIp,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(chRes.statusCode).toBe(200);
    const generalId = chRes
      .json<{ channels: Array<{ id: string; name: string }> }>()
      .channels.find((c) => c.name === "general")!.id;

    let hit429: Awaited<ReturnType<typeof app.inject>> | null = null;
    for (let i = 0; i < 12; i += 1) {
      const res = await app.inject({
        method: "PUT",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
        remoteAddress: isolatedIp,
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
        payload: {
          content: { format: "markdown-lite", text: `Rate write ${i + 1}` },
          expectedVersion: i,
        },
      });
      if (i < 10) {
        expect(res.statusCode).toBe(200);
      } else if (res.statusCode === 429 && !hit429) {
        hit429 = res;
      }
    }

    expect(hit429).not.toBeNull();
    expect(hit429!.statusCode).toBe(429);
    expect(hit429!.json<{ error: { code: string } }>().error.code).toBe("TOO_MANY_REQUESTS");
    expect(Number(hit429!.headers["retry-after"])).toBeGreaterThanOrEqual(1);
  });

  it("rejects unauthenticated requests with 401 across all 3 canvas routes", async () => {
    const owner = await signupUser("UnauthOwner");
    const { workspaceId, generalId } = await createWorkspaceWithGeneral(
      owner.accessToken,
      "Unauth Org",
    );

    const getCanvasRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
      remoteAddress: "10.28.2.1",
    });
    expect(getCanvasRes.statusCode).toBe(401);
    expect(getCanvasRes.json<{ error: { code: string } }>().error.code).toBe("UNAUTHORIZED");

    const putCanvasRes = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
      remoteAddress: "10.28.2.2",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { content: EMPTY_CANVAS_CONTENT, expectedVersion: 0 },
    });
    expect(putCanvasRes.statusCode).toBe(401);
    expect(putCanvasRes.json<{ error: { code: string } }>().error.code).toBe("UNAUTHORIZED");

    const getHistoryRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas/history`,
      remoteAddress: "10.28.2.3",
    });
    expect(getHistoryRes.statusCode).toBe(401);
    expect(getHistoryRes.json<{ error: { code: string } }>().error.code).toBe("UNAUTHORIZED");
  });

  it("rejects PUT canvas with wrong or missing Origin with 403 FORBIDDEN", async () => {
    const owner = await signupUser("OriginOwner");
    const { workspaceId, generalId } = await createWorkspaceWithGeneral(
      owner.accessToken,
      "Origin Org",
    );

    const wrongOriginRes = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
      remoteAddress: "10.28.3.1",
      headers: { origin: "http://attacker.origin", authorization: `Bearer ${owner.accessToken}` },
      payload: { content: EMPTY_CANVAS_CONTENT, expectedVersion: 0 },
    });
    expect(wrongOriginRes.statusCode).toBe(403);
    expect(wrongOriginRes.json<{ error: { code: string } }>().error.code).toBe("FORBIDDEN");

    const missingOriginRes = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
      remoteAddress: "10.28.3.2",
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: { content: EMPTY_CANVAS_CONTENT, expectedVersion: 0 },
    });
    expect(missingOriginRes.statusCode).toBe(403);
    expect(missingOriginRes.json<{ error: { code: string } }>().error.code).toBe("FORBIDDEN");
  });

  it("writes canvas.updated audit logs with only channelId and version and never canvas text", async () => {
    const owner = await signupUser("AuditOwner");
    const { workspaceId, generalId } = await createWorkspaceWithGeneral(
      owner.accessToken,
      "Audit Canvas Org",
    );
    const sensitiveBody = "TOP_SECRET_CANVAS_BODY_9911";

    const put1 = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
      remoteAddress: "10.28.4.1",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { content: { format: "markdown-lite", text: sensitiveBody }, expectedVersion: 0 },
    });
    expect(put1.statusCode).toBe(200);

    const put2 = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
      remoteAddress: "10.28.4.2",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: {
        content: { format: "markdown-lite", text: `${sensitiveBody}_V2` },
        expectedVersion: 1,
      },
    });
    expect(put2.statusCode).toBe(200);

    const auditRes = await adminClient.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_logs
       WHERE workspace_id = $1 AND action = 'canvas.updated'
       ORDER BY id ASC`,
      [workspaceId],
    );
    expect(auditRes.rows).toHaveLength(2);
    auditRes.rows.forEach((row, index) => {
      expect(Object.keys(row.metadata).sort()).toEqual(["channelId", "version"]);
      expect(row.metadata).toEqual({ channelId: generalId, version: index + 1 });
      expect(JSON.stringify(row.metadata)).not.toContain(sensitiveBody);
    });
  });

  it("rejects expectedVersion 2147483648 with 400 VALIDATION_ERROR instead of Postgres int overflow", async () => {
    const owner = await signupUser("VersionBoundOwner");
    const { workspaceId, generalId } = await createWorkspaceWithGeneral(
      owner.accessToken,
      "Version Bound Org",
    );

    const res = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/canvas`,
      remoteAddress: "10.28.5.1",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { content: EMPTY_CANVAS_CONTENT, expectedVersion: 2_147_483_648 },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("VALIDATION_ERROR");
  });
});
