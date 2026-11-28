import crypto from "node:crypto";
import { Writable } from "node:stream";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import WebSocket from "ws";
import { buildApp, DEFAULT_LOG_REDACT_PATHS, type GitHubOAuthClient } from "../app.js";
import { getConfig } from "../config.js";
import { hashPassword } from "../auth/argon2.js";
import { generateOpaqueToken, hashRefreshToken } from "../auth/tokens.js";
import { signAccessToken } from "../auth/jwt.js";
import { decryptOAuthToken } from "../crypto/token-crypto.js";
import { fetchGitHubJson, NonAllowlistedHostError } from "../integrations/github-fetcher.js";
import { createGitHubUnfurlWorker } from "../../../worker/src/worker.js";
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

describe("GitHub Integration & Unfurl Worker Tests (DC-5a)", () => {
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
    GITHUB_CLIENT_ID: "test-gh-client-id",
    GITHUB_CLIENT_SECRET: "test-gh-client-secret",
    GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  };

  let oauthClient: GitHubOAuthClient;
  let mockFetchImpl: typeof fetch;
  let exchangeSpy: ReturnType<typeof vi.fn>;
  let revokeSpy: ReturnType<typeof vi.fn>;
  let capturedAuthHeader: string | null = null;
  let loggedChunks: string[] = [];
  let app: Awaited<ReturnType<typeof buildApp>>;
  let worker: ReturnType<typeof createGitHubUnfurlWorker>;
  let baseHttpUrl: string;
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
      accessToken: "gho_secret_oauth_token_9999",
      refreshToken: "ghr_refresh_token_8888",
      expiresInSeconds: 28800,
      scopes: "read:user repo",
    }));
    revokeSpy = vi.fn(async () => undefined);
    oauthClient = {
      exchangeCode: exchangeSpy as GitHubOAuthClient["exchangeCode"],
      revokeToken: revokeSpy as GitHubOAuthClient["revokeToken"],
    };

    mockFetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (headers.Authorization) {
        capturedAuthHeader = headers.Authorization;
      }

      if (url === "https://api.github.com/user") {
        return new Response(JSON.stringify({ id: 4242, login: "octo-member" }), { status: 200 });
      }
      if (url === "https://api.github.com/repos/acme/private-repo/issues/42") {
        return new Response(
          JSON.stringify({
            title: "Fix WebSocket backpressure",
            state: "open",
            user: { login: "octo-member" },
            labels: [{ name: "bug" }],
          }),
          { status: 200 },
        );
      }
      if (url === "https://api.github.com/repos/acme/private-repo/pulls/7") {
        return new Response(
          JSON.stringify({
            title: "Add GitHub OAuth unfurl worker",
            state: "closed",
            merged: true,
            user: { login: "octo-member" },
          }),
          { status: 200 },
        );
      }
      if (
        url ===
        "https://api.github.com/repos/facebook/react/issues?state=all&per_page=3&sort=updated"
      ) {
        return new Response(
          JSON.stringify([
            {
              number: 28000,
              title: "Improve scheduler priority lane yielding",
              state: "closed",
              user: { login: "acdlite" },
              updated_at: "2026-11-28T11:00:00Z",
              pull_request: { merged_at: "2026-11-28T10:50:00Z" },
            },
            {
              number: 1000,
              title: "Ensure deterministic state batching",
              state: "open",
              user: { login: "gaearon" },
              updated_at: "2026-11-28T10:00:00Z",
            },
          ]),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ message: "Unexpected URL" }), { status: 404 });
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
        githubOAuth: oauthClient,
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
    baseHttpUrl = address;
    wsUrl = `${address.replace(/^http/, "ws")}/ws`;

    worker = createGitHubUnfurlWorker({
      db: appPool,
      valkey: workerValkey,
      connection: workerQueueConnection,
      encryptionKey: testEncryptionKey,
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
      "TRUNCATE workspaces, users, workspace_members, audit_logs, workspace_invites, sessions, channels, channel_members, messages, message_edits, message_reactions, message_mentions, oauth_connections, link_unfurls CASCADE",
    );
    exchangeSpy.mockClear();
    revokeSpy.mockClear();
    capturedAuthHeader = null;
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

  async function createWorkspaceWithChannels(owner: TestUser, member: TestUser) {
    const createRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: {
        authorization: `Bearer ${owner.token}`,
        origin: testConfig.WEB_ORIGIN,
      },
      payload: { name: `GitHub Workspace ${crypto.randomUUID().slice(0, 8)}` },
    });
    expect(createRes.statusCode).toBe(201);
    const workspaceId = (createRes.json() as { workspace: { id: string } }).workspace.id;

    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: {
        authorization: `Bearer ${owner.token}`,
        origin: testConfig.WEB_ORIGIN,
      },
      payload: { expiresInHours: 24 },
    });
    expect(invRes.statusCode).toBe(201);
    const inviteToken = (invRes.json() as { invite: { token: string } }).invite.token;

    const redeemRes = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      remoteAddress: `10.17.${Math.floor(Math.random() * 200) + 1}.${Math.floor(Math.random() * 200) + 1}`,
      headers: {
        authorization: `Bearer ${member.token}`,
        origin: testConfig.WEB_ORIGIN,
      },
      payload: { token: inviteToken },
    });
    expect(redeemRes.statusCode).toBe(200);

    const chListRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    const generalId = (
      chListRes.json() as { channels: Array<{ id: string; name: string }> }
    ).channels.find((c) => c.name === "general")!.id;

    // Create private channel owned ONLY by owner (member is NOT joined)
    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: {
        authorization: `Bearer ${owner.token}`,
        origin: testConfig.WEB_ORIGIN,
      },
      payload: { name: "secret-repo", type: "private" },
    });
    const privateId = (privRes.json() as { channel: { id: string } }).channel.id;

    return { workspaceId, generalId, privateId };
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

  it("completes GitHub OAuth connect, encrypted storage, single-use state replay rejection, audit log, and disconnect revoke", async () => {
    const owner = await createVerifiedUser("gh-owner@example.com", "GH Owner");
    const member = await createVerifiedUser("gh-member@example.com", "GH Member");
    const { workspaceId } = await createWorkspaceWithChannels(owner, member);

    // 1. Initial status
    const statusBefore = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/integrations/github/status`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(statusBefore.statusCode).toBe(200);
    expect(statusBefore.json()).toEqual({
      configured: true,
      connected: false,
      externalUsername: null,
      scopes: null,
      connectedAt: null,
    });

    // 2. Connect -> authorizeUrl with state
    const connectRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/integrations/github/connect`,
      headers: { authorization: `Bearer ${owner.token}`, origin: testConfig.WEB_ORIGIN },
    });
    expect(connectRes.statusCode).toBe(200);
    const { authorizeUrl } = connectRes.json() as { authorizeUrl: string };
    const authUrl = new URL(authorizeUrl);
    expect(authUrl.origin).toBe("https://github.com");
    expect(authUrl.searchParams.get("client_id")).toBe("test-gh-client-id");
    const state = authUrl.searchParams.get("state")!;
    expect(state.length).toBeGreaterThan(20);

    // 3. Callback exchanges code, encrypts token in DB, writes audit_log, redirects 302
    const cbRes = await app.inject({
      method: "GET",
      url: `/api/v1/integrations/github/callback?code=oauth_code_123&state=${encodeURIComponent(state)}`,
    });
    expect(cbRes.statusCode).toBe(302);
    expect(cbRes.headers.location).toBe(
      `${testConfig.WEB_ORIGIN}/w/${workspaceId}/settings?github=connected`,
    );
    expect(exchangeSpy).toHaveBeenCalledTimes(1);

    // Verify ciphertext in DB never matches plaintext & decrypts properly
    const dbRow = await adminClient.query<{
      access_token_ciphertext: string;
      refresh_token_ciphertext: string | null;
      external_username: string;
    }>(
      `SELECT access_token_ciphertext, refresh_token_ciphertext, external_username
       FROM oauth_connections WHERE workspace_id = $1 AND user_id = $2`,
      [workspaceId, owner.userId],
    );
    expect(dbRow.rows).toHaveLength(1);
    const cipher = dbRow.rows[0]!.access_token_ciphertext;
    expect(cipher.startsWith("v1:")).toBe(true);
    expect(cipher).not.toContain("gho_secret_oauth_token_9999");
    expect(
      decryptOAuthToken(cipher, testEncryptionKey, {
        workspaceId,
        userId: owner.userId,
        provider: "github",
      }),
    ).toBe("gho_secret_oauth_token_9999");

    // Verify Pino logs never leaked OAuth token
    expect(loggedChunks.join("")).not.toContain("gho_secret_oauth_token_9999");

    // 4. Replay of the same OAuth state is rejected with 400
    const replayRes = await app.inject({
      method: "GET",
      url: `/api/v1/integrations/github/callback?code=oauth_code_456&state=${encodeURIComponent(state)}`,
    });
    expect(replayRes.statusCode).toBe(400);
    expect(replayRes.json().error.code).toBe("INVALID_OAUTH_STATE");

    // 5. Status shows connected without leaking token
    const statusAfter = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/integrations/github/status`,
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(statusAfter.statusCode).toBe(200);
    expect(statusAfter.json()).toMatchObject({
      configured: true,
      connected: true,
      externalUsername: "octo-member",
      scopes: "read:user repo",
    });

    // 6. Disconnect deletes row, calls revokeToken, records audit_log
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/integrations/github`,
      headers: { authorization: `Bearer ${owner.token}`, origin: testConfig.WEB_ORIGIN },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({ disconnected: true });
    expect(revokeSpy).toHaveBeenCalledWith({
      clientId: "test-gh-client-id",
      clientSecret: "test-gh-client-secret",
      accessToken: "gho_secret_oauth_token_9999",
    });

    const auditRows = await adminClient.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE workspace_id = $1 ORDER BY created_at ASC`,
      [workspaceId],
    );
    expect(auditRows.rows.map((r) => r.action)).toContain("integration.github.connected");
    expect(auditRows.rows.map((r) => r.action)).toContain("integration.github.disconnected");
  });

  it("enqueues BullMQ unfurl job on POST /messages, persists link_unfurls via worker, fans out message.unfurl ONLY to channel members, and hydrates GET /messages", async () => {
    const owner = await createVerifiedUser("unf-owner@example.com", "Unfurl Owner");
    const outsider = await createVerifiedUser("unf-member@example.com", "Unfurl Member");
    const { workspaceId, generalId, privateId } = await createWorkspaceWithChannels(
      owner,
      outsider,
    );

    // Connect owner's GitHub token so worker uses decrypted bearer token
    const connectRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/integrations/github/connect`,
      headers: { authorization: `Bearer ${owner.token}`, origin: testConfig.WEB_ORIGIN },
    });
    const state = new URL(
      (connectRes.json() as { authorizeUrl: string }).authorizeUrl,
    ).searchParams.get("state")!;
    await app.inject({
      method: "GET",
      url: `/api/v1/integrations/github/callback?code=ok&state=${encodeURIComponent(state)}`,
    });

    const ownerSock = await connectAuthedSocket(owner, workspaceId);
    const outsiderSock = await connectAuthedSocket(outsider, workspaceId);

    try {
      // Post message with private-repo links in PRIVATE channel (outsider is NOT a member of privateId)
      const postRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${privateId}/messages`,
        headers: {
          authorization: `Bearer ${owner.token}`,
          origin: testConfig.WEB_ORIGIN,
        },
        payload: {
          clientMsgId: crypto.randomUUID(),
          body: "Look at https://github.com/acme/private-repo/issues/42 and https://github.com/acme/private-repo/pull/7",
        },
      });
      expect(postRes.statusCode).toBe(201);
      const postedMsgId = (postRes.json() as { message: { id: string } }).message.id;

      // Owner receives message.unfurl event over WebSocket from the BullMQ worker
      const unfurlFrame = await ownerSock.waitForMessage(
        (m) =>
          m.type === "message.unfurl" &&
          m.channelId === privateId &&
          (m.data as { messageId?: string })?.messageId === postedMsgId,
      );

      const frameData = unfurlFrame.data as {
        messageId: string;
        unfurls: Array<{ url: string; kind: string; title: string; state: string }>;
      };
      expect(frameData.unfurls).toHaveLength(2);
      expect(frameData.unfurls.map((u) => u.title)).toContain("Fix WebSocket backpressure");
      expect(frameData.unfurls.map((u) => u.state)).toContain("merged");
      expect(capturedAuthHeader).toBe("Bearer gho_secret_oauth_token_9999");

      // Outsider in workspace MUST NOT receive private channel message.unfurl
      await new Promise((r) => setTimeout(r, 150));
      expect(outsiderSock.messages.some((m) => m.channelId === privateId)).toBe(false);

      // GET /messages hydrates unfurls array
      const getRes = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${workspaceId}/channels/${privateId}/messages`,
        headers: { authorization: `Bearer ${owner.token}` },
      });
      expect(getRes.statusCode).toBe(200);
      const msgs = (getRes.json() as { messages: Array<{ id: string; unfurls: unknown[] }> })
        .messages;
      expect(msgs.find((m) => m.id === postedMsgId)?.unfurls).toHaveLength(2);

      // Also verify public general channel post without connected token still works cleanly
      const genPost = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
        headers: { authorization: `Bearer ${outsider.token}`, origin: testConfig.WEB_ORIGIN },
        payload: {
          clientMsgId: crypto.randomUUID(),
          body: "No github links here!",
        },
      });
      expect(genPost.statusCode).toBe(201);
      expect((genPost.json() as { message: { unfurls: unknown[] } }).message.unfurls).toEqual([]);
      expect(baseHttpUrl).toContain("http://127.0.0.1");
    } finally {
      await ownerSock.close();
      await outsiderSock.close();
    }
  });

  it("refuses non-allowlisted SSRF targets and stores zero link_unfurls rows", async () => {
    const spyFetch = vi.fn();
    await expect(
      fetchGitHubJson("http://169.254.169.254/latest/meta-data/", {
        fetchImpl: spyFetch as unknown as typeof fetch,
      }),
    ).rejects.toThrow(NonAllowlistedHostError);
    expect(spyFetch).not.toHaveBeenCalled();

    const rows = await adminClient.query<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt FROM link_unfurls`,
    );
    expect(rows.rows[0]!.cnt).toBe("0");
  });

  it("returns 503 INTEGRATION_NOT_CONFIGURED on connect when GitHub env vars are missing", async () => {
    const owner = await createVerifiedUser("nocfg@example.com", "NoCfg");
    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { authorization: `Bearer ${owner.token}`, origin: testConfig.WEB_ORIGIN },
      payload: { name: `NoCfg WS ${crypto.randomUUID().slice(0, 8)}` },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    const unconfiguredApp = await buildApp(
      {
        db: appPool as unknown as Parameters<typeof buildApp>[0]["db"],
        valkey,
        config: {
          ...testConfig,
          GITHUB_CLIENT_ID: undefined,
          GITHUB_CLIENT_SECRET: undefined,
        },
        unfurlDispatcher: { enqueue: async () => undefined },
      },
      { logger: false },
    );

    try {
      const res = await unconfiguredApp.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/integrations/github/connect`,
        headers: { authorization: `Bearer ${owner.token}`, origin: testConfig.WEB_ORIGIN },
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe("INTEGRATION_NOT_CONFIGURED");
    } finally {
      await unconfiguredApp.close();
    }
  });

  it("posts GitHub repo activity feed to a joined channel, enforces channel membership (403), persists message + link_unfurls, and broadcasts WS events", async () => {
    const owner = await createVerifiedUser("feed-owner@example.com", "Feed Owner");
    const member = await createVerifiedUser("feed-member@example.com", "Feed Member");
    const { workspaceId, generalId, privateId } = await createWorkspaceWithChannels(owner, member);

    // Non-member of private channel is rejected with 403
    const deniedRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/integrations/github/feed`,
      headers: { authorization: `Bearer ${member.token}`, origin: testConfig.WEB_ORIGIN },
      payload: { repo: "facebook/react", channelId: privateId },
    });
    expect(deniedRes.statusCode).toBe(403);

    const ownerSock = await connectAuthedSocket(owner, workspaceId);
    const memberSock = await connectAuthedSocket(member, workspaceId);

    try {
      // Unauthenticated public repo feed into #general (without OAuth connected) succeeds
      const feedRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/integrations/github/feed`,
        headers: { authorization: `Bearer ${owner.token}`, origin: testConfig.WEB_ORIGIN },
        payload: { repo: "facebook/react", channelId: generalId },
      });
      expect(feedRes.statusCode).toBe(201);
      const feedBody = feedRes.json() as {
        data: { messageId: string; itemCount: number; repo: string };
      };
      expect(feedBody.data.repo).toBe("facebook/react");
      expect(feedBody.data.itemCount).toBe(2);

      // Verify message & link_unfurls + channel last_message_id persisted
      const unfurlRows = await adminClient.query<{ url: string; kind: string; state: string }>(
        `SELECT url, kind, state FROM link_unfurls WHERE message_id = $1 ORDER BY kind ASC`,
        [feedBody.data.messageId],
      );
      expect(unfurlRows.rows).toHaveLength(2);
      expect(unfurlRows.rows.map((r) => r.kind).sort()).toEqual(["github_issue", "github_pr"]);

      const chRes = await adminClient.query<{ last_message_id: string }>(
        `SELECT last_message_id FROM channels WHERE id = $1`,
        [generalId],
      );
      expect(chRes.rows[0]!.last_message_id).toBe(feedBody.data.messageId);

      // Both connected channel members receive message.created & message.unfurl WS events
      const createdFrame = await memberSock.waitForMessage(
        (m) =>
          m.type === "message.created" &&
          m.channelId === generalId &&
          (m.data as { id?: string })?.id === feedBody.data.messageId,
      );
      expect((createdFrame.data as { body?: string }).body).toContain("facebook/react");

      const unfurlFrame = await ownerSock.waitForMessage(
        (m) =>
          m.type === "message.unfurl" &&
          m.channelId === generalId &&
          (m.data as { messageId?: string })?.messageId === feedBody.data.messageId,
      );
      expect((unfurlFrame.data as { unfurls: unknown[] }).unfurls).toHaveLength(2);
    } finally {
      await ownerSock.close();
      await memberSock.close();
    }
  });
});
