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
  JWT_ACCESS_SECRET: "test-access-secret-at-least-32-chars-long-1234",
  JWT_REFRESH_SECRET: "test-refresh-secret-at-least-32-chars-long-5678",
  GOOGLE_CLIENT_ID: "test-google-client-id",
  GOOGLE_CLIENT_SECRET: "test-google-client-secret",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
  STORAGE_DRIVER: "local" as const,
};

describe("Google Calendar OAuth2 & Sync Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;

  const mockFetchImpl: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();

    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      return new Response(
        JSON.stringify({
          access_token: "mock-google-access-token",
          refresh_token: "mock-google-refresh-token",
          expires_in: 3600,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.startsWith("https://www.googleapis.com/oauth2/v2/userinfo")) {
      return new Response(JSON.stringify({ email: "caluser@gmail.com" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.startsWith("https://www.googleapis.com/calendar/v3/calendars/primary/events")) {
      const start = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      const end = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      return new Response(
        JSON.stringify({
          items: [
            {
              id: "evt-1",
              status: "confirmed",
              summary: "Sprint Planning",
              description: "Join via https://meet.google.com/abc-defg-hij",
              hangoutLink: "https://meet.google.com/abc-defg-hij",
              start: { dateTime: start },
              end: { dateTime: end },
              attendees: [{ email: "caluser@gmail.com", self: true, responseStatus: "accepted" }],
            },
          ],
          nextSyncToken: "sync-token-1",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.startsWith("https://oauth2.googleapis.com/revoke")) {
      return new Response("", { status: 200 });
    }

    return new Response("Not Found", { status: 404 });
  };

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testConfig.VALKEY_URL);
    app = await buildApp(
      { db: appPool, valkey, config: testConfig, fetchImpl: mockFetchImpl },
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
    await adminClient.query(
      "TRUNCATE calendar_events_cache, user_calendar_connections, sessions, audit_logs, users, workspaces CASCADE",
    );
    const keys = await valkey.keys("rl:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  it("handles status check, OAuth callback sync, preference updates, manual sync, and disconnect", async () => {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: {
        email: "gcal-user@example.com",
        password: "StrongPassword123!",
        displayName: "GCal User",
      },
    });
    expect(signupRes.statusCode).toBe(201);
    const { accessToken, user } = signupRes.json() as {
      accessToken: string;
      user: { id: string };
    };

    // 1. Initial status is disconnected
    const initialStatus = await app.inject({
      method: "GET",
      url: "/api/v1/integrations/google/status",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(initialStatus.statusCode).toBe(200);
    expect(initialStatus.json()).toMatchObject({ connected: false, googleEmail: null });

    // 2. Get OAuth URL and extract signed state
    const authUrlRes = await app.inject({
      method: "GET",
      url: "/api/v1/integrations/google/auth-url",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(authUrlRes.statusCode).toBe(200);
    const { authUrl } = authUrlRes.json() as { authUrl: string };
    const parsedUrl = new URL(authUrl);
    const state = parsedUrl.searchParams.get("state");
    expect(state).toBeTruthy();

    // 3. OAuth callback stores encrypted tokens, syncs events, and redirects
    const callbackRes = await app.inject({
      method: "GET",
      url: `/api/v1/integrations/google/callback?code=mock-code&state=${encodeURIComponent(state!)}`,
    });
    expect(callbackRes.statusCode).toBe(302);
    expect(callbackRes.headers.location).toBe(
      "http://localhost:5173/settings?tab=integrations&google=success",
    );

    // Verify status is connected
    const connectedStatus = await app.inject({
      method: "GET",
      url: "/api/v1/integrations/google/status",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(connectedStatus.statusCode).toBe(200);
    expect(connectedStatus.json()).toMatchObject({
      connected: true,
      googleEmail: "caluser@gmail.com",
    });

    // Verify event cached
    const cachedRes = await adminClient.query<{ summary: string; meeting_link: string }>(
      `SELECT summary, meeting_link FROM calendar_events_cache WHERE user_id = $1`,
      [user.id],
    );
    expect(cachedRes.rows.length).toBe(1);
    expect(cachedRes.rows[0]).toMatchObject({
      summary: "Sprint Planning",
      meeting_link: "https://meet.google.com/abc-defg-hij",
    });

    // 4. Update preferences
    const prefsRes = await app.inject({
      method: "PATCH",
      url: "/api/v1/integrations/google/preferences",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: {
        remindersEnabled: false,
        reminderLeadMinutes: 15,
        dailyDigestTime: "09:30",
        dailyDigestTimezone: "America/New_York",
      },
    });
    expect(prefsRes.statusCode).toBe(200);
    expect(prefsRes.json()).toMatchObject({
      connected: true,
      remindersEnabled: false,
      reminderLeadMinutes: 15,
      dailyDigestTime: "09:30",
      dailyDigestTimezone: "America/New_York",
    });

    // 5. Manual sync
    const syncRes = await app.inject({
      method: "POST",
      url: "/api/v1/integrations/google/sync",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: {},
    });
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.json()).toMatchObject({ ok: true, syncedEventsCount: 1 });

    // 6. Disconnect removes connection and cached events
    const disconnectRes = await app.inject({
      method: "DELETE",
      url: "/api/v1/integrations/google/disconnect",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
    });
    expect(disconnectRes.statusCode).toBe(200);

    const afterDisconnectStatus = await app.inject({
      method: "GET",
      url: "/api/v1/integrations/google/status",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(afterDisconnectStatus.statusCode).toBe(200);
    expect(afterDisconnectStatus.json()).toMatchObject({ connected: false });

    const remainingEvents = await adminClient.query(
      `SELECT 1 FROM calendar_events_cache WHERE user_id = $1`,
      [user.id],
    );
    expect(remainingEvents.rows.length).toBe(0);
  });
});
