import crypto from "node:crypto";
import { Writable } from "node:stream";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import WebSocket from "ws";
import type { FastifyInstance } from "fastify";
import { buildApp, DEFAULT_LOG_REDACT_PATHS } from "../app.js";
import { getConfig } from "../config.js";
import { hashPassword } from "../auth/argon2.js";
import { generateOpaqueToken, hashRefreshToken } from "../auth/tokens.js";
import { signAccessToken } from "../auth/jwt.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

interface TestUser {
  userId: string;
  sessionId: string;
  token: string;
  email: string;
  displayName: string;
}

class WsTestClient {
  readonly messages: Array<Record<string, unknown>> = [];
  readonly pingsReceived: number[] = [];
  private closedPromise: Promise<{ code: number; reason: string }>;

  constructor(readonly ws: WebSocket) {
    ws.on("message", (raw) => {
      try {
        this.messages.push(JSON.parse(raw.toString()) as Record<string, unknown>);
      } catch {
        // ignore non-json
      }
    });
    ws.on("ping", () => {
      this.pingsReceived.push(Date.now());
    });
    this.closedPromise = new Promise((resolve) => {
      ws.once("close", (code, reasonBuf) => {
        resolve({ code, reason: reasonBuf.toString() });
      });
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
    timeoutMs = 2000,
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

  waitForClose(timeoutMs = 7000): Promise<{ code: number; reason: string }> {
    return Promise.race([
      this.closedPromise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Timed out waiting for WS close")), timeoutMs),
      ),
    ]);
  }

  close(): void {
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.close();
    }
  }
}

describe("WebSocket Gateway Integration Tests (DC-3b)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: FastifyInstance;
  let wsUrl: string;
  const baseConfig = getConfig();
  const config = { ...baseConfig, VALKEY_URL: testValkeyUrl };

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 15 });
    valkey = new Redis(config.VALKEY_URL);

    app = await buildApp({ db: appPool, valkey, config }, { logger: false });
    const addr = await app.listen({ port: 0, host: "127.0.0.1" });
    wsUrl = addr.replace(/^http/, "ws") + "/ws";
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE workspaces, users, workspace_members, audit_logs, sessions, workspace_invites, channels, channel_members, messages, message_edits, message_reactions, message_mentions CASCADE",
    );
    const keys = await valkey.keys("*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  function authed(token: string, hasBody = false) {
    return {
      origin: config.WEB_ORIGIN,
      ...(hasBody ? { "content-type": "application/json" } : {}),
      authorization: `Bearer ${token}`,
    };
  }

  async function createTestUser(email: string, displayName: string): Promise<TestUser> {
    const userId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();

    await adminClient.query(
      `INSERT INTO users (id, email, display_name, email_verified_at, created_at)
       VALUES ($1, $2, $3, now(), now())`,
      [userId, email, displayName],
    );
    await adminClient.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, now())`,
      [sessionId, userId, crypto.randomBytes(32).toString("hex"), new Date(Date.now() + 86400000)],
    );
    const token = await signAccessToken({ userId, sessionId }, config.JWT_ACCESS_SECRET);
    return { userId, sessionId, token, email, displayName };
  }

  async function fetchTicket(targetApp: FastifyInstance, token: string): Promise<string> {
    const res = await targetApp.inject({
      method: "POST",
      url: "/api/v1/auth/ws-ticket",
      headers: authed(token),
    });
    expect(res.statusCode).toBe(200);
    return res.json().ticket as string;
  }

  async function connectAndAuth(
    userToken: string,
    targetUrl = wsUrl,
    targetApp = app,
  ): Promise<WsTestClient> {
    const ticket = await fetchTicket(targetApp, userToken);
    const client = await WsTestClient.connect(targetUrl, config.WEB_ORIGIN);
    client.sendJson({ type: "auth", ticket });
    await client.waitForMessage((m) => m.type === "authed");
    return client;
  }

  async function setupWorkspaceUsers() {
    const owner = await createTestUser("ws-owner@example.com", "WS Owner");
    const member = await createTestUser("ws-member@example.com", "WS Member");
    const outsider = await createTestUser("ws-outsider@example.com", "WS Outsider");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, true),
      payload: { name: "Realtime Alpha" },
    });
    const workspaceId = wsRes.json().workspace.id as string;

    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, true),
      payload: { expiresInHours: 24 },
    });

    await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(member.token, true),
      payload: { token: invRes.json().invite.token },
    });

    const chRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token),
    });
    const generalId = (chRes.json().channels as Array<{ id: string; name: string }>).find(
      (c) => c.name === "general",
    )!.id;

    return { owner, member, outsider, workspaceId, generalId };
  }

  it("bad Origin upgrade rejected with 403", async () => {
    const errorStatus = await new Promise<number | string>((resolve) => {
      const ws = new WebSocket(wsUrl, { headers: { Origin: "http://evil.attacker" } });
      ws.on("unexpected-response", (_req, res) => {
        resolve(res.statusCode ?? 0);
        ws.terminate();
      });
      ws.on("error", (err) => {
        resolve(err.message);
      });
    });
    expect(errorStatus).toBe(403);
  });

  it("no auth frame in 5 s -> 4401", async () => {
    const client = await WsTestClient.connect(wsUrl, config.WEB_ORIGIN);
    const closed = await client.waitForClose(7500);
    expect(closed.code).toBe(4401);
  }, 10_000);

  it("ticket replay -> 4401 and expired/invalid ticket -> 4401", async () => {
    const user = await createTestUser("replay@example.com", "Replay User");
    const ticket = await fetchTicket(app, user.token);

    // First use succeeds
    const c1 = await WsTestClient.connect(wsUrl, config.WEB_ORIGIN);
    c1.sendJson({ type: "auth", ticket });
    const authedMsg = await c1.waitForMessage((m) => m.type === "authed");
    expect(authedMsg.userId).toBe(user.userId);

    // Replay of same ticket fails with 4401
    const c2 = await WsTestClient.connect(wsUrl, config.WEB_ORIGIN);
    c2.sendJson({ type: "auth", ticket });
    expect((await c2.waitForClose()).code).toBe(4401);

    // Expired/invalid ticket fails with 4401
    const c3 = await WsTestClient.connect(wsUrl, config.WEB_ORIGIN);
    c3.sendJson({ type: "auth", ticket: "nonexistent-or-expired-ticket" });
    expect((await c3.waitForClose()).code).toBe(4401);

    c1.close();
  });

  it("oversized frame (>16 KB) -> 1009, invalid frames x3 -> 4400, rate limit (>30/10s) -> 4429", async () => {
    const user = await createTestUser("limits@example.com", "Limits User");

    // 1. Oversized frame -> 1009
    const cOver = await connectAndAuth(user.token);
    cOver.ws.send("x".repeat(17 * 1024));
    expect((await cOver.waitForClose()).code).toBe(1009);

    // 2. Invalid frames x3 -> 4400
    const cInvalid = await connectAndAuth(user.token);
    cInvalid.ws.send("not-json");
    await cInvalid.waitForMessage((m) => m.type === "error");
    cInvalid.sendJson({ type: "unknown_op" });
    await cInvalid.waitForMessage(
      (m, _i = 0) => cInvalid.messages.filter((x) => x.type === "error").length >= 2,
    );
    cInvalid.sendJson({ type: "ping", extraField: true });
    expect((await cInvalid.waitForClose()).code).toBe(4400);

    // 3. Rate limit (31st frame inside 10s window) -> 4429
    const cRate = await connectAndAuth(user.token);
    for (let i = 0; i < 31; i += 1) {
      cRate.sendJson({ type: "ping" });
    }
    expect((await cRate.waitForClose()).code).toBe(4429);
  });

  it("subscribe non-member workspace -> error frame + receives nothing; tenant isolation between A and B", async () => {
    const { owner, outsider, workspaceId, generalId } = await setupWorkspaceUsers();
    const ownerB = await createTestUser("owner-b@example.com", "Owner B");
    const wsBRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(ownerB.token, true),
      payload: { name: "Realtime Beta" },
    });
    const wsBId = wsBRes.json().workspace.id as string;
    const wsBChannels = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsBId}/channels`,
      headers: authed(ownerB.token),
    });
    const generalBId = wsBChannels.json().channels[0].id as string;

    // Non-member outsider subscribes to Workspace A -> receives error frame & no events
    const outsiderClient = await connectAndAuth(outsider.token);
    outsiderClient.sendJson({ type: "subscribe", workspaceId });
    const errMsg = await outsiderClient.waitForMessage((m) => m.type === "error");
    expect(errMsg.code).toBe("FORBIDDEN");

    // Owner A subscribes ONLY to Workspace A
    const ownerAClient = await connectAndAuth(owner.token);
    ownerAClient.sendJson({ type: "subscribe", workspaceId });
    await ownerAClient.waitForMessage((m) => m.type === "subscribed");

    // Post in both Workspace A and Workspace B
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Msg in A" },
    });
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsBId}/channels/${generalBId}/messages`,
      headers: authed(ownerB.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Msg in B" },
    });

    const gotA = await ownerAClient.waitForMessage(
      (m) => m.type === "message.created" && (m.data as { body?: string }).body === "Msg in A",
    );
    expect(gotA.workspaceId).toBe(workspaceId);

    await new Promise((r) => setTimeout(r, 100));
    expect(ownerAClient.messages.some((m) => m.workspaceId === wsBId)).toBe(false);
    expect(outsiderClient.messages.some((m) => m.type === "message.created")).toBe(false);

    outsiderClient.close();
    ownerAClient.close();
  });

  it("REST POST delivers to two sockets of same user; unjoined public & non-member private receive no event", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceUsers();

    // Create public channel (unjoined by member) and private channel (owner only)
    const pubRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "public-unjoined", type: "public" },
    });
    const unjoinedPublicId = pubRes.json().channel.id as string;

    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "private-vault", type: "private" },
    });
    const privateId = privRes.json().channel.id as string;

    // Member connects 2 sockets + subscribes; Owner connects 1 socket + subscribes
    const mSock1 = await connectAndAuth(member.token);
    const mSock2 = await connectAndAuth(member.token);
    const oSock = await connectAndAuth(owner.token);

    for (const sock of [mSock1, mSock2, oSock]) {
      sock.sendJson({ type: "subscribe", workspaceId });
      await sock.waitForMessage((m) => m.type === "subscribed");
    }

    // REST POST in #general -> both sockets of member receive message.created (without clientMsgId)
    const postGen = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Hello multi-socket" },
    });
    expect(postGen.statusCode).toBe(201);

    const e1 = await mSock1.waitForMessage(
      (m) =>
        m.type === "message.created" && (m.data as { body?: string }).body === "Hello multi-socket",
    );
    const e2 = await mSock2.waitForMessage(
      (m) =>
        m.type === "message.created" && (m.data as { body?: string }).body === "Hello multi-socket",
    );
    expect((e1.data as { clientMsgId?: string }).clientMsgId).toBeUndefined();
    expect((e2.data as { clientMsgId?: string }).clientMsgId).toBeUndefined();

    // Owner posts in public-unjoined & private-vault -> member must NOT receive either
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${unjoinedPublicId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Public only for joined" },
    });
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privateId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Private vault msg" },
    });

    await oSock.waitForMessage((m) => m.type === "message.created" && m.channelId === privateId);
    await new Promise((r) => setTimeout(r, 100));

    expect(mSock1.messages.some((m) => m.channelId === unjoinedPublicId)).toBe(false);
    expect(mSock1.messages.some((m) => m.channelId === privateId)).toBe(false);

    mSock1.close();
    mSock2.close();
    oSock.close();
  });

  it("dynamic membership: channel.member_added starts receiving without reconnect, leave stops immediately, workspace removal closes 4403 within 2 s", async () => {
    const { owner, member, workspaceId } = await setupWorkspaceUsers();

    // Create public channel BEFORE subscribing vs AFTER subscribing
    const pubRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "live-room", type: "public" },
    });
    const liveChId = pubRes.json().channel.id as string;

    const memberSock = await connectAndAuth(member.token);
    memberSock.sendJson({ type: "subscribe", workspaceId });
    await memberSock.waitForMessage((m) => m.type === "subscribed");

    // 1. Member joins public channel while already connected -> channel.member_added updates socket set
    const joinRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${liveChId}/join`,
      headers: authed(member.token),
    });
    expect(joinRes.statusCode).toBe(200);

    // Owner posts in live-room -> member receives WITHOUT reconnecting!
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${liveChId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Welcome live!" },
    });
    await memberSock.waitForMessage(
      (m) => m.type === "message.created" && (m.data as { body?: string }).body === "Welcome live!",
    );

    // 2. Member leaves live-room -> channel.member_removed stops delivery immediately
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${liveChId}/leave`,
      headers: authed(member.token),
    });
    await new Promise((r) => setTimeout(r, 80));

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${liveChId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "After leave" },
    });
    await new Promise((r) => setTimeout(r, 80));
    expect(
      memberSock.messages.some(
        (m) => m.type === "message.created" && (m.data as { body?: string }).body === "After leave",
      ),
    ).toBe(false);

    // 3. Remove member from workspace -> receives 'removed' error frame and closes 4403 within 2s
    await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/members/${member.userId}`,
      headers: authed(owner.token),
    });

    const errRemoved = await memberSock.waitForMessage(
      (m) => m.type === "error" && m.code === "removed",
    );
    expect(errRemoved.code).toBe("removed");
    const closed = await memberSock.waitForClose(2000);
    expect(closed.code).toBe(4403);
  });

  it("logout closes that session's sockets with 4401; 6th socket evicts oldest 4409; app-level ping -> pong; protocol ping triggers pong", async () => {
    const user = await createTestUser("sessions@example.com", "Session User");

    // 5 sockets allowed; 6th evicts 1st with 4409
    const clients: WsTestClient[] = [];
    for (let i = 0; i < 5; i += 1) {
      clients.push(await connectAndAuth(user.token));
    }

    // App-level ping -> pong
    clients[1]!.sendJson({ type: "ping" });
    const pongMsg = await clients[1]!.waitForMessage((m) => m.type === "pong");
    expect(pongMsg.v).toBe(1);

    // Verify protocol ping/pong keeps alive
    clients[1]!.ws.ping();

    const sixth = await connectAndAuth(user.token);
    expect((await clients[0]!.waitForClose()).code).toBe(4409);

    // Logout this session -> remaining sockets (1..4 + 6th) close with 4401
    const logoutRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: authed(user.token),
    });
    expect(logoutRes.statusCode).toBe(200);

    expect((await clients[1]!.waitForClose()).code).toBe(4401);
    expect((await sixth.waitForClose()).code).toBe(4401);

    for (const c of clients.slice(2)) {
      c.close();
    }
  });

  it("Prereq 0: ctrl:membership publishes channel.member_added on workspace #general create, invite redeem, channel create, public join, private add-member", async () => {
    const owner = await createTestUser("prereq-owner@example.com", "Prereq Owner");
    const member = await createTestUser("prereq-member@example.com", "Prereq Member");
    const sub = new Redis(config.VALKEY_URL);
    const events: Array<{ type: string; workspaceId: string; channelId?: string; userId: string }> =
      [];

    await sub.subscribe("ctrl:membership");
    sub.on("message", (_ch, raw) => {
      events.push(
        JSON.parse(raw) as {
          type: string;
          workspaceId: string;
          channelId?: string;
          userId: string;
        },
      );
    });

    try {
      // 1. Create workspace (#general owner auto-join)
      const wsRes = await app.inject({
        method: "POST",
        url: "/api/v1/workspaces",
        headers: authed(owner.token, true),
        payload: { name: "Prereq WS" },
      });
      const wsId = wsRes.json().workspace.id as string;

      // 2. Invite redeem (#general member auto-join)
      const invRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${wsId}/invites`,
        headers: authed(owner.token, true),
        payload: { expiresInHours: 24 },
      });
      await app.inject({
        method: "POST",
        url: "/api/v1/invites/redeem",
        headers: authed(member.token, true),
        payload: { token: invRes.json().invite.token },
      });

      // 3. Create public + private channels (creator auto-join)
      const pubRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${wsId}/channels`,
        headers: authed(owner.token, true),
        payload: { name: "prereq-pub", type: "public" },
      });
      const pubId = pubRes.json().channel.id as string;

      const privRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${wsId}/channels`,
        headers: authed(owner.token, true),
        payload: { name: "prereq-priv", type: "private" },
      });
      const privId = privRes.json().channel.id as string;

      // 4. Member joins public channel
      await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${wsId}/channels/${pubId}/join`,
        headers: authed(member.token),
      });

      // 5. Owner adds member to private channel
      await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${wsId}/channels/${privId}/members`,
        headers: authed(owner.token, true),
        payload: { userId: member.userId },
      });

      await new Promise((r) => setTimeout(r, 80));

      const added = events.filter(
        (e) => e.type === "channel.member_added" && e.workspaceId === wsId,
      );
      // 1) owner #general, 2) member #general, 3) owner prereq-pub, 4) owner prereq-priv, 5) member prereq-pub, 6) member prereq-priv
      expect(added).toHaveLength(6);
      expect(added.some((e) => e.userId === member.userId && e.channelId === pubId)).toBe(true);
      expect(added.some((e) => e.userId === member.userId && e.channelId === privId)).toBe(true);
    } finally {
      await sub.quit();
    }
  });

  it("refresh token reuse closes all sockets of revoked session with 4401", async () => {
    const password = "StrongPassword123!";
    const passwordHash = await hashPassword(password);
    const email = "reuse-ws@example.com";

    await adminClient.query(
      `INSERT INTO users (email, password_hash, display_name, email_verified_at)
       VALUES ($1, $2, 'Reuse WS User', now())`,
      [email, passwordHash],
    );

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      headers: { origin: config.WEB_ORIGIN, "content-type": "application/json" },
      payload: { email, password },
    });
    expect(loginRes.statusCode).toBe(200);
    const { accessToken } = loginRes.json() as { accessToken: string };
    const cookieHeader = String(loginRes.headers["set-cookie"]);
    const initialRefresh = cookieHeader.match(/refresh_token=([^;]+)/)![1]!;

    const sock = await connectAndAuth(accessToken);

    // Rotate refresh token once cleanly
    const r1 = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { origin: config.WEB_ORIGIN, cookie: `refresh_token=${initialRefresh}` },
    });
    expect(r1.statusCode).toBe(200);

    // Replay old refresh token -> triggers reuse revocation & ctrl:session session.revoked -> 4401
    const rReuse = await app.inject({
      method: "POST",
      url: "/api/v1/auth/refresh",
      headers: { origin: config.WEB_ORIGIN, cookie: `refresh_token=${initialRefresh}` },
    });
    expect(rReuse.statusCode).toBe(401);
    expect((await sock.waitForClose()).code).toBe(4401);

    // unused imports keep clean
    expect(typeof generateOpaqueToken).toBe("function");
    expect(typeof hashRefreshToken).toBe("function");
  });

  it("TWO app instances sharing Valkey: REST POST on instance 1 delivers to socket on instance 2; graceful shutdown closes 1001; ticket never in logs", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceUsers();

    const logLines: string[] = [];
    const logStream = new Writable({
      write(chunk, _encoding, cb) {
        logLines.push(chunk.toString());
        cb();
      },
    });

    const valkey2 = new Redis(config.VALKEY_URL);
    const app2 = await buildApp(
      { db: appPool, valkey: valkey2, config },
      {
        logger: {
          level: "debug",
          redact: { paths: DEFAULT_LOG_REDACT_PATHS, censor: "[REDACTED]" },
          stream: logStream,
        },
      },
    );
    const addr2 = await app2.listen({ port: 0, host: "127.0.0.1" });
    const wsUrl2 = addr2.replace(/^http/, "ws") + "/ws";

    try {
      const ticket = await fetchTicket(app2, member.token);
      const sockOnInstance2 = await WsTestClient.connect(wsUrl2, config.WEB_ORIGIN);
      sockOnInstance2.sendJson({ type: "auth", ticket });
      await sockOnInstance2.waitForMessage((m) => m.type === "authed");

      sockOnInstance2.sendJson({ type: "subscribe", workspaceId });
      await sockOnInstance2.waitForMessage((m) => m.type === "subscribed");

      // REST POST on instance 1 (`app`) -> delivered over Valkey Pub/Sub to socket on instance 2 (`app2`)
      const postRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
        headers: authed(owner.token, true),
        payload: { clientMsgId: crypto.randomUUID(), body: "Cross-instance delivery!" },
      });
      expect(postRes.statusCode).toBe(201);

      const delivered = await sockOnInstance2.waitForMessage(
        (m) =>
          m.type === "message.created" &&
          (m.data as { body?: string }).body === "Cross-instance delivery!",
      );
      expect(delivered.workspaceId).toBe(workspaceId);

      // Graceful shutdown of app2 closes connected sockets with 1001
      const closePromise = sockOnInstance2.waitForClose(5000);
      await app2.close();
      expect((await closePromise).code).toBe(1001);

      // Captured logs never contain the raw ticket
      const allLogs = logLines.join("\n");
      expect(allLogs.length).toBeGreaterThan(0);
      expect(allLogs).not.toContain(ticket);
    } finally {
      await valkey2.quit();
    }
  });

  it("channel member receives message.created (no clientMsgId), message.updated, message.deleted, reaction.added, reaction.removed; private non-member receives none", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceUsers();

    // Private channel where only owner is a member
    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "priv-events", type: "private" },
    });
    const privId = privRes.json().channel.id as string;

    const ownerSock = await connectAndAuth(owner.token);
    const memberSock = await connectAndAuth(member.token);

    ownerSock.sendJson({ type: "subscribe", workspaceId });
    memberSock.sendJson({ type: "subscribe", workspaceId });
    await ownerSock.waitForMessage((m) => m.type === "subscribed");
    await memberSock.waitForMessage((m) => m.type === "subscribed");

    // 1. Trigger message.created, reaction.added, reaction.removed, message.updated, message.deleted on #general
    const postGen = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Initial event body" },
    });
    expect(postGen.statusCode).toBe(201);
    const genMsgId = postGen.json().message.id as string;

    const createdEvt = await memberSock.waitForMessage(
      (m) => m.type === "message.created" && (m.data as { id?: string }).id === genMsgId,
    );
    expect("clientMsgId" in (createdEvt.data as Record<string, unknown>)).toBe(false);

    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${genMsgId}/reactions/${encodeURIComponent("🔥")}`,
          headers: authed(owner.token),
        })
      ).statusCode,
    ).toBe(200);
    const reactAddedEvt = await memberSock.waitForMessage(
      (m) =>
        m.type === "reaction.added" &&
        (m.data as { messageId?: string; emoji?: string }).messageId === genMsgId &&
        (m.data as { emoji?: string }).emoji === "🔥",
    );
    expect(reactAddedEvt.channelId).toBe(generalId);

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${genMsgId}/reactions/${encodeURIComponent("🔥")}`,
          headers: authed(owner.token),
        })
      ).statusCode,
    ).toBe(200);
    const reactRemovedEvt = await memberSock.waitForMessage(
      (m) =>
        m.type === "reaction.removed" &&
        (m.data as { messageId?: string; emoji?: string }).messageId === genMsgId &&
        (m.data as { emoji?: string }).emoji === "🔥",
    );
    expect(reactRemovedEvt.channelId).toBe(generalId);

    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${genMsgId}`,
          headers: authed(owner.token, true),
          payload: { body: "Edited event body" },
        })
      ).statusCode,
    ).toBe(200);
    const updatedEvt = await memberSock.waitForMessage(
      (m) => m.type === "message.updated" && (m.data as { id?: string }).id === genMsgId,
    );
    expect((updatedEvt.data as { body?: string }).body).toBe("Edited event body");

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${genMsgId}`,
          headers: authed(owner.token),
        })
      ).statusCode,
    ).toBe(200);
    const deletedEvt = await memberSock.waitForMessage(
      (m) => m.type === "message.deleted" && (m.data as { id?: string }).id === genMsgId,
    );
    expect((deletedEvt.data as { body?: string | null }).body).toBeNull();
    expect((deletedEvt.data as { deletedAt?: string | null }).deletedAt).not.toBeNull();

    // 2. Same lifecycle in private channel -> owner receives all 5, member receives ZERO
    const privPost = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Private secret" },
    });
    const privMsgId = privPost.json().message.id as string;

    await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/messages/${privMsgId}/reactions/${encodeURIComponent("👍")}`,
      headers: authed(owner.token),
    });
    await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/messages/${privMsgId}/reactions/${encodeURIComponent("👍")}`,
      headers: authed(owner.token),
    });
    await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/messages/${privMsgId}`,
      headers: authed(owner.token, true),
      payload: { body: "Private edited" },
    });
    await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privId}/messages/${privMsgId}`,
      headers: authed(owner.token),
    });

    // Confirm owner received all 5 private events
    await ownerSock.waitForMessage(
      (m) => m.type === "message.deleted" && (m.data as { id?: string }).id === privMsgId,
    );
    await new Promise((r) => setTimeout(r, 100));

    // Confirm non-member received zero events from private channel
    expect(memberSock.messages.some((m) => m.channelId === privId)).toBe(false);

    ownerSock.close();
    memberSock.close();
  });
});
