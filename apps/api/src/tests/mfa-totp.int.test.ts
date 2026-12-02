import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { buildApp } from "../app.js";
import { generateTotpCode } from "../auth/totp.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { LOGIN_DEMO_ACTION_BLOCKED_CODE } from "../login-demo/guard.js";
import { runLoginDemoSeed } from "../login-demo/seed.js";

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
  APP_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"),
  GITHUB_CLIENT_ID: "gh-test-client-id",
  GITHUB_CLIENT_SECRET: "gh-test-client-secret",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_CLIENT_ID: "google-test-client-id",
  GOOGLE_CLIENT_SECRET: "google-test-client-secret",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

let ipSeq = 100;
function nextIp(): string {
  ipSeq += 1;
  return `198.51.102.${ipSeq}`;
}

function authHeaders(token: string) {
  return {
    authorization: `Bearer ${token}`,
    origin: baseTestConfig.WEB_ORIGIN,
  };
}

describe("TOTP 2FA & Recovery Codes Integration Tests (Migration 0030)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;

  beforeAll(async () => {
    await setupTestDatabase();
    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();
    appPool = new pg.Pool({ connectionString: runtimeUrl });
    valkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: 3 });
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE mfa_recovery_codes, mfa_totp, channel_events, messages, channels, workspace_members, workspaces, users, sessions, audit_logs CASCADE",
    );
    const keys = await valkey.keys("rl:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  afterAll(async () => {
    await appPool.end();
    await adminClient.end();
    await valkey.quit();
  });

  it("supports setup -> enable (10 recovery codes) -> login challenge (TOTP + single-use recovery code) -> disable -> demo 403", async () => {
    const app = await buildApp(
      {
        db: appPool,
        valkey,
        config: baseTestConfig,
      },
      { logger: false },
    );

    try {
      const password = "StrongMfaPassword123!";
      const signupRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {
          email: "mfa-user@example.com",
          password,
          displayName: "MFA User",
        },
      });
      expect(signupRes.statusCode).toBe(201);
      const { accessToken } = signupRes.json() as { accessToken: string };

      // 1. Setup TOTP
      const setupRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/mfa/totp/setup",
        remoteAddress: nextIp(),
        headers: authHeaders(accessToken),
      });
      expect(setupRes.statusCode).toBe(200);
      const { secret, otpauthUrl, qrCodeDataUrl } = setupRes.json() as {
        secret: string;
        otpauthUrl: string;
        qrCodeDataUrl: string;
      };
      expect(secret.length).toBeGreaterThanOrEqual(16);
      expect(otpauthUrl).toContain("otpauth://totp/");
      expect(qrCodeDataUrl).toMatch(/^data:image\/png;base64,/);

      // 2. Invalid code fails
      const badEnableRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/mfa/totp/enable",
        remoteAddress: nextIp(),
        headers: authHeaders(accessToken),
        payload: { code: "000000" },
      });
      expect(badEnableRes.statusCode).toBe(400);

      // 3. Valid TOTP code enables 2FA and returns 10 unique recovery codes
      const validCode = generateTotpCode(secret);
      const enableRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/mfa/totp/enable",
        remoteAddress: nextIp(),
        headers: authHeaders(accessToken),
        payload: { code: validCode },
      });
      expect(enableRes.statusCode).toBe(200);
      const { enabled, recoveryCodes } = enableRes.json() as {
        enabled: boolean;
        recoveryCodes: string[];
      };
      expect(enabled).toBe(true);
      expect(recoveryCodes).toHaveLength(10);
      expect(new Set(recoveryCodes).size).toBe(10);

      // 4. Login returns mfaRequired challenge instead of full session
      const loginRes1 = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: { email: "mfa-user@example.com", password },
      });
      expect(loginRes1.statusCode).toBe(200);
      const challenge1 = loginRes1.json() as { mfaRequired: boolean; mfaTicket: string };
      expect(challenge1.mfaRequired).toBe(true);
      expect(typeof challenge1.mfaTicket).toBe("string");

      // 5. Verify challenge with valid TOTP completes login
      const verifyTotpRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/mfa/verify",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {
          mfaTicket: challenge1.mfaTicket,
          code: generateTotpCode(secret),
          isRecoveryCode: false,
        },
      });
      expect(verifyTotpRes.statusCode).toBe(200);
      const totpSession = verifyTotpRes.json() as { accessToken: string; user: { email: string } };
      expect(totpSession.user.email).toBe("mfa-user@example.com");
      expect(typeof totpSession.accessToken).toBe("string");
      expect(
        verifyTotpRes.cookies.some((c) => c.name === "refresh_token" && c.value.length > 0),
      ).toBe(true);

      // 6. Recovery code completes login and marks code used
      const loginRes2 = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: { email: "mfa-user@example.com", password },
      });
      const challenge2 = loginRes2.json() as { mfaTicket: string };
      const firstRecoveryCode = recoveryCodes[0]!;

      const verifyRcRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/mfa/verify",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {
          mfaTicket: challenge2.mfaTicket,
          code: firstRecoveryCode,
          isRecoveryCode: true,
        },
      });
      expect(verifyRcRes.statusCode).toBe(200);

      // 7. Reusing the same recovery code is rejected (401)
      const reuseRcRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/mfa/verify",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {
          mfaTicket: challenge2.mfaTicket,
          code: firstRecoveryCode,
          isRecoveryCode: true,
        },
      });
      expect(reuseRcRes.statusCode).toBe(401);

      // 8. Disable 2FA removes mfa_totp + mfa_recovery_codes
      const disableRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/mfa/totp/disable",
        remoteAddress: nextIp(),
        headers: authHeaders(totpSession.accessToken),
        payload: { password, code: generateTotpCode(secret) },
      });
      expect(disableRes.statusCode).toBe(200);

      const statusAfterDisable = await app.inject({
        method: "GET",
        url: "/api/v1/auth/mfa/status",
        remoteAddress: nextIp(),
        headers: authHeaders(totpSession.accessToken),
      });
      expect(statusAfterDisable.json()).toEqual({
        totpEnabled: false,
        recoveryCodesRemaining: 0,
      });

      // 9. Demo accounts are blocked from 2FA setup/enable/disable with 403 LOGIN_DEMO_ACTION_BLOCKED
      await runLoginDemoSeed({ targetUrl: adminUrl });
      const demoLoginRes = await app.inject({
        method: "POST",
        url: "/api/v1/login-demo/login",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: { role: "owner" },
      });
      expect(demoLoginRes.statusCode).toBe(200);
      const { accessToken: demoToken } = demoLoginRes.json() as { accessToken: string };

      const demoSetupRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/mfa/totp/setup",
        remoteAddress: nextIp(),
        headers: authHeaders(demoToken),
      });
      expect(demoSetupRes.statusCode).toBe(403);
      expect((demoSetupRes.json() as { error: { code: string } }).error.code).toBe(
        LOGIN_DEMO_ACTION_BLOCKED_CODE,
      );
    } finally {
      await app.close();
    }
  });
});
