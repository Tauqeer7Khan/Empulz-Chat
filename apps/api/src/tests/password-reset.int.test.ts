import crypto from "node:crypto";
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

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

const testConfig = {
  NODE_ENV: "test" as const,
  PORT: 4000,
  LOG_LEVEL: "error" as const,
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

describe("Phase 1.2 Forgot Password & Password Reset Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const enqueueMock = vi.fn().mockResolvedValue(undefined);
  const fakeEmailDispatcher: EmailDispatcher = {
    enqueue: enqueueMock,
  };

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testConfig.VALKEY_URL);

    app = await buildApp(
      {
        db: appPool,
        valkey,
        config: testConfig,
        emailDispatcher: fakeEmailDispatcher,
      },
      { logger: false },
    );
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    enqueueMock.mockClear();
    await adminClient.query(
      "TRUNCATE password_reset_tokens, email_verification_tokens, sessions, audit_logs, workspace_members, users, workspaces CASCADE",
    );
    const rlKeys = await valkey.keys("rl:*");
    if (rlKeys.length > 0) {
      await valkey.del(...rlKeys);
    }
  });

  it("forgot-password enqueues reset_password email for existing users, stores SHA-256 hash (1h expiry), and responds safely for non-existent emails", async () => {
    // Non-existent user gets identical 200 enumeration-safe response without enqueuing
    const unknownRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/forgot-password",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "nobody@example.com" },
    });
    expect(unknownRes.statusCode).toBe(200);
    expect(unknownRes.json()).toEqual({
      ok: true,
      message: "If an account exists with that email, a password reset link has been sent.",
    });
    expect(enqueueMock).not.toHaveBeenCalled();

    // Sign up real user
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "alice_reset@example.com",
        password: "OldPassword123!",
        displayName: "Alice Reset",
      },
    });
    expect(signupRes.statusCode).toBe(201);
    const userId = signupRes.json().user.id as string;

    // Reset request for real user
    const forgotRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/forgot-password",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "Alice_Reset@Example.com" },
    });
    expect(forgotRes.statusCode).toBe(200);
    expect(forgotRes.json()).toEqual(unknownRes.json());
    expect(enqueueMock).toHaveBeenCalledTimes(1);

    const job = enqueueMock.mock.calls[0]![0] as {
      type: string;
      email: string;
      displayName: string;
      token: string;
      resetUrl: string;
    };
    expect(job.type).toBe("reset_password");
    expect(job.email).toBe("alice_reset@example.com");
    expect(job.token).toHaveLength(64);
    expect(job.resetUrl).toBe(`http://localhost:5173/reset-password?token=${job.token}`);

    const expectedHash = crypto.createHash("sha256").update(job.token).digest("hex");
    const dbRowRes = await adminClient.query<{ token_hash: string; expires_at: Date }>(
      "SELECT token_hash, expires_at FROM password_reset_tokens WHERE user_id = $1",
      [userId],
    );
    expect(dbRowRes.rows).toHaveLength(1);
    expect(dbRowRes.rows[0]!.token_hash).toBe(expectedHash);
    expect(dbRowRes.rows[0]!.token_hash).not.toBe(job.token);
    expect(dbRowRes.rows[0]!.expires_at.getTime()).toBeLessThanOrEqual(Date.now() + 61 * 60_000);
  });

  it("valid reset token updates Argon2id hash, revokes all active sessions, invalidates old password, and rejects token replay", async () => {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "session_revoke@example.com",
        password: "OldPassword123!",
        displayName: "Session User",
      },
    });
    const oldToken = signupRes.json().accessToken as string;
    const userId = signupRes.json().user.id as string;

    // Create a second active session via login
    const secondLoginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "session_revoke@example.com",
        password: "OldPassword123!",
      },
    });
    expect(secondLoginRes.statusCode).toBe(200);

    // Issue reset token
    await app.inject({
      method: "POST",
      url: "/api/v1/auth/forgot-password",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "session_revoke@example.com" },
    });
    const rawToken = (enqueueMock.mock.calls[0]![0] as { token: string }).token;

    // Confirm reset
    const resetRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/reset-password",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        token: rawToken,
        newPassword: "NewStrongPassword456!",
      },
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json()).toEqual({
      ok: true,
      message: "Password reset successfully. Please log in with your new password.",
    });

    // All sessions must be revoked
    const activeSessions = await adminClient.query(
      "SELECT id FROM sessions WHERE user_id = $1 AND revoked_at IS NULL",
      [userId],
    );
    expect(activeSessions.rowCount).toBe(0);

    // Old access token / session is now rejected on /me
    const oldMeRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${oldToken}` },
    });
    expect(oldMeRes.statusCode).toBe(401);

    // Old password rejected, new password succeeds
    const oldLoginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "session_revoke@example.com",
        password: "OldPassword123!",
      },
    });
    expect(oldLoginRes.statusCode).toBe(401);

    const newLoginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "session_revoke@example.com",
        password: "NewStrongPassword456!",
      },
    });
    expect(newLoginRes.statusCode).toBe(200);

    // Replaying the consumed reset token fails with 400
    const replayRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/reset-password",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        token: rawToken,
        newPassword: "AnotherPassword789!",
      },
    });
    expect(replayRes.statusCode).toBe(400);
    expect(replayRes.json().error.code).toBe("INVALID_OR_EXPIRED_TOKEN");
  });

  it("rejects expired reset tokens cleanly", async () => {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "expired_reset@example.com",
        password: "OldPassword123!",
        displayName: "Expired Reset",
      },
    });
    const userId = signupRes.json().user.id as string;

    await app.inject({
      method: "POST",
      url: "/api/v1/auth/forgot-password",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "expired_reset@example.com" },
    });
    const rawToken = (enqueueMock.mock.calls[0]![0] as { token: string }).token;

    await adminClient.query(
      "UPDATE password_reset_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = $1",
      [userId],
    );

    const expiredRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/reset-password",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        token: rawToken,
        newPassword: "NewStrongPassword456!",
      },
    });
    expect(expiredRes.statusCode).toBe(400);
    expect(expiredRes.json().error.code).toBe("INVALID_OR_EXPIRED_TOKEN");

    const remaining = await adminClient.query(
      "SELECT id FROM password_reset_tokens WHERE user_id = $1",
      [userId],
    );
    expect(remaining.rowCount).toBe(0);
  });
});
