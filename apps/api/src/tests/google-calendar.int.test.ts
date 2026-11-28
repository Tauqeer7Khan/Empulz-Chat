import crypto from "node:crypto";
import { Writable } from "node:stream";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import WebSocket from "ws";
import { GOOGLE_CALENDAR_FREEBUSY_SCOPE } from "@empulz/shared";
import { buildApp, DEFAULT_LOG_REDACT_PATHS, type GoogleOAuthClient } from "../app.js";
import { getConfig } from "../config.js";
import { hashPassword } from "../auth/argon2.js";
import { generateOpaqueToken, hashRefreshToken } from "../auth/tokens.js";
import { signAccessToken } from "../auth/jwt.js";
import { decryptOAuthToken } from "../crypto/token-crypto.js";
import { syncMemberGoogleCalendar } from "../integrations/google-sync.js";
import { createGoogleCalendarSyncWorker } from "../../../worker/src/worker.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();
const testEncryptionKey = crypto.randomBytes(32).toString("base64");

interface TestUser {
  userId: string;
  sessionId: string;
  token: string;
  email: string;
  displayName: string;
}

class WsTestClient {
  readonly messages: Array<Record<string, unknown>> = [];

  constructor(readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      try {
        this.messages.push(JSON.parse(raw.toString()) as Record<string, unknown>);
      } catch {
        // ignore non-json
      }
    });
  }

  static connect(url: string, origin: string): Promise<WsTestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { Origin: origin } });
      const client = new WsTestClient(ws);
      ws.once("open", () => resolve(client));
      ws.once("error", (err) => reject(err));
    });
  }

  sendJson(payload: unknown): void {
    this.ws.send(JSON.stringify(payload));
  }

  waitForMessage(
    predicate: (msg: Record<string, unknown>) => boolean,
    timeoutMs = 5000,
  ): Promise<Record<string, unknown>> {
    const existing = this.messages.find(predicate);
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.ws.off("message", onMsg);
        reject(
          new Error(`Timed out waiting for WS message. Received: ${JSON.stringify(this.messages)}`),
        );
      }, timeoutMs);

      const onMsg = (raw: WebSocket.RawData) => {
        try {
          const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
          if (predicate(parsed)) {
            clearTimeout(timer);
            this.ws.off("message", onMsg);
            resolve(parsed);
          }
        } catch {
          // ignore
        }
      };

      this.ws.on("message", onMsg);
    });
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      if (this.ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      this.ws.once("close", () => resolve());
      this.ws.close();
    });
  }
}

