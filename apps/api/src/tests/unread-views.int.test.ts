import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { Redis } from "ioredis";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

let ipSeq = 110;
function nextIp(): string {
  ipSeq += 1;
  return `198.51.104.${ipSeq}`;
}

describe("Unread Views, Mentions & Reactions, and Mark as Unread Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: FastifyInstance;
  const baseConfig = getConfig();
  const config = { ...baseConfig, VALKEY_URL: testValkeyUrl };

  beforeAll(async () => {
    await setupTestDatabase();
    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();
    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 12 });
    valkey = new Redis(config.VALKEY_URL);
    app = await buildApp({ db: appPool, valkey, config }, { logger: false });
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE channel_events, message_mentions, message_reactions, message_edits, messages, member_roles, roles, channel_members, channels, workspace_members, workspaces, users, sessions, audit_logs CASCADE",
    );
    const keys = await valkey.keys("rl:*");
    if (keys.length > 0) {
      await valkey.del(...keys);
    }
  });

  async function signupUser(email: string, displayName: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      remoteAddress: nextIp(),
      headers: { origin: config.WEB_ORIGIN },
      payload: { email, password: `EmpulzTest#${crypto.randomUUID()}!9`, displayName },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { accessToken: string; user: { id: string } };
    return { token: body.accessToken, userId: body.user.id };
  }

  function authedHeaders(token: string) {
    return {
      authorization: `Bearer ${token}`,
      origin: config.WEB_ORIGIN,
    };
  }

  it("supports mark-as-unread (backward only), 403/401, private channel isolation, unreads excerpts & pagination, and mentions/reactions", async () => {
    const alice = await signupUser("unread-alice@example.com", "Alice Owner");
    const bob = await signupUser("unread-bob@example.com", "Bob Member");
    const outsider = await signupUser("unread-outsider@example.com", "Outsider");

    // Create Workspace A (Alice owner, Bob member) and Workspace B (Outsider)
    const wsARes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      remoteAddress: nextIp(),
      headers: authedHeaders(alice.token),
      payload: { name: "Unread WS A" },
    });
    expect(wsARes.statusCode).toBe(201);
    const wsA = (wsARes.json() as { workspace: { id: string } }).workspace.id;

    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
       VALUES ($1, $2, 'member', now())`,
      [wsA, bob.userId],
    );

    const wsBRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      remoteAddress: nextIp(),
      headers: authedHeaders(outsider.token),
      payload: { name: "Unread WS B" },
    });
    expect(wsBRes.statusCode).toBe(201);
    const wsB = (wsBRes.json() as { workspace: { id: string } }).workspace.id;

    // Create two public channels (#ch-1, #ch-2) and one private channel (#secret)
    const ch1Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels`,
      remoteAddress: nextIp(),
      headers: authedHeaders(alice.token),
      payload: { name: "ch-1", type: "public" },
    });
    const ch1 = (ch1Res.json() as { channel: { id: string } }).channel.id;

    const ch2Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels`,
      remoteAddress: nextIp(),
      headers: authedHeaders(alice.token),
      payload: { name: "ch-2", type: "public" },
    });
    const ch2 = (ch2Res.json() as { channel: { id: string } }).channel.id;

    const secretRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels`,
      remoteAddress: nextIp(),
      headers: authedHeaders(alice.token),
      payload: { name: "secret-room", type: "private" },
    });
    const secretCh = (secretRes.json() as { channel: { id: string } }).channel.id;

    // Bob joins #ch-1 and #ch-2 (NOT #secret-room)
    for (const cid of [ch1, ch2]) {
      const joinRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${wsA}/channels/${cid}/join`,
        remoteAddress: nextIp(),
        headers: authedHeaders(bob.token),
      });
      expect(joinRes.statusCode).toBe(200);
    }

    // Create mentionable role "OnCall" and assign to Bob
    const roleRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/roles`,
      remoteAddress: nextIp(),
      headers: authedHeaders(alice.token),
      payload: { name: "OnCall", color: "#f59e0b", isMentionable: true },
    });
    expect(roleRes.statusCode).toBe(201);
    const roleId = (roleRes.json() as { role: { id: string } }).role.id;
    await adminClient.query(
      `INSERT INTO member_roles (workspace_id, user_id, role_id) VALUES ($1, $2, $3)`,
      [wsA, bob.userId, roleId],
    );

    // Alice posts in #secret-room (Bob must NEVER see it)
    const secretMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels/${secretCh}/messages`,
      remoteAddress: nextIp(),
      headers: authedHeaders(alice.token),
      payload: { clientMsgId: crypto.randomUUID(), body: "SECRET_PRIVATE_CHANNEL_TEXT" },
    });
    expect(secretMsgRes.statusCode).toBe(201);
    const secretMsgId = (secretMsgRes.json() as { message: { id: string } }).message.id;

    // Alice posts 3 messages in #ch-1: m1 (plain), m2 (@Bob), m3 (@OnCall)
    const m1Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels/${ch1}/messages`,
      remoteAddress: nextIp(),
      headers: authedHeaders(alice.token),
      payload: { clientMsgId: crypto.randomUUID(), body: "First update" },
    });
    const m1Id = (m1Res.json() as { message: { id: string } }).message.id;

    const m2Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels/${ch1}/messages`,
      remoteAddress: nextIp(),
      headers: authedHeaders(alice.token),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Direct ping @Bob Member",
        mentions: [bob.userId],
      },
    });
    const m2Id = (m2Res.json() as { message: { id: string } }).message.id;

    const m3Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels/${ch1}/messages`,
      remoteAddress: nextIp(),
      headers: authedHeaders(alice.token),
      payload: { clientMsgId: crypto.randomUUID(), body: "Role ping @OnCall please check" },
    });
    const m3Id = (m3Res.json() as { message: { id: string } }).message.id;

    // Bob posts in #ch-2 and Alice reacts 👍 to it; then Alice broadcasts @channel in #ch-2
    const bobMsgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels/${ch2}/messages`,
      remoteAddress: nextIp(),
      headers: authedHeaders(bob.token),
      payload: { clientMsgId: crypto.randomUUID(), body: "Bob status report" },
    });
    const bobMsgId = (bobMsgRes.json() as { message: { id: string } }).message.id;

    await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${wsA}/channels/${ch2}/messages/${bobMsgId}/reactions/%F0%9F%91%8D`,
      remoteAddress: nextIp(),
      headers: authedHeaders(alice.token),
    });

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels/${ch2}/messages`,
      remoteAddress: nextIp(),
      headers: authedHeaders(alice.token),
      payload: { clientMsgId: crypto.randomUUID(), body: "Heads up @channel deploy starting" },
    });

    // 1. Unreads list (paginated limit=1) for Bob: shows ch-2 and ch-1 with counts & excerpts, never #secret-room
    const unreadPage1Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsA}/unreads?limit=1`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect(unreadPage1Res.statusCode).toBe(200);
    const unreadPage1 = unreadPage1Res.json() as {
      items: Array<{
        channelId: string;
        channelName: string;
        unreadCount: number;
        latestExcerpt: string;
      }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(unreadPage1.items).toHaveLength(1);
    expect(unreadPage1.hasMore).toBe(true);

    const unreadPage2Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsA}/unreads?limit=1&cursor=${unreadPage1.nextCursor}`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect(unreadPage2Res.statusCode).toBe(200);
    const unreadPage2 = unreadPage2Res.json() as {
      items: typeof unreadPage1.items;
      hasMore: boolean;
    };
    expect(unreadPage2.items).toHaveLength(1);
    expect(unreadPage2.hasMore).toBe(false);

    const allUnreads = [...unreadPage1.items, ...unreadPage2.items];
    expect(allUnreads.map((i) => i.channelId).sort()).toEqual([ch1, ch2].sort());
    expect(JSON.stringify(allUnreads)).not.toContain("SECRET_PRIVATE_CHANNEL_TEXT");
    const ch1Unread = allUnreads.find((i) => i.channelId === ch1)!;
    expect(ch1Unread.unreadCount).toBe(3);
    expect(ch1Unread.latestExcerpt).toContain("Role ping @OnCall");

    // 2. Mentions & Reactions list for Bob (direct @Bob, @OnCall role, @channel, and Alice's 👍 reaction)
    const mrPage1Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsA}/mentions-reactions?limit=2`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect(mrPage1Res.statusCode).toBe(200);
    const mrPage1 = mrPage1Res.json() as {
      items: Array<{ kind: string; excerpt: string; emoji: string | null }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(mrPage1.items).toHaveLength(2);
    expect(mrPage1.hasMore).toBe(true);

    const mrPage2Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsA}/mentions-reactions?limit=10&cursor=${encodeURIComponent(mrPage1.nextCursor!)}`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect(mrPage2Res.statusCode).toBe(200);
    const mrPage2 = mrPage2Res.json() as {
      items: typeof mrPage1.items;
      hasMore: boolean;
    };
    const allMr = [...mrPage1.items, ...mrPage2.items];
    expect(allMr.some((i) => i.kind === "reaction" && i.emoji === "👍")).toBe(true);
    expect(allMr.some((i) => i.kind === "mention" && i.excerpt.includes("@Bob Member"))).toBe(true);
    expect(allMr.some((i) => i.kind === "mention" && i.excerpt.includes("@OnCall"))).toBe(true);
    expect(allMr.some((i) => i.kind === "mention" && i.excerpt.includes("@channel"))).toBe(true);

    // 3. Mark #ch-1 read up to m3, then mark-as-unread at m2 -> rewinds lastReadMessageId to m1
    const readRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels/${ch1}/read`,
      remoteAddress: nextIp(),
      headers: authedHeaders(bob.token),
      payload: { messageId: m3Id },
    });
    expect(readRes.statusCode).toBe(200);

    const unreadAfterReadRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels/${ch1}/unread`,
      remoteAddress: nextIp(),
      headers: authedHeaders(bob.token),
      payload: { messageId: m2Id },
    });
    expect(unreadAfterReadRes.statusCode).toBe(200);
    const unreadBody = unreadAfterReadRes.json() as {
      lastReadMessageId: string | null;
      mentionCount: number;
    };
    expect(unreadBody.lastReadMessageId).toBe(m1Id);
    expect(unreadBody.mentionCount).toBe(1); // direct @Bob mention m2

    // Mark-as-unread at m3 when lastRead is already m1 must NOT move lastRead forward
    const noForwardRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels/${ch1}/unread`,
      remoteAddress: nextIp(),
      headers: authedHeaders(bob.token),
      payload: { messageId: m3Id },
    });
    expect(noForwardRes.statusCode).toBe(200);
    expect((noForwardRes.json() as { lastReadMessageId: string | null }).lastReadMessageId).toBe(
      m1Id,
    );

    // 4. 403 on inaccessible private channel & cross-tenant RLS isolation & 401 without auth
    const secretUnreadRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${wsA}/channels/${secretCh}/unread`,
      remoteAddress: nextIp(),
      headers: authedHeaders(bob.token),
      payload: { messageId: secretMsgId },
    });
    expect([403, 404]).toContain(secretUnreadRes.statusCode);

    const outsiderUnreadsRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsA}/unreads`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${outsider.token}` },
    });
    expect([403, 404]).toContain(outsiderUnreadsRes.statusCode);

    const wsBUnreadsRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsB}/unreads`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${outsider.token}` },
    });
    expect(wsBUnreadsRes.statusCode).toBe(200);
    expect((wsBUnreadsRes.json() as { items: unknown[] }).items).toHaveLength(0);

    const unauthRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${wsA}/unreads`,
      remoteAddress: nextIp(),
    });
    expect(unauthRes.statusCode).toBe(401);
  });
});
