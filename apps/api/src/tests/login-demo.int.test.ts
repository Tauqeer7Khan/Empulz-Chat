import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { buildApp } from "../app.js";
import { hashPassword } from "../auth/argon2.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { LOGIN_DEMO_PERSONAS } from "../login-demo/personas.js";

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
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

let ipCounter = 10;
function nextIp(): string {
  ipCounter += 1;
  return `198.51.100.${ipCounter}`;
}

describe("Login Demo Integration Tests (sub-phase 1)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let unusablePasswordHash: string;

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(baseTestConfig.VALKEY_URL);
    unusablePasswordHash = await hashPassword(crypto.randomBytes(32).toString("hex"));
  });

  afterAll(async () => {
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE TABLE audit_logs, sessions, channel_members, channels, workspace_members, workspaces, users CASCADE",
    );
    const keys = await valkey.keys("rl:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  async function seedPersonaUsers() {
    for (const persona of LOGIN_DEMO_PERSONAS) {
      await adminClient.query(
        `INSERT INTO users (email, display_name, password_hash, email_verified_at)
         VALUES ($1, $2, $3, now())`,
        [persona.email, persona.displayName, unusablePasswordHash],
      );
    }
  }

  it("a. returns 404 on status and login when LOGIN_DEMO_ENABLED is false", async () => {
    await seedPersonaUsers();
    const app = await buildApp(
      {
        db: appPool,
        valkey,
        config: { ...baseTestConfig, LOGIN_DEMO_ENABLED: false },
      },
      { logger: false },
    );

    try {
      const statusRes = await app.inject({
        method: "GET",
        url: "/api/v1/login-demo/status",
        remoteAddress: nextIp(),
      });
      expect(statusRes.statusCode).toBe(404);

      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/login-demo/login",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: { role: "owner" },
      });
      expect(loginRes.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("b. exposes 4 role summaries without emails/ids, issues valid sessions/cookies/audit logs, and works with /auth/refresh", async () => {
    await seedPersonaUsers();
    const app = await buildApp({ db: appPool, valkey, config: baseTestConfig }, { logger: false });

    try {
      const statusRes = await app.inject({
        method: "GET",
        url: "/api/v1/login-demo/status",
        remoteAddress: nextIp(),
      });
      expect(statusRes.statusCode).toBe(200);
      const statusBody = statusRes.json<{
        enabled: boolean;
        roles: Array<Record<string, unknown>>;
      }>();
      expect(statusBody.enabled).toBe(true);
      expect(statusBody.roles).toHaveLength(4);
      expect(statusBody.roles.map((r) => r.key)).toEqual(["owner", "admin", "moderator", "member"]);
      for (const roleSummary of statusBody.roles) {
        expect(Object.keys(roleSummary).sort()).toEqual(["description", "key", "label"]);
        expect(JSON.stringify(roleSummary)).not.toContain("@empulz-demo.invalid");
        expect(roleSummary).not.toHaveProperty("id");
        expect(roleSummary).not.toHaveProperty("email");
      }

      for (const persona of LOGIN_DEMO_PERSONAS) {
        const loginRes = await app.inject({
          method: "POST",
          url: "/api/v1/login-demo/login",
          remoteAddress: nextIp(),
          headers: { origin: baseTestConfig.WEB_ORIGIN },
          payload: { role: persona.key },
        });
        expect(loginRes.statusCode).toBe(200);

        const loginBody = loginRes.json<{
          accessToken: string;
          user: {
            id: string;
            email: string;
            displayName: string;
            avatarUrl: string | null;
            emailVerified: boolean;
            createdAt: string;
          };
        }>();
        expect(typeof loginBody.accessToken).toBe("string");
        expect(loginBody.accessToken.length).toBeGreaterThan(20);
        expect(loginBody.user.email).toBe(persona.email);
        expect(loginBody.user.displayName).toBe(persona.displayName);
        expect(loginBody.user.emailVerified).toBe(true);

        const refreshCookie = loginRes.cookies.find((c) => c.name === "refresh_token");
        expect(refreshCookie).toBeDefined();
        expect(refreshCookie?.httpOnly).toBe(true);
        expect(refreshCookie?.sameSite).toBe("Strict");
        expect(refreshCookie?.path).toBe("/api/v1/auth");
        expect(refreshCookie?.maxAge).toBe(30 * 24 * 60 * 60);

        const meRes = await app.inject({
          method: "GET",
          url: "/api/v1/me",
          remoteAddress: nextIp(),
          headers: { authorization: `Bearer ${loginBody.accessToken}` },
        });
        expect(meRes.statusCode).toBe(200);
        expect(meRes.json<{ user: { id: string; email: string } }>().user).toMatchObject({
          id: loginBody.user.id,
          email: persona.email,
        });

        // Refresh cookie works with POST /api/v1/auth/refresh and new accessToken authenticates /api/v1/me
        const refreshRes = await app.inject({
          method: "POST",
          url: "/api/v1/auth/refresh",
          remoteAddress: nextIp(),
          headers: {
            origin: baseTestConfig.WEB_ORIGIN,
            cookie: `refresh_token=${refreshCookie!.value}`,
          },
        });
        expect(refreshRes.statusCode).toBe(200);
        const refreshedBody = refreshRes.json<{ accessToken: string }>();
        expect(typeof refreshedBody.accessToken).toBe("string");
        expect(refreshedBody.accessToken.length).toBeGreaterThan(20);

        const rotatedCookie = refreshRes.cookies.find((c) => c.name === "refresh_token");
        expect(rotatedCookie).toBeDefined();
        expect(rotatedCookie?.value).not.toBe(refreshCookie!.value);
        expect(rotatedCookie?.httpOnly).toBe(true);
        expect(rotatedCookie?.sameSite).toBe("Strict");
        expect(rotatedCookie?.path).toBe("/api/v1/auth");
        expect(rotatedCookie?.maxAge).toBe(30 * 24 * 60 * 60);

        const refreshedMeRes = await app.inject({
          method: "GET",
          url: "/api/v1/me",
          remoteAddress: nextIp(),
          headers: { authorization: `Bearer ${refreshedBody.accessToken}` },
        });
        expect(refreshedMeRes.statusCode).toBe(200);
        expect(refreshedMeRes.json<{ user: { id: string } }>().user.id).toBe(loginBody.user.id);

        const auditRes = await adminClient.query<{
          action: string;
          actor_id: string;
          metadata: Record<string, unknown>;
        }>(
          `SELECT action, actor_id, metadata
           FROM audit_logs
           WHERE actor_id = $1 AND action = 'auth.login_demo'
           ORDER BY created_at DESC
           LIMIT 1`,
          [loginBody.user.id],
        );
        expect(auditRes.rows).toHaveLength(1);
        expect(auditRes.rows[0]!.metadata).toEqual({ role: persona.key });
        expect(Object.keys(auditRes.rows[0]!.metadata)).toEqual(["role"]);
      }
    } finally {
      await app.close();
    }
  });

  it("c. rejects invalid, missing, extra-field, or guest roles with 400", async () => {
    await seedPersonaUsers();
    const app = await buildApp({ db: appPool, valkey, config: baseTestConfig }, { logger: false });

    try {
      for (const badPayload of [
        {},
        { role: "guest" },
        { role: "superadmin" },
        { role: "owner", email: "alice@acme.test" },
      ]) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/login-demo/login",
          remoteAddress: nextIp(),
          headers: { origin: baseTestConfig.WEB_ORIGIN },
          payload: badPayload,
        });
        expect(res.statusCode).toBe(400);
      }
    } finally {
      await app.close();
    }
  });

  it("d. returns 404 LOGIN_DEMO_NOT_SEEDED when persona user is missing from users table", async () => {
    const app = await buildApp({ db: appPool, valkey, config: baseTestConfig }, { logger: false });

    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/login-demo/login",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: { role: "owner" },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json<{ error: { code: string } }>().error.code).toBe("LOGIN_DEMO_NOT_SEEDED");
    } finally {
      await app.close();
    }
  });

  it("e. enforces 20/min per-IP rate limit and returns 429 with Retry-After", async () => {
    await seedPersonaUsers();
    const app = await buildApp({ db: appPool, valkey, config: baseTestConfig }, { logger: false });
    const sharedIp = nextIp();

    try {
      for (let i = 1; i <= 20; i += 1) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/login-demo/login",
          remoteAddress: sharedIp,
          headers: { origin: baseTestConfig.WEB_ORIGIN },
          payload: { role: "member" },
        });
        expect(res.statusCode).toBe(200);
        expect(Number(res.headers["x-ratelimit-remaining"])).toBe(20 - i);
      }

      const blocked = await app.inject({
        method: "POST",
        url: "/api/v1/login-demo/login",
        remoteAddress: sharedIp,
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: { role: "member" },
      });
      expect(blocked.statusCode).toBe(429);
      expect(blocked.headers["retry-after"]).toBeDefined();
      expect(Number(blocked.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    } finally {
      await app.close();
    }
  });

  it("f. rejects missing or wrong Origin on POST /api/v1/login-demo/login with 403", async () => {
    await seedPersonaUsers();
    const app = await buildApp({ db: appPool, valkey, config: baseTestConfig }, { logger: false });

    try {
      const missingOriginRes = await app.inject({
        method: "POST",
        url: "/api/v1/login-demo/login",
        remoteAddress: nextIp(),
        payload: { role: "owner" },
      });
      expect(missingOriginRes.statusCode).toBe(403);

      const wrongOriginRes = await app.inject({
        method: "POST",
        url: "/api/v1/login-demo/login",
        remoteAddress: nextIp(),
        headers: { origin: "https://evil.example.com" },
        payload: { role: "owner" },
      });
      expect(wrongOriginRes.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it("g. rejects standard POST /api/v1/auth/login against demo persona emails with 401", async () => {
    await seedPersonaUsers();
    const app = await buildApp({ db: appPool, valkey, config: baseTestConfig }, { logger: false });

    try {
      for (const guessedPassword of ["Password123!", "empulz-demo", "owner"]) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          remoteAddress: nextIp(),
          headers: { origin: baseTestConfig.WEB_ORIGIN },
          payload: {
            email: LOGIN_DEMO_PERSONAS[0]!.email,
            password: guessedPassword,
          },
        });
        expect(res.statusCode).toBe(401);
      }
    } finally {
      await app.close();
    }
  });

  it("h. enforces cross-tenant isolation so owner persona token cannot access another workspace", async () => {
    await seedPersonaUsers();
    const app = await buildApp({ db: appPool, valkey, config: baseTestConfig }, { logger: false });

    try {
      // Create separate external user and Acme-style workspace
      const externalSignup = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {
          email: "alice@acme-isolated.test",
          password: "StrongPassword123!",
          displayName: "Alice Acme",
        },
      });
      expect(externalSignup.statusCode).toBe(201);
      const { accessToken: externalToken } = externalSignup.json<{ accessToken: string }>();

      const wsRes = await app.inject({
        method: "POST",
        url: "/api/v1/workspaces",
        remoteAddress: nextIp(),
        headers: {
          origin: baseTestConfig.WEB_ORIGIN,
          authorization: `Bearer ${externalToken}`,
        },
        payload: { name: "Acme Isolated" },
      });
      expect(wsRes.statusCode).toBe(201);
      const otherWorkspaceId = wsRes.json<{ workspace: { id: string } }>().workspace.id;

      // Sign in as Login Demo owner
      const demoLoginRes = await app.inject({
        method: "POST",
        url: "/api/v1/login-demo/login",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: { role: "owner" },
      });
      expect(demoLoginRes.statusCode).toBe(200);
      const { accessToken: demoOwnerToken } = demoLoginRes.json<{ accessToken: string }>();

      const readRes = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${otherWorkspaceId}/channels`,
        remoteAddress: nextIp(),
        headers: { authorization: `Bearer ${demoOwnerToken}` },
      });
      expect([403, 404]).toContain(readRes.statusCode);

      const writeRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${otherWorkspaceId}/channels`,
        remoteAddress: nextIp(),
        headers: {
          origin: baseTestConfig.WEB_ORIGIN,
          authorization: `Bearer ${demoOwnerToken}`,
        },
        payload: { name: "intruder-channel", type: "public" },
      });
      expect([403, 404]).toContain(writeRes.statusCode);
    } finally {
      await app.close();
    }
  });
});
