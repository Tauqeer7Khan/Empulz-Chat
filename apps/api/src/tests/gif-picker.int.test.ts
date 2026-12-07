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

describe("GIF Picker Privacy Proxy Integration Tests", () => {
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
    await adminPool.query(
      `TRUNCATE
         workspace_members,
         sessions,
         audit_logs,
         users,
         workspaces
       CASCADE`,
    );
    await valkey.flushdb();
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await runtimePool.end();
    await adminPool.end();
  });

  async function signupWithWorkspace(email: string, displayName: string) {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email, password: "StrongPassword123!", displayName },
    });
    expect(signupRes.statusCode).toBe(201);
    const { accessToken, user } = signupRes.json() as {
      accessToken: string;
      user: { id: string };
    };

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: { name: `${displayName} WS` },
    });
    expect(wsRes.statusCode).toBe(201);
    const { workspace } = wsRes.json() as { workspace: { id: string } };
    return { token: accessToken, userId: user.id, workspaceId: workspace.id };
  }

  it("Test 1: Workspace member can fetch GET /gifs/trending and receive standardized GIF array", async () => {
    const owner = await signupWithWorkspace("gif-trending@example.com", "Gif User");

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/gifs/trending?limit=5`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(res.statusCode).toBe(200);
    const { gifs } = res.json() as {
      gifs: Array<{
        id: string;
        title: string;
        previewUrl: string;
        originalUrl: string;
        width: number;
        height: number;
      }>;
    };
    expect(Array.isArray(gifs)).toBe(true);
    expect(gifs.length).toBe(5);
    for (const gif of gifs) {
      expect(typeof gif.id).toBe("string");
      expect(typeof gif.title).toBe("string");
      expect(gif.previewUrl).toMatch(/^https?:\/\//);
      expect(gif.originalUrl).toMatch(/^https?:\/\//);
      expect(typeof gif.width).toBe("number");
      expect(typeof gif.height).toBe("number");
    }
  });

  it("Test 2: Search GET /gifs/search?q=celebrate returns relevant matching results", async () => {
    const owner = await signupWithWorkspace("gif-search@example.com", "Search User");

    const res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/gifs/search?q=celebrate&limit=10`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(res.statusCode).toBe(200);
    const { gifs } = res.json() as {
      gifs: Array<{ id: string; title: string }>;
    };
    expect(gifs.length).toBeGreaterThan(0);
    expect(
      gifs.some((g) => g.title.toLowerCase().includes("celebrat") || g.id.includes("celebrat")),
    ).toBe(true);
  });

  it("Test 3: Valkey cache serves repeated search queries with identical output", async () => {
    const owner = await signupWithWorkspace("gif-cache@example.com", "Cache User");

    const firstRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/gifs/search?q=applause&limit=5`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(firstRes.statusCode).toBe(200);
    const firstBody = firstRes.json();

    const queryHash = crypto.createHash("sha256").update("applause").digest("hex").slice(0, 16);
    const cachedRaw = await valkey.get(`gif:search:${queryHash}`);
    expect(cachedRaw).toBeTruthy();

    const secondRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${owner.workspaceId}/gifs/search?q=applause&limit=5`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(secondRes.statusCode).toBe(200);
    expect(secondRes.json()).toEqual(firstBody);
  });

  it("Test 4: Unauthenticated or non-workspace member is rejected with 401/403", async () => {
    const ownerA = await signupWithWorkspace("gif-ws-a@example.com", "Owner A");
    const ownerB = await signupWithWorkspace("gif-ws-b@example.com", "Owner B");

    const unauthRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ownerA.workspaceId}/gifs/trending`,
    });
    expect(unauthRes.statusCode).toBe(401);

    const nonMemberRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${ownerA.workspaceId}/gifs/search?q=party`,
      headers: { authorization: `Bearer ${ownerB.token}` },
    });
    expect(nonMemberRes.statusCode).toBe(403);
  });
});
