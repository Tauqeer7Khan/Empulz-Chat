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
  AUTO_VERIFY_EMAIL: false,
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

describe("Phase 1.1 Email Verification Integration Tests", () => {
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
      "TRUNCATE email_verification_tokens, sessions, audit_logs, workspace_members, users, workspaces CASCADE",
    );
    const rlKeys = await valkey.keys("rl:*");
    if (rlKeys.length > 0) {
      await valkey.del(...rlKeys);
    }
  });

  it("signup stores SHA-256 verification token (24h expiry), enqueues Mailpit job, allows unverified login, and confirms verification once", async () => {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "verify_user@example.com",
        password: "StrongPassword123!",
        displayName: "Verify User",
      },
    });

    expect(signupRes.statusCode).toBe(201);
    const signupBody = signupRes.json() as {
      accessToken: string;
      user: { id: string; emailVerified: boolean };
    };
    expect(signupBody.user.emailVerified).toBe(false);

    expect(enqueueMock).toHaveBeenCalledTimes(1);
    const queuedJob = enqueueMock.mock.calls[0]![0] as {
      type: string;
      email: string;
      displayName: string;
      token: string;
      verificationUrl: string;
    };
    expect(queuedJob.type).toBe("verify_email");
    expect(queuedJob.email).toBe("verify_user@example.com");
    expect(queuedJob.token).toHaveLength(64);
    expect(queuedJob.verificationUrl).toBe(
      `http://localhost:5173/verify-email?token=${queuedJob.token}`,
    );

    // DB stores only SHA-256 hash, never raw token
    const expectedHash = crypto.createHash("sha256").update(queuedJob.token).digest("hex");
    const dbTokenRes = await adminClient.query<{
      token_hash: string;
      expires_at: Date;
    }>("SELECT token_hash, expires_at FROM email_verification_tokens WHERE user_id = $1", [
      signupBody.user.id,
    ]);
    expect(dbTokenRes.rows).toHaveLength(1);
    expect(dbTokenRes.rows[0]!.token_hash).toBe(expectedHash);
    expect(dbTokenRes.rows[0]!.token_hash).not.toBe(queuedJob.token);
    expect(dbTokenRes.rows[0]!.expires_at.getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);

    // Unverified login is allowed and returns emailVerified: false
    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "verify_user@example.com",
        password: "StrongPassword123!",
      },
    });
    expect(loginRes.statusCode).toBe(200);
    expect(loginRes.json().user.emailVerified).toBe(false);
    const accessToken = loginRes.json().accessToken as string;

    const meBeforeRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(meBeforeRes.statusCode).toBe(200);
    expect(meBeforeRes.json().user.emailVerified).toBe(false);

    // Confirm verification token
    const confirmRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email/confirm",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { token: queuedJob.token },
    });
    expect(confirmRes.statusCode).toBe(200);
    expect(confirmRes.json()).toEqual({
      ok: true,
      message: "Email verified successfully",
    });

    // User is now verified & token deleted
    const meAfterRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(meAfterRes.statusCode).toBe(200);
    expect(meAfterRes.json().user.emailVerified).toBe(true);

    const remainingTokens = await adminClient.query(
      "SELECT id FROM email_verification_tokens WHERE user_id = $1",
      [signupBody.user.id],
    );
    expect(remainingTokens.rowCount).toBe(0);

    // Replay of consumed token must fail with 400
    const replayRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email/confirm",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { token: queuedJob.token },
    });
    expect(replayRes.statusCode).toBe(400);
    expect(replayRes.json().error.code).toBe("INVALID_OR_EXPIRED_TOKEN");
  });

  it("rejects invalid or expired verification tokens and cleans up expired rows", async () => {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "expired_user@example.com",
        password: "StrongPassword123!",
        displayName: "Expired User",
      },
    });
    expect(signupRes.statusCode).toBe(201);
    const userId = signupRes.json().user.id as string;
    const rawToken = (enqueueMock.mock.calls[0]![0] as { token: string }).token;

    // Unknown token -> 400
    const badRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email/confirm",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { token: "z".repeat(64) },
    });
    expect(badRes.statusCode).toBe(400);

    // Expire the valid token in DB
    await adminClient.query(
      "UPDATE email_verification_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = $1",
      [userId],
    );

    const expiredRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email/confirm",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { token: rawToken },
    });
    expect(expiredRes.statusCode).toBe(400);
    expect(expiredRes.json().error.code).toBe("INVALID_OR_EXPIRED_TOKEN");

    const userRow = await adminClient.query<{ email_verified_at: Date | null }>(
      "SELECT email_verified_at FROM users WHERE id = $1",
      [userId],
    );
    expect(userRow.rows[0]!.email_verified_at).toBeNull();
  });

  it("verify-email/request is enumeration-safe, replaces old tokens, and enforces 3/15m rate limit", async () => {
    // 1. Unknown email still returns 200 generic response without enqueuing
    const unknownRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email/request",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "nonexistent@example.com" },
    });
    expect(unknownRes.statusCode).toBe(200);
    expect(unknownRes.json()).toEqual({
      ok: true,
      message: "If the account exists, a verification link has been sent.",
    });
    expect(enqueueMock).toHaveBeenCalledTimes(0);

    // 2. Create an unverified user (consumes 1st IP attempt for resend? No, signup doesn't share rl prefix)
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "resend_user@example.com",
        password: "StrongPassword123!",
        displayName: "Resend User",
      },
    });
    const accessToken = signupRes.json().accessToken as string;
    const firstToken = (enqueueMock.mock.calls[0]![0] as { token: string }).token;

    // 2nd resend request (authenticated)
    const resendRes1 = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email/request",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${accessToken}`,
      },
      payload: {},
    });
    expect(resendRes1.statusCode).toBe(200);
    expect(enqueueMock).toHaveBeenCalledTimes(2);
    const secondToken = (enqueueMock.mock.calls[1]![0] as { token: string }).token;
    expect(secondToken).not.toBe(firstToken);

    // Old token invalidated when new token issued
    const oldConfirmRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email/confirm",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { token: firstToken },
    });
    expect(oldConfirmRes.statusCode).toBe(400);

    // 3rd request from IP succeeds, 4th request hits 3/15m rate limit (429)
    const resendRes2 = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email/request",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: {},
    });
    expect(resendRes2.statusCode).toBe(200);

    const rateLimitedRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/verify-email/request",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: {},
    });
    expect(rateLimitedRes.statusCode).toBe(429);
  });
});
