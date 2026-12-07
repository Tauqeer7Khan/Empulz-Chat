import crypto from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { buildApp } from "../app.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { workspaceEventChannel } from "../realtime/events.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

const testConfig = {
  NODE_ENV: "test" as const,
  PORT: 4000,
  LOG_LEVEL: "info" as const,
  WEB_ORIGIN: "http://localhost:5173",
  DATABASE_URL: runtimeUrl,
  DATABASE_MIGRATION_URL: adminUrl,
  VALKEY_URL: testValkeyUrl,
  AUTO_VERIFY_EMAIL: true,
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  APP_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"),
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

describe("Phase 18 Slash Commands & Block Kit Integration Tests", () => {
  let adminPool: pg.Pool;
  let runtimePool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;

  // Mutable mock fetch handler swapped per test when needed
  let mockFetchHandler: typeof fetch = async () =>
    new Response(JSON.stringify({ text: "default" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  beforeAll(async () => {
    await setupTestDatabase();
    adminPool = new pg.Pool({ connectionString: adminUrl });
    runtimePool = new pg.Pool({ connectionString: runtimeUrl });
    valkey = new Redis(testValkeyUrl, { maxRetriesPerRequest: null, lazyConnect: true });
    await valkey.connect();
    app = await buildApp({
      config: testConfig,
      db: runtimePool,
      valkey,
      fetchImpl: ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
        mockFetchHandler(input, init)) as typeof fetch,
    });
    await app.ready();
  });

  beforeEach(async () => {
    await adminPool.query(
      `TRUNCATE
         slash_commands,
         channel_canvases,
         messages,
         member_roles,
         roles,
         channel_members,
         channels,
         workspace_invites,
         workspace_members,
         sessions,
         audit_logs,
         users,
         workspaces
       CASCADE`,
    );
    await valkey.flushdb();
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await runtimePool.end();
    await adminPool.end();
  });

  async function setupOwnerWithChannel(email: string, displayName: string) {
    const signupRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email, password: "StrongPassword123!", displayName },
    });
    expect(signupRes.statusCode).toBe(201);
    const { accessToken, user } = signupRes.json() as {
      accessToken: string;
      user: { id: string };
    };

    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${accessToken}` },
      payload: { name: `${displayName} WS` },
    });
    expect(wsRes.statusCode).toBe(201);
    const { workspace } = wsRes.json() as { workspace: { id: string } };

    const channelsRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspace.id}/channels`,
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(channelsRes.statusCode).toBe(200);
    const { channels } = channelsRes.json() as {
      channels: Array<{ id: string; name: string }>;
    };
    const general = channels[0]!;

    return {
      token: accessToken,
      userId: user.id,
      workspaceId: workspace.id,
      channelId: general.id,
      channelName: general.name,
    };
  }

  it("Test 1: Built-in /shrug, /tableflip, /flip execute and post formatted messages", async () => {
    const { token, workspaceId, channelId } = await setupOwnerWithChannel(
      "cmd-builtins@example.com",
      "Builtin User",
    );

    const shrugRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/commands/execute`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: { channelId, command: "/shrug", text: "idk" },
    });
    expect(shrugRes.statusCode).toBe(200);
    const shrugJson = shrugRes.json() as {
      responseType: string;
      text: string;
      messageId: string;
    };
    expect(shrugJson.responseType).toBe("in_channel");
    expect(shrugJson.text).toBe("idk ¯\\_(ツ)_/¯");
    expect(shrugJson.messageId).toBeTruthy();

    const tableflipRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/commands/execute`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: { channelId, command: "/tableflip", text: "bug in prod" },
    });
    expect(tableflipRes.statusCode).toBe(200);
    const tableflipJson = tableflipRes.json() as { responseType: string; text: string };
    expect(tableflipJson.responseType).toBe("in_channel");
    expect(tableflipJson.text).toBe("bug in prod (╯°□°)╯︵ ┻━┻");

    const flipRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/commands/execute`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: { channelId, command: "/flip", text: "" },
    });
    expect(flipRes.statusCode).toBe(200);
    const flipJson = flipRes.json() as { responseType: string; text: string };
    expect(flipJson.responseType).toBe("in_channel");
    expect(["🪙 Heads!", "🪙 Tails!"]).toContain(flipJson.text);

    // Confirm all 3 messages persisted in channel history
    const listRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listRes.statusCode).toBe(200);
    const { messages } = listRes.json() as { messages: Array<{ body: string }> };
    const bodies = messages.map((m) => m.body);
    expect(bodies).toContain("idk ¯\\_(ツ)_/¯");
    expect(bodies).toContain("bug in prod (╯°□°)╯︵ ┻━┻");
    expect(bodies.some((b) => b === "🪙 Heads!" || b === "🪙 Tails!")).toBe(true);
  });

  it("Test 2: /topic updates channel topic and broadcasts message.created event", async () => {
    const { token, workspaceId, channelId } = await setupOwnerWithChannel(
      "cmd-topic@example.com",
      "Topic Admin",
    );

    const sub = new Redis(testValkeyUrl, { maxRetriesPerRequest: null });
    const receivedEvents: Array<{ type: string; data: { message?: { body?: string } } }> = [];
    await sub.subscribe(workspaceEventChannel(workspaceId));
    sub.on("message", (_ch, raw) => {
      receivedEvents.push(JSON.parse(raw));
    });

    try {
      const topicRes = await app.inject({
        method: "POST",
        url: `/api/v1/workspaces/${workspaceId}/commands/execute`,
        headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
        payload: { channelId, command: "/topic", text: "New Topic" },
      });
      expect(topicRes.statusCode).toBe(200);
      const topicJson = topicRes.json() as {
        responseType: string;
        text: string;
        messageId: string;
      };
      expect(topicJson.responseType).toBe("in_channel");
      expect(topicJson.text).toContain("New Topic");
      expect(topicJson.messageId).toBeTruthy();

      // Verify channel topic updated in DB
      const dbRes = await adminPool.query<{ topic: string | null }>(
        `SELECT topic FROM channels WHERE id = $1`,
        [channelId],
      );
      expect(dbRes.rows[0]?.topic).toBe("New Topic");

      // Wait briefly for Valkey pub/sub delivery
      await new Promise((resolve) => setTimeout(resolve, 100));
      const createdEvent = receivedEvents.find((e) => e.type === "message.created");
      expect(createdEvent).toBeDefined();
      expect(createdEvent?.data?.message?.body).toContain("New Topic");
    } finally {
      await sub.unsubscribe();
      await sub.quit();
    }
  });

  it("Test 3: /mcp returns structured MCP context block containing channel metadata", async () => {
    const { token, workspaceId, channelId, channelName } = await setupOwnerWithChannel(
      "cmd-mcp@example.com",
      "MCP User",
    );

    // Set topic and post + pin a message so /mcp compiles rich context
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/commands/execute`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: { channelId, command: "/topic", text: "Q4 Architecture Review" },
    });

    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        clientMsgId: crypto.randomUUID(),
        body: "Decision: Use PostgreSQL RLS for tenant isolation",
      },
    });
    expect(msgRes.statusCode).toBe(201);
    const { message } = msgRes.json() as { message: { id: string } };

    const pinRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages/${message.id}/pin`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
    });
    expect(pinRes.statusCode).toBe(200);

    const mcpRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/commands/execute`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: { channelId, command: "/mcp", text: "" },
    });
    expect(mcpRes.statusCode).toBe(200);
    const mcpJson = mcpRes.json() as { responseType: string; text: string };
    expect(mcpJson.responseType).toBe("ephemeral");
    expect(mcpJson.text).toContain(`### MCP Context Export — #${channelName}`);
    expect(mcpJson.text).toContain("**Topic:** Q4 Architecture Review");
    expect(mcpJson.text).toContain("Pinned Messages");
    expect(mcpJson.text).toContain("Decision: Use PostgreSQL RLS for tenant isolation");
  });

  it("Test 4: Custom slash command executes with HMAC signature and renders Block Kit response", async () => {
    const { token, workspaceId, channelId } = await setupOwnerWithChannel(
      "cmd-custom@example.com",
      "Custom Admin",
    );

    const signingSecret = "super-secret-signing-key-12345";
    const createRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/commands/custom`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        command: "/deploy",
        description: "Trigger deployment pipeline",
        usageHint: "[env]",
        webhookUrl: "https://hooks.example.test/slash/deploy",
        signingSecret,
      },
    });
    expect(createRes.statusCode).toBe(201);

    let capturedSignature: string | null = null;
    let capturedBody = "";

    const sampleBlocks = [
      {
        type: "header",
        text: { type: "plain_text", text: "Deployment Queued" },
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: "Deploying *production* branch `main`." },
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: "approve_deploy",
            text: { type: "plain_text", text: "Approve" },
            value: "prod-42",
            style: "primary",
          },
        ],
      },
    ];

    mockFetchHandler = async (_input, init) => {
      const headers = new Headers(init?.headers);
      capturedSignature = headers.get("x-empulz-signature");
      capturedBody = typeof init?.body === "string" ? init.body : "";
      return new Response(
        JSON.stringify({
          response_type: "in_channel",
          text: "Deployment Queued",
          blocks: sampleBlocks,
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    };

    const execRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/commands/execute`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: { channelId, command: "/deploy", text: "production" },
    });
    expect(execRes.statusCode).toBe(200);
    const execJson = execRes.json() as {
      responseType: string;
      text: string;
      blocks: Array<{ type: string }>;
      messageId: string;
    };

    expect(execJson.responseType).toBe("in_channel");
    expect(execJson.text).toBe("Deployment Queued");
    expect(execJson.blocks).toHaveLength(3);
    expect(execJson.messageId).toBeTruthy();

    // Verify HMAC-SHA256 signature header matches payload signed with signingSecret
    const expectedSig = `sha256=${crypto
      .createHmac("sha256", signingSecret)
      .update(capturedBody)
      .digest("hex")}`;
    expect(capturedSignature).toBe(expectedSig);

    // Verify blocks persisted on message in DB / API
    const msgListRes = await app.inject({
      method: "GET",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(msgListRes.statusCode).toBe(200);
    const { messages } = msgListRes.json() as {
      messages: Array<{ id: string; blocks?: Array<{ type: string }> | null }>;
    };
    const postedMsg = messages.find((m) => m.id === execJson.messageId);
    expect(postedMsg?.blocks).toHaveLength(3);
  });

  it("Test 5: Interactive button click POST /interactive processes action payload", async () => {
    const { token, workspaceId, channelId } = await setupOwnerWithChannel(
      "cmd-interactive@example.com",
      "Interactive User",
    );

    const msgRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/messages`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: { clientMsgId: crypto.randomUUID(), body: "Interactive action target" },
    });
    expect(msgRes.statusCode).toBe(201);
    const { message } = msgRes.json() as { message: { id: string } };

    const interactiveRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/interactive`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        actionId: "approve_deploy",
        value: "prod-42",
        messageId: message.id,
        channelId,
      },
    });
    expect(interactiveRes.statusCode).toBe(200);
    expect(interactiveRes.json()).toEqual({
      ok: true,
      actionId: "approve_deploy",
      value: "prod-42",
      messageId: message.id,
      channelId,
    });

    // Non-existent message returns 404
    const missingRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/interactive`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${token}` },
      payload: {
        actionId: "approve_deploy",
        value: "prod-42",
        messageId: crypto.randomUUID(),
        channelId,
      },
    });
    expect(missingRes.statusCode).toBe(404);
  });
});
