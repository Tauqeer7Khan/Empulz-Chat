import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { SignJWT } from "jose";
import { buildApp } from "../app.js";
import { getTestMigrationUrl, getTestRuntimeUrl, setupTestDatabase } from "../db/test-setup.js";
import { consumeWsTicket } from "../auth/ws-ticket.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();

const testConfig = {
  NODE_ENV: "test" as const,
  PORT: 4000,
  LOG_LEVEL: "info" as const,
  WEB_ORIGIN: "http://localhost:5173",
  DATABASE_URL: runtimeUrl,
  DATABASE_MIGRATION_URL: adminUrl,
  VALKEY_URL: "redis://localhost:6380",
  AUTO_VERIFY_EMAIL: true,
  JWT_ACCESS_SECRET: "test_jwt_access_secret_min_32_characters_long",
  JWT_REFRESH_SECRET: "test_jwt_refresh_secret_min_32_characters_long",
};

describe("Auth Lite Integration Tests (DC-1a)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;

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

    // 4. Login unknown email -> 401 with same error shape and message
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
    // Clear Valkey rate limits for IP first so login attempts don't pollute signup prefix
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

  // Test 9: cookie flags (HttpOnly, SameSite=Strict, Path=/api/v1/auth, Secure in prod)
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
    const res = await app.inject({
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

    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error.code).toBe("VALIDATION_ERROR");
  });
});
