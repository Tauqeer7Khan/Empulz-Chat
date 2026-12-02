import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { WorkspaceExportJobPayload } from "@empulz/shared";
import { buildApp } from "../app.js";
import { purgeExpiredDeletedAccounts } from "../auth/account-purge.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { createStorageService } from "../storage/storage-service.js";
import {
  collectWorkspaceExportFiles,
  completeWorkspaceExport,
  markWorkspaceExportProcessing,
} from "../workspaces/workspace-export.js";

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
  JWT_ACCESS_SECRET: "test-access-secret-at-least-32-chars-long-1234",
  JWT_REFRESH_SECRET: "test-refresh-secret-at-least-32-chars-long-5678",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
  STORAGE_DRIVER: "local" as const,
};

describe("Workspace Data Exports & 30-Day Account Deletion Lifecycle", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let storageDir: string;
  let enqueuedExports: WorkspaceExportJobPayload[] = [];
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testConfig.VALKEY_URL);
    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "empulz-ws-export-test-"));

    app = await buildApp(
      {
        db: appPool,
        valkey,
        config: testConfig,
        storageDir,
        workspaceExportDispatcher: {
          async enqueue(payload) {
            enqueuedExports.push(payload);
          },
        },
      },
      { logger: false },
    );
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    enqueuedExports = [];
    await adminClient.query(
      "TRUNCATE workspace_exports, account_deletion_requests, messages, channel_members, channels, sessions, audit_logs, workspace_invites, workspace_members, users, workspaces CASCADE",
    );
    const keys = await valkey.keys("rl:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  async function signupUser(email: string, displayName: string, password = "StrongPassword123!") {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email, password, displayName },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      accessToken: string;
      user: { id: string; email: string; displayName: string };
    };
  }

  it("enforces owner/admin permissions, 24h rate limit, and serves completed workspace export archives", async () => {
    const owner = await signupUser("owner-export@example.com", "Owner Export");
    const member = await signupUser("member-export@example.com", "Member Export");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${owner.accessToken}`,
      },
      payload: { name: "Export Workspace" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    // Add member as standard member
    const inviteRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${owner.accessToken}`,
      },
      payload: {},
    });
    expect(inviteRes.statusCode).toBe(201);
    const inviteToken = (inviteRes.json() as { invite: { token: string } }).invite.token;

    const acceptRes = await app.inject({
      method: "POST",
      url: `/api/v1/invites/${inviteToken}/accept`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${member.accessToken}`,
      },
    });
    expect(acceptRes.statusCode).toBe(200);

    // Non-admin member is rejected (403)
    const memberExportRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/export`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${member.accessToken}`,
      },
    });
    expect(memberExportRes.statusCode).toBe(403);

    // Owner requests export -> 200
    const ownerExportRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/export`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${owner.accessToken}`,
      },
    });
    expect(ownerExportRes.statusCode).toBe(200);
    expect(enqueuedExports.length).toBe(1);

    // Second request within 24h -> 429
    const duplicateExportRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/export`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${owner.accessToken}`,
      },
    });
    expect(duplicateExportRes.statusCode).toBe(429);

    // Process export via worker helpers
    const payload = await markWorkspaceExportProcessing(appPool, enqueuedExports[0]!);
    const collected = await collectWorkspaceExportFiles(appPool, payload);
    expect(collected.workspace).toMatchObject({ id: workspaceId, name: "Export Workspace" });

    const storageService = createStorageService({
      config: testConfig as never,
      storageDir,
      valkey,
    });
    const zipBuffer = Buffer.from("PK\x03\x04mock-zip-archive");
    const completed = await completeWorkspaceExport(appPool, storageService, payload, zipBuffer);
    expect(completed.storageKey).toContain(`ws-export--${workspaceId}--`);

    // Status endpoint returns completed + downloadUrl
    const statusRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/export/status`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(statusRes.statusCode).toBe(200);
    const statusBody = statusRes.json() as {
      export: { status: string; downloadUrl: string | null };
    };
    expect(statusBody.export.status).toBe("completed");
    expect(statusBody.export.downloadUrl).toBeTruthy();

    // Download endpoint serves the stored archive
    const downloadRes = await app.inject({
      method: "GET",
      url: statusBody.export.downloadUrl!,
    });
    expect(downloadRes.statusCode).toBe(200);
    expect(downloadRes.rawPayload.equals(zipBuffer)).toBe(true);
  });

  it("supports 30-day account deletion grace period, login interception, reactivation, and permanent purge", async () => {
    const user = await signupUser("grace@example.com", "Grace User", "GracePass123!");

    const delRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/delete-account",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${user.accessToken}`,
      },
      payload: { currentPassword: "GracePass123!" },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toMatchObject({ ok: true });

    // Login during grace period returns 403 ACCOUNT_PENDING_DELETION
    const pendingLoginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "grace@example.com", password: "GracePass123!" },
    });
    expect(pendingLoginRes.statusCode).toBe(403);
    expect(pendingLoginRes.json()).toMatchObject({
      error: { code: "ACCOUNT_PENDING_DELETION" },
    });

    // Cancel deletion restores account
    const cancelRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/cancel-deletion",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "grace@example.com", password: "GracePass123!" },
    });
    expect(cancelRes.statusCode).toBe(200);

    // Login now succeeds
    const restoredLoginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "grace@example.com", password: "GracePass123!" },
    });
    expect(restoredLoginRes.statusCode).toBe(200);
    const restoredToken = (restoredLoginRes.json() as { accessToken: string }).accessToken;

    // Schedule deletion again and expire grace period -> purge anonymizes user
    const delAgainRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/delete-account",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${restoredToken}`,
      },
      payload: { currentPassword: "GracePass123!" },
    });
    expect(delAgainRes.statusCode).toBe(200);

    await adminClient.query(
      `UPDATE account_deletion_requests
       SET scheduled_purge_at = now() - interval '1 hour'
       WHERE user_id = $1`,
      [user.user.id],
    );
    const purgeRes = await purgeExpiredDeletedAccounts(appPool);
    expect(purgeRes.purgedCount).toBe(1);
  });
});
