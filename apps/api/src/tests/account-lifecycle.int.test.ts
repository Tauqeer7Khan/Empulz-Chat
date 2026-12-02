import fs from "node:fs/promises";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { DataExportJobPayload } from "@empulz/shared";
import { buildApp } from "../app.js";
import { purgeExpiredDeletedAccounts } from "../auth/account-purge.js";
import { processDataExportJob } from "../auth/data-export.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { CTRL_SESSION_CHANNEL } from "../realtime/events.js";
import { createStorageService } from "../storage/storage-service.js";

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
  STORAGE_DRIVER: "local" as const,
};

describe("Phase 9 Account Lifecycle & GDPR Data Export Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let subscriber: Redis;
  let storageDir: string;
  let enqueuedJobs: DataExportJobPayload[] = [];
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testConfig.VALKEY_URL);
    subscriber = new Redis(testConfig.VALKEY_URL);
    await subscriber.subscribe(CTRL_SESSION_CHANNEL);

    storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "empulz-export-test-"));

    app = await buildApp(
      {
        db: appPool,
        valkey,
        config: testConfig,
        storageDir,
        dataExportDispatcher: {
          async enqueue(payload) {
            enqueuedJobs.push(payload);
          },
        },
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
    await fs.rm(storageDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    enqueuedJobs = [];
    await adminClient.query(
      "TRUNCATE data_export_jobs, messages, channel_members, channels, sessions, audit_logs, workspace_invites, workspace_members, users, workspaces CASCADE",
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

  it("queues GDPR data export (rate-limited 1/hour), generates downloadable JSON archive, and enforces 24h expiry", async () => {
    const alice = await signupUser("alice@example.com", "Alice GDPR");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${alice.accessToken}`,
      },
      payload: { name: "Privacy Corp" },
    });
    expect(wsRes.statusCode).toBe(201);
    const { workspace } = wsRes.json() as { workspace: { id: string } };

    const channelsRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspace.id}/channels`,
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    expect(channelsRes.statusCode).toBe(200);
    const { channels } = channelsRes.json() as { channels: Array<{ id: string; name: string }> };
    const generalChannel = channels.find((c) => c.name === "general")!;

    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspace.id}/channels/${generalChannel.id}/messages`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${alice.accessToken}`,
      },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Exportable **GDPR** message content",
      },
    });
    expect(msgRes.statusCode).toBe(201);

    // 1. Initial status is null
    const emptyStatusRes = await app.inject({
      method: "GET",
      url: "/api/v1/auth/export-data/status",
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    expect(emptyStatusRes.statusCode).toBe(200);
    expect(emptyStatusRes.json()).toEqual({ job: null });

    // 2. Request export -> 202 pending
    const exportReqRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/export-data",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${alice.accessToken}`,
      },
      payload: {},
    });
    expect(exportReqRes.statusCode).toBe(202);
    const { job: pendingJob } = exportReqRes.json() as {
      job: { id: string; status: string; downloadUrl: string | null };
    };
    expect(pendingJob.status).toBe("pending");
    expect(pendingJob.downloadUrl).toBeNull();
    expect(enqueuedJobs).toEqual([{ jobId: pendingJob.id, userId: alice.user.id }]);

    // 3. Rate limit blocks second request within the same hour
    const secondExportRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/export-data",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${alice.accessToken}`,
      },
      payload: {},
    });
    expect(secondExportRes.statusCode).toBe(429);

    // 4. Execute worker processor directly
    const storageService = createStorageService({
      config: testConfig,
      storageDir,
      valkey,
    });
    const outcome = await processDataExportJob(enqueuedJobs[0]!, {
      db: appPool,
      storageService,
    });
    expect(outcome.status).toBe("completed");

    // 5. Status reflects completion + downloadUrl + ~24h expiresAt
    const completedStatusRes = await app.inject({
      method: "GET",
      url: "/api/v1/auth/export-data/status",
      headers: { authorization: `Bearer ${alice.accessToken}` },
    });
    expect(completedStatusRes.statusCode).toBe(200);
    const { job: completedJob } = completedStatusRes.json() as {
      job: { id: string; status: string; downloadUrl: string; expiresAt: string };
    };
    expect(completedJob.status).toBe("completed");
    expect(completedJob.downloadUrl).toContain("/api/v1/storage/files/export--");
    expect(new Date(completedJob.expiresAt).getTime()).toBeGreaterThan(
      Date.now() + 23 * 3600 * 1000,
    );

    // 6. Download JSON archive and verify contents
    const downloadRes = await app.inject({
      method: "GET",
      url: completedJob.downloadUrl,
    });
    expect(downloadRes.statusCode).toBe(200);
    expect(downloadRes.headers["content-disposition"]).toContain("attachment");
    const archive = downloadRes.json() as {
      user: { email: string; displayName: string };
      workspaces: Array<{ name: string; slug: string }>;
      messages: Array<{ body: string }>;
    };
    expect(archive.user.email).toBe("alice@example.com");
    expect(archive.user.displayName).toBe("Alice GDPR");
    expect(archive.workspaces.map((w) => w.name)).toContain("Privacy Corp");
    expect(archive.messages.some((m) => m.body.includes("Exportable **GDPR** message"))).toBe(true);

    // 7. Expired export returns 404
    await adminClient.query(
      `UPDATE data_export_jobs SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [completedJob.id],
    );
    const expiredDownloadRes = await app.inject({
      method: "GET",
      url: completedJob.downloadUrl,
    });
    expect(expiredDownloadRes.statusCode).toBe(404);

    // 8. Audit log recorded
    const auditRes = await adminClient.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE actor_id = $1 AND action = 'auth.data_export_requested'`,
      [alice.user.id],
    );
    expect(auditRes.rows.length).toBe(1);
  });

  it("deletes and anonymizes account with password verification, removes memberships, revokes sessions, and preserves messages", async () => {
    const victim = await signupUser("victim@example.com", "Victim Name", "VictimSecret123!");
    const teammate = await signupUser("teammate@example.com", "Teammate", "TeamSecret123!");

    // Second login session for victim
    const loginBRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "victim@example.com", password: "VictimSecret123!" },
    });
    expect(loginBRes.statusCode).toBe(200);
    const { accessToken: tokenB } = loginBRes.json() as { accessToken: string };

    // Create workspace, invite/join teammate, and post a message as victim
    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${victim.accessToken}`,
      },
      payload: { name: "Continuity Org" },
    });
    expect(wsRes.statusCode).toBe(201);
    const { workspace } = wsRes.json() as { workspace: { id: string } };

    // Join teammate to workspace + #general to verify message preservation afterwards
    const channelsRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspace.id}/channels`,
      headers: { authorization: `Bearer ${victim.accessToken}` },
    });
    const { channels } = channelsRes.json() as { channels: Array<{ id: string; name: string }> };
    const generalId = channels.find((c) => c.name === "general")!.id;

    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`,
      [workspace.id, teammate.user.id],
    );
    await adminClient.query(
      `INSERT INTO channel_members (workspace_id, channel_id, user_id) VALUES ($1, $2, $3)`,
      [workspace.id, generalId, teammate.user.id],
    );

    const postMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspace.id}/channels/${generalId}/messages`,
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${victim.accessToken}`,
      },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Historical architectural note",
      },
    });
    expect(postMsgRes.statusCode).toBe(201);

    // Collect session.revoked events
    const revokedEvents: Array<{ type: string; sessionId: string; userId: string }> = [];
    subscriber.on("message", (_channel, raw) => {
      try {
        const evt = JSON.parse(raw) as { type: string; sessionId: string; userId: string };
        if (evt.userId === victim.user.id) {
          revokedEvents.push(evt);
        }
      } catch {
        // ignore non-json
      }
    });

    // Reject incorrect currentPassword
    const badDeleteRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/delete-account",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${victim.accessToken}`,
      },
      payload: { currentPassword: "WrongPassword123!" },
    });
    expect(badDeleteRes.statusCode).toBe(400);

    // Valid deletion
    const deleteRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/delete-account",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${victim.accessToken}`,
      },
      payload: { currentPassword: "VictimSecret123!" },
    });
    expect(deleteRes.statusCode).toBe(200);
    expect(deleteRes.json()).toMatchObject({ ok: true });

    // Wait briefly for Valkey pub/sub delivery
    await new Promise((r) => setTimeout(r, 50));
    expect(revokedEvents.length).toBe(2);
    expect(revokedEvents.every((e) => e.type === "session.revoked")).toBe(true);

    // Tokens rejected immediately & login shows ACCOUNT_PENDING_DELETION during 30-day grace period
    const meARes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${victim.accessToken}` },
    });
    const meBRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${tokenB}` },
    });
    expect(meARes.statusCode).toBe(401);
    expect(meBRes.statusCode).toBe(401);

    const pendingLoginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "victim@example.com", password: "VictimSecret123!" },
    });
    expect(pendingLoginRes.statusCode).toBe(403);
    expect(pendingLoginRes.json()).toMatchObject({
      error: { code: "ACCOUNT_PENDING_DELETION" },
    });

    // Simulate 30-day grace period expiration and run purge worker logic
    await adminClient.query(
      `UPDATE account_deletion_requests
       SET scheduled_purge_at = now() - interval '1 hour'
       WHERE user_id = $1`,
      [victim.user.id],
    );
    const purgeResult = await purgeExpiredDeletedAccounts(appPool);
    expect(purgeResult.purgedCount).toBeGreaterThanOrEqual(1);

    // Verify user anonymization after purge
    const userRowRes = await adminClient.query<{
      email: string;
      display_name: string;
      avatar_url: string | null;
      password_hash: string | null;
      deleted_at: Date | null;
    }>(
      `SELECT email, display_name, avatar_url, password_hash, deleted_at FROM users WHERE id = $1`,
      [victim.user.id],
    );
    const anonymized = userRowRes.rows[0]!;
    expect(anonymized.display_name).toBe("Deleted User");
    expect(anonymized.email).toBe(`deleted-${victim.user.id}@anonymized.local`);
    expect(anonymized.avatar_url).toBeNull();
    expect(anonymized.password_hash).toBeNull();
    expect(anonymized.deleted_at).not.toBeNull();

    // Memberships removed
    const wmRes = await adminClient.query(`SELECT 1 FROM workspace_members WHERE user_id = $1`, [
      victim.user.id,
    ]);
    const cmRes = await adminClient.query(`SELECT 1 FROM channel_members WHERE user_id = $1`, [
      victim.user.id,
    ]);
    expect(wmRes.rows.length).toBe(0);
    expect(cmRes.rows.length).toBe(0);

    const reloginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "victim@example.com", password: "VictimSecret123!" },
    });
    expect(reloginRes.statusCode).toBe(401);

    // Authored message preserved cleanly for teammates under "Deleted User"
    const historyRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspace.id}/channels/${generalId}/messages`,
      headers: { authorization: `Bearer ${teammate.accessToken}` },
    });
    expect(historyRes.statusCode).toBe(200);
    const { messages } = historyRes.json() as {
      messages: Array<{ body: string | null; author: { displayName: string } }>;
    };
    const preserved = messages.find((m) => m.body === "Historical architectural note");
    expect(preserved).toBeDefined();
    expect(preserved!.author.displayName).toBe("Deleted User");

    // Audit log written
    const auditRes = await adminClient.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE actor_id = $1 AND action = 'auth.account_deletion_scheduled'`,
      [victim.user.id],
    );
    expect(auditRes.rows.length).toBe(1);
  });
});
