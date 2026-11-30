import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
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

describe("Phase 12.2 Channel Notification Preferences & DND Integration Tests", () => {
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
    app = await buildApp({
      db: appPool,
      valkey,
      config: testConfig,
    });
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    const rlKeys = await valkey.keys("rl:*");
    if (rlKeys.length > 0) {
      await valkey.del(...rlKeys);
    }
  });

  it("manages channel notification preferences (muted with snooze, mentions_only) and user DND schedule with timezone validation", async () => {
    const email = `notif.${crypto.randomUUID().slice(0, 8)}@test.local`;
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      remoteAddress: "10.122.0.1",
      headers: { origin: "http://localhost:5173" },
      payload: {
        email,
        password: "StrongPassword123!",
        displayName: "Notif User",
      },
    });
    expect(signupRes.statusCode).toBe(201);
    const { accessToken } = signupRes.json<{ accessToken: string }>();

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { authorization: `Bearer ${accessToken}`, origin: "http://localhost:5173" },
      payload: { name: "Notif Space" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = wsRes.json<{ workspace: { id: string } }>().workspace.id;

    const chListRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(chListRes.statusCode).toBe(200);
    const channelId = chListRes.json<{ channels: Array<{ id: string }> }>().channels[0]!.id;

    // 1. Default preference is all
    const defaultPrefRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/notification-preference`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(defaultPrefRes.statusCode).toBe(200);
    expect(
      defaultPrefRes.json<{ preference: { level: string; mutedUntil: string | null } }>()
        .preference,
    ).toEqual({
      level: "all",
      mutedUntil: null,
    });

    // 2. Set channel preference to muted with mutedUntil 1 hour in the future
    const mutedUntil = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const muteRes = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/notification-preference`,
      headers: { authorization: `Bearer ${accessToken}`, origin: "http://localhost:5173" },
      payload: { level: "muted", mutedUntil },
    });
    expect(muteRes.statusCode).toBe(200);
    expect(
      muteRes.json<{ preference: { level: string; mutedUntil: string | null } }>().preference.level,
    ).toBe("muted");
    expect(
      muteRes.json<{ preference: { mutedUntil: string | null } }>().preference.mutedUntil,
    ).toBeTruthy();

    // 3. Set channel preference to mentions_only
    const mentionsRes = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/notification-preference`,
      headers: { authorization: `Bearer ${accessToken}`, origin: "http://localhost:5173" },
      payload: { level: "mentions_only" },
    });
    expect(mentionsRes.statusCode).toBe(200);
    expect(
      mentionsRes.json<{ preference: { level: string; mutedUntil: string | null } }>().preference,
    ).toEqual({
      level: "mentions_only",
      mutedUntil: null,
    });

    // 4. Reject invalid IANA timezone on DND schedule
    const invalidTzRes = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/users/me/dnd-schedule`,
      headers: { authorization: `Bearer ${accessToken}`, origin: "http://localhost:5173" },
      payload: {
        startTime: "22:00",
        endTime: "08:00",
        timezone: "Mars/Olympus_Mons",
        isEnabled: true,
      },
    });
    expect(invalidTzRes.statusCode).toBe(400);

    // 5. Upsert & fetch valid DND schedule
    const upsertDndRes = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/users/me/dnd-schedule`,
      headers: { authorization: `Bearer ${accessToken}`, origin: "http://localhost:5173" },
      payload: {
        startTime: "22:00",
        endTime: "08:00",
        timezone: "America/New_York",
        isEnabled: true,
      },
    });
    expect(upsertDndRes.statusCode).toBe(200);
    expect(upsertDndRes.json<{ schedule: unknown }>().schedule).toEqual({
      startTime: "22:00",
      endTime: "08:00",
      timezone: "America/New_York",
      isEnabled: true,
    });

    const getDndRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/users/me/dnd-schedule`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(getDndRes.statusCode).toBe(200);
    expect(getDndRes.json<{ schedule: unknown }>().schedule).toEqual({
      startTime: "22:00",
      endTime: "08:00",
      timezone: "America/New_York",
      isEnabled: true,
    });
  });
});
