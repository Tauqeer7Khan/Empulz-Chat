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
import { withTenantContext } from "../security/rls-context.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

let ipSeq = 10;
function nextIp(): string {
  ipSeq += 1;
  return `198.51.102.${ipSeq}`;
}

describe("Per-channel monotonic seq & channel_events Integration Tests", () => {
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

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 25 });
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
      "TRUNCATE channel_events, message_reactions, message_edits, messages, channel_members, channels, workspace_members, workspaces, users, sessions, audit_logs CASCADE",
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

  async function createWorkspaceAndChannel(token: string, wsName: string, chName: string) {
    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      remoteAddress: nextIp(),
      headers: authedHeaders(token),
      payload: { name: wsName },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    const chRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      remoteAddress: nextIp(),
      headers: authedHeaders(token),
      payload: { name: chName, type: "public" },
    });
    expect(chRes.statusCode).toBe(201);
    const channelId = (chRes.json() as { channel: { id: string } }).channel.id;
    return { workspaceId, channelId };
  }

  it("allocates unique gapless seq 1..20 under 20 concurrent sends and keeps channels independent", async () => {
    const owner = await signupUser("seq-owner@example.com", "Seq Owner");
    const { workspaceId, channelId: channelA } = await createWorkspaceAndChannel(
      owner.token,
      "Seq Workspace",
      "chan-a",
    );

    const chBRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      remoteAddress: nextIp(),
      headers: authedHeaders(owner.token),
      payload: { name: "chan-b", type: "public" },
    });
    expect(chBRes.statusCode).toBe(201);
    const channelB = (chBRes.json() as { channel: { id: string } }).channel.id;

    // 20 concurrent sends in channel A
    const sendPromises = Array.from({ length: 20 }, (_, i) =>
      app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${channelA}/messages`,
        remoteAddress: nextIp(),
        headers: authedHeaders(owner.token),
        payload: { clientMsgId: crypto.randomUUID(), body: `Concurrent #${i + 1}` },
      }),
    );
    const responses = await Promise.all(sendPromises);
    for (const r of responses) {
      expect(r.statusCode).toBe(201);
    }

    // seq=1 is the creator's "joined the channel" system message; 20 concurrent sends get 2..21
    const seqsA = responses
      .map((r) => (r.json() as { message: { seq: number } }).message.seq)
      .sort((a, b) => a - b);
    expect(seqsA).toEqual(Array.from({ length: 20 }, (_, i) => i + 2));

    // Channel B has an independent sequence (join=1, first user message=2)
    const msgBRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelB}/messages`,
      remoteAddress: nextIp(),
      headers: authedHeaders(owner.token),
      payload: { clientMsgId: crypto.randomUUID(), body: "First in B" },
    });
    expect(msgBRes.statusCode).toBe(201);
    expect((msgBRes.json() as { message: { seq: number } }).message.seq).toBe(2);

    // Channel A continues at 22
    const msgA22Res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelA}/messages`,
      remoteAddress: nextIp(),
      headers: authedHeaders(owner.token),
      payload: { clientMsgId: crypto.randomUUID(), body: "Twenty-two" },
    });
    expect(msgA22Res.statusCode).toBe(201);
    expect((msgA22Res.json() as { message: { seq: number } }).message.seq).toBe(22);
  });

  it("appends IDs-only channel_events for create/edit/reaction/pin/delete, paginates by after_seq, and enforces auth/membership/RLS", async () => {
    const owner = await signupUser("events-owner@example.com", "Events Owner");
    const outsider = await signupUser("events-outsider@example.com", "Events Outsider");
    const { workspaceId, channelId } = await createWorkspaceAndChannel(
      owner.token,
      "Events Workspace",
      "events-ch",
    );
    const { workspaceId: wsB, channelId: chB } = await createWorkspaceAndChannel(
      outsider.token,
      "Other Workspace",
      "other-ch",
    );

    const secretBody = "TOP_SECRET_MESSAGE_BODY_NEVER_IN_EVENT_PAYLOAD";
    const editedBody = "TOP_SECRET_EDITED_BODY_NEVER_IN_EVENT_PAYLOAD";

    const createRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      remoteAddress: nextIp(),
      headers: authedHeaders(owner.token),
      payload: { clientMsgId: crypto.randomUUID(), body: secretBody },
    });
    expect(createRes.statusCode).toBe(201);
    const createdMsg = (createRes.json() as { message: { id: string; seq: number } }).message;
    expect(createdMsg.seq).toBe(2);

    const editRes = await app.inject({
      method: "PATCH",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages/${createdMsg.id}`,
      remoteAddress: nextIp(),
      headers: authedHeaders(owner.token),
      payload: { body: editedBody },
    });
    expect(editRes.statusCode).toBe(200);

    const reactAddRes = await app.inject({
      method: "PUT",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages/${createdMsg.id}/reactions/%F0%9F%91%8D`,
      remoteAddress: nextIp(),
      headers: authedHeaders(owner.token),
    });
    expect(reactAddRes.statusCode).toBe(200);

    const reactRemRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages/${createdMsg.id}/reactions/%F0%9F%91%8D`,
      remoteAddress: nextIp(),
      headers: authedHeaders(owner.token),
    });
    expect(reactRemRes.statusCode).toBe(200);

    const pinRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages/${createdMsg.id}/pin`,
      remoteAddress: nextIp(),
      headers: authedHeaders(owner.token),
    });
    expect(pinRes.statusCode).toBe(200);

    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages/${createdMsg.id}`,
      remoteAddress: nextIp(),
      headers: authedHeaders(owner.token),
    });
    expect(delRes.statusCode).toBe(200);

    // Paginate by after_seq & limit (seq=1 is the creator join system message)
    const page1Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/events?after_seq=1&limit=3`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(page1Res.statusCode).toBe(200);
    const page1 = page1Res.json() as {
      events: Array<{ seq: number; type: string; payload: Record<string, unknown> }>;
      nextAfterSeq: number | null;
      hasMore: boolean;
    };
    expect(page1.events.map((e) => [e.seq, e.type])).toEqual([
      [2, "message.created"],
      [3, "message.edited"],
      [4, "reaction.added"],
    ]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextAfterSeq).toBe(4);

    const page2Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/events?after_seq=4&limit=10`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(page2Res.statusCode).toBe(200);
    const page2 = page2Res.json() as {
      events: Array<{ seq: number; type: string; payload: Record<string, unknown> }>;
      nextAfterSeq: number | null;
      hasMore: boolean;
    };
    expect(page2.events.map((e) => [e.seq, e.type])).toEqual([
      [5, "reaction.removed"],
      [6, "pin.changed"],
      [7, "message.deleted"],
    ]);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextAfterSeq).toBe(7);

    // Payload never contains message body
    const serializedEvents = JSON.stringify([...page1.events, ...page2.events]);
    expect(serializedEvents).not.toContain(secretBody);
    expect(serializedEvents).not.toContain(editedBody);

    // 401 without auth
    const unauthRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/events`,
      remoteAddress: nextIp(),
    });
    expect(unauthRes.statusCode).toBe(401);

    // Non-member -> 403/404
    const nonMemberRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/events`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${outsider.token}` },
    });
    expect([403, 404]).toContain(nonMemberRes.statusCode);

    // Cross-tenant RLS isolation in DB
    const crossTenantRows = await withTenantContext(
      appPool,
      { workspaceId: wsB, userId: outsider.userId },
      async (_tx, client) => {
        const res = await client.query(`SELECT id FROM channel_events WHERE channel_id = $1`, [
          channelId,
        ]);
        return res.rows;
      },
    );
    expect(crossTenantRows).toHaveLength(0);
    expect(chB).toBeTruthy();
  });
});
