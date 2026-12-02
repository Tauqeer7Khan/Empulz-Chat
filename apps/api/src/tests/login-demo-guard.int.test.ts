import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { buildApp } from "../app.js";
import { hashVerificationToken } from "../auth/tokens.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import {
  LOGIN_DEMO_ACTION_BLOCKED_CODE,
  LOGIN_DEMO_ACTION_BLOCKED_MESSAGE,
} from "../login-demo/guard.js";
import { LOGIN_DEMO_WORKSPACES, runLoginDemoReset, runLoginDemoSeed } from "../login-demo/seed.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

const baseTestConfig = {
  NODE_ENV: "test" as const,
  PORT: 4000,
  LOG_LEVEL: "info" as const,
  WEB_ORIGIN: "http://localhost:5173",
  DATABASE_URL: runtimeUrl,
  DATABASE_MIGRATION_URL: adminUrl,
  VALKEY_URL: testValkeyUrl,
  AUTO_VERIFY_EMAIL: true,
  LOGIN_DEMO_ENABLED: true,
  LOGIN_DEMO_ALLOW_PRODUCTION: false,
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  GITHUB_CLIENT_ID: "gh-test-client-id",
  GITHUB_CLIENT_SECRET: "gh-test-client-secret",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_CLIENT_ID: "google-test-client-id",
  GOOGLE_CLIENT_SECRET: "google-test-client-secret",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

let ipSeq = 40;
function nextIp(): string {
  ipSeq += 1;
  return `198.51.101.${ipSeq}`;
}

function authHeaders(token: string) {
  return {
    authorization: `Bearer ${token}`,
    origin: baseTestConfig.WEB_ORIGIN,
  };
}

function expectLoginDemoBlocked(res: { statusCode: number; json: () => unknown }) {
  expect(res.statusCode).toBe(403);
  const body = res.json() as { error: { code: string; message: string } };
  expect(body.error.code).toBe(LOGIN_DEMO_ACTION_BLOCKED_CODE);
  expect(body.error.message).toBe(LOGIN_DEMO_ACTION_BLOCKED_MESSAGE);
}

describe("Login Demo Blocked-Actions Guard Integration Tests (sub-phase 1b)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let tmpStorageDir: string;

  beforeAll(async () => {
    await setupTestDatabase();
    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();
    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(baseTestConfig.VALKEY_URL);
    tmpStorageDir = await fsp.mkdtemp(path.join(os.tmpdir(), "empulz-login-demo-guard-"));
  });

  afterAll(async () => {
    await runLoginDemoReset({ targetUrl: adminUrl, storageDir: tmpStorageDir });
    await fsp.rm(tmpStorageDir, { recursive: true, force: true });
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await runLoginDemoReset({ targetUrl: adminUrl, storageDir: tmpStorageDir });
    await adminClient.query(
      "TRUNCATE TABLE data_export_jobs, workspace_invites, audit_logs, sessions, message_reactions, messages, channel_members, channels, workspace_members, workspaces, users CASCADE",
    );
    const keys = await valkey.keys("rl:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  it("blocks sensitive mutations for @empulz-demo.invalid accounts with 403 while keeping normal chat working", async () => {
    await runLoginDemoSeed({ targetUrl: adminUrl, storageDir: tmpStorageDir });
    const app = await buildApp({ db: appPool, valkey, config: baseTestConfig }, { logger: false });

    try {
      const demoLoginRes = await app.inject({
        method: "POST",
        url: "/api/v1/login-demo/login",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: { role: "owner" },
      });
      expect(demoLoginRes.statusCode).toBe(200);
      const { accessToken: demoToken } = demoLoginRes.json() as { accessToken: string };
      const demoWorkspaceId = LOGIN_DEMO_WORKSPACES[0]!.id;

      // 1. Password change
      expectLoginDemoBlocked(
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/change-password",
          remoteAddress: nextIp(),
          headers: authHeaders(demoToken),
          payload: {
            currentPassword: "any-password-123",
            newPassword: "new-password-1234",
            revokeOtherSessions: false,
          },
        }),
      );

      // 2. Forgot-password targeting demo email
      expectLoginDemoBlocked(
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/forgot-password",
          remoteAddress: nextIp(),
          headers: { origin: baseTestConfig.WEB_ORIGIN },
          payload: { email: "owner@empulz-demo.invalid" },
        }),
      );

      // 3. Account delete
      expectLoginDemoBlocked(
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/delete-account",
          remoteAddress: nextIp(),
          headers: authHeaders(demoToken),
          payload: { currentPassword: "any-password-123" },
        }),
      );

      // 4. Data export
      expectLoginDemoBlocked(
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/export-data",
          remoteAddress: nextIp(),
          headers: authHeaders(demoToken),
        }),
      );

      // 5. Email invite
      expectLoginDemoBlocked(
        await app.inject({
          method: "POST",
          url: `/api/v1/workspaces/${demoWorkspaceId}/invites`,
          remoteAddress: nextIp(),
          headers: authHeaders(demoToken),
          payload: { email: "outsider@example.com", role: "member" },
        }),
      );

      // 6. OAuth connect (GitHub & Google)
      expectLoginDemoBlocked(
        await app.inject({
          method: "POST",
          url: `/api/v1/workspaces/${demoWorkspaceId}/integrations/github/connect`,
          remoteAddress: nextIp(),
          headers: authHeaders(demoToken),
        }),
      );
      expectLoginDemoBlocked(
        await app.inject({
          method: "POST",
          url: `/api/v1/workspaces/${demoWorkspaceId}/integrations/google/connect`,
          remoteAddress: nextIp(),
          headers: authHeaders(demoToken),
        }),
      );

      // 7. Create workspace
      expectLoginDemoBlocked(
        await app.inject({
          method: "POST",
          url: "/api/v1/workspaces",
          remoteAddress: nextIp(),
          headers: authHeaders(demoToken),
          payload: { name: "Blocked Demo Workspace" },
        }),
      );

      // 8. Reset password (defense-in-depth token owner check)
      const demoUserRes = await adminClient.query<{ id: string }>(
        "SELECT id FROM users WHERE email = 'owner@empulz-demo.invalid'",
      );
      const demoUserId = demoUserRes.rows[0]!.id;
      const rawResetToken = "demo-reset-token-defense-in-depth-check";
      await adminClient.query(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, now() + interval '1 hour')`,
        [demoUserId, hashVerificationToken(rawResetToken)],
      );
      expectLoginDemoBlocked(
        await app.inject({
          method: "POST",
          url: "/api/v1/auth/reset-password",
          remoteAddress: nextIp(),
          headers: { origin: baseTestConfig.WEB_ORIGIN },
          payload: { token: rawResetToken, newPassword: "AttemptResetPassword123!" },
        }),
      );

      // Normal chat actions still work for the Login Demo user
      const channelsRes = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${demoWorkspaceId}/channels`,
        remoteAddress: nextIp(),
        headers: authHeaders(demoToken),
      });
      expect(channelsRes.statusCode).toBe(200);
      const { channels } = channelsRes.json() as { channels: Array<{ id: string; slug: string }> };
      const generalChannel = channels.find((c) => c.slug === "general") ?? channels[0]!;
      expect(generalChannel).toBeDefined();

      const msgRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${demoWorkspaceId}/channels/${generalChannel.id}/messages`,
        remoteAddress: nextIp(),
        headers: authHeaders(demoToken),
        payload: { clientMsgId: crypto.randomUUID(), body: "Hello from Login Demo guard test!" },
      });
      expect(msgRes.statusCode).toBe(201);
      const { message } = msgRes.json() as { message: { id: string } };

      const reactRes = await app.inject({
        method: "PUT",
        url: `/api/v1/workspaces/${demoWorkspaceId}/channels/${generalChannel.id}/messages/${message.id}/reactions/%F0%9F%91%8D`,
        remoteAddress: nextIp(),
        headers: authHeaders(demoToken),
      });
      expect(reactRes.statusCode).toBe(200);

      // Demo account row remains active
      const userCheck = await adminClient.query<{ deleted_at: Date | null }>(
        "SELECT deleted_at FROM users WHERE email = 'owner@empulz-demo.invalid'",
      );
      expect(userCheck.rows[0]?.deleted_at).toBeNull();
    } finally {
      await app.close();
    }
  });

  it("leaves normal users completely unaffected on all guarded endpoints", async () => {
    const app = await buildApp(
      {
        db: appPool,
        valkey,
        config: baseTestConfig,
        dataExportDispatcher: { async enqueue() {} },
      },
      { logger: false },
    );

    try {
      const initialPassword = "NormalUserPassword123!";
      const updatedPassword = "UpdatedNormalPassword456!";

      const signupRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {
          email: "normal-guard-user@example.com",
          password: initialPassword,
          displayName: "Normal Guard User",
        },
      });
      expect(signupRes.statusCode).toBe(201);
      const { accessToken: normalToken } = signupRes.json() as { accessToken: string };

      // 1. Create workspace -> 201
      const wsRes = await app.inject({
        method: "POST",
        url: "/api/v1/workspaces",
        remoteAddress: nextIp(),
        headers: authHeaders(normalToken),
        payload: { name: "Normal Guard Workspace" },
      });
      expect(wsRes.statusCode).toBe(201);
      const { workspace } = wsRes.json() as { workspace: { id: string } };

      // 2. Email invite -> 201
      const inviteRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspace.id}/invites`,
        remoteAddress: nextIp(),
        headers: authHeaders(normalToken),
        payload: { email: "colleague@example.com", role: "member" },
      });
      expect(inviteRes.statusCode).toBe(201);

      // 3. OAuth connect (GitHub & Google) -> 200
      const ghRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspace.id}/integrations/github/connect`,
        remoteAddress: nextIp(),
        headers: authHeaders(normalToken),
      });
      expect(ghRes.statusCode).toBe(200);

      const googleRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspace.id}/integrations/google/connect`,
        remoteAddress: nextIp(),
        headers: authHeaders(normalToken),
      });
      expect(googleRes.statusCode).toBe(200);

      // 4. Data export -> 202
      const exportRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/export-data",
        remoteAddress: nextIp(),
        headers: authHeaders(normalToken),
      });
      expect(exportRes.statusCode).toBe(202);

      // 5. Password change -> 200
      const changePwRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/change-password",
        remoteAddress: nextIp(),
        headers: authHeaders(normalToken),
        payload: {
          currentPassword: initialPassword,
          newPassword: updatedPassword,
          revokeOtherSessions: false,
        },
      });
      expect(changePwRes.statusCode).toBe(200);

      // 6. Account delete -> 200
      const deleteRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/delete-account",
        remoteAddress: nextIp(),
        headers: authHeaders(normalToken),
        payload: { currentPassword: updatedPassword },
      });
      expect(deleteRes.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});
