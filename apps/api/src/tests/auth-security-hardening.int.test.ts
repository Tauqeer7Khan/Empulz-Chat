import crypto from "node:crypto";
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

let ipSeq = 150;
function nextIp(): string {
  ipSeq += 1;
  return `198.51.103.${ipSeq}`;
}

function authHeaders(token: string) {
  return {
    authorization: `Bearer ${token}`,
    origin: baseTestConfig.WEB_ORIGIN,
  };
}

function encodeCoseEc2P256PublicKey(publicKey: crypto.KeyObject): Buffer {
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const x = Buffer.from(jwk.x, "base64url");
  const y = Buffer.from(jwk.y, "base64url");
  // CBOR map(5): { 1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x (32B), -3: y (32B) }
  return Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
    x,
    Buffer.from([0x22, 0x58, 0x20]),
    y,
  ]);
}

describe("Auth Security Hardening Integration Tests (Passkeys, Disposable Email, HIBP, Turnstile)", () => {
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
      "TRUNCATE passkey_credentials, mfa_recovery_codes, mfa_totp, channel_events, messages, channels, workspace_members, workspaces, users, sessions, audit_logs CASCADE",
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

  it("a) & e) supports passkey registration options, WebAuthn assertion auth flow, and blocks demo accounts with 403", async () => {
    const app = await buildApp(
      {
        db: appPool,
        valkey,
        config: baseTestConfig,
      },
      { logger: false },
    );

    try {
      const signupRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {
          email: "passkey-user@example.com",
          password: "StrongPasskeyUser123!",
          displayName: "Passkey User",
        },
      });
      expect(signupRes.statusCode).toBe(201);
      const { accessToken, user } = signupRes.json() as {
        accessToken: string;
        user: { id: string };
      };

      // Register-options generates challenge and stores in Valkey
      const regOptsRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/passkeys/register-options",
        remoteAddress: nextIp(),
        headers: authHeaders(accessToken),
      });
      expect(regOptsRes.statusCode).toBe(200);
      const regOpts = regOptsRes.json() as { challenge: string; rp: { id: string } };
      expect(typeof regOpts.challenge).toBe("string");
      expect(regOpts.rp.id).toBe("localhost");

      // Insert a real ECDSA P-256 passkey credential for the user and verify full auth-options -> auth-verify flow
      const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
      const cosePublicKey = encodeCoseEc2P256PublicKey(publicKey).toString("base64url");
      const credId = crypto.randomBytes(32).toString("base64url");

      await adminClient.query(
        `INSERT INTO passkey_credentials (user_id, credential_id, public_key, counter, transports, name)
         VALUES ($1, $2, $3, 0, ARRAY['internal'], 'Test Key')`,
        [user.id, credId, cosePublicKey],
      );

      const authOptsRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/passkeys/auth-options",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {},
      });
      expect(authOptsRes.statusCode).toBe(200);
      const authOpts = authOptsRes.json() as { challenge: string; rpId: string };
      expect(authOpts.rpId).toBe("localhost");

      const clientDataBuffer = Buffer.from(
        JSON.stringify({
          type: "webauthn.get",
          challenge: authOpts.challenge,
          origin: baseTestConfig.WEB_ORIGIN,
          crossOrigin: false,
        }),
        "utf8",
      );
      const rpIdHash = crypto.createHash("sha256").update("localhost").digest();
      const flags = Buffer.from([0x05]); // UP | UV
      const counterBuf = Buffer.alloc(4);
      counterBuf.writeUInt32BE(1, 0);
      const authenticatorData = Buffer.concat([rpIdHash, flags, counterBuf]);
      const clientDataHash = crypto.createHash("sha256").update(clientDataBuffer).digest();
      const signature = crypto.sign(
        "sha256",
        Buffer.concat([authenticatorData, clientDataHash]),
        privateKey,
      );

      const authVerifyRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/passkeys/auth-verify",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {
          response: {
            id: credId,
            rawId: credId,
            type: "public-key",
            response: {
              clientDataJSON: clientDataBuffer.toString("base64url"),
              authenticatorData: authenticatorData.toString("base64url"),
              signature: signature.toString("base64url"),
            },
            clientExtensionResults: {},
          },
        },
      });
      expect(authVerifyRes.statusCode).toBe(200);
      const authBody = authVerifyRes.json() as { accessToken: string; user: { id: string } };
      expect(authBody.user.id).toBe(user.id);
      expect(typeof authBody.accessToken).toBe("string");

      // Counter updated to 1
      const credCheck = await adminClient.query<{ counter: string | number }>(
        `SELECT counter FROM passkey_credentials WHERE credential_id = $1`,
        [credId],
      );
      expect(Number(credCheck.rows[0]?.counter)).toBe(1);

      // Demo account blocked from passkey registration with 403 LOGIN_DEMO_ACTION_BLOCKED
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

      const demoRegRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/passkeys/register-options",
        remoteAddress: nextIp(),
        headers: authHeaders(demoToken),
      });
      expect(demoRegRes.statusCode).toBe(403);
      expect((demoRegRes.json() as { error: { code: string } }).error.code).toBe(
        LOGIN_DEMO_ACTION_BLOCKED_CODE,
      );
    } finally {
      await app.close();
    }
  });

  it("b) rejects disposable emails on signup with 400 DISPOSABLE_EMAIL_REJECTED", async () => {
    const app = await buildApp({ db: appPool, valkey, config: baseTestConfig }, { logger: false });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {
          email: "throwaway@mailinator.com",
          password: "UniqueSafePassword123!",
          displayName: "Temp User",
        },
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code).toBe(
        "DISPOSABLE_EMAIL_REJECTED",
      );
    } finally {
      await app.close();
    }
  });

  it("c) & d) rejects breached passwords via HIBP k-anonymity (PASSWORD_PWNED) and falls back gracefully on timeout", async () => {
    const breachedPassword = "password123";
    const sha1 = crypto.createHash("sha1").update(breachedPassword).digest("hex").toUpperCase();
    const suffix = sha1.slice(5);

    const mockHibpBreachedFetch: typeof fetch = async () =>
      new Response(`${suffix}:42000\r\nAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA:1\r\n`, {
        status: 200,
      });

    const appBreached = await buildApp(
      { db: appPool, valkey, config: baseTestConfig, fetchImpl: mockHibpBreachedFetch },
      { logger: false },
    );
    try {
      const res = await appBreached.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {
          email: "pwned-user@example.com",
          password: breachedPassword,
          displayName: "Pwned User",
        },
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code).toBe("PASSWORD_PWNED");
    } finally {
      await appBreached.close();
    }

    const mockHibpTimeoutFetch: typeof fetch = async () => {
      throw new DOMException("Aborted", "AbortError");
    };

    const appTimeout = await buildApp(
      { db: appPool, valkey, config: baseTestConfig, fetchImpl: mockHibpTimeoutFetch },
      { logger: false },
    );
    try {
      const res = await appTimeout.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {
          email: "timeout-fallback@example.com",
          password: "UniqueSafePassword456!",
          displayName: "Timeout Fallback User",
        },
      });
      expect(res.statusCode).toBe(201);
    } finally {
      await appTimeout.close();
    }
  });
});
