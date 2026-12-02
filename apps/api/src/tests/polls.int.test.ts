import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import type { PollDto } from "@empulz/shared";
import { buildApp } from "../app.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";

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
  JWT_ACCESS_SECRET: "test-access-secret-at-least-32-chars-long-1234",
  JWT_REFRESH_SECRET: "test-refresh-secret-at-least-32-chars-long-5678",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
  STORAGE_DRIVER: "local" as const,
};

describe("Native Polls & Real-Time Voting Integration Tests", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(testConfig.VALKEY_URL);
    app = await buildApp({ db: appPool, valkey, config: testConfig }, { logger: false });
  });

  afterAll(async () => {
    await app.close();
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(
      "TRUNCATE poll_votes, poll_options, polls, messages, channel_members, channels, sessions, audit_logs, workspace_invites, workspace_members, users, workspaces CASCADE",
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
      headers: { origin: testConfig.WEB_ORIGIN },
      payload: { email, password: "StrongPassword123!", displayName },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { accessToken: string; user: { id: string } };
  }

  async function createWorkspaceAndChannel(ownerToken: string, name: string) {
    const wsRes = await app.inject({
      method: "POST",
      url: "/api/v1/workspaces",
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: { name },
    });
    const workspaceId = (wsRes.json() as { workspace: { id: string } }).workspace.id;

    const chRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${ownerToken}` },
      payload: { name: "polls-general", type: "public" },
    });
    const channelId = (chRes.json() as { channel: { id: string } }).channel.id;
    return { workspaceId, channelId };
  }

  it("validates min 2 and max 10 options when creating a poll", async () => {
    const owner = await signupUser("poll-val@example.com", "Poll Val");
    const { workspaceId, channelId } = await createWorkspaceAndChannel(
      owner.accessToken,
      "Poll Validation",
    );

    const tooFew = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/polls`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { question: "Pick one?", options: ["Only one"] },
    });
    expect(tooFew.statusCode).toBe(400);

    const tooMany = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/polls`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: {
        question: "Too many?",
        options: ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"],
      },
    });
    expect(tooMany.statusCode).toBe(400);
  });

  it("supports single-choice replacement, multiple-choice voting, anonymous hiding, closing, and cross-tenant isolation", async () => {
    const owner = await signupUser("poll-owner@example.com", "Poll Owner");
    const voter = await signupUser("poll-voter@example.com", "Poll Voter");
    const outsider = await signupUser("poll-outsider@example.com", "Outsider");

    const { workspaceId, channelId } = await createWorkspaceAndChannel(
      owner.accessToken,
      "Poll Room",
    );
    const { workspaceId: otherWsId } = await createWorkspaceAndChannel(
      outsider.accessToken,
      "Other Room",
    );

    // Invite voter to workspace + channel
    const invRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/invites`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: {},
    });
    const token = (invRes.json() as { invite: { token: string } }).invite.token;
    await app.inject({
      method: "POST",
      url: `/api/v1/invites/${token}/accept`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${voter.accessToken}` },
    });
    await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/join`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${voter.accessToken}` },
      payload: {},
    });

    // 1. Single-choice poll (non-anonymous)
    const singleRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/polls`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: {
        question: "Best lunch?",
        options: ["Tacos", "Sushi", "Pizza"],
        isMultipleChoice: false,
        isAnonymous: false,
      },
    });
    expect(singleRes.statusCode).toBe(201);
    const singlePoll = (singleRes.json() as { poll: PollDto }).poll;

    // Voter votes Tacos, then switches to Sushi (replaces previous vote)
    const v1 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/polls/${singlePoll.id}/vote`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${voter.accessToken}` },
      payload: { optionIds: [singlePoll.options[0]!.id] },
    });
    expect(v1.statusCode).toBe(200);
    expect((v1.json() as { poll: PollDto }).poll.totalVotes).toBe(1);

    const v2 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/polls/${singlePoll.id}/vote`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${voter.accessToken}` },
      payload: { optionIds: [singlePoll.options[1]!.id] },
    });
    expect(v2.statusCode).toBe(200);
    const updatedSingle = (v2.json() as { poll: PollDto }).poll;
    expect(updatedSingle.totalVotes).toBe(1);
    expect(updatedSingle.options[0]!.voteCount).toBe(0);
    expect(updatedSingle.options[1]!.voteCount).toBe(1);
    expect(updatedSingle.options[1]!.voters?.[0]?.userId).toBe(voter.user.id);

    // Cross-tenant RLS isolation: outsider cannot vote on this poll via other workspace or this workspace
    const crossVote1 = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${otherWsId}/polls/${singlePoll.id}/vote`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${outsider.accessToken}` },
      payload: { optionIds: [singlePoll.options[0]!.id] },
    });
    expect(crossVote1.statusCode).toBe(404);

    // 2. Multiple-choice + anonymous poll
    const multiRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/channels/${channelId}/polls`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: {
        question: "Preferred days?",
        options: ["Mon", "Wed", "Fri"],
        isMultipleChoice: true,
        isAnonymous: true,
      },
    });
    expect(multiRes.statusCode).toBe(201);
    const multiPoll = (multiRes.json() as { poll: PollDto }).poll;

    const mv = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/polls/${multiPoll.id}/vote`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${voter.accessToken}` },
      payload: { optionIds: [multiPoll.options[0]!.id, multiPoll.options[2]!.id] },
    });
    expect(mv.statusCode).toBe(200);
    const updatedMulti = (mv.json() as { poll: PollDto }).poll;
    expect(updatedMulti.totalVotes).toBe(2);
    // Anonymous poll hides voter identity
    expect(updatedMulti.options[0]!.voters).toBeUndefined();
    expect(updatedMulti.options[2]!.voters).toBeUndefined();

    // 3. Close poll -> subsequent votes rejected with 400
    const closeRes = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/polls/${singlePoll.id}/close`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: {},
    });
    expect(closeRes.statusCode).toBe(200);
    expect((closeRes.json() as { poll: PollDto }).poll.closedAt).not.toBeNull();

    const closedVote = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${workspaceId}/polls/${singlePoll.id}/vote`,
      headers: { origin: testConfig.WEB_ORIGIN, authorization: `Bearer ${owner.accessToken}` },
      payload: { optionIds: [singlePoll.options[2]!.id] },
    });
    expect(closedVote.statusCode).toBe(400);
  });
});
