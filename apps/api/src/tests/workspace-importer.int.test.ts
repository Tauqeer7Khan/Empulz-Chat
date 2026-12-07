import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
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
import { processWorkspaceImport } from "../importer/import-service.js";
import { withTenantContext } from "../security/rls-context.js";
import { createLocalStorageService, type StorageService } from "../storage/storage-service.js";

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

function buildMultipartPayload(params: {
  boundary: string;
  sourceType: string;
  fileName: string;
  fileBuffer: Buffer;
}): Buffer {
  const { boundary, sourceType, fileName, fileBuffer } = params;
  const part1 = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="sourceType"\r\n\r\n${sourceType}\r\n`,
    "utf8",
  );
  const part2Header = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/zip\r\n\r\n`,
    "utf8",
  );
  const part2Footer = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return Buffer.concat([part1, part2Header, fileBuffer, part2Footer]);
}

function buildMockSlackZip(ownerEmail: string): Buffer {
  const zip = new AdmZip();

  zip.addFile(
    "users.json",
    Buffer.from(
      JSON.stringify([
        {
          id: "U001",
          name: "alice",
          real_name: "Alice Owner",
          profile: { email: ownerEmail, display_name: "alice" },
        },
        {
          id: "U002",
          name: "bob",
          real_name: "Bob Imported",
          profile: { email: "bob-imported@example.com", display_name: "bob" },
        },
      ]),
      "utf8",
    ),
  );

  zip.addFile(
    "channels.json",
    Buffer.from(
      JSON.stringify([
        {
          id: "C001",
          name: "imported-eng",
          is_private: false,
          topic: { value: "Engineering Sync" },
          purpose: { value: "Imported engineering discussions" },
        },
      ]),
      "utf8",
    ),
  );

  // Parent message at 2024-01-15T12:00:00.000Z (1705320000) and reply +60s
  zip.addFile(
    "imported-eng/2024-01-15.json",
    Buffer.from(
      JSON.stringify([
        {
          type: "message",
          user: "U001",
          text: "Hello <@U002>, welcome to Empulz!",
          ts: "1705320000.000100",
          reactions: [{ name: "rocket", users: ["U001", "U002"] }],
        },
        {
          type: "message",
          user: "U002",
          text: "Thanks <@U001>!",
          ts: "1705320060.000200",
          thread_ts: "1705320000.000100",
        },
      ]),
      "utf8",
    ),
  );

  return zip.toBuffer();
}

