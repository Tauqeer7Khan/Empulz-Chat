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

describe("Personal Security Access Log & Active Session Management Integration Tests", () => {
  let adminPool: pg.Pool;
  let runtimePool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await setupTestDatabase();
    adminPool = new pg.Pool({ connectionString: adminUrl });
    runtimePool = new pg.Pool({ connectionString: runtimeUrl });
    valkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: null, lazyConnect: true });
    await valkey.connect();
    app = await buildApp({
      config: testConfig,
      db: runtimePool,
      valkey,
    });
    await app.ready();
  });

  beforeEach(async () => {
    await adminPool.query("TRUNCATE sessions, audit_logs, users CASCADE");
    await valkey.flushdb();
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await runtimePool.end();
    await adminPool.end();
  });

  it("returns user's own auth access logs isolated from other users", async () => {
    const aliceSignup = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120.0.0.0",
      },
      payload: {
        email: "sec-alice@empulz.test",
        password: "StrongPassword123!",
        displayName: "Alice",
      },
    });
    expect(aliceSignup.statusCode).toBe(201);
    const aliceToken = (aliceSignup.json() as { accessToken: string }).accessToken;

    const bobSignup = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "sec-bob@empulz.test",
        password: "StrongPassword123!",
        displayName: "Bob",
      },
    });
    expect(bobSignup.statusCode).toBe(201);
    const bobId = (bobSignup.json() as { user: { id: string } }).user.id;

    // Bob performs a login to create an extra auth.* audit log belonging to Bob
    const bobLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "sec-bob@empulz.test", password: "StrongPassword123!" },
    });
    expect(bobLogin.statusCode).toBe(200);

    const logsRes = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/access-logs",
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    expect(logsRes.statusCode).toBe(200);
    const { items } = logsRes.json() as {
      items: Array<{ id: string; action: string; deviceSummary: string; metadata: unknown }>;
    };
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items.every((item) => item.action.startsWith("auth."))).toBe(true);
    expect(items[0]!.deviceSummary).toBe("Chrome on macOS");

    // Verify none of Bob's audit logs appear in Alice's access logs
    const bobLogsDb = await adminPool.query<{ id: string }>(
      `SELECT id FROM audit_logs WHERE actor_id = $1`,
      [bobId],
    );
    const bobLogIds = new Set(bobLogsDb.rows.map((r) => r.id));
    expect(items.some((item) => bobLogIds.has(item.id))).toBe(false);
  });

  it("lists active sessions, revokes other sessions, and immediately rejects revoked tokens", async () => {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/120.0.0.0",
      },
      payload: {
        email: "sess-alice@empulz.test",
        password: "StrongPassword123!",
        displayName: "Alice",
      },
    });
    expect(signupRes.statusCode).toBe(201);
    const session1Token = (signupRes.json() as { accessToken: string }).accessToken;

    // Create two more sessions via login
    const login2Res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: {
        origin: testConfig.WEB_ORIGIN,
        "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Firefox/121.0",
      },
      payload: { email: "sess-alice@empulz.test", password: "StrongPassword123!" },
    });
    expect(login2Res.statusCode).toBe(200);
    const session2Token = (login2Res.json() as { accessToken: string }).accessToken;

    const login3Res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email: "sess-alice@empulz.test", password: "StrongPassword123!" },
    });
    expect(login3Res.statusCode).toBe(200);
    const session3Token = (login3Res.json() as { accessToken: string }).accessToken;

    // List active sessions from session 1
    const listRes = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/sessions",
      headers: { authorization: `Bearer ${session1Token}` },
    });
    expect(listRes.statusCode).toBe(200);
    const { sessions } = listRes.json() as {
      sessions: Array<{ id: string; isCurrentSession: boolean; deviceSummary: string }>;
    };
    expect(sessions).toHaveLength(3);
    expect(sessions.filter((s) => s.isCurrentSession)).toHaveLength(1);

    // Revoke all other sessions from session 1
    const revokeOthersRes = await app.inject({
      method: "POST",
      url: "/api/v1/users/me/sessions/revoke-others",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${session1Token}` },
      payload: {},
    });
    expect(revokeOthersRes.statusCode).toBe(200);
    expect(revokeOthersRes.json()).toMatchObject({ ok: true, revokedCount: 2 });

    // Revoked session 2 & 3 are immediately rejected (401)
    const rejected2 = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/sessions",
      headers: { authorization: `Bearer ${session2Token}` },
    });
    expect(rejected2.statusCode).toBe(401);

    const rejected3 = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/sessions",
      headers: { authorization: `Bearer ${session3Token}` },
    });
    expect(rejected3.statusCode).toBe(401);

    // Current session 1 still works and shows only 1 active session
    const afterListRes = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/sessions",
      headers: { authorization: `Bearer ${session1Token}` },
    });
    expect(afterListRes.statusCode).toBe(200);
    expect((afterListRes.json() as { sessions: unknown[] }).sessions).toHaveLength(1);
  });
});
