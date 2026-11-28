import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { SignJWT } from "jose";
import { buildApp } from "../app.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { consumeWsTicket } from "../auth/ws-ticket.js";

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

describe("Auth Lite Integration Tests (DC-1a)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const dummyVerifySpy = vi.fn().mockResolvedValue(undefined);

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testConfig.VALKEY_URL);

    app = await buildApp(
      { db: appPool, valkey, config: testConfig, dummyVerifyPassword: dummyVerifySpy },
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
    dummyVerifySpy.mockClear();

    // Truncate tables and clear rate limit keys in Valkey
    await adminClient.query(
      "TRUNCATE sessions, audit_logs, workspace_members, users, workspaces CASCADE",
    );
    const keys = await valkey.keys("rl:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
    const ticketKeys = await valkey.keys("ws:ticket:*");
    if (ticketKeys.length > 0) {
      await valkey.del(...ticketKeys);
    }
  });

  // Test 1: signup creates an argon2id hash and never stores plaintext
  it("Test 1: signup creates an argon2id hash ($argon2id$ prefix) and never stores plaintext", async () => {
    const rawPassword = "ValidPassword123!";
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "alice@example.com",
        password: rawPassword,
        displayName: "Alice",
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.user.email).toBe("alice@example.com");
    expect(body.accessToken).toBeDefined();

    // Query DB directly
    const userRes = await adminClient.query(
      "SELECT password_hash FROM users WHERE email = 'alice@example.com'",
    );
    expect(userRes.rows.length).toBe(1);
    const hash = userRes.rows[0].password_hash;
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(hash).not.toContain(rawPassword);
  });

  // Test 2: login ok / wrong password 401 / unknown email 401 with same body
  it("Test 2: login ok / wrong password 401 / unknown email 401 with the exact same error body", async () => {
    // 1. Sign up user
    await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "bob@example.com",
        password: "ValidPassword123!",
        displayName: "Bob",
      },
    });

    // 2. Login OK
    const okRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "bob@example.com",
        password: "ValidPassword123!",
      },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().accessToken).toBeDefined();

    // 3. Login wrong password -> 401
    dummyVerifySpy.mockClear();
    const wrongPwRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "bob@example.com",
        password: "WrongPassword999!",
      },
    });
    expect(wrongPwRes.statusCode).toBe(401);
    const wrongPwBody = wrongPwRes.json();
    expect(wrongPwBody.error.code).toBe("UNAUTHORIZED");
    expect(wrongPwBody.error.message).toBe("Invalid email or password");
    // Known email -> dummyVerify is NOT called (real verify is performed)
    expect(dummyVerifySpy).not.toHaveBeenCalled();

    // 4. Login unknown email -> 401 with same error shape and message
    dummyVerifySpy.mockClear();
    const unknownEmailRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "nonexistent@example.com",
        password: "WrongPassword999!",
      },
    });
    expect(unknownEmailRes.statusCode).toBe(401);
    const unknownEmailBody = unknownEmailRes.json();
    expect(unknownEmailBody.error.code).toBe("UNAUTHORIZED");
    expect(unknownEmailBody.error.message).toBe("Invalid email or password");
    expect(wrongPwBody.error.message).toEqual(unknownEmailBody.error.message);
    // Unknown email -> dummyVerify IS called observable spy
    expect(dummyVerifySpy).toHaveBeenCalledTimes(1);
  });

  // Test 3: refresh rotates and old token fails
  it("Test 3: refresh rotates the refresh token and the old token fails", async () => {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "carol@example.com",
        password: "ValidPassword123!",
        displayName: "Carol",
      },
    });
    expect(signupRes.statusCode).toBe(201);

    const cookieHeader = signupRes.headers["set-cookie"] as string;
    expect(cookieHeader).toBeDefined();
    const token1 = cookieHeader.split(";")[0]?.split("=")[1];
    expect(token1).toBeDefined();

    // 1st Refresh: uses token1
    const refreshRes1 = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        cookie: `refresh_token=${token1}`,
      },
    });
    expect(refreshRes1.statusCode).toBe(200);
    expect(refreshRes1.json().accessToken).toBeDefined();

    const newCookieHeader = refreshRes1.headers["set-cookie"] as string;
    expect(newCookieHeader).toBeDefined();
    const token2 = newCookieHeader.split(";")[0]?.split("=")[1];
    expect(token2).toBeDefined();
    expect(token2).not.toBe(token1);

    // Using token2 succeeds
    const refreshRes2 = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        cookie: `refresh_token=${token2}`,
      },
    });
    expect(refreshRes2.statusCode).toBe(200);
  });

  // Test 4: reuse of an old refresh token revokes the session
  it("Test 4: reuse of an old refresh token revokes the session and subsequent requests fail", async () => {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "dave@example.com",
        password: "ValidPassword123!",
        displayName: "Dave",
      },
    });
    const token1 = (signupRes.headers["set-cookie"] as string).split(";")[0]?.split("=")[1];

    // Refresh once: token1 -> token2 (token1 is now stored as prev_refresh_token_hash)
    const refresh1 = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        cookie: `refresh_token=${token1}`,
      },
    });
    const token2 = (refresh1.headers["set-cookie"] as string).split(";")[0]?.split("=")[1];

    // Attacker attempts to replay token1
    const reuseRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        cookie: `refresh_token=${token1}`,
      },
    });
    expect(reuseRes.statusCode).toBe(401);
    expect(reuseRes.json().error.message).toMatch(/reuse detected/i);

    // Legitimate user attempting to use token2 now fails because session was revoked!
    const token2Res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        cookie: `refresh_token=${token2}`,
      },
    });
    expect(token2Res.statusCode).toBe(401);
  });

  // Test 5: logout revokes (access token with that sid then returns 401)
  it("Test 5: logout revokes session and access token with that sid then returns 401", async () => {
    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "eve@example.com",
        password: "ValidPassword123!",
        displayName: "Eve",
      },
    });
    const { accessToken } = loginRes.json();
    const cookie = loginRes.headers["set-cookie"] as string;

    // Verify /me works before logout
    const meBefore = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: {
        authorization: `Bearer ${accessToken}`,
      },
    });
    expect(meBefore.statusCode).toBe(200);

    // Logout
    const logoutRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${accessToken}`,
        cookie,
      },
    });
    expect(logoutRes.statusCode).toBe(200);

    // Verify /me returns 401 after logout
    const meAfter = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: {
        authorization: `Bearer ${accessToken}`,
      },
    });
    expect(meAfter.statusCode).toBe(401);
    expect(meAfter.json().error.code).toBe("UNAUTHORIZED");
  });

  // Test 6: unauthenticated /me -> 401, expired and tampered JWT -> 401
  it("Test 6: unauthenticated /me -> 401, expired and tampered JWT -> 401", async () => {
    // 1. Missing Authorization header
    const noAuth = await app.inject({
      method: "GET",
      url: "/api/v1/me",
    });
    expect(noAuth.statusCode).toBe(401);

    // 2. Tampered JWT signature
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "frank@example.com",
        password: "ValidPassword123!",
        displayName: "Frank",
      },
    });
    const { accessToken } = signupRes.json();
    const tampered = accessToken.slice(0, -6) + "xxxxxx";

    const tamperedRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${tampered}` },
    });
    expect(tamperedRes.statusCode).toBe(401);

    // 3. Expired JWT
    const expiredSecret = new TextEncoder().encode(testConfig.JWT_ACCESS_SECRET);
    const expiredToken = await new SignJWT({ sid: "018f0000-0000-7000-0000-000000000001" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("018f0000-0000-7000-0000-000000000002")
      .setIssuer("empulz-chat")
      .setAudience("empulz-client")
      .setIssuedAt(Math.floor(Date.now() / 1000) - 3600)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 1800) // expired 30 mins ago
      .sign(expiredSecret);

    const expiredRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${expiredToken}` },
    });
    expect(expiredRes.statusCode).toBe(401);
  });

  // Test 7: 429 on 6th login in a minute and on 11th signup, with Retry-After
  it("Test 7: 429 on 6th login in a minute and on 11th signup, with Retry-After and X-RateLimit-* headers", async () => {
    // Test login rate limit (5 per min per IP)
    for (let i = 1; i <= 5; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: { email: "login_rl@example.com", password: "WrongPassword1!" },
      });
      expect(res.statusCode).toBe(401);
      expect(Number(res.headers["x-ratelimit-remaining"])).toBe(5 - i);
    }

    // 6th login must 429
    const blockedLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "login_rl@example.com", password: "WrongPassword1!" },
    });
    expect(blockedLogin.statusCode).toBe(429);
    expect(blockedLogin.headers["retry-after"]).toBeDefined();
    expect(Number(blockedLogin.headers["retry-after"])).toBeGreaterThan(0);
    expect(Number(blockedLogin.headers["x-ratelimit-remaining"])).toBe(0);

    // Test signup rate limit (10 per hour per IP)
    const keys = await valkey.keys("rl:signup:*");
    if (keys.length > 0) await valkey.del(...keys);

    for (let i = 1; i <= 10; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: {
          email: `signup_rl_${i}@example.com`,
          password: "ValidPassword123!",
          displayName: `User ${i}`,
        },
      });
      expect(res.statusCode).toBe(201);
    }

    // 11th signup must 429
    const blockedSignup = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "signup_rl_11@example.com",
        password: "ValidPassword123!",
        displayName: "User 11",
      },
    });
    expect(blockedSignup.statusCode).toBe(429);
    expect(blockedSignup.headers["retry-after"]).toBeDefined();
  });

  // Test 8: ws-ticket works once, second consume returns null, expired returns null
  it("Test 8: ws-ticket works once, second consume returns null, expired ticket returns null", async () => {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "grace@example.com",
        password: "ValidPassword123!",
        displayName: "Grace",
      },
    });
    const { accessToken, user } = signupRes.json();

    // Request ticket
    const ticketRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${accessToken}`,
      },
    });
    expect(ticketRes.statusCode).toBe(200);
    const { ticket, expiresIn } = ticketRes.json();
    expect(ticket).toBeDefined();
    expect(expiresIn).toBe(30);

    // Check Valkey key TTL directly before consuming
    const ticketTtl = await valkey.ttl(`ws:ticket:${ticket}`);
    expect(ticketTtl).toBeGreaterThan(0);
    expect(ticketTtl).toBeLessThanOrEqual(30);

    // 1st consume: returns payload
    const consumed1 = await consumeWsTicket(valkey, ticket);
    expect(consumed1).not.toBeNull();
    expect(consumed1!.userId).toBe(user.id);

    // 2nd consume: atomic GETDEL already removed it -> null
    const consumed2 = await consumeWsTicket(valkey, ticket);
    expect(consumed2).toBeNull();

    // Expired or non-existent ticket -> null
    const expiredConsumed = await consumeWsTicket(valkey, "nonexistent-ticket-hash-1234");
    expect(expiredConsumed).toBeNull();
  });

  // Test 10: refresh cookie has HttpOnly, SameSite=Strict, Path=/api/v1/auth
  it("Test 10: refresh cookie has HttpOnly, SameSite=Strict, Path=/api/v1/auth", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "heidi@example.com",
        password: "ValidPassword123!",
        displayName: "Heidi",
      },
    });

    const cookieHeader = res.headers["set-cookie"] as string;
    expect(cookieHeader).toBeDefined();
    expect(cookieHeader).toContain("HttpOnly");
    expect(cookieHeader).toContain("SameSite=Strict");
    expect(cookieHeader).toContain("Path=/api/v1/auth");
  });

  // Test 12: logs contain no password, token or cookie value
  it("Test 12: audit logs contain no password, token, or cookie value", async () => {
    await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "ivan@example.com",
        password: "SuperSecretPassword123!",
        displayName: "Ivan",
      },
    });

    const auditRes = await adminClient.query(
      "SELECT action, metadata FROM audit_logs WHERE actor_type = 'user'",
    );
    expect(auditRes.rows.length).toBeGreaterThan(0);
    for (const row of auditRes.rows) {
      const metaStr = JSON.stringify(row.metadata);
      expect(metaStr).not.toContain("SuperSecretPassword123!");
      expect(metaStr).not.toContain("password");
      expect(metaStr).not.toContain("token");
      expect(metaStr).not.toContain("cookie");
    }
  });

  // Test 13: unknown extra body keys are rejected with 400
  it("Test 13: unknown extra body keys are rejected with 400 (Zod strict)", async () => {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "judy@example.com",
        password: "ValidPassword123!",
        displayName: "Judy",
        admin: true, // Unknown extra key
        role: "superuser", // Unknown extra key
      },
    });
    expect(signupRes.statusCode).toBe(400);
    expect(signupRes.json().error.code).toBe("VALIDATION_ERROR");

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "judy@example.com",
        password: "ValidPassword123!",
        extra: "unexpected",
      },
    });
    expect(loginRes.statusCode).toBe(400);
    expect(loginRes.json().error.code).toBe("VALIDATION_ERROR");

    const okSignup = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "judy@example.com",
        password: "ValidPassword123!",
        displayName: "Judy",
      },
    });
    const { accessToken } = okSignup.json();
    const patchRes = await app.inject({
      method: "PATCH",
      url: "/api/v1/me",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${accessToken}`,
      },
      payload: {
        displayName: "Judy Updated",
        email: "evil@example.com", // Unknown extra key on updateMeSchema
      },
    });
    expect(patchRes.statusCode).toBe(400);
    expect(patchRes.json().error.code).toBe("VALIDATION_ERROR");
  });

  // Full end-to-end lifecycle test
  it("Full lifecycle: signup -> login -> /me -> refresh -> ws-ticket -> logout -> /me 401", async () => {
    const email = "lifecycle@example.com";
    const password = "LifecyclePassword123!";

    // 1. Signup
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email, password, displayName: "Lifecycle User" },
    });
    expect(signupRes.statusCode).toBe(201);

    // 2. Login
    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email, password },
    });
    expect(loginRes.statusCode).toBe(200);
    const accessToken1 = loginRes.json().accessToken as string;
    const cookie1 = loginRes.headers["set-cookie"] as string;
    const refresh1 = cookie1.split(";")[0]!;

    // 3. /me
    const meRes = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${accessToken1}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().user.email).toBe(email);

    // 4. Refresh
    const refreshRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { origin: testConfig.WEB_ORIGIN, cookie: refresh1 },
    });
    expect(refreshRes.statusCode).toBe(200);
    const accessToken2 = refreshRes.json().accessToken as string;
    const cookie2 = refreshRes.headers["set-cookie"] as string;
    const refresh2 = cookie2.split(";")[0]!;
    expect(refresh2).not.toBe(refresh1);

    // 5. ws-ticket
    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${accessToken2}`,
      },
    });
    expect(wsRes.statusCode).toBe(200);
    expect(wsRes.json().ticket).toBeDefined();
    expect(wsRes.json().expiresIn).toBe(30);

    // 6. Logout
    const logoutRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        authorization: `Bearer ${accessToken2}`,
        cookie: refresh2,
      },
    });
    expect(logoutRes.statusCode).toBe(200);

    // 7. /me -> 401 after logout
    const meAfter = await app.inject({
      method: "GET",
      url: "/api/v1/me",
      headers: { authorization: `Bearer ${accessToken2}` },
    });
    expect(meAfter.statusCode).toBe(401);
  });

  // =========================================================================
  // Section B: DC-1a Hardening Automated Tests
  // =========================================================================
  describe("DC-1a Hardening Specifications (Section B)", () => {
    // B.1: Set-Cookie on login/refresh has HttpOnly, SameSite=Strict, Path=/api/v1/auth (and Secure in production)
    it("B.1: Set-Cookie on login and refresh contains HttpOnly, SameSite=Strict, Path=/api/v1/auth; with NODE_ENV=production config it also contains Secure", async () => {
      // 1. In standard test configuration:
      const signupRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: {
          email: "cookie_test@example.com",
          password: "ValidPassword123!",
          displayName: "Cookie Test",
        },
      });
      expect(signupRes.statusCode).toBe(201);
      const testCookie = signupRes.headers["set-cookie"] as string;
      expect(testCookie).toContain("HttpOnly");
      expect(testCookie).toContain("SameSite=Strict");
      expect(testCookie).toContain("Path=/api/v1/auth");
      expect(testCookie).not.toContain("Secure;");

      const testToken = testCookie.split(";")[0]?.split("=")[1];
      const refreshRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: {
          origin: testConfig.WEB_ORIGIN,
          cookie: `refresh_token=${testToken}`,
        },
      });
      expect(refreshRes.statusCode).toBe(200);
      const testRefreshCookie = refreshRes.headers["set-cookie"] as string;
      expect(testRefreshCookie).toContain("HttpOnly");
      expect(testRefreshCookie).toContain("SameSite=Strict");
      expect(testRefreshCookie).toContain("Path=/api/v1/auth");

      // 2. In NODE_ENV=production configuration (with AUTO_VERIFY_EMAIL=false so it boots):
      const prodConfig = {
        ...testConfig,
        NODE_ENV: "production" as const,
        AUTO_VERIFY_EMAIL: false,
      };
      const prodApp = await buildApp(
        { db: appPool, valkey, config: prodConfig },
        { logger: false },
      );

      // Verify the user email in DB so login is permitted with AUTO_VERIFY_EMAIL=false
      await adminClient.query(
        "UPDATE users SET email_verified_at = now() WHERE email = 'cookie_test@example.com'",
      );

      // Login in production app
      const prodLoginRes = await prodApp.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: prodConfig.WEB_ORIGIN },
        payload: {
          email: "cookie_test@example.com",
          password: "ValidPassword123!",
        },
      });
      expect(prodLoginRes.statusCode).toBe(200);
      const prodLoginCookie = prodLoginRes.headers["set-cookie"] as string;
      expect(prodLoginCookie).toContain("HttpOnly");
      expect(prodLoginCookie).toContain("SameSite=Strict");
      expect(prodLoginCookie).toContain("Path=/api/v1/auth");
      expect(prodLoginCookie).toContain("Secure");

      // Refresh in production app
      const prodToken = prodLoginCookie.split(";")[0]?.split("=")[1];
      const prodRefreshRes = await prodApp.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        headers: {
          origin: prodConfig.WEB_ORIGIN,
          cookie: `refresh_token=${prodToken}`,
        },
      });
      expect(prodRefreshRes.statusCode).toBe(200);
      const prodRefreshCookie = prodRefreshRes.headers["set-cookie"] as string;
      expect(prodRefreshCookie).toContain("HttpOnly");
      expect(prodRefreshCookie).toContain("SameSite=Strict");
      expect(prodRefreshCookie).toContain("Path=/api/v1/auth");
      expect(prodRefreshCookie).toContain("Secure");

      await prodApp.close();
    });

    // B.2: After signup+login: password_hash starts with $argon2id$, refresh_token_hash matches 64 hex, no metadata leaks
    it("B.2: After signup+login: users.password_hash starts with '$argon2id$', sessions.refresh_token_hash is 64-char hex, and no audit_logs.metadata leaks secret keys/values", async () => {
      const email = "audit_redaction@example.com";
      const signupRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: {
          email,
          password: "ValidPassword123!",
          displayName: "Audit User",
        },
      });
      expect(signupRes.statusCode).toBe(201);
      const userId = signupRes.json().user.id;

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: { email, password: "ValidPassword123!" },
      });
      expect(loginRes.statusCode).toBe(200);

      // Check users.password_hash
      const userDbRes = await adminClient.query("SELECT password_hash FROM users WHERE id = $1", [
        userId,
      ]);
      expect(userDbRes.rows.length).toBe(1);
      expect(userDbRes.rows[0].password_hash.startsWith("$argon2id$")).toBe(true);

      // Check sessions.refresh_token_hash
      const sessionDbRes = await adminClient.query(
        "SELECT refresh_token_hash FROM sessions WHERE user_id = $1",
        [userId],
      );
      expect(sessionDbRes.rows.length).toBeGreaterThan(0);
      for (const row of sessionDbRes.rows) {
        expect(row.refresh_token_hash).toMatch(/^[0-9a-f]{64}$/);
      }

      // Check audit_logs.metadata for all rows belonging to that user
      const userAuditRes = await adminClient.query(
        "SELECT action, metadata FROM audit_logs WHERE actor_id = $1",
        [userId],
      );
      expect(userAuditRes.rows.length).toBeGreaterThan(0);
      const forbiddenRegex = /password|token|hash|secret|cookie/i;
      for (const row of userAuditRes.rows) {
        const metadata = row.metadata as Record<string, unknown>;
        for (const [key, value] of Object.entries(metadata)) {
          expect(key).not.toMatch(forbiddenRegex);
          expect(String(value)).not.toMatch(forbiddenRegex);
        }
      }
    });

    // B.3: POST /auth/login and /auth/signup with bad/missing Origin -> 403
    it("B.3: POST /auth/login and /auth/signup with bad or missing Origin returns 403", async () => {
      // 1. Signup without Origin header -> 403
      const signupNoOrigin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        payload: {
          email: "origin_test1@example.com",
          password: "ValidPassword123!",
          displayName: "No Origin",
        },
      });
      expect(signupNoOrigin.statusCode).toBe(403);
      expect(signupNoOrigin.json().error.code).toBe("FORBIDDEN");

      // 2. Signup with mismatched Origin -> 403
      const signupBadOrigin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: { origin: "http://attacker-site.com" },
        payload: {
          email: "origin_test2@example.com",
          password: "ValidPassword123!",
          displayName: "Bad Origin",
        },
      });
      expect(signupBadOrigin.statusCode).toBe(403);
      expect(signupBadOrigin.json().error.code).toBe("FORBIDDEN");

      // 3. Login without Origin header -> 403
      const loginNoOrigin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: {
          email: "origin_test1@example.com",
          password: "ValidPassword123!",
        },
      });
      expect(loginNoOrigin.statusCode).toBe(403);
      expect(loginNoOrigin.json().error.code).toBe("FORBIDDEN");

      // 4. Login with mismatched Origin -> 403
      const loginBadOrigin = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: "http://attacker-site.com" },
        payload: {
          email: "origin_test1@example.com",
          password: "ValidPassword123!",
        },
      });
      expect(loginBadOrigin.statusCode).toBe(403);
      expect(loginBadOrigin.json().error.code).toBe("FORBIDDEN");
    });

    // B.4: Login failure body and status code identical for wrong-password vs unknown-email
    it("B.4: Login failure body and status code are strictly identical for wrong-password vs unknown-email", async () => {
      // Sign up a user
      await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: {
          email: "identical_error@example.com",
          password: "CorrectPassword123!",
          displayName: "Identical Error",
        },
      });

      // Wrong password attempt
      const wrongPw = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: {
          email: "identical_error@example.com",
          password: "WrongPassword999!",
        },
      });

      // Unknown email attempt
      const unknownEmail = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: {
          email: "nonexistent_email_404@example.com",
          password: "WrongPassword999!",
        },
      });

      expect(wrongPw.statusCode).toBe(401);
      expect(unknownEmail.statusCode).toBe(401);

      const wrongPwJson = wrongPw.json();
      const unknownEmailJson = unknownEmail.json();

      expect(wrongPwJson.error.code).toBe(unknownEmailJson.error.code);
      expect(wrongPwJson.error.code).toBe("UNAUTHORIZED");
      expect(wrongPwJson.error.message).toBe(unknownEmailJson.error.message);
      expect(wrongPwJson.error.message).toBe("Invalid email or password");
    });

    // B.5: Test 6 timing: dummy-verify call is observable and called for unknown email
    it("B.5: Dummy-verify Argon2 call is observable (spy) and called strictly for unknown email, not for known email with wrong password", async () => {
      // Create user
      await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: {
          email: "dummy_verify_user@example.com",
          password: "CorrectPassword123!",
          displayName: "Dummy Verify User",
        },
      });

      // 1. Unknown email: dummy verify MUST be called
      dummyVerifySpy.mockClear();
      const resUnknown = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: {
          email: "completely_unknown_user@example.com",
          password: "AnyPassword123!",
        },
      });
      expect(resUnknown.statusCode).toBe(401);
      expect(dummyVerifySpy).toHaveBeenCalledTimes(1);

      // 2. Known email with wrong password: dummy verify MUST NOT be called (real verifyPassword runs)
      dummyVerifySpy.mockClear();
      const resWrongPw = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: {
          email: "dummy_verify_user@example.com",
          password: "WrongPassword123!",
        },
      });
      expect(resWrongPw.statusCode).toBe(401);
      expect(dummyVerifySpy).not.toHaveBeenCalled();
    });

    // B.6: Rate limiter fails closed with 503 when Valkey is down (closed port, zero container manipulation)
    it("B.6: Rate limiter fails closed with 503 when Valkey is down (simulated via closed port without touching docker)", async () => {
      // Connect to closed port 6399 on localhost (no server running there)
      const offlineValkey = new Redis("redis://127.0.0.1:6399", {
        maxRetriesPerRequest: 0,
        enableOfflineQueue: false,
        retryStrategy: () => null, // Do not retry connection
        lazyConnect: true,
      });

      const appOfflineValkey = await buildApp(
        { db: appPool, valkey: offlineValkey, config: testConfig },
        { logger: false },
      );

      const res = await appOfflineValkey.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: {
          email: "anyone@example.com",
          password: "Password123!",
        },
      });

      expect(res.statusCode).toBe(503);
      const body = res.json();
      expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
      expect(body.error.message).toMatch(/rate limit/i);

      await offlineValkey.disconnect();
      await appOfflineValkey.close();
    });

    // B.7: WS ticket via POST /auth/ws-ticket, assert TTL <= 30s, and single-use atomic consumption
    it("B.7: WS ticket via POST /auth/ws-ticket: assert TTL <= 30s and single-use atomic consumption (2nd consume is null)", async () => {
      const signupRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: {
          email: "ws_hardening@example.com",
          password: "ValidPassword123!",
          displayName: "WS User",
        },
      });
      const { accessToken, user } = signupRes.json();

      const ticketRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/ws-ticket",
        headers: {
          origin: testConfig.WEB_ORIGIN,
          authorization: `Bearer ${accessToken}`,
        },
      });
      expect(ticketRes.statusCode).toBe(200);
      const { ticket, expiresIn } = ticketRes.json();
      expect(ticket).toBeDefined();
      expect(expiresIn).toBe(30);

      // Check TTL in Valkey directly
      const ttl = await valkey.ttl(`ws:ticket:${ticket}`);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(30);

      // 1st consume: succeeds and returns payload
      const firstConsume = await consumeWsTicket(valkey, ticket);
      expect(firstConsume).not.toBeNull();
      expect(firstConsume!.userId).toBe(user.id);

      // 2nd consume: atomic GETDEL already deleted the key -> returns null
      const secondConsume = await consumeWsTicket(valkey, ticket);
      expect(secondConsume).toBeNull();
    });

    // E.1: Logout clearCookie uses the exact same attributes as setCookie
    it("E.1: Logout clearCookie uses HttpOnly, SameSite=Strict, Path=/api/v1/auth, and Secure in production", async () => {
      // 1. Standard non-production config
      const signupRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: { origin: testConfig.WEB_ORIGIN },
        payload: {
          email: "logout_cookie_test@example.com",
          password: "ValidPassword123!",
          displayName: "Logout Cookie",
        },
      });
      const cookie = signupRes.headers["set-cookie"] as string;
      const { accessToken } = signupRes.json();

      const logoutRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/logout",
        headers: {
          origin: testConfig.WEB_ORIGIN,
          authorization: `Bearer ${accessToken}`,
          cookie: cookie.split(";")[0]!,
        },
      });
      expect(logoutRes.statusCode).toBe(200);
      const clearHeader = logoutRes.headers["set-cookie"] as string;
      expect(clearHeader).toContain("refresh_token=;");
      expect(clearHeader).toContain("HttpOnly");
      expect(clearHeader).toContain("SameSite=Strict");
      expect(clearHeader).toContain("Path=/api/v1/auth");
      expect(clearHeader).not.toContain("Secure;");

      // 2. Production config: clearCookie also contains Secure
      const prodConfig = {
        ...testConfig,
        NODE_ENV: "production" as const,
        AUTO_VERIFY_EMAIL: false,
      };
      const prodApp = await buildApp(
        { db: appPool, valkey, config: prodConfig },
        { logger: false },
      );

      await adminClient.query(
        "UPDATE users SET email_verified_at = now() WHERE email = 'logout_cookie_test@example.com'",
      );

      const prodLogin = await prodApp.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { origin: prodConfig.WEB_ORIGIN },
        payload: {
          email: "logout_cookie_test@example.com",
          password: "ValidPassword123!",
        },
      });
      const prodCookie = prodLogin.headers["set-cookie"] as string;
      const prodLogout = await prodApp.inject({
        method: "POST",
        url: "/api/v1/auth/logout",
        headers: {
          origin: prodConfig.WEB_ORIGIN,
          authorization: `Bearer ${prodLogin.json().accessToken}`,
          cookie: prodCookie.split(";")[0]!,
        },
      });
      expect(prodLogout.statusCode).toBe(200);
      const prodClearHeader = prodLogout.headers["set-cookie"] as string;
      expect(prodClearHeader).toContain("refresh_token=;");
      expect(prodClearHeader).toContain("HttpOnly");
      expect(prodClearHeader).toContain("SameSite=Strict");
      expect(prodClearHeader).toContain("Path=/api/v1/auth");
      expect(prodClearHeader).toContain("Secure");

      await prodApp.close();
    });
  });
});