describe("Google Calendar Integration & Sync Worker Tests (DC-6a)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let workerValkey: Redis;
  let workerQueueConnection: Redis;

  const baseConfig = getConfig();
  const testConfig = {
    ...baseConfig,
    NODE_ENV: "test" as const,
    DATABASE_URL: runtimeUrl,
    DATABASE_MIGRATION_URL: adminUrl,
    VALKEY_URL: testValkeyUrl,
    WEB_ORIGIN: "http://localhost:5173",
    APP_ENCRYPTION_KEY: testEncryptionKey,
    GOOGLE_CLIENT_ID: "test-google-client-id",
    GOOGLE_CLIENT_SECRET: "test-google-client-secret",
    GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
  };

  let googleOAuth: GoogleOAuthClient;
  let exchangeSpy: ReturnType<typeof vi.fn>;
  let revokeSpy: ReturnType<typeof vi.fn>;
  let freeBusyMode: "busy" | "free" = "busy";
  let mockFetchImpl: typeof fetch;
  let loggedChunks: string[] = [];
  let app: Awaited<ReturnType<typeof buildApp>>;
  let worker: ReturnType<typeof createGoogleCalendarSyncWorker>;
  let wsUrl: string;

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();
    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 5 });

    // Strictly Valkey DB 1
    valkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: 3 });
    workerValkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: 3 });
    workerQueueConnection = new Redis(testValkeyUrl, { maxRetriesPerRequest: null });

    exchangeSpy = vi.fn(async () => ({
      accessToken: "ya29.google_secret_access_token",
      refreshToken: "1//google_secret_refresh_token",
      expiresInSeconds: 3600,
      scopes: GOOGLE_CALENDAR_FREEBUSY_SCOPE,
      accountEmail: "calendar-user@example.com",
    }));
    revokeSpy = vi.fn(async () => undefined);
    googleOAuth = {
      exchangeCode: exchangeSpy as GoogleOAuthClient["exchangeCode"],
      revokeToken: revokeSpy as GoogleOAuthClient["revokeToken"],
    };

    mockFetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "https://www.googleapis.com/calendar/v3/freeBusy") {
        const busy =
          freeBusyMode === "busy"
            ? [
                {
                  start: new Date(Date.now() - 60_000).toISOString(),
                  end: new Date(Date.now() + 25 * 60_000).toISOString(),
                },
              ]
            : [];
        return new Response(JSON.stringify({ calendars: { primary: { busy } } }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "unexpected_url" }), { status: 404 });
    }) as typeof fetch;

    const logStream = new Writable({
      write(chunk, _encoding, callback) {
        loggedChunks.push(chunk.toString());
        callback();
      },
    });

    app = await buildApp(
      {
        db: appPool as unknown as Parameters<typeof buildApp>[0]["db"],
        valkey,
        config: testConfig,
        googleOAuth,
        fetchImpl: mockFetchImpl,
      },
      {
        logger: {
          level: "info",
          redact: { paths: DEFAULT_LOG_REDACT_PATHS, censor: "[Redacted]" },
          stream: logStream,
        },
      },
    );

    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    wsUrl = `${address.replace(/^http/, "ws")}/ws`;

    worker = createGoogleCalendarSyncWorker({
      db: appPool,
      valkey: workerValkey,
      connection: workerQueueConnection,
      encryptionKey: testEncryptionKey,
      googleClientId: testConfig.GOOGLE_CLIENT_ID,
      googleClientSecret: testConfig.GOOGLE_CLIENT_SECRET,
      fetchImpl: mockFetchImpl,
    });
  });

  afterAll(async () => {
    await worker.close();
    await workerQueueConnection.quit();
    await workerValkey.quit();
    await app.close();
    await appPool.end();
    await valkey.quit();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE workspaces, users, workspace_members, audit_logs, workspace_invites, sessions, channels, channel_members, oauth_connections CASCADE",
    );
    exchangeSpy.mockClear();
    revokeSpy.mockClear();
    freeBusyMode = "busy";
    loggedChunks = [];
  });

  async function createVerifiedUser(email: string, displayName: string): Promise<TestUser> {
    const pwHash = await hashPassword("Password123!");
    const uRes = await adminClient.query<{ id: string }>(
      `INSERT INTO users (email, display_name, password_hash, email_verified_at)
       VALUES ($1, $2, $3, now())
       RETURNING id`,
      [email, displayName, pwHash],
    );
    const userId = uRes.rows[0]!.id;
    const rtHash = hashRefreshToken(generateOpaqueToken(), testConfig.JWT_REFRESH_SECRET);
    const sRes = await adminClient.query<{ id: string }>(
      `INSERT INTO sessions (user_id, refresh_token_hash, expires_at)
       VALUES ($1, $2, now() + interval '7 days')
       RETURNING id`,
      [userId, rtHash],
    );
    const sessionId = sRes.rows[0]!.id;
    const token = await signAccessToken({ userId, sessionId }, testConfig.JWT_ACCESS_SECRET);
    return { userId, sessionId, token, email, displayName };
  }

  async function createWorkspaceWithMember(owner: TestUser, member: TestUser) {
    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { authorization: `Bearer ${owner.token}`, origin: testConfig.WEB_ORIGIN },
      payload: { name: `Cal WS ${crypto.randomUUID().slice(0, 8)}` },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')`,
      [workspaceId, member.userId],
    );

    return workspaceId;
  }

  async function connectAuthedSocket(user: TestUser, workspaceId: string): Promise<WsTestClient> {
    const tRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: { authorization: `Bearer ${user.token}`, origin: testConfig.WEB_ORIGIN },
    });
    const ticket = (tRes.json() as { ticket: string }).ticket;
    const sock = await WsTestClient.connect(wsUrl, testConfig.WEB_ORIGIN);
    sock.sendJson({ v: 1, type: "auth", ticket });
    await sock.waitForMessage((m) => m.type === "authed");
    sock.sendJson({ v: 1, type: "subscribe", workspaceId });
    await sock.waitForMessage((m) => m.type === "subscribed" && m.workspaceId === workspaceId);
    return sock;
  }

  it("completes Google OAuth connect, encrypts tokens with google_calendar AAD, rejects replayed state, and cleans up on disconnect", async () => {
    const owner = await createVerifiedUser("gcal-owner@example.com", "GCal Owner");
    const peer = await createVerifiedUser("gcal-peer@example.com", "GCal Peer");
    const workspaceId = await createWorkspaceWithMember(owner, peer);

    // 1. Connect returns authorizeUrl with calendar.freebusy scope & offline consent
    const connectRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/integrations/google/connect`,
      headers: { authorization: `Bearer ${owner.token}`, origin: testConfig.WEB_ORIGIN },
    });
    expect(connectRes.statusCode).toBe(200);
    const authUrl = new URL((connectRes.json() as { authorizeUrl: string }).authorizeUrl);
    expect(authUrl.origin).toBe("https://accounts.google.com");
    expect(authUrl.searchParams.get("scope")).toBe(GOOGLE_CALENDAR_FREEBUSY_SCOPE);
    expect(authUrl.searchParams.get("access_type")).toBe("offline");
    expect(authUrl.searchParams.get("prompt")).toBe("consent");
    const state = authUrl.searchParams.get("state")!;

    // 2. Callback exchanges code, encrypts access & refresh tokens with v1: prefix, writes audit log
    const cbRes = await app.inject({
      method: "GET",
      url: `/api/v1/integrations/google/callback?code=g_auth_code&state=${encodeURIComponent(state)}`,
    });
    expect(cbRes.statusCode).toBe(302);
    expect(cbRes.headers.location).toBe(
      `${testConfig.WEB_ORIGIN}/w/${workspaceId}/settings?google=connected`,
    );

    const dbRow = await adminClient.query<{
      access_token_ciphertext: string;
      refresh_token_ciphertext: string | null;
      external_username: string;
    }>(
      `SELECT access_token_ciphertext, refresh_token_ciphertext, external_username
       FROM oauth_connections
       WHERE workspace_id = $1 AND user_id = $2 AND provider = 'google_calendar'`,
      [workspaceId, owner.userId],
    );
    expect(dbRow.rows).toHaveLength(1);
    const cipher = dbRow.rows[0]!.access_token_ciphertext;
    expect(cipher.startsWith("v1:")).toBe(true);
    expect(cipher).not.toContain("ya29.google_secret_access_token");
    expect(
      decryptOAuthToken(cipher, testEncryptionKey, {
        workspaceId,
        userId: owner.userId,
        provider: "google_calendar",
      }),
    ).toBe("ya29.google_secret_access_token");
    expect(loggedChunks.join("")).not.toContain("ya29.google_secret_access_token");

    // 3. State replay rejected with 400
    const replayRes = await app.inject({
      method: "GET",
      url: `/api/v1/integrations/google/callback?code=g_auth_code2&state=${encodeURIComponent(state)}`,
    });
    expect(replayRes.statusCode).toBe(400);
    expect(replayRes.json().error.code).toBe("INVALID_OAUTH_STATE");

    // 4. Status reflects connection
    const statusRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/integrations/google/status`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json()).toMatchObject({
      configured: true,
      connected: true,
      accountEmail: "calendar-user@example.com",
      scopes: [GOOGLE_CALENDAR_FREEBUSY_SCOPE],
      autoStatusEnabled: true,
    });

    // 5. Disconnect deletes row, revokes token, and logs audit entry
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/integrations/google`,
      headers: { authorization: `Bearer ${owner.token}`, origin: testConfig.WEB_ORIGIN },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({ disconnected: true });
    expect(revokeSpy).toHaveBeenCalledTimes(1);

    const auditRows = await adminClient.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE workspace_id = $1 ORDER BY created_at ASC`,
      [workspaceId],
    );
    expect(auditRows.rows.map((r) => r.action)).toContain("integration.google_calendar.connected");
    expect(auditRows.rows.map((r) => r.action)).toContain(
      "integration.google_calendar.disconnected",
    );
  });

  it("updates manual status with WS member.status_updated, sets 'In a meeting' during FreeBusy busy window, and preserves subsequent manual override", async () => {
    const owner = await createVerifiedUser("sync-owner@example.com", "Sync Owner");
    const peer = await createVerifiedUser("sync-peer@example.com", "Sync Peer");
    const workspaceId = await createWorkspaceWithMember(owner, peer);

    // Connect owner's Google Calendar
    const connectRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/integrations/google/connect`,
      headers: { authorization: `Bearer ${owner.token}`, origin: testConfig.WEB_ORIGIN },
    });
    const state = new URL(
      (connectRes.json() as { authorizeUrl: string }).authorizeUrl,
    ).searchParams.get("state")!;
    await app.inject({
      method: "GET",
      url: `/api/v1/integrations/google/callback?code=sync_code&state=${encodeURIComponent(state)}`,
    });

    const peerSock = await connectAuthedSocket(peer, workspaceId);

    try {
      // 1. Run FreeBusy sync while calendar is busy -> sets 'In a meeting' 📅 + WS event
      freeBusyMode = "busy";
      const busyOutcome = await syncMemberGoogleCalendar(
        { workspaceId, userId: owner.userId },
        {
          db: appPool,
          valkey,
          encryptionKey: testEncryptionKey,
          googleClientId: testConfig.GOOGLE_CLIENT_ID,
          googleClientSecret: testConfig.GOOGLE_CLIENT_SECRET,
          fetchImpl: mockFetchImpl,
        },
      );
      expect(busyOutcome.action).toBe("set_busy");

      const busyFrame = await peerSock.waitForMessage(
        (m) =>
          m.type === "member.status_updated" &&
          (m.data as { customStatusText?: string })?.customStatusText === "In a meeting",
      );
      expect(busyFrame.data).toMatchObject({
        userId: owner.userId,
        customStatusText: "In a meeting",
        customStatusEmoji: "📅",
      });

      // 2. User explicitly sets manual status -> overrides calendar status & publishes WS event
      const patchRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/workspaces/${workspaceId}/members/me/status`,
        headers: { authorization: `Bearer ${owner.token}`, origin: testConfig.WEB_ORIGIN },
        payload: {
          customStatusText: "Deep focus",
          customStatusEmoji: "🎧",
          customStatusExpiresAt: null,
        },
      });
      expect(patchRes.statusCode).toBe(200);
      expect(patchRes.json().status).toMatchObject({
        userId: owner.userId,
        customStatusText: "Deep focus",
        customStatusEmoji: "🎧",
      });

      const manualFrame = await peerSock.waitForMessage(
        (m) =>
          m.type === "member.status_updated" &&
          (m.data as { customStatusText?: string })?.customStatusText === "Deep focus",
      );
      expect(manualFrame.data).toMatchObject({
        userId: owner.userId,
        customStatusText: "Deep focus",
        customStatusEmoji: "🎧",
      });

      // 3. Subsequent calendar sync during busy window MUST preserve manual status
      const preserveOutcome = await syncMemberGoogleCalendar(
        { workspaceId, userId: owner.userId },
        {
          db: appPool,
          valkey,
          encryptionKey: testEncryptionKey,
          googleClientId: testConfig.GOOGLE_CLIENT_ID,
          googleClientSecret: testConfig.GOOGLE_CLIENT_SECRET,
          fetchImpl: mockFetchImpl,
        },
      );
      expect(preserveOutcome.action).toBe("preserved_manual");

      const membersRes = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${workspaceId}/members`,
        headers: { authorization: `Bearer ${peer.token}` },
      });
      const ownerRow = (
        membersRes.json() as {
          members: Array<{
            id: string;
            customStatusText: string | null;
            customStatusEmoji: string | null;
          }>;
        }
      ).members.find((m) => m.id === owner.userId);
      expect(ownerRow?.customStatusText).toBe("Deep focus");
      expect(ownerRow?.customStatusEmoji).toBe("🎧");
    } finally {
      await peerSock.close();
    }
  });
});
