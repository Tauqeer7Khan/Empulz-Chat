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

describe("Search Operators & pg_trgm Fuzzy Search Integration Tests (Phase 7.1)", () => {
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
      "TRUNCATE workspaces, users, workspace_members, audit_logs, sessions, workspace_invites, channels, channel_members, messages, message_edits, message_reactions, message_mentions, attachments, link_unfurls CASCADE",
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
    attachmentIds?: string[],
  ): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: authed(token, true),
      payload: { clientMsgId: crypto.randomUUID(), body, attachmentIds },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { message: { id: string } }).message.id;
  }

  async function search(workspaceId: string, token: string, q: string) {
    const sp = new URLSearchParams({ q });
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/messages/search?${sp.toString()}`,
      headers: authed(token),
    });
    expect(res.statusCode).toBe(200);
    return (res.json() as SearchMessagesResponseDto).data;
  }

  it("verifies pg_trgm extension and idx_messages_body_trgm GIN index, and supports fuzzy typo search", async () => {
    const extRes = await adminClient.query(
      `SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'`,
    );
    expect(extRes.rows).toHaveLength(1);

    const idxRes = await adminClient.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'messages' AND indexname = 'idx_messages_body_trgm'`,
    );
    expect(idxRes.rows).toHaveLength(1);
    expect(idxRes.rows[0]!.indexdef.toLowerCase()).toContain("gin");
    expect(idxRes.rows[0]!.indexdef.toLowerCase()).toContain("gin_trgm_ops");

    const alice = await createTestUser("alice@trgm.test", "Alice");
    const { workspaceId, generalId } = await createWorkspace(alice.token, "Trgm Co");

    const mKube = await postMessage(
      workspaceId,
      generalId,
      alice.token,
      "Kubernetes cluster upgrade completed without packet loss.",
    );
    const mOther = await postMessage(
      workspaceId,
      generalId,
      alice.token,
      "Lunch order spreadsheet is ready.",
    );

    const fuzzyData = await search(workspaceId, alice.token, "kuberntes");
    expect(fuzzyData.items.map((i) => i.id)).toContain(mKube);
    expect(fuzzyData.items.map((i) => i.id)).not.toContain(mOther);
  });

  it("supports in:#channel, from:@user, and enforces private channel isolation", async () => {
    const alice = await createTestUser("alice@ops.test", "Alice Chen");
    const bob = await createTestUser("bob@ops.test", "Bob Ross");
    const { workspaceId, generalId } = await createWorkspace(alice.token, "Operators Co");
    await addMemberViaInvite(workspaceId, alice.token, bob.token);

    // Public channel #engineering (both Alice and Bob join)
    const engRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(alice.token, true),
      payload: { name: "engineering", type: "public" },
    });
    expect(engRes.statusCode).toBe(201);
    const engId = (engRes.json() as { channel: { id: string } }).channel.id;

    const bobJoinEng = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${engId}/join`,
      headers: authed(bob.token),
    });
    expect(bobJoinEng.statusCode).toBe(200);

    // Private channel #secret (Alice ONLY — Bob is NOT a member)
    const secretRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: authed(alice.token, true),
      payload: { name: "secret", type: "private" },
    });
    expect(secretRes.statusCode).toBe(201);
    const secretId = (secretRes.json() as { channel: { id: string } }).channel.id;

    const mAliceGen = await postMessage(
      workspaceId,
      generalId,
      alice.token,
      "Launch checklist review in general",
    );
    const mBobEng = await postMessage(
      workspaceId,
      engId,
      bob.token,
      "Launch checklist review in engineering",
    );
    const mAliceSecret = await postMessage(
      workspaceId,
      secretId,
      alice.token,
      "Launch checklist review inside secret channel",
    );

    // in:#engineering filters exclusively to #engineering
    const inEng = await search(workspaceId, bob.token, "in:#engineering checklist");
    expect(inEng.items.map((i) => i.id)).toEqual([mBobEng]);

    // from:@alice (email local-part) matches Alice's messages in channels Bob joined
    const fromAliceAsBob = await search(workspaceId, bob.token, "from:@alice checklist");
    expect(fromAliceAsBob.items.map((i) => i.id)).toEqual([mAliceGen]);

    // Quoted full display name from:@"Bob Ross" matches Bob's message
    const fromBobQuoted = await search(workspaceId, alice.token, 'from:@"Bob Ross" checklist');
    expect(fromBobQuoted.items.map((i) => i.id)).toEqual([mBobEng]);

    // Non-member targeting private channel via in:#secret or in:<secretId> MUST return 0 rows
    const bobSecretByName = await search(workspaceId, bob.token, "in:#secret checklist");
    expect(bobSecretByName.items).toEqual([]);

    const bobSecretByUuid = await search(workspaceId, bob.token, `in:${secretId} checklist`);
    expect(bobSecretByUuid.items).toEqual([]);

    // Alice (who is a member of #secret) DOES see it
    const aliceSecret = await search(workspaceId, alice.token, "in:#secret checklist");
    expect(aliceSecret.items.map((i) => i.id)).toEqual([mAliceSecret]);
  });

  it("supports has:file, has:image, has:link, and before:/after: date bounds", async () => {
    const alice = await createTestUser("alice@media.test", "Alice");
    const { workspaceId, generalId } = await createWorkspace(alice.token, "Media Co");

    // Seed ready image attachment, ready PDF attachment, and pending attachment
    const imgId = crypto.randomUUID();
    const pdfId = crypto.randomUUID();
    const pendingId = crypto.randomUUID();
    await adminClient.query(
      `INSERT INTO attachments (id, workspace_id, uploader_id, file_name, file_size, mime_type, storage_key, status)
       VALUES
         ($1, $4, $5, 'diagram.png', 1024, 'image/png', $6, 'ready'),
         ($2, $4, $5, 'report.pdf', 2048, 'application/pdf', $7, 'ready'),
         ($3, $4, $5, 'draft.txt', 512, 'text/plain', $8, 'pending')`,
      [
        imgId,
        pdfId,
        pendingId,
        workspaceId,
        alice.userId,
        `ws/${workspaceId}/${imgId}.png`,
        `ws/${workspaceId}/${pdfId}.pdf`,
        `ws/${workspaceId}/${pendingId}.txt`,
      ],
    );

    const mImage = await postMessage(workspaceId, generalId, alice.token, "Architecture diagram");
    await adminClient.query(`UPDATE attachments SET message_id = $1 WHERE id = $2`, [
      mImage,
      imgId,
    ]);

    const mPdf = await postMessage(workspaceId, generalId, alice.token, "Quarterly PDF report");
    await adminClient.query(`UPDATE attachments SET message_id = $1 WHERE id = $2`, [mPdf, pdfId]);

    const mPendingOnly = await postMessage(
      workspaceId,
      generalId,
      alice.token,
      "Unfinished pending draft",
    );
    await adminClient.query(`UPDATE attachments SET message_id = $1 WHERE id = $2`, [
      mPendingOnly,
      pendingId,
    ]);

    const mUnfurledLink = await postMessage(
      workspaceId,
      generalId,
      alice.token,
      "Check out this PR",
    );
    await adminClient.query(
      `INSERT INTO link_unfurls (id, message_id, channel_id, workspace_id, url, kind, title)
       VALUES ($1, $2, $3, $4, 'https://github.com/empulz/chat/pull/42', 'github_pr', 'Fix search')`,
      [crypto.randomUUID(), mUnfurledLink, generalId, workspaceId],
    );

    const mPlainLink = await postMessage(
      workspaceId,
      generalId,
      alice.token,
      "Docs live at https://docs.empulz.chat/search",
    );

    // has:file returns both ready attachments (mPdf and mImage), NOT pending-only
    const hasFile = await search(workspaceId, alice.token, "has:file");
    expect(hasFile.items.map((i) => i.id)).toEqual([mPdf, mImage]);

    // has:image returns ONLY image/png attachment
    const hasImage = await search(workspaceId, alice.token, "has:image");
    expect(hasImage.items.map((i) => i.id)).toEqual([mImage]);

    // has:link returns both link_unfurls message and plain URL message
    const hasLink = await search(workspaceId, alice.token, "has:link");
    expect(hasLink.items.map((i) => i.id)).toEqual([mPlainLink, mUnfurledLink]);

    // Date bounds: before:YYYY-MM-DD & after:YYYY-MM-DD
    await adminClient.query(`UPDATE messages SET created_at = $1 WHERE id = $2`, [
      "2026-10-05T12:00:00.000Z",
      mImage,
    ]);
    await adminClient.query(`UPDATE messages SET created_at = $1 WHERE id = $2`, [
      "2026-11-15T12:00:00.000Z",
      mPdf,
    ]);
    await adminClient.query(`UPDATE messages SET created_at = $1 WHERE id = $2`, [
      "2026-11-10T12:00:00.000Z",
      mUnfurledLink,
    ]);
    await adminClient.query(`UPDATE messages SET created_at = $1 WHERE id = $2`, [
      "2026-11-28T12:00:00.000Z",
      mPlainLink,
    ]);

    const inNovemberMid = await search(
      workspaceId,
      alice.token,
      "after:2026-11-01 before:2026-11-20 report",
    );
    expect(inNovemberMid.items.map((i) => i.id)).toEqual([mPdf]);

    const beforeNov = await search(workspaceId, alice.token, "before:2026-11-01 diagram");
    expect(beforeNov.items.map((i) => i.id)).toEqual([mImage]);

    const afterNov20 = await search(workspaceId, alice.token, "after:2026-11-20 has:link");
    expect(afterNov20.items.map((i) => i.id)).toEqual([mPlainLink]);
  });
});
