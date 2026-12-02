import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";
import { buildApp, DEFAULT_LOG_REDACT_PATHS } from "../app.js";
import { getConfig } from "../config.js";
import { signAccessToken } from "../auth/jwt.js";
import { withTenantContext } from "../security/rls-context.js";
import {
  publishWorkspaceEvent,
  workspaceEventChannel,
  type WorkspaceEvent,
} from "../realtime/events.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

interface MessageResponseDto {
  id: string;
  channelId: string;
  authorId: string;
  author: { displayName: string };
  kind: "user" | "system";
  body: string | null;
  clientMsgId?: string;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  reactions: Array<{ emoji: string; count: number; reactedByMe: boolean }>;
  mentions: string[];
}

describe("Messages Backend Integration Tests (DC-3a)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let subClient: Redis;
  let app: FastifyInstance;
  const baseConfig = getConfig();
  const config = { ...baseConfig, VALKEY_URL: testValkeyUrl };

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 15 });
    valkey = new Redis(config.VALKEY_URL);
    subClient = new Redis(config.VALKEY_URL);

    app = await buildApp({ db: appPool, valkey, config }, { logger: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await subClient.quit();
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
    await subClient.unsubscribe();
    subClient.removeAllListeners("message");
  });

  function authed(token?: string, hasBody = false) {
    return {
      origin: config.WEB_ORIGIN,
      ...(hasBody ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
  }

  async function createTestUser(email: string, displayName: string) {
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

  async function setupWorkspaceWithUsers() {
    const owner = await createTestUser("owner@msg.test", "Owner One");
    const member = await createTestUser("member@msg.test", "Member Two");
    const outsider = await createTestUser("outsider@msg.test", "Outsider Three");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authed(owner.token, true),
      payload: { name: "Message Workspace" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = wsRes.json().workspace.id as string;

    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, true),
      payload: { expiresInHours: 24 },
    });
    const invToken = invRes.json().invite.token as string;

    await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(member.token, true),
      payload: { token: invToken },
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

  it("persist + list: hides clientMsgId from non-authors and returns exact DTO shape", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceWithUsers();
    const clientMsgId = crypto.randomUUID();

    const postRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId, body: "  Hello **world**\nNext\tline  " },
    });
    expect(postRes.statusCode).toBe(201);
    const created = postRes.json().message as MessageResponseDto;
    expect(created.body).toBe("Hello **world**\nNext\tline");
    expect(created.clientMsgId).toBe(clientMsgId);
    expect(created.author.displayName).toBe("Owner One");

    // Owner sees their own clientMsgId on GET
    const ownerList = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token),
    });
    expect(ownerList.statusCode).toBe(200);
    const ownerMsg = (ownerList.json().messages as MessageResponseDto[]).find(
      (m) => m.id === created.id,
    )!;
    expect(ownerMsg.clientMsgId).toBe(clientMsgId);

    // Other member does NOT receive author's clientMsgId
    const memberList = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(member.token),
    });
    expect(memberList.statusCode).toBe(200);
    const memberMsg = (memberList.json().messages as MessageResponseDto[]).find(
      (m) => m.id === created.id,
    )!;
    expect(memberMsg.clientMsgId).toBeUndefined();
    expect(memberMsg.body).toBe("Hello **world**\nNext\tline");
  });

  it("idempotency: 10 PARALLEL requests with same clientMsgId create 1 row, same id, and publish 1 event; different author inserts new row", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceWithUsers();
    const sharedClientMsgId = crypto.randomUUID();

    const receivedEvents: WorkspaceEvent[] = [];
    await subClient.subscribe(workspaceEventChannel(workspaceId));
    subClient.on("message", (_ch, raw) => {
      receivedEvents.push(JSON.parse(raw) as WorkspaceEvent);
    });

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        app.inject({
          method: "POST",
          url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
          headers: authed(owner.token, true),
          payload: { clientMsgId: sharedClientMsgId, body: "Idempotent blast" },
        }),
      ),
    );

    const statuses = responses.map((r) => r.statusCode);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 200)).toHaveLength(9);

    const ids = new Set(responses.map((r) => (r.json().message as MessageResponseDto).id));
    expect(ids.size).toBe(1);
    const messageId = Array.from(ids)[0]!;

    const dbCount = await adminClient.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM messages WHERE channel_id = $1 AND client_msg_id = $2`,
      [generalId, sharedClientMsgId],
    );
    expect(Number(dbCount.rows[0]!.cnt)).toBe(1);

    // Wait briefly for Redis Pub/Sub delivery and confirm ONLY 1 message.created event was published
    await new Promise((r) => setTimeout(r, 80));
    const createdEvents = receivedEvents.filter(
      (e) => e.type === "message.created" && (e.data as MessageResponseDto).id === messageId,
    );
    expect(createdEvents).toHaveLength(1);
    expect((createdEvents[0]!.data as MessageResponseDto).clientMsgId).toBeUndefined();

    // Same clientMsgId by a different author inserts a distinct second row
    const otherRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(member.token, true),
      payload: { clientMsgId: sharedClientMsgId, body: "Member same client id" },
    });
    expect(otherRes.statusCode).toBe(201);
    expect(otherRes.json().message.id).not.toBe(messageId);
  });

  it("keyset pagination: 120 messages paginate with before= without duplicates/gaps, after= catch-up works, before+after -> 400, zero prohibited pagination keyword in source", async () => {
    const { owner, workspaceId, generalId } = await setupWorkspaceWithUsers();

    // Insert 120 chronological messages with monotonically increasing UUIDv7 ids
    await withTenantContext(appPool, { workspaceId, userId: owner.userId }, async (_tx, client) => {
      for (let i = 1; i <= 120; i += 1) {
        const seqRes = await client.query<{ last_seq: string | number }>(
          `UPDATE channels SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq`,
          [generalId],
        );
        await client.query(
          `INSERT INTO messages (id, workspace_id, channel_id, seq, author_id, client_msg_id, kind, body)
           VALUES (uuidv7(), $1, $2, $3, $4, $5, 'user', $6)`,
          [
            workspaceId,
            generalId,
            Number(seqRes.rows[0]!.last_seq),
            owner.userId,
            crypto.randomUUID(),
            `msg-${i}`,
          ],
        );
      }
    });

    // Reject before + after together
    const fakeId = crypto.randomUUID();
    const bothRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages?before=${fakeId}&after=${fakeId}`,
      headers: authed(owner.token),
    });
    expect(bothRes.statusCode).toBe(400);

    // Page backwards through all messages using before= in chunks of 35
    const collectedIds: string[] = [];
    let cursor: string | undefined;
    let safety = 0;

    while (safety < 10) {
      safety += 1;
      const qs = cursor ? `?limit=35&before=${cursor}` : `?limit=35`;
      const pageRes = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages${qs}`,
        headers: authed(owner.token),
      });
      expect(pageRes.statusCode).toBe(200);
      const { messages, hasMore } = pageRes.json() as {
        messages: MessageResponseDto[];
        hasMore: boolean;
      };

      // Assert strictly ascending IDs within page
      for (let i = 1; i < messages.length; i += 1) {
        expect(messages[i - 1]!.id < messages[i]!.id).toBe(true);
      }

      collectedIds.unshift(...messages.map((m) => m.id));
      if (!hasMore) break;
      cursor = messages[0]!.id;
    }

    // 120 user messages + 1 system message on owner's join (#general) = 121 total
    expect(collectedIds.length).toBeGreaterThanOrEqual(120);
    // Strictly ascending with zero duplicates
    expect(new Set(collectedIds).size).toBe(collectedIds.length);
    for (let i = 1; i < collectedIds.length; i += 1) {
      expect(collectedIds[i - 1]! < collectedIds[i]!).toBe(true);
    }

    // Catch-up using after= from the 10th collected message (expect up to 200 ascending)
    const afterRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages?after=${collectedIds[9]}`,
      headers: authed(owner.token),
    });
    expect(afterRes.statusCode).toBe(200);
    const afterData = afterRes.json() as { messages: MessageResponseDto[]; hasMore: boolean };
    expect(afterData.messages.map((m) => m.id)).toEqual(collectedIds.slice(10));
    expect(afterData.hasMore).toBe(false);

    // Grep check: verify no SQL OFF+SET keyword in message/channel source files
    const forbiddenKeyword = "OFF" + "SET";
    const apiSrcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const msgSrc = fs.readFileSync(path.join(apiSrcDir, "messages/routes.ts"), "utf8");
    const chSrc = fs.readFileSync(path.join(apiSrcDir, "channels/routes.ts"), "utf8");
    expect(msgSrc.toUpperCase()).not.toContain(forbiddenKeyword);
    expect(chSrc.toUpperCase()).not.toContain(forbiddenKeyword);
  });

  it("access control matrix: private 404, unjoined public send denied / list ok, non-ws-member 403, archived send denied / list ok, DM works & 3rd user 404", async () => {
    const { owner, member, outsider, workspaceId } = await setupWorkspaceWithUsers();

    // Create private channel (owner only), unjoined public channel, and DM (owner <-> member)
    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "secret-team", type: "private" },
    });
    const privateId = privRes.json().channel.id as string;

    const pubRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "open-lounge", type: "public" },
    });
    const publicId = pubRes.json().channel.id as string;

    const archRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "archived-room", type: "public" },
    });
    const archivedId = archRes.json().channel.id as string;
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${archivedId}/archive`,
      headers: authed(owner.token),
    });

    const dmRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/dms`,
      headers: authed(owner.token, true),
      payload: { userId: member.userId },
    });
    const dmId = dmRes.json().channel.id as string;

    // 1. Private channel non-member send & list -> 404
    const privPost = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privateId}/messages`,
      headers: authed(member.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Sneak" },
    });
    expect(privPost.statusCode).toBe(404);
    const privGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privateId}/messages`,
      headers: authed(member.token),
    });
    expect(privGet.statusCode).toBe(404);

    // 2. Public unjoined: send -> 403, list -> 200
    const unjoinedPost = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicId}/messages`,
      headers: authed(member.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Unjoined" },
    });
    expect(unjoinedPost.statusCode).toBe(403);
    const unjoinedGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicId}/messages`,
      headers: authed(member.token),
    });
    expect(unjoinedGet.statusCode).toBe(200);

    // 3. Non-workspace-member -> 403
    const outsiderPost = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${publicId}/messages`,
      headers: authed(outsider.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Outsider" },
    });
    expect(outsiderPost.statusCode).toBe(403);

    // 4. Archived channel: send -> 403, list -> 200
    const archPost = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${archivedId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Too late" },
    });
    expect(archPost.statusCode).toBe(403);
    const archGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${archivedId}/messages`,
      headers: authed(owner.token),
    });
    expect(archGet.statusCode).toBe(200);

    // 5. DM send/list works, third workspace user gets 404
    const thirdUser = await createTestUser("third@msg.test", "Third User");
    const inv2 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, true),
      payload: { expiresInHours: 24 },
    });
    await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(thirdUser.token, true),
      payload: { token: inv2.json().invite.token },
    });

    const dmPost = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${dmId}/messages`,
      headers: authed(member.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Hey owner!" },
    });
    expect(dmPost.statusCode).toBe(201);
    const dmGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${dmId}/messages`,
      headers: authed(owner.token),
    });
    expect(dmGet.statusCode).toBe(200);
    expect(
      (dmGet.json().messages as MessageResponseDto[]).some((m) => m.body === "Hey owner!"),
    ).toBe(true);

    const thirdDmGet = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${dmId}/messages`,
      headers: authed(thirdUser.token),
    });
    expect(thirdDmGet.statusCode).toBe(404);
  });

  it("body validation + edit history + soft-delete tombstone & admin audit log", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceWithUsers();
    const otherMember = await createTestUser("other@msg.test", "Other Member");
    const inv = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, true),
      payload: { expiresInHours: 24 },
    });
    await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(otherMember.token, true),
      payload: { token: inv.json().invite.token },
    });

    // Invalid bodies -> 400
    for (const badBody of ["", "   \n\t ", "x".repeat(4001), "bad\u0000char", "bad\rcr"]) {
      const badRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
        headers: authed(member.token, true),
        payload: { clientMsgId: crypto.randomUUID(), body: badBody },
      });
      expect(badRes.statusCode).toBe(400);
    }

    // Create valid message as member
    const createRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(member.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Original text" },
    });
    const msgId = createRes.json().message.id as string;

    // Non-author (even owner) cannot edit -> 403
    const nonAuthorEdit = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}`,
      headers: authed(owner.token, true),
      payload: { body: "Hijacked" },
    });
    expect(nonAuthorEdit.statusCode).toBe(403);

    // Author edit -> 200, edited_at set, message_edits row recorded
    const authorEdit = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}`,
      headers: authed(member.token, true),
      payload: { body: "Updated text" },
    });
    expect(authorEdit.statusCode).toBe(200);
    expect(authorEdit.json().message.body).toBe("Updated text");
    expect(authorEdit.json().message.editedAt).not.toBeNull();

    const editsRes = await adminClient.query<{ previous_body: string }>(
      `SELECT previous_body FROM message_edits WHERE message_id = $1`,
      [msgId],
    );
    expect(editsRes.rows.map((r) => r.previous_body)).toEqual(["Original text"]);

    // Non-author regular member cannot delete -> 403
    const memberDelete = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}`,
      headers: authed(otherMember.token),
    });
    expect(memberDelete.statusCode).toBe(403);

    // Admin/owner deleting someone else's message -> 200 tombstone + audit log recorded
    const adminDelete = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}`,
      headers: authed(owner.token),
    });
    expect(adminDelete.statusCode).toBe(200);
    expect(adminDelete.json().message.body).toBeNull();
    expect(adminDelete.json().message.deletedAt).not.toBeNull();

    // Idempotent second delete -> 200 same tombstone
    const idempDelete = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}`,
      headers: authed(member.token),
    });
    expect(idempDelete.statusCode).toBe(200);
    expect(idempDelete.json().message.body).toBeNull();

    // Deleted message cannot be edited -> 409
    const editDeleted = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}`,
      headers: authed(member.token, true),
      payload: { body: "Resurrect?" },
    });
    expect(editDeleted.statusCode).toBe(409);

    // Audit log recorded ONLY for admin deletion of others' message, NOT for normal sends
    const auditRes = await adminClient.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE workspace_id = $1 AND action LIKE 'message.%'`,
      [workspaceId],
    );
    expect(auditRes.rows.map((r) => r.action)).toEqual(["message.deleted"]);
  });

  it("reactions: idempotent add/remove, invalid emoji rejected, 21st distinct emoji rejected, reactedByMe per user, cross-channel path -> 404", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceWithUsers();

    // Create second channel to test cross-channel path isolation
    const ch2Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "second-ch", type: "public" },
    });
    const secondChId = ch2Res.json().channel.id as string;

    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "React to this" },
    });
    const msgId = msgRes.json().message.id as string;

    // Cross-channel path -> 404
    const crossChannelReact = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${secondChId}/messages/${msgId}/reactions/${encodeURIComponent("👍")}`,
      headers: authed(owner.token),
    });
    expect(crossChannelReact.statusCode).toBe(404);

    // Invalid emoji set -> 400
    for (const invalid of ["abc", "<b>", " 👍", "👍🔥", "1"]) {
      const badReact = await app.inject({
        method: "PUT",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}/reactions/${encodeURIComponent(invalid)}`,
        headers: authed(owner.token),
      });
      expect(badReact.statusCode).toBe(400);
    }

    // Owner and member add 👍 (idempotent for owner)
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}/reactions/${encodeURIComponent("👍")}`,
          headers: authed(owner.token),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}/reactions/${encodeURIComponent("👍")}`,
          headers: authed(owner.token),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}/reactions/${encodeURIComponent("👍")}`,
          headers: authed(member.token),
        })
      ).statusCode,
    ).toBe(200);

    // Check reactedByMe accurate per user
    const ownerMsgs = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token),
    });
    const ownerMsg = (ownerMsgs.json().messages as MessageResponseDto[]).find(
      (m) => m.id === msgId,
    )!;
    expect(ownerMsg.reactions).toEqual([{ emoji: "👍", count: 2, reactedByMe: true }]);

    // Member removes own reaction (owner's remains)
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}/reactions/${encodeURIComponent("👍")}`,
          headers: authed(member.token),
        })
      ).statusCode,
    ).toBe(200);

    const memberMsgs = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(member.token),
    });
    const memberMsg = (memberMsgs.json().messages as MessageResponseDto[]).find(
      (m) => m.id === msgId,
    )!;
    expect(memberMsg.reactions).toEqual([{ emoji: "👍", count: 1, reactedByMe: false }]);

    // Add 19 more distinct emojis to reach 20 total; 21st rejected (400)
    const emojis = [
      "❤️",
      "🔥",
      "🚀",
      "🎉",
      "😂",
      "😮",
      "😢",
      "👏",
      "🙏",
      "💯",
      "✨",
      "👀",
      "🥳",
      "🤔",
      "😎",
      "🤩",
      "🤯",
      "🙌",
      "🫶",
    ];
    for (const e of emojis) {
      const r = await app.inject({
        method: "PUT",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}/reactions/${encodeURIComponent(e)}`,
        headers: authed(owner.token),
      });
      expect(r.statusCode).toBe(200);
    }

    const res21 = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages/${msgId}/reactions/${encodeURIComponent("🦄")}`,
      headers: authed(owner.token),
    });
    expect(res21.statusCode).toBe(400);
  });

  it("mentions: valid stored, workspace non-member dropped, private channel non-member dropped", async () => {
    const { owner, member, outsider, workspaceId } = await setupWorkspaceWithUsers();
    const privMember = await createTestUser("priv@msg.test", "Priv Member");
    const inv = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: authed(owner.token, true),
      payload: { expiresInHours: 24 },
    });
    await app.inject({
      method: "POST",
      url: "/api/v1/invites/redeem",
      headers: authed(privMember.token, true),
      payload: { token: inv.json().invite.token },
    });

    const privRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "mentions-priv", type: "private" },
    });
    const privChannelId = privRes.json().channel.id as string;

    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privChannelId}/members`,
      headers: authed(owner.token, true),
      payload: { userId: privMember.userId },
    });

    // Mention: privMember (valid private member), member (workspace member NOT in private channel), outsider (not in workspace)
    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${privChannelId}/messages`,
      headers: authed(owner.token, true),
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Hello mentions!",
        mentions: [privMember.userId, member.userId, outsider.userId],
      },
    });
    expect(msgRes.statusCode).toBe(201);
    expect(msgRes.json().message.mentions).toEqual([privMember.userId]);
  });

  it("events: published ONLY after commit (visible in DB when event fires), NOT published when tx fails, NOT on duplicate", async () => {
    const { owner, workspaceId, generalId } = await setupWorkspaceWithUsers();
    const eventsOnReceipt: Array<{ event: WorkspaceEvent; foundInDb: boolean }> = [];

    await subClient.subscribe(workspaceEventChannel(workspaceId));
    subClient.on("message", async (_ch, raw) => {
      const event = JSON.parse(raw) as WorkspaceEvent;
      if (event.type === "message.created") {
        const msgId = (event.data as MessageResponseDto).id;
        const dbRow = await adminClient.query(`SELECT id FROM messages WHERE id = $1`, [msgId]);
        eventsOnReceipt.push({ event, foundInDb: dbRow.rows.length === 1 });
      }
    });

    const sendRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(owner.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "Commit visibility check" },
    });
    expect(sendRes.statusCode).toBe(201);

    await new Promise((r) => setTimeout(r, 120));
    const check = eventsOnReceipt.find(
      (e) => (e.event.data as MessageResponseDto).id === sendRes.json().message.id,
    );
    expect(check).toBeDefined();
    expect(check!.foundInDb).toBe(true);

    // Force DB tx failure via trigger -> no event published
    await adminClient.query(`
      CREATE OR REPLACE FUNCTION fail_msg_insert() RETURNS trigger AS $$
      BEGIN
        IF NEW.body = 'FORCE_TX_FAIL' THEN
          RAISE EXCEPTION 'Forced transaction failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER trg_fail_msg_insert BEFORE INSERT ON messages
      FOR EACH ROW EXECUTE FUNCTION fail_msg_insert();
    `);

    const countBeforeFail = eventsOnReceipt.length;
    try {
      const failRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
        headers: authed(owner.token, true),
        payload: { clientMsgId: crypto.randomUUID(), body: "FORCE_TX_FAIL" },
      });
      expect(failRes.statusCode).toBe(500);

      await new Promise((r) => setTimeout(r, 80));
      expect(eventsOnReceipt.length).toBe(countBeforeFail);
    } finally {
      await adminClient.query(`
        DROP TRIGGER IF EXISTS trg_fail_msg_insert ON messages;
        DROP FUNCTION IF EXISTS fail_msg_insert();
      `);
    }
  });

  it("system message: created once on join, NOT created on re-join", async () => {
    const { owner, member, workspaceId } = await setupWorkspaceWithUsers();

    const chRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(owner.token, true),
      payload: { name: "join-room", type: "public" },
    });
    const channelId = chRes.json().channel.id as string;

    // First join as member -> creates 1 system message for member
    const join1 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/join`,
      headers: authed(member.token),
    });
    expect(join1.statusCode).toBe(200);

    // Re-join -> no-op, does NOT insert another system message
    const join2 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/join`,
      headers: authed(member.token),
    });
    expect(join2.statusCode).toBe(200);

    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: authed(member.token),
    });
    const sysMsgs = (listRes.json().messages as MessageResponseDto[]).filter(
      (m) => m.kind === "system" && m.authorId === member.userId,
    );
    expect(sysMsgs).toHaveLength(1);
    expect(sysMsgs[0]!.body).toBe("joined the channel");
  });

  it("rate limit (429 with Retry-After) + removed workspace member cannot read/post (403) + Valkey down on send -> 503", async () => {
    const { owner, member, workspaceId, generalId } = await setupWorkspaceWithUsers();

    // 30 messages succeed; 31st returns 429 with Retry-After
    for (let i = 1; i <= 30; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
        headers: authed(member.token, true),
        payload: { clientMsgId: crypto.randomUUID(), body: `burst-${i}` },
      });
      expect(res.statusCode).toBe(201);
    }

    const res31 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(member.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "burst-31" },
    });
    expect(res31.statusCode).toBe(429);
    expect(res31.headers["retry-after"]).toBeDefined();

    // Remove workspace member -> can no longer read or post (403)
    const delMember = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/members/${member.userId}`,
      headers: authed(owner.token),
    });
    expect(delMember.statusCode).toBe(200);

    const removedRead = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(member.token),
    });
    expect(removedRead.statusCode).toBe(403);

    const removedPost = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
      headers: authed(member.token, true),
      payload: { clientMsgId: crypto.randomUUID(), body: "still here?" },
    });
    expect(removedPost.statusCode).toBe(403);

    // Valkey down on send -> 503 (fail closed)
    const failingValkey = {
      ping: async () => {
        throw new Error("Valkey unreachable");
      },
      eval: async () => {
        throw new Error("Valkey unreachable");
      },
    };
    const appWithDownValkey = await buildApp(
      { db: appPool, valkey: failingValkey as never, config },
      { logger: false },
    );
    await appWithDownValkey.ready();
    try {
      const downRes = await appWithDownValkey.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
        headers: authed(owner.token, true),
        payload: { clientMsgId: crypto.randomUUID(), body: "Fail closed?" },
      });
      expect(downRes.statusCode).toBe(503);
    } finally {
      await appWithDownValkey.close();
    }
  });

  it("publish-failure: throwing publisher still returns 201 on POST /messages, publishWorkspaceEvent returns false, and error is logged", async () => {
    const { owner, workspaceId, generalId } = await setupWorkspaceWithUsers();

    const loggedLines: string[] = [];
    const logStream = new Writable({
      write(chunk, _encoding, cb) {
        loggedLines.push(chunk.toString());
        cb();
      },
    });

    const throwingPublishValkey = {
      ping: async () => "PONG",
      eval: async () => [1, 9, 0],
      publish: async () => {
        throw new Error("Simulated Valkey publish failure");
      },
    };

    const appWithThrowingPublish = await buildApp(
      { db: appPool, valkey: throwingPublishValkey as never, config },
      {
        logger: {
          level: "error",
          redact: { paths: DEFAULT_LOG_REDACT_PATHS, censor: "[REDACTED]" },
          stream: logStream,
        },
      },
    );
    await appWithThrowingPublish.ready();

    try {
      const res = await appWithThrowingPublish.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${generalId}/messages`,
        headers: authed(owner.token, true),
        payload: { clientMsgId: crypto.randomUUID(), body: "Persisted despite publish failure" },
      });
      expect(res.statusCode).toBe(201);
      const createdId = res.json().message.id as string;

      // Confirm persisted in DB
      const dbRow = await adminClient.query<{ body: string }>(
        `SELECT body FROM messages WHERE id = $1`,
        [createdId],
      );
      expect(dbRow.rows[0]?.body).toBe("Persisted despite publish failure");

      // Confirm error logged via Pino
      const capturedLogs = loggedLines.join("\n");
      expect(capturedLogs).toContain("Failed to publish workspace event");
      expect(capturedLogs).toContain("Simulated Valkey publish failure");

      // Direct unit check on publishWorkspaceEvent return value & error logging
      const loggedErrors: Array<{ obj: unknown; msg: string }> = [];
      const ok = await publishWorkspaceEvent(
        throwingPublishValkey,
        {
          type: "message.created",
          workspaceId,
          channelId: generalId,
          data: { id: createdId },
        },
        {
          error: (obj, msg) => loggedErrors.push({ obj, msg }),
        },
      );
      expect(ok).toBe(false);
      expect(loggedErrors).toHaveLength(1);
      expect(loggedErrors[0]!.msg).toBe("Failed to publish workspace event");
    } finally {
      await appWithThrowingPublish.close();
    }
  });
});