describe("Phase 20 Workspace Importer Integration Tests", () => {
  let adminPool: pg.Pool;
  let runtimePool: pg.Pool;
  let valkey: Redis;
  let storageDir: string;
  let storageService: StorageService;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await setupTestDatabase();
    adminPool = new pg.Pool({ connectionString: adminUrl });
    runtimePool = new pg.Pool({ connectionString: runtimeUrl });
    valkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: null, lazyConnect: true });
    await valkey.connect();
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "empulz-importer-test-"));
    storageService = createLocalStorageService({ storageDir, valkey });
    app = await buildApp({
      config: testConfig,
      db: runtimePool,
      valkey,
      storageService,
    });
    await app.ready();
  });

  beforeEach(async () => {
    await adminPool.query(
      `TRUNCATE
         workspace_import_jobs,
         message_reactions,
         messages,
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
    await fs.rm(storageDir, { recursive: true, force: true });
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
    return { token: accessToken, userId: user.id, workspaceId: workspace.id, email };
  }

  async function signupAndJoinAsMember(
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

    const inviteRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: { maxUses: 1, expiresInHours: 24 },
    });
    expect(inviteRes.statusCode).toBe(201);
    const { invite } = inviteRes.json() as { invite: { token: string } };

    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/v1/invites/${invite.token}/accept`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: {},
    });
    expect(acceptRes.statusCode).toBe(200);
    return { token: accessToken, userId: user.id };
  }

  it("Test 1 & Test 2: Uploading and processing Slack .zip creates channels, historical timestamps, maps users, and preserves reactions & threads", async () => {
    const ownerEmail = "importer-owner@example.com";
    const owner = await signupWithWorkspace(ownerEmail, "Alice Owner");

    const zipBuffer = buildMockSlackZip(ownerEmail);
    const boundary = "----EmpulzSlackImportBoundary";
    const bodyBuffer = buildMultipartPayload({
      boundary,
      sourceType: "slack",
      fileName: "slack-export.zip",
      fileBuffer: zipBuffer,
    });

    const uploadRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/importer/jobs`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${owner.token}`,
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      payload: bodyBuffer,
    });
    expect(uploadRes.statusCode).toBe(201);
    const { job } = uploadRes.json() as {
      job: { id: string; status: string; sourceType: string };
    };
    expect(job.status).toBe("pending");
    expect(job.sourceType).toBe("slack");

    const summary = await processWorkspaceImport(runtimePool, valkey, job.id, {
      workspaceId: owner.workspaceId,
      storageService,
    });
    expect(summary).toEqual({
      importedUsers: 2,
      importedChannels: 1,
      importedMessages: 2,
    });

    // Verify job status endpoint reports completed + counters
    const statusRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/importer/jobs/${job.id}`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(statusRes.statusCode).toBe(200);
    const statusJson = statusRes.json() as {
      job: {
        status: string;
        importedChannels: number;
        importedMessages: number;
        importedUsers: number;
      };
    };
    expect(statusJson.job.status).toBe("completed");
    expect(statusJson.job.importedChannels).toBe(1);
    expect(statusJson.job.importedMessages).toBe(2);
    expect(statusJson.job.importedUsers).toBe(2);

    // Verify channel created
    const chRes = await adminPool.query<{ id: string; name: string; topic: string }>(
      `SELECT id, name, topic FROM channels WHERE workspace_id = $1 AND name = 'imported-eng'`,
      [owner.workspaceId],
    );
    expect(chRes.rows).toHaveLength(1);
    const channelId = chRes.rows[0]!.id;
    expect(chRes.rows[0]!.topic).toBe("Engineering Sync");

    // Verify messages with original created_at timestamps, mention mapping, and thread parent_id
    const msgRes = await adminPool.query<{
      id: string;
      author_id: string;
      body: string;
      parent_id: string | null;
      reply_count: number;
      created_at: Date;
    }>(
      `SELECT id, author_id, body, parent_id, reply_count, created_at
       FROM messages
       WHERE workspace_id = $1 AND channel_id = $2
       ORDER BY seq ASC`,
      [owner.workspaceId, channelId],
    );
    expect(msgRes.rows).toHaveLength(2);
    const [parentMsg, replyMsg] = msgRes.rows;

    expect(parentMsg!.author_id).toBe(owner.userId);
    expect(parentMsg!.body).toBe("Hello @bob, welcome to Empulz!");
    expect(parentMsg!.created_at.toISOString()).toBe("2024-01-15T12:00:00.000Z");
    expect(parentMsg!.parent_id).toBeNull();
    expect(parentMsg!.reply_count).toBe(1);

    expect(replyMsg!.body).toBe("Thanks @alice!");
    expect(replyMsg!.created_at.toISOString()).toBe("2024-01-15T12:01:00.000Z");
    expect(replyMsg!.parent_id).toBe(parentMsg!.id);

    // Verify reactions preserved in message_reactions
    const reactRes = await adminPool.query<{ emoji: string; user_id: string }>(
      `SELECT emoji, user_id FROM message_reactions WHERE message_id = $1`,
      [parentMsg!.id],
    );
    expect(reactRes.rows).toHaveLength(2);
    expect(reactRes.rows.every((r) => r.emoji === "🚀")).toBe(true);
  });

  it("Test 3: Regular member without Admin/Owner permissions is rejected with 403 FORBIDDEN", async () => {
    const owner = await signupWithWorkspace("importer-admin@example.com", "Admin");
    const member = await signupAndJoinAsMember(
      "importer-member@example.com",
      "Regular Member",
      owner.token,
      owner.workspaceId,
    );

    const postRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${owner.workspaceId}/importer/jobs`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${member.token}` },
      payload: { sourceType: "slack", fileStorageKey: "fake-key.zip" },
    });
    expect(postRes.statusCode).toBe(403);

    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/importer/jobs`,
      headers: { authorization: `Bearer ${member.token}` },
    });
    expect(listRes.statusCode).toBe(403);
  });

  it("Test 4: Multi-tenant RLS isolation ensures imports strictly belong to the target workspace", async () => {
    const wsA = await signupWithWorkspace("importer-a@example.com", "Owner A");
    const wsB = await signupWithWorkspace("importer-b@example.com", "Owner B");

    const createRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA.workspaceId}/importer/jobs`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${wsA.token}` },
      payload: { sourceType: "pumble", fileStorageKey: "ws-a-export.zip" },
    });
    expect(createRes.statusCode).toBe(201);
    const { job } = createRes.json() as { job: { id: string } };

    // Owner B cannot list or fetch Workspace A's import job via API
    const listBRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsB.workspaceId}/importer/jobs`,
      headers: { authorization: `Bearer ${wsB.token}` },
    });
    expect(listBRes.statusCode).toBe(200);
    expect((listBRes.json() as { jobs: unknown[] }).jobs).toHaveLength(0);

    const getBRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsB.workspaceId}/importer/jobs/${job.id}`,
      headers: { authorization: `Bearer ${wsB.token}` },
    });
    expect(getBRes.statusCode).toBe(404);

    // Direct DB RLS check under Workspace B tenant context cannot see Workspace A's row
    const rlsRows = await withTenantContext(
      runtimePool,
      { workspaceId: wsB.workspaceId, userId: wsB.userId },
      async (_tx, client) => {
        const res = await client.query<{ id: string }>(
          `SELECT id FROM workspace_import_jobs WHERE id = $1`,
          [job.id],
        );
        return res.rows;
      },
    );
    expect(rlsRows).toHaveLength(0);
  });
});
