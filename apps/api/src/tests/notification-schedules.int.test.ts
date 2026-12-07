import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { buildApp } from "../app.js";
import { isUserInQuietHours } from "../authz/quiet-hours.js";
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

describe("Work-Hour Notification Schedules & Quiet Hours Integration Tests", () => {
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
    await adminPool.query("TRUNCATE notification_schedules, sessions, audit_logs, users CASCADE");
    await valkey.flushdb();
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await runtimePool.end();
    await adminPool.end();
  });

  async function registerUser(email: string, displayName: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email, password: "StrongPassword123!", displayName },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { accessToken: string; user: { id: string } };
    return { token: body.accessToken, userId: body.user.id };
  }

  it("returns default schedule, persists PUT updates, and rejects invalid timezones", async () => {
    const { token } = await registerUser("alice@empulz.test", "Alice");

    const initialRes = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/notification-schedule",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(initialRes.statusCode).toBe(200);
    expect(initialRes.json()).toMatchObject({
      enabled: false,
      timezone: "UTC",
      updatedAt: null,
    });

    const invalidTzRes = await app.inject({
      method: "PUT",
      url: "/api/v1/users/me/notification-schedule",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        enabled: true,
        timezone: "Mars/Olympus_Mons",
        schedule: {
          mon: { active: true, start: "09:00", end: "18:00" },
        },
      },
    });
    expect(invalidTzRes.statusCode).toBe(400);

    const payload = {
      enabled: true,
      timezone: "America/New_York",
      schedule: {
        mon: { active: true, start: "09:00", end: "18:00" },
        tue: { active: true, start: "09:00", end: "18:00" },
        wed: { active: true, start: "09:00", end: "18:00" },
        thu: { active: true, start: "09:00", end: "18:00" },
        fri: { active: true, start: "09:00", end: "17:00" },
        sat: { active: false, start: "09:00", end: "17:00" },
        sun: { active: false, start: "09:00", end: "17:00" },
      },
    };

    const putRes = await app.inject({
      method: "PUT",
      url: "/api/v1/users/me/notification-schedule",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload,
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json()).toMatchObject({
      enabled: true,
      timezone: "America/New_York",
      schedule: payload.schedule,
    });
    expect(putRes.json().updatedAt).toBeTruthy();

    const getRes = await app.inject({
      method: "GET",
      url: "/api/v1/users/me/notification-schedule",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json()).toMatchObject({
      enabled: true,
      timezone: "America/New_York",
      schedule: payload.schedule,
    });
  });

  it("evaluates isUserInQuietHours accurately across multiple timezones and disabled state", async () => {
    const { token, userId } = await registerUser("bob@empulz.test", "Bob");

    // 1. America/New_York (EST = UTC-5 in Jan)
    const putEst = await app.inject({
      method: "PUT",
      url: "/api/v1/users/me/notification-schedule",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        enabled: true,
        timezone: "America/New_York",
        schedule: {
          mon: { active: true, start: "09:00", end: "18:00" },
          sat: { active: false, start: "09:00", end: "18:00" },
        },
      },
    });
    expect(putEst.statusCode).toBe(200);

    // Mon 2026-01-12 15:00Z = 10:00 EST -> inside working hours -> false
    expect(await isUserInQuietHours(runtimePool, userId, new Date("2026-01-12T15:00:00Z"))).toBe(
      false,
    );
    // Mon 2026-01-12 23:30Z = 18:30 EST -> outside working hours -> true
    expect(await isUserInQuietHours(runtimePool, userId, new Date("2026-01-12T23:30:00Z"))).toBe(
      true,
    );
    // Sat 2026-01-10 16:00Z = 11:00 EST (active: false) -> quiet hours -> true
    expect(await isUserInQuietHours(runtimePool, userId, new Date("2026-01-10T16:00:00Z"))).toBe(
      true,
    );

    // 2. Asia/Tokyo (JST = UTC+9)
    const putJst = await app.inject({
      method: "PUT",
      url: "/api/v1/users/me/notification-schedule",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        enabled: true,
        timezone: "Asia/Tokyo",
        schedule: {
          mon: { active: true, start: "09:00", end: "18:00" },
        },
      },
    });
    expect(putJst.statusCode).toBe(200);

    // Mon 2026-01-12 01:00Z = 10:00 JST -> inside working hours -> false
    expect(await isUserInQuietHours(runtimePool, userId, new Date("2026-01-12T01:00:00Z"))).toBe(
      false,
    );
    // Mon 2026-01-12 10:00Z = 19:00 JST -> outside working hours -> true
    expect(await isUserInQuietHours(runtimePool, userId, new Date("2026-01-12T10:00:00Z"))).toBe(
      true,
    );

    // 3. Disabled schedule -> never quiet hours
    const putDisabled = await app.inject({
      method: "PUT",
      url: "/api/v1/users/me/notification-schedule",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        enabled: false,
        timezone: "Asia/Tokyo",
        schedule: {
          mon: { active: true, start: "09:00", end: "18:00" },
        },
      },
    });
    expect(putDisabled.statusCode).toBe(200);
    expect(await isUserInQuietHours(runtimePool, userId, new Date("2026-01-12T10:00:00Z"))).toBe(
      false,
    );
  });
});
