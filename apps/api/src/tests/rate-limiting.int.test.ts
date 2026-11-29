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

const baseTestConfig = {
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

describe("Phase 5 Rate Limiting & Proxy IP Hardening Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;

  beforeAll(async () => {
    await setupTestDatabase();
    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();
    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(baseTestConfig.VALKEY_URL);
  });

  afterAll(async () => {
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE TABLE audit_logs, attachments, message_mentions, messages, channel_members, channels, workspace_members, workspaces, sessions, users CASCADE",
    );
    await valkey.flushdb();
  });

  it("enforces search rate limit (20 per min per user; 21st returns 429)", async () => {
    const app = await buildApp(
      { db: appPool, valkey, config: { ...baseTestConfig, TRUST_PROXY: false } },
      { logger: false },
    );

    try {
      const signupRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: {
          email: "search_rl@example.com",
          password: "ValidPassword123!",
          displayName: "Search User",
        },
      });
      expect(signupRes.statusCode).toBe(201);
      const { accessToken } = signupRes.json() as { accessToken: string };

      const wsRes = await app.inject({
        method: "POST",
        url: "/api/v1/workspaces",
        headers: {
          origin: baseTestConfig.WEB_ORIGIN,
          authorization: `Bearer ${accessToken}`,
        },
        payload: { name: "Search RL WS" },
      });
      expect(wsRes.statusCode).toBe(201);
      const { workspace } = wsRes.json() as { workspace: { id: string } };

      for (let i = 1; i <= 20; i += 1) {
        const res = await app.inject({
          method: "GET",
          url: `/api/v1/workspaces/${workspace.id}/messages/search?q=hello`,
          headers: { authorization: `Bearer ${accessToken}` },
        });
        expect(res.statusCode).toBe(200);
        expect(Number(res.headers["x-ratelimit-remaining"])).toBe(20 - i);
      }

      const blocked = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${workspace.id}/messages/search?q=hello`,
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect(blocked.statusCode).toBe(429);
      expect(blocked.headers["retry-after"]).toBeDefined();
    } finally {
      await app.close();
    }
  });

  it("honors cf-connecting-ip when TRUST_PROXY=true and rejects private/spoofed fallback", async () => {
    const app = await buildApp(
      { db: appPool, valkey, config: { ...baseTestConfig, TRUST_PROXY: true } },
      { logger: false },
    );

    try {
      // Exhaust 5 signups from public client IP 203.0.113.10
      for (let i = 1; i <= 5; i += 1) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/signup",
          headers: {
            origin: baseTestConfig.WEB_ORIGIN,
            "cf-connecting-ip": "203.0.113.10",
          },
          payload: {
            email: `cf_a_${i}@example.com`,
            password: "ValidPassword123!",
            displayName: `CF A ${i}`,
          },
        });
        expect(res.statusCode).toBe(201);
      }

      // 6th signup from 203.0.113.10 is blocked
      const blockedA = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: {
          origin: baseTestConfig.WEB_ORIGIN,
          "cf-connecting-ip": "203.0.113.10",
        },
        payload: {
          email: "cf_a_6@example.com",
          password: "ValidPassword123!",
          displayName: "CF A 6",
        },
      });
      expect(blockedA.statusCode).toBe(429);

      // Different public client IP 203.0.113.11 has its own bucket and succeeds
      const allowedB = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: {
          origin: baseTestConfig.WEB_ORIGIN,
          "cf-connecting-ip": "203.0.113.11",
        },
        payload: {
          email: "cf_b_1@example.com",
          password: "ValidPassword123!",
          displayName: "CF B 1",
        },
      });
      expect(allowedB.statusCode).toBe(201);
    } finally {
      await app.close();
    }
  });

  it("ignores x-forwarded-for and cf-connecting-ip when TRUST_PROXY=false", async () => {
    const app = await buildApp(
      { db: appPool, valkey, config: { ...baseTestConfig, TRUST_PROXY: false } },
      { logger: false },
    );

    try {
      for (let i = 1; i <= 5; i += 1) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/signup",
          headers: {
            origin: baseTestConfig.WEB_ORIGIN,
            "x-forwarded-for": `198.51.100.${i}`,
            "cf-connecting-ip": `198.51.100.${i}`,
          },
          payload: {
            email: `noproxy_${i}@example.com`,
            password: "ValidPassword123!",
            displayName: `NoProxy ${i}`,
          },
        });
        expect(res.statusCode).toBe(201);
      }

      // Even with a fresh spoofed header, socket IP bucket is exhausted -> 429
      const blocked = await app.inject({
        method: "POST",
        url: "/api/v1/auth/signup",
        headers: {
          origin: baseTestConfig.WEB_ORIGIN,
          "x-forwarded-for": "198.51.100.99",
          "cf-connecting-ip": "198.51.100.99",
        },
        payload: {
          email: "noproxy_6@example.com",
          password: "ValidPassword123!",
          displayName: "NoProxy 6",
        },
      });
      expect(blocked.statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });
});
