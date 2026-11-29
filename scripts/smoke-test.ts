import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type pgType from "pg";
import type { Redis as RedisType } from "ioredis";
import { buildApp } from "../apps/api/src/app.js";
import { getConfig } from "../apps/api/src/config.js";
import { loadEnvIfPresent } from "../apps/api/src/db/seed.js";

const requireFromApi = createRequire(new URL("../apps/api/package.json", import.meta.url));
const pg = requireFromApi("pg") as typeof pgType;
const { Redis } = requireFromApi("ioredis") as { Redis: typeof RedisType };

async function runSmokeTest(): Promise<void> {
  loadEnvIfPresent();
  const config = getConfig();

  const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 4 });
  const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 3 });

  const adminUrl = process.env.DATABASE_MIGRATION_URL ?? config.DATABASE_URL;
  const adminClient = new pg.Client({ connectionString: adminUrl });
  await adminClient.connect();

  const app = await buildApp(
    {
      db: pool as unknown as Parameters<typeof buildApp>[0]["db"],
      valkey,
      config: { ...config, AUTO_VERIFY_EMAIL: true },
    },
    { logger: false },
  );

  const runId = crypto.randomBytes(4).toString("hex");
  const email = `smoke_${runId}@example.com`;
  const password = "SmokeTestPassword123!";
  let createdUserId: string | null = null;
  let createdWorkspaceId: string | null = null;

  try {
    // 1. Register new user
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: config.WEB_ORIGIN },
      payload: {
        email,
        password,
        displayName: "SmokeUser",
      },
    });
    assert.equal(signupRes.statusCode, 201, `Signup failed: ${signupRes.body}`);
    const signupJson = signupRes.json() as {
      accessToken: string;
      user: { id: string; email: string };
    };
    const token = signupJson.accessToken;
    createdUserId = signupJson.user.id;
    assert.ok(token, "Expected accessToken from signup");

    const setCookies = signupRes.headers["set-cookie"];
    const cookieHeader = Array.isArray(setCookies)
      ? setCookies.map((c) => c.split(";")[0]).join("; ")
      : typeof setCookies === "string"
        ? setCookies.split(";")[0]
        : "";

    const authedHeaders = {
      origin: config.WEB_ORIGIN,
      authorization: `Bearer ${token}`,
    };

    // 2. Create workspace
    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: authedHeaders,
      payload: { name: `Smoke Workspace ${runId}` },
    });
    assert.equal(wsRes.statusCode, 201, `Create workspace failed: ${wsRes.body}`);
    const { workspace } = wsRes.json() as { workspace: { id: string } };
    createdWorkspaceId = workspace.id;

    // 3. Create channel
    const chRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspace.id}/channels`,
      headers: authedHeaders,
      payload: { name: `smoke-${runId}`, type: "public", topic: "Smoke test channel" },
    });
    assert.equal(chRes.statusCode, 201, `Create channel failed: ${chRes.body}`);
    const { channel } = chRes.json() as { channel: { id: string } };

    // 4. Join channel (idempotent for creator / verifies join endpoint)
    const joinRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspace.id}/channels/${channel.id}/join`,
      headers: authedHeaders,
    });
    assert.equal(joinRes.statusCode, 200, `Join channel failed: ${joinRes.body}`);

    // 5. Send message with mention
    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspace.id}/channels/${channel.id}/messages`,
      headers: authedHeaders,
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: `SmokeCheck_${runId} ping @SmokeUser @channel`,
        mentions: [createdUserId],
      },
    });
    assert.equal(msgRes.statusCode, 201, `Send message failed: ${msgRes.body}`);
    const { message } = msgRes.json() as {
      message: { id: string; mentions: string[]; specialMentions?: string[] };
    };
    assert.ok(message.id, "Expected message id");
    assert.ok(message.mentions.includes(createdUserId), "Expected user mention persisted");
    assert.ok(message.specialMentions?.includes("channel"), "Expected @channel special mention");

    // 6. Send thread reply & fetch thread
    const replyRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspace.id}/channels/${channel.id}/messages`,
      headers: authedHeaders,
      payload: {
        clientMsgId: crypto.randomUUID(),
        parentId: message.id,
        body: `Thread reply ${runId}`,
      },
    });
    assert.equal(replyRes.statusCode, 201, `Thread reply failed: ${replyRes.body}`);

    const threadRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspace.id}/channels/${channel.id}/messages/${message.id}/thread`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(threadRes.statusCode, 200, `Fetch thread failed: ${threadRes.body}`);
    const threadJson = threadRes.json() as {
      parentMessage: { id: string };
      replies: Array<{ id: string }>;
    };
    assert.equal(threadJson.parentMessage.id, message.id);
    assert.equal(threadJson.replies.length, 1);

    // 7. Test search
    const searchRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspace.id}/messages/search?q=SmokeCheck_${runId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(searchRes.statusCode, 200, `Search failed: ${searchRes.body}`);
    const searchJson = searchRes.json() as { data: { items: Array<{ id: string }> } };
    assert.ok(
      searchJson.data.items.some((r) => r.id === message.id),
      "Expected smoke message in search results",
    );

    // 8. Test logout
    const logoutRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: {
        origin: config.WEB_ORIGIN,
        authorization: `Bearer ${token}`,
        ...(cookieHeader ? { cookie: cookieHeader } : {}),
      },
    });
    assert.equal(logoutRes.statusCode, 200, `Logout failed: ${logoutRes.body}`);

    // eslint-disable-next-line no-console
    console.log(
      `Smoke test PASSED (signup -> workspace -> channel -> join -> mention message -> thread -> search -> logout) [${runId}]`,
    );
  } finally {
    if (createdWorkspaceId) {
      await adminClient
        .query("DELETE FROM workspaces WHERE id = $1", [createdWorkspaceId])
        .catch(() => undefined);
    }
    if (createdUserId) {
      await adminClient
        .query("DELETE FROM users WHERE id = $1", [createdUserId])
        .catch(() => undefined);
    }
    await app.close();
    await valkey.quit();
    await pool.end();
    await adminClient.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runSmokeTest().catch((err) => {
    // eslint-disable-next-line no-console
    console.error("Smoke test FAILED:", err);
    process.exit(1);
  });
}
