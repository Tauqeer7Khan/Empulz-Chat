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

let ipSeq = 70;
function nextIp(): string {
  ipSeq += 1;
  return `198.51.103.${ipSeq}`;
}

describe("Message Edit History Integration Tests", () => {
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

  it("enforces author/admin visibility (200), other member (403), non-member (403/404), 401, deleted protection, RLS, and keyset pagination", async () => {
    const owner = await signupUser("edit-owner@example.com", "Edit Owner");
    const author = await signupUser("edit-author@example.com", "Edit Author");
    const peer = await signupUser("edit-peer@example.com", "Edit Peer");
    const outsider = await signupUser("edit-outsider@example.com", "Edit Outsider");

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      remoteAddress: nextIp(),
      headers: authedHeaders(owner.token),
      payload: { name: "Edits Workspace" },
    });
    expect(wsRes.statusCode).toBe(201);
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    const wsOtherRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      remoteAddress: nextIp(),
      headers: authedHeaders(outsider.token),
      payload: { name: "Other Workspace" },
    });
    expect(wsOtherRes.statusCode).toBe(201);
    const otherWorkspaceId = (wsOtherRes.json() as { workspace: { id: string } }).workspace.id;

    for (const u of [author, peer]) {
      await adminClient.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role, joined_at)
         VALUES ($1, $2, 'member', now())`,
        [workspaceId, u.userId],
      );
    }

    const chRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      remoteAddress: nextIp(),
      headers: authedHeaders(owner.token),
      payload: { name: "private-edits", type: "private" },
    });
    expect(chRes.statusCode).toBe(201);
    const channelId = (chRes.json() as { channel: { id: string } }).channel.id;

    // Add author and peer to private channel (owner is already member)
    for (const u of [author, peer]) {
      const addRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/members`,
        remoteAddress: nextIp(),
        headers: authedHeaders(owner.token),
        payload: { userId: u.userId },
      });
      expect(addRes.statusCode).toBe(201);
    }

    // Author posts v1 and edits 3 times -> v2, v3, v4
    const postRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      remoteAddress: nextIp(),
      headers: authedHeaders(author.token),
      payload: { clientMsgId: crypto.randomUUID(), body: "Version 1" },
    });
    expect(postRes.statusCode).toBe(201);
    const messageId = (postRes.json() as { message: { id: string } }).message.id;

    for (const nextBody of ["Version 2", "Version 3", "Version 4"]) {
      const editRes = await app.inject({
        method: "PATCH",
        url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages/${messageId}`,
        remoteAddress: nextIp(),
        headers: authedHeaders(author.token),
        payload: { body: nextBody },
      });
      expect(editRes.statusCode).toBe(200);
    }

    // 401 without auth
    const unauthRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/messages/${messageId}/edits`,
      remoteAddress: nextIp(),
    });
    expect(unauthRes.statusCode).toBe(401);

    // Other workspace member (not author, not admin) -> 403
    const peerRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/messages/${messageId}/edits`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${peer.token}` },
    });
    expect(peerRes.statusCode).toBe(403);

    // Non-member (outsider) -> 403/404
    const outsiderRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/messages/${messageId}/edits`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${outsider.token}` },
    });
    expect([403, 404]).toContain(outsiderRes.statusCode);

    // Author -> 200 with keyset pagination (limit=2, newest first: Version 3, Version 2 -> then Version 1)
    const page1Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/messages/${messageId}/edits?limit=2`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${author.token}` },
    });
    expect(page1Res.statusCode).toBe(200);
    const page1 = page1Res.json() as {
      edits: Array<{ id: string; previousBody: string; editedByName: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(page1.edits.map((e) => e.previousBody)).toEqual(["Version 3", "Version 2"]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2Res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/messages/${messageId}/edits?limit=2&cursor=${page1.nextCursor}`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${author.token}` },
    });
    expect(page2Res.statusCode).toBe(200);
    const page2 = page2Res.json() as {
      edits: Array<{ id: string; previousBody: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(page2.edits.map((e) => e.previousBody)).toEqual(["Version 1"]);
    expect(page2.hasMore).toBe(false);

    // Workspace admin/owner -> 200
    const adminRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/messages/${messageId}/edits`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(adminRes.statusCode).toBe(200);
    expect((adminRes.json() as { edits: unknown[] }).edits).toHaveLength(3);

    // Cross-tenant RLS check
    const crossTenantEdits = await withTenantContext(
      appPool,
      { workspaceId: otherWorkspaceId, userId: outsider.userId },
      async (_tx, client) => {
        const res = await client.query(`SELECT id FROM message_edits WHERE message_id = $1`, [
          messageId,
        ]);
        return res.rows;
      },
    );
    expect(crossTenantEdits).toHaveLength(0);

    // Delete message -> non-admin author must NOT receive deleted message edit history (403); admin still can
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages/${messageId}`,
      remoteAddress: nextIp(),
      headers: authedHeaders(author.token),
    });
    expect(delRes.statusCode).toBe(200);

    const authorAfterDeleteRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/messages/${messageId}/edits`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${author.token}` },
    });
    expect(authorAfterDeleteRes.statusCode).toBe(403);

    const adminAfterDeleteRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/messages/${messageId}/edits`,
      remoteAddress: nextIp(),
      headers: { authorization: `Bearer ${owner.token}` },
    });
    expect(adminAfterDeleteRes.statusCode).toBe(200);
  });
});
