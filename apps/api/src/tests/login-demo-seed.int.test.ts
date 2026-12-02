import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { Redis } from "ioredis";
import { buildApp } from "../app.js";
import { hashPassword } from "../auth/argon2.js";
import {
  getTestMigrationUrl,
  getTestRuntimeUrl,
  getTestValkeyUrl,
  setupTestDatabase,
} from "../db/test-setup.js";
import { LOGIN_DEMO_EMAIL_DOMAIN, LOGIN_DEMO_PERSONAS } from "../login-demo/personas.js";
import {
  LOGIN_DEMO_WORKSPACES,
  LOGIN_DEMO_WORKSPACE_SLUGS,
  runLoginDemoReset,
  runLoginDemoSeed,
} from "../login-demo/seed.js";

const adminUrl = getTestMigrationUrl();
const runtimeUrl = getTestRuntimeUrl();
const testValkeyUrl = getTestValkeyUrl();

const baseTestConfig = {
  NODE_ENV: "test" as const,
  PORT: 4000,
  LOG_LEVEL: "info" as const,
  WEB_ORIGIN: "http://localhost:5173",
  DATABASE_URL: runtimeUrl,
  DATABASE_MIGRATION_URL: adminUrl,
  VALKEY_URL: testValkeyUrl,
  AUTO_VERIFY_EMAIL: true,
  LOGIN_DEMO_ENABLED: true,
  LOGIN_DEMO_ALLOW_PRODUCTION: false,
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

let ipSeq = 10;
function nextIp(): string {
  ipSeq += 1;
  return `10.123.0.${ipSeq}`;
}

async function getDemoRowCounts(client: pg.Client) {
  const empulzId = LOGIN_DEMO_WORKSPACES[0]!.id;
  const counts: Record<string, number> = {};
  const queries: Array<[string, string, unknown[]]> = [
    [
      "workspaces",
      "SELECT COUNT(*)::int AS c FROM workspaces WHERE slug = ANY($1::text[])",
      [LOGIN_DEMO_WORKSPACE_SLUGS],
    ],
    [
      "users",
      "SELECT COUNT(*)::int AS c FROM users WHERE email LIKE $1",
      [`%${LOGIN_DEMO_EMAIL_DOMAIN}`],
    ],
    [
      "workspace_members",
      "SELECT COUNT(*)::int AS c FROM workspace_members WHERE workspace_id = $1",
      [empulzId],
    ],
    ["roles", "SELECT COUNT(*)::int AS c FROM roles WHERE workspace_id = $1", [empulzId]],
    [
      "member_roles",
      "SELECT COUNT(*)::int AS c FROM member_roles WHERE workspace_id = $1",
      [empulzId],
    ],
    [
      "channel_categories",
      "SELECT COUNT(*)::int AS c FROM channel_categories WHERE workspace_id = $1",
      [empulzId],
    ],
    ["channels", "SELECT COUNT(*)::int AS c FROM channels WHERE workspace_id = $1", [empulzId]],
    [
      "channel_members",
      "SELECT COUNT(*)::int AS c FROM channel_members WHERE workspace_id = $1",
      [empulzId],
    ],
    ["messages", "SELECT COUNT(*)::int AS c FROM messages WHERE workspace_id = $1", [empulzId]],
    [
      "message_mentions",
      "SELECT COUNT(*)::int AS c FROM message_mentions WHERE workspace_id = $1",
      [empulzId],
    ],
    [
      "message_reactions",
      "SELECT COUNT(*)::int AS c FROM message_reactions WHERE workspace_id = $1",
      [empulzId],
    ],
    [
      "attachments",
      "SELECT COUNT(*)::int AS c FROM attachments WHERE workspace_id = $1",
      [empulzId],
    ],
    [
      "link_unfurls",
      "SELECT COUNT(*)::int AS c FROM link_unfurls WHERE workspace_id = $1",
      [empulzId],
    ],
  ];
  for (const [label, sqlText, params] of queries) {
    const res = await client.query<{ c: number }>(sqlText, params);
    counts[label] = res.rows[0]!.c;
  }
  return counts;
}

describe("Login Demo Seed & Reset Integration Tests (sub-phase 2)", () => {
  let adminClient: pg.Client;
  let appPool: pg.Pool;
  let valkey: Redis;
  let tempStorageDir: string;

  beforeAll(async () => {
    await setupTestDatabase();

    adminClient = new pg.Client({ connectionString: adminUrl });
    await adminClient.connect();

    appPool = new pg.Pool({ connectionString: runtimeUrl, max: 10 });
    valkey = new Redis(baseTestConfig.VALKEY_URL);
    tempStorageDir = await fsp.mkdtemp(path.join(os.tmpdir(), "empulz-login-demo-test-"));
  });

  afterAll(async () => {
    await runLoginDemoReset({ targetUrl: adminUrl, storageDir: tempStorageDir });
    await adminClient.query(
      "TRUNCATE TABLE link_unfurls, attachments, message_reactions, message_mentions, messages, member_roles, roles, channel_categories, channel_members, channels, audit_logs, sessions, workspace_members, workspaces, users CASCADE",
    );
    await fsp.rm(tempStorageDir, { recursive: true, force: true });
    await valkey.quit();
    await appPool.end();
    await adminClient.end();
  });

  beforeEach(async () => {
    await runLoginDemoReset({ targetUrl: adminUrl, storageDir: tempStorageDir });
    await adminClient.query(
      "TRUNCATE TABLE link_unfurls, attachments, message_reactions, message_mentions, messages, member_roles, roles, channel_categories, channel_members, channels, audit_logs, sessions, workspace_members, workspaces, users CASCADE",
    );
    const rlKeys = await valkey.keys("rl:*");
    if (rlKeys.length > 0) {
      await valkey.del(...rlKeys);
    }
  });

  it("a. is idempotent across two runs and rotates demo user password_hash with a fresh random hash", async () => {
    await runLoginDemoSeed({ targetUrl: adminUrl, storageDir: tempStorageDir });
    const firstCounts = await getDemoRowCounts(adminClient);
    const firstHashes = await adminClient.query<{ email: string; password_hash: string }>(
      `SELECT email, password_hash FROM users WHERE email LIKE $1 ORDER BY email`,
      [`%${LOGIN_DEMO_EMAIL_DOMAIN}`],
    );

    await runLoginDemoSeed({ targetUrl: adminUrl, storageDir: tempStorageDir });
    const secondCounts = await getDemoRowCounts(adminClient);
    const secondHashes = await adminClient.query<{ email: string; password_hash: string }>(
      `SELECT email, password_hash FROM users WHERE email LIKE $1 ORDER BY email`,
      [`%${LOGIN_DEMO_EMAIL_DOMAIN}`],
    );

    expect(secondCounts).toEqual(firstCounts);
    expect(firstCounts.workspaces).toBe(3);
    expect(firstCounts.users).toBe(5);
    expect(firstCounts.attachments).toBe(1);
    expect(firstCounts.link_unfurls).toBe(1);

    for (let i = 0; i < firstHashes.rows.length; i += 1) {
      expect(secondHashes.rows[i]!.password_hash).not.toBe(firstHashes.rows[i]!.password_hash);
    }
  });

  it("b. logs in all 4 roles via /login-demo/login, lists 3 workspaces, and reads channels/diagram/unfurl", async () => {
    await runLoginDemoSeed({ targetUrl: adminUrl, storageDir: tempStorageDir });
    const app = await buildApp(
      { db: appPool, valkey, config: baseTestConfig, storageDir: tempStorageDir },
      { logger: false },
    );

    try {
      const empulzId = LOGIN_DEMO_WORKSPACES[0]!.id;
      for (const persona of LOGIN_DEMO_PERSONAS) {
        const loginRes = await app.inject({
          method: "POST",
          url: "/api/v1/login-demo/login",
          remoteAddress: nextIp(),
          headers: { origin: baseTestConfig.WEB_ORIGIN },
          payload: { role: persona.key },
        });
        expect(loginRes.statusCode).toBe(200);
        const { accessToken } = loginRes.json<{ accessToken: string }>();

        const wsRes = await app.inject({
          method: "GET",
          url: "/api/v1/workspaces",
          remoteAddress: nextIp(),
          headers: { authorization: `Bearer ${accessToken}` },
        });
        expect(wsRes.statusCode).toBe(200);
        const workspaces = wsRes.json<{ workspaces: Array<{ id: string; name: string }> }>()
          .workspaces;
        expect(workspaces).toHaveLength(3);
        expect(workspaces.map((w) => w.name).sort()).toEqual([
          "Chronos Security",
          "Empulz Core",
          "Kernel Cloud",
        ]);

        const chRes = await app.inject({
          method: "GET",
          url: `/api/v1/workspaces/${empulzId}/channels`,
          remoteAddress: nextIp(),
          headers: { authorization: `Bearer ${accessToken}` },
        });
        expect(chRes.statusCode).toBe(200);
        const channels = chRes.json<{
          channels: Array<{
            id: string;
            name: string | null;
            isMember: boolean;
            hasUnread?: boolean;
            mentionCount?: number;
          }>;
        }>().channels;

        const incidentCh = channels.find((c) => c.name === "incident-response");
        expect(incidentCh).toBeDefined();
        if (persona.key === "owner") {
          expect(incidentCh?.hasUnread).toBe(false);
          expect(incidentCh?.mentionCount).toBe(0);
        } else {
          expect(incidentCh?.hasUnread).toBe(true);
          expect(incidentCh?.mentionCount).toBe(1);
        }

        const engineeringCh = channels.find((c) => c.name === "engineering");
        expect(engineeringCh).toBeDefined();
        if (persona.key === "owner") {
          const msgRes = await app.inject({
            method: "GET",
            url: `/api/v1/workspaces/${empulzId}/channels/${engineeringCh!.id}/messages`,
            remoteAddress: nextIp(),
            headers: { authorization: `Bearer ${accessToken}` },
          });
          expect(msgRes.statusCode).toBe(200);
          const messages = msgRes.json<{
            messages: Array<{
              attachments?: Array<{ url: string; mimeType: string }>;
              unfurls?: Array<{ url: string; kind: string }>;
            }>;
          }>().messages;
          const imgAtt = messages
            .flatMap((m) => m.attachments ?? [])
            .find((a) => a.mimeType === "image/png");
          expect(imgAtt).toBeDefined();
          const fileRes = await app.inject({
            method: "GET",
            url: imgAtt!.url,
            remoteAddress: nextIp(),
          });
          expect(fileRes.statusCode).toBe(200);
          expect(fileRes.rawPayload.subarray(0, 4).equals(Buffer.from([137, 80, 78, 71]))).toBe(
            true,
          );
          const prUnfurl = messages
            .flatMap((m) => m.unfurls ?? [])
            .find((u) => u.url.includes("github.com"));
          expect(prUnfurl).toBeDefined();
        }
      }
    } finally {
      await app.close();
    }
  });

  it("c. hides/denies private #leadership for Priya & Marcus while Alex & Elena can read it", async () => {
    await runLoginDemoSeed({ targetUrl: adminUrl, storageDir: tempStorageDir });
    const app = await buildApp(
      { db: appPool, valkey, config: baseTestConfig, storageDir: tempStorageDir },
      { logger: false },
    );

    try {
      const empulzId = LOGIN_DEMO_WORKSPACES[0]!.id;
      const leadershipId = "01936d00-0001-7000-8000-00000000006a";

      for (const role of ["owner", "admin"] as const) {
        const loginRes = await app.inject({
          method: "POST",
          url: "/api/v1/login-demo/login",
          remoteAddress: nextIp(),
          headers: { origin: baseTestConfig.WEB_ORIGIN },
          payload: { role },
        });
        const { accessToken } = loginRes.json<{ accessToken: string }>();

        const chList = await app.inject({
          method: "GET",
          url: `/api/v1/workspaces/${empulzId}/channels`,
          remoteAddress: nextIp(),
          headers: { authorization: `Bearer ${accessToken}` },
        });
        const leadership = chList
          .json<{ channels: Array<{ id: string; name: string | null }> }>()
          .channels.find((c) => c.name === "leadership");
        expect(leadership).toBeDefined();

        const msgRes = await app.inject({
          method: "GET",
          url: `/api/v1/workspaces/${empulzId}/channels/${leadership!.id}/messages`,
          remoteAddress: nextIp(),
          headers: { authorization: `Bearer ${accessToken}` },
        });
        expect(msgRes.statusCode).toBe(200);
      }

      // Resolve exact #leadership ID from DB for non-member read test
      const dbLeadershipRes = await adminClient.query<{ id: string }>(
        `SELECT id FROM channels WHERE workspace_id = $1 AND name = 'leadership'`,
        [empulzId],
      );
      const targetChannelId = dbLeadershipRes.rows[0]?.id ?? leadershipId;

      for (const role of ["moderator", "member"] as const) {
        const loginRes = await app.inject({
          method: "POST",
          url: "/api/v1/login-demo/login",
          remoteAddress: nextIp(),
          headers: { origin: baseTestConfig.WEB_ORIGIN },
          payload: { role },
        });
        const { accessToken } = loginRes.json<{ accessToken: string }>();

        const chList = await app.inject({
          method: "GET",
          url: `/api/v1/workspaces/${empulzId}/channels`,
          remoteAddress: nextIp(),
          headers: { authorization: `Bearer ${accessToken}` },
        });
        expect(
          chList
            .json<{ channels: Array<{ name: string | null }> }>()
            .channels.some((c) => c.name === "leadership"),
        ).toBe(false);

        const msgRes = await app.inject({
          method: "GET",
          url: `/api/v1/workspaces/${empulzId}/channels/${targetChannelId}/messages`,
          remoteAddress: nextIp(),
          headers: { authorization: `Bearer ${accessToken}` },
        });
        expect([403, 404]).toContain(msgRes.statusCode);
      }
    } finally {
      await app.close();
    }
  });

  it("d. prevents demo owner from reading acme-labs data and reset preserves acme-labs", async () => {
    await runLoginDemoSeed({ targetUrl: adminUrl, storageDir: tempStorageDir });

    const acmeHash = await hashPassword("Password123!");
    const acmeWsId = "01936c00-0000-7000-8000-000000000001";
    const acmeAliceId = "01936c00-0000-7000-8000-00000000000a";
    const acmeChId = "01936c00-0000-7000-8000-000000000101";
    await adminClient.query(
      `INSERT INTO workspaces (id, slug, name) VALUES ($1, 'acme-labs', 'Acme Labs')`,
      [acmeWsId],
    );
    await adminClient.query(
      `INSERT INTO users (id, email, display_name, password_hash, email_verified_at)
       VALUES ($1, 'alice@acme.test', 'Alice Chen', $2, now())`,
      [acmeAliceId, acmeHash],
    );
    await adminClient.query(
      `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [acmeWsId, acmeAliceId],
    );
    await adminClient.query(
      `INSERT INTO channels (id, workspace_id, type, name, created_by) VALUES ($1, $2, 'public', 'general', $3)`,
      [acmeChId, acmeWsId, acmeAliceId],
    );

    const app = await buildApp(
      { db: appPool, valkey, config: baseTestConfig, storageDir: tempStorageDir },
      { logger: false },
    );

    try {
      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/login-demo/login",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: { role: "owner" },
      });
      const { accessToken } = loginRes.json<{ accessToken: string }>();

      const acmeRead = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${acmeWsId}/channels`,
        remoteAddress: nextIp(),
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect([403, 404]).toContain(acmeRead.statusCode);

      const acmeMsgs = await app.inject({
        method: "GET",
        url: `/api/v1/workspaces/${acmeWsId}/channels/${acmeChId}/messages`,
        remoteAddress: nextIp(),
        headers: { authorization: `Bearer ${accessToken}` },
      });
      expect([403, 404]).toContain(acmeMsgs.statusCode);

      await runLoginDemoReset({ targetUrl: adminUrl, storageDir: tempStorageDir });
      const acmeStillExists = await adminClient.query(
        `SELECT id FROM workspaces WHERE slug = 'acme-labs'`,
      );
      expect(acmeStillExists.rowCount).toBe(1);
    } finally {
      await app.close();
    }
  });

  it("e. reset kills demo sessions (old refresh cookie -> 401) and seed/reset refuse when NODE_ENV=production", async () => {
    await runLoginDemoSeed({ targetUrl: adminUrl, storageDir: tempStorageDir });
    const app = await buildApp(
      { db: appPool, valkey, config: baseTestConfig, storageDir: tempStorageDir },
      { logger: false },
    );

    try {
      const loginRes = await app.inject({
        method: "POST",
        url: "/api/v1/login-demo/login",
        remoteAddress: nextIp(),
        headers: { origin: baseTestConfig.WEB_ORIGIN },
        payload: { role: "admin" },
      });
      expect(loginRes.statusCode).toBe(200);
      const refreshCookie = loginRes.cookies.find((c) => c.name === "refresh_token");
      expect(refreshCookie).toBeDefined();

      const resetRes = await runLoginDemoReset({ targetUrl: adminUrl, storageDir: tempStorageDir });
      expect(resetRes.deletedWorkspaces).toBe(3);
      expect(resetRes.deletedUsers).toBe(5);
      expect(resetRes.deletedSessions).toBeGreaterThanOrEqual(1);

      const refreshAfterReset = await app.inject({
        method: "POST",
        url: "/api/v1/auth/refresh",
        remoteAddress: nextIp(),
        headers: {
          origin: baseTestConfig.WEB_ORIGIN,
          cookie: `refresh_token=${refreshCookie!.value}`,
        },
      });
      expect(refreshAfterReset.statusCode).toBe(401);

      const prevNodeEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      try {
        await expect(
          runLoginDemoSeed({ targetUrl: adminUrl, storageDir: tempStorageDir }),
        ).rejects.toThrow(/NODE_ENV=production/);
        await expect(
          runLoginDemoReset({ targetUrl: adminUrl, storageDir: tempStorageDir }),
        ).rejects.toThrow(/NODE_ENV=production/);
      } finally {
        process.env.NODE_ENV = prevNodeEnv;
      }
    } finally {
      await app.close();
    }
  });

  it("f. standard password login rejects all seeded demo emails with 401", async () => {
    await runLoginDemoSeed({ targetUrl: adminUrl, storageDir: tempStorageDir });
    const app = await buildApp(
      { db: appPool, valkey, config: baseTestConfig, storageDir: tempStorageDir },
      { logger: false },
    );

    try {
      for (const persona of LOGIN_DEMO_PERSONAS) {
        const res = await app.inject({
          method: "POST",
          url: "/api/v1/auth/login",
          remoteAddress: nextIp(),
          headers: { origin: baseTestConfig.WEB_ORIGIN },
          payload: {
            email: persona.email,
            password: "Password123!",
          },
        });
        expect(res.statusCode).toBe(401);
      }
    } finally {
      await app.close();
    }
  });
});
