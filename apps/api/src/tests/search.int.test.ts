import crypto from "node:crypto";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";
import type { SearchMessagesResponseDto } from "@empulz/shared";
import { buildApp } from "../app.js";
import { getConfig } from "../config.js";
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

describe("Full-Text Message Search Integration Tests (DC-S2a)", () => {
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

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 15 });
    valkey = new Redis(config.VALKEY_URL);

    app = await buildApp({ db: appPool, valkey, config }, { logger: false });
    await app.ready();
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
    const rlKeys = await valkey.keys("rl:*");
    if (rlKeys.length > 0) {
      await valkey.del(...rlKeys);
    }
  });

  function authed(token?: string, hasBody = false) {
    return {
      origin: config.WEB_ORIGIN,
      ...(hasBody ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
  }

  async function createTestUser(
    email: string,
    displayName: string,
    avatarUrl: string | null = null,
  ) {
    const userId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();

    await adminClient.query(
      `INSERT INTO users (id, email, display_name, avatar_url, email_verified_at, created_at)
       VALUES ($1, $2, $3, $4, now(), now())`,
      [userId, email, displayName, avatarUrl],
    );
    await adminClient.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, expires_at, created_at)
       VALUES ($1, $2, $3, $4, now())`,
      [sessionId, userId, crypto.randomBytes(32).toString("hex"), new Date(Date.now() + 86400000)],
    );

    const token = await signAccessToken({ userId, sessionId }, config.JWT_ACCESS_SECRET);
    return { userId, sessionId, token, email, displayName, avatarUrl };
  }

  async function createWorkspace(ownerToken: string, name: string) {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(ownerToken, true),
      payload: { name },
    });
    expect(res.statusCode).toBe(201);
    const workspaceId = (res.json() as { workspace: { id: string } }).workspace.id;

    const channelsRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(ownerToken),
    });
    expect(channelsRes.statusCode).toBe(200);
    const generalId = (
      channelsRes.json() as { channels: Array<{ id: string; name: string | null }> }
    ).channels.find((c) => c.name === "general")!.id;

    return { workspaceId, generalId };
  }

  async function addMemberViaInvite(
    workspaceId: string,
    ownerToken: string,
    userToken: string,
  ): Promise<void> {
    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(ownerToken, true),
      payload: { maxUses: 5 },
    });
    expect(invRes.statusCode).toBe(201);
    const inviteToken = (invRes.json() as { invite: { token: string } }).invite.token;

    const redeemRes = await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(userToken, true),
      payload: { token: inviteToken },
    });
    expect(redeemRes.statusCode).toBe(200);
  }

  async function postMessage(
    workspaceId: string,
    channelId: string,
    token: string,
    body: string,
  ): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: authed(token, true),
      payload: { clientMsgId: crypto.randomUUID(), body },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { message: { id: string } }).message.id;
  }

  async function searchMessages(
    workspaceId: string,
    token: string,
    params: Record<string, string | number>,
  ) {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      sp.set(k, String(v));
    }
    return app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/messages/search?${sp.toString()}`,
      headers: authed(token),
    });
  }

  it("supports stemmed English & phrase search via websearch_to_tsquery in id DESC order and verifies GIN index", async () => {
    const idxRes = await adminClient.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'messages' AND indexname = 'messages_content_fts_idx'`,
    );
    expect(idxRes.rows).toHaveLength(1);
    expect(idxRes.rows[0]!.indexdef.toLowerCase()).toContain("using gin");

    const alice = await createTestUser(
      "alice@search.test",
      "Alice Chen",
      "https://example.com/a.png",
    );
    const { workspaceId, generalId } = await createWorkspace(alice.token, "Search Co");

    const m1 = await postMessage(
      workspaceId,
      generalId,
      alice.token,
      "We deployed the first database migration script cleanly.",
    );
    const m2 = await postMessage(
      workspaceId,
      generalId,
      alice.token,
      "Unrelated cafeteria menu announcement.",
    );
    const m3 = await postMessage(
      workspaceId,
      generalId,
      alice.token,
      "Deployment pipeline verified database migration rollback.",
    );

    // Stemmed search: "deploying" matches both "deployed" (m1) and "Deployment" (m3), id DESC
    const stemRes = await searchMessages(workspaceId, alice.token, { q: "deploying" });
    expect(stemRes.statusCode).toBe(200);
    const stemBody = stemRes.json() as SearchMessagesResponseDto;
    expect(stemBody.data.items.map((item) => item.id)).toEqual([m3, m1]);
    expect(stemBody.data.items.some((item) => item.id === m2)).toBe(false);
    expect(stemBody.data.nextCursor).toBeNull();
    expect(stemBody.data.items[0]).toMatchObject({
      id: m3,
      channelId: generalId,
      channelName: "general",
      channelType: "public",
      author: {
        id: alice.userId,
        displayName: "Alice Chen",
        avatarUrl: "https://example.com/a.png",
      },
      body: "Deployment pipeline verified database migration rollback.",
      editedAt: null,
    });

    // Phrase search ("database migration"): matches exact adjacent phrase, skips system messages
    const phraseRes = await searchMessages(workspaceId, alice.token, {
      q: '"database migration"',
    });
    expect(phraseRes.statusCode).toBe(200);
    expect((phraseRes.json() as SearchMessagesResponseDto).data.items.map((i) => i.id)).toEqual([
      m3,
      m1,
    ]);

    // System message body ("joined the channel") must never appear because kind = 'user'
    const sysRes = await searchMessages(workspaceId, alice.token, { q: "joined channel" });
    expect(sysRes.statusCode).toBe(200);
    expect((sysRes.json() as SearchMessagesResponseDto).data.items).toEqual([]);

    // Stop-words-only query cleanly returns 0 results instead of 500
    const stopRes = await searchMessages(workspaceId, alice.token, { q: "the and or" });
    expect(stopRes.statusCode).toBe(200);
    expect((stopRes.json() as SearchMessagesResponseDto).data.items).toEqual([]);
  });

  it("enforces strict channel privacy across private channels, DMs, unjoined public channels, and auth boundaries", async () => {
    const userA = await createTestUser("usera@priv.test", "User A");
    const userB = await createTestUser("userb@priv.test", "User B");
    const userC = await createTestUser("userc@priv.test", "User C");
    const nonMember = await createTestUser("outsider@priv.test", "Outsider");

    const { workspaceId } = await createWorkspace(userA.token, "Privacy Co");
    await addMemberViaInvite(workspaceId, userA.token, userB.token);
    await addMemberViaInvite(workspaceId, userA.token, userC.token);

    // Private channel #secret (only User A)
    const secretChRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(userA.token, true),
      payload: { name: "secret", type: "private" },
    });
    expect(secretChRes.statusCode).toBe(201);
    const secretChannelId = (secretChRes.json() as { channel: { id: string } }).channel.id;

    // Unjoined public channel #unjoined-pub (only User A is member)
    const pubChRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(userA.token, true),
      payload: { name: "unjoined-pub", type: "public" },
    });
    expect(pubChRes.statusCode).toBe(201);
    const unjoinedPublicId = (pubChRes.json() as { channel: { id: string } }).channel.id;

    // DM between User A and User C (User B is NOT in it)
    const dmRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/dms`,
      headers: authed(userA.token, true),
      payload: { userId: userC.userId },
    });
    expect([200, 201]).toContain(dmRes.statusCode);
    const dmChannelId = (dmRes.json() as { channel: { id: string } }).channel.id;

    const secretMsgId = await postMessage(
      workspaceId,
      secretChannelId,
      userA.token,
      "Confidential project phoenix launch passcode.",
    );
    const dmMsgId = await postMessage(
      workspaceId,
      dmChannelId,
      userA.token,
      "Private DM discussing project phoenix milestones.",
    );
    const unjoinedMsgId = await postMessage(
      workspaceId,
      unjoinedPublicId,
      userA.token,
      "Public room note about project phoenix timeline.",
    );

    // User B (not in #secret, not in A<->C DM, not joined #unjoined-pub) sees 0 hits
    const userBRes = await searchMessages(workspaceId, userB.token, { q: "phoenix" });
    expect(userBRes.statusCode).toBe(200);
    expect((userBRes.json() as SearchMessagesResponseDto).data.items).toEqual([]);

    // User B filtering directly by #secret or A<->C DM still gets 0 hits
    const userBDirectFilterRes = await searchMessages(workspaceId, userB.token, {
      q: "phoenix",
      channelId: secretChannelId,
    });
    expect(userBDirectFilterRes.statusCode).toBe(200);
    expect((userBDirectFilterRes.json() as SearchMessagesResponseDto).data.items).toEqual([]);

    // User C (in A<->C DM only) sees DM hit, not #secret or #unjoined-pub
    const userCRes = await searchMessages(workspaceId, userC.token, { q: "phoenix" });
    expect(userCRes.statusCode).toBe(200);
    const userCItems = (userCRes.json() as SearchMessagesResponseDto).data.items;
    expect(userCItems.map((i) => i.id)).toEqual([dmMsgId]);
    expect(userCItems[0]!.channelName).toBeNull();
    expect(userCItems[0]!.channelType).toBe("dm");

    // User A sees all 3 in id DESC order
    const userARes = await searchMessages(workspaceId, userA.token, { q: "phoenix" });
    expect(userARes.statusCode).toBe(200);
    expect((userARes.json() as SearchMessagesResponseDto).data.items.map((i) => i.id)).toEqual([
      unjoinedMsgId,
      dmMsgId,
      secretMsgId,
    ]);

    // Unauthenticated -> 401; Non-workspace member -> 403
    const unauthRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/messages/search?q=phoenix`,
    });
    expect(unauthRes.statusCode).toBe(401);

    const outsiderRes = await searchMessages(workspaceId, nonMember.token, { q: "phoenix" });
    expect(outsiderRes.statusCode).toBe(403);
  });

  it("immediately excludes soft-deleted messages from search results", async () => {
    const alice = await createTestUser("alice@del.test", "Alice");
    const { workspaceId, generalId } = await createWorkspace(alice.token, "Delete Co");

    const keptId = await postMessage(
      workspaceId,
      generalId,
      alice.token,
      "Kubernetes ingress configuration stays live.",
    );
    const deletedId = await postMessage(
      workspaceId,
      generalId,
      alice.token,
      "Kubernetes temporary secret rotated here.",
    );

    const beforeDeleteRes = await searchMessages(workspaceId, alice.token, { q: "kubernetes" });
    expect(beforeDeleteRes.statusCode).toBe(200);
    expect(
      (beforeDeleteRes.json() as SearchMessagesResponseDto).data.items.map((i) => i.id),
    ).toEqual([deletedId, keptId]);

    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${deletedId}`,
      headers: authed(alice.token),
    });
    expect(delRes.statusCode).toBe(200);

    const afterDeleteRes = await searchMessages(workspaceId, alice.token, { q: "kubernetes" });
    expect(afterDeleteRes.statusCode).toBe(200);
    expect(
      (afterDeleteRes.json() as SearchMessagesResponseDto).data.items.map((i) => i.id),
    ).toEqual([keptId]);
  });

  it("supports channelId, authorId, before cursor pagination without OFFSET, and strict query validation", async () => {
    const alice = await createTestUser("alice@page.test", "Alice");
    const bob = await createTestUser("bob@page.test", "Bob");
    const { workspaceId, generalId } = await createWorkspace(alice.token, "Page Co");
    await addMemberViaInvite(workspaceId, alice.token, bob.token);

    const engRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(alice.token, true),
      payload: { name: "engineering", type: "public" },
    });
    expect(engRes.statusCode).toBe(201);
    const engId = (engRes.json() as { channel: { id: string } }).channel.id;
    const joinEng = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${engId}/join`,
      headers: authed(bob.token),
    });
    expect(joinEng.statusCode).toBe(200);

    const aGen1 = await postMessage(workspaceId, generalId, alice.token, "telemetry event one");
    const bGen2 = await postMessage(workspaceId, generalId, bob.token, "telemetry event two");
    const aEng3 = await postMessage(workspaceId, engId, alice.token, "telemetry event three");
    const bEng4 = await postMessage(workspaceId, engId, bob.token, "telemetry event four");
    const aGen5 = await postMessage(workspaceId, generalId, alice.token, "telemetry event five");

    // Page 1 (limit=2): [aGen5, bEng4], nextCursor = bEng4
    const p1Res = await searchMessages(workspaceId, alice.token, { q: "telemetry", limit: 2 });
    expect(p1Res.statusCode).toBe(200);
    const p1 = (p1Res.json() as SearchMessagesResponseDto).data;
    expect(p1.items.map((i) => i.id)).toEqual([aGen5, bEng4]);
    expect(p1.nextCursor).toBe(bEng4);

    // Page 2 (before=bEng4, limit=2): [aEng3, bGen2], nextCursor = bGen2
    const p2Res = await searchMessages(workspaceId, alice.token, {
      q: "telemetry",
      limit: 2,
      before: p1.nextCursor!,
    });
    expect(p2Res.statusCode).toBe(200);
    const p2 = (p2Res.json() as SearchMessagesResponseDto).data;
    expect(p2.items.map((i) => i.id)).toEqual([aEng3, bGen2]);
    expect(p2.nextCursor).toBe(bGen2);

    // Page 3 (before=bGen2, limit=2): [aGen1], nextCursor = null
    const p3Res = await searchMessages(workspaceId, alice.token, {
      q: "telemetry",
      limit: 2,
      before: p2.nextCursor!,
    });
    expect(p3Res.statusCode).toBe(200);
    const p3 = (p3Res.json() as SearchMessagesResponseDto).data;
    expect(p3.items.map((i) => i.id)).toEqual([aGen1]);
    expect(p3.nextCursor).toBeNull();

    // Filter by channelId = engId
    const byChannelRes = await searchMessages(workspaceId, alice.token, {
      q: "telemetry",
      channelId: engId,
    });
    expect(byChannelRes.statusCode).toBe(200);
    expect((byChannelRes.json() as SearchMessagesResponseDto).data.items.map((i) => i.id)).toEqual([
      bEng4,
      aEng3,
    ]);

    // Filter by authorId = bob.userId
    const byAuthorRes = await searchMessages(workspaceId, alice.token, {
      q: "telemetry",
      authorId: bob.userId,
    });
    expect(byAuthorRes.statusCode).toBe(200);
    expect((byAuthorRes.json() as SearchMessagesResponseDto).data.items.map((i) => i.id)).toEqual([
      bEng4,
      bGen2,
    ]);

    // Filter by channelId + authorId
    const byBothRes = await searchMessages(workspaceId, alice.token, {
      q: "telemetry",
      channelId: generalId,
      authorId: alice.userId,
    });
    expect(byBothRes.statusCode).toBe(200);
    expect((byBothRes.json() as SearchMessagesResponseDto).data.items.map((i) => i.id)).toEqual([
      aGen5,
      aGen1,
    ]);

    // Rejects invalid empty q (400)
    const badRes = await searchMessages(workspaceId, alice.token, { q: "   " });
    expect(badRes.statusCode).toBe(400);
  });

  it("enforces cross-tenant RLS isolation across workspaces", async () => {
    const alice = await createTestUser("alice@rls.test", "Alice");
    const wsA = await createWorkspace(alice.token, "Workspace A");
    const wsB = await createWorkspace(alice.token, "Workspace B");

    const msgA = await postMessage(
      wsA.workspaceId,
      wsA.generalId,
      alice.token,
      "Quantum entanglement memo for Workspace Alpha.",
    );
    const msgB = await postMessage(
      wsB.workspaceId,
      wsB.generalId,
      alice.token,
      "Quantum entanglement memo for Workspace Beta.",
    );

    const searchARes = await searchMessages(wsA.workspaceId, alice.token, { q: "quantum" });
    expect(searchARes.statusCode).toBe(200);
    expect((searchARes.json() as SearchMessagesResponseDto).data.items.map((i) => i.id)).toEqual([
      msgA,
    ]);

    const searchBRes = await searchMessages(wsB.workspaceId, alice.token, { q: "quantum" });
    expect(searchBRes.statusCode).toBe(200);
    expect((searchBRes.json() as SearchMessagesResponseDto).data.items.map((i) => i.id)).toEqual([
      msgB,
    ]);
  });
});
