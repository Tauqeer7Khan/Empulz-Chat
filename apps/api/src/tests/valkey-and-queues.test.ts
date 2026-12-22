import { Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  buildBullMqJobId,
  buildBullMqProducerRedisOptions,
  buildBullMqRedisOptions,
  closeRedisClientSafely,
} from "@empulz/shared";
import { buildApp, type DatabaseDependency } from "../app.js";
import { signAccessToken } from "../auth/jwt.js";
import { getConfig } from "../config.js";
import { createMemoryValkeyClient } from "../realtime/memory-valkey.js";
import { warnIfEphemeralLocalStorage } from "../server.js";
import { buildS3ClientConfig } from "../storage/s3-storage.js";

const BASE_ENV = {
  NODE_ENV: "development",
  WEB_ORIGIN: "http://localhost:5173",
  DATABASE_URL: "postgresql://empulz_app:pw@localhost:5433/empulz_chat",
  DATABASE_MIGRATION_URL: "postgresql://empulz:pw@localhost:5433/empulz_chat",
  AUTO_VERIFY_EMAIL: "false",
  LOGIN_DEMO_ENABLED: "false",
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  VAPID_PUBLIC_KEY: "test-vapid-public-key-value-1234567890",
  VAPID_PRIVATE_KEY: "test-vapid-private-key-value-1234567890",
};

const testConfig = {
  NODE_ENV: "test" as const,
  PORT: 4000,
  LOG_LEVEL: "info" as const,
  WEB_ORIGIN: "http://localhost:5173",
  DATABASE_URL: "postgresql://empulz_app:pw@localhost:5433/empulz_chat",
  DATABASE_MIGRATION_URL: "postgresql://empulz:pw@localhost:5433/empulz_chat",
  VALKEY_URL: "redis://localhost:6380",
  USE_MEMORY_VALKEY: false,
  AUTO_VERIFY_EMAIL: false,
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

const WORKSPACE_ID = "01936c00-0000-7000-8000-000000000001";
const USER_ID = "01936c00-0000-7000-8000-000000000002";
const SESSION_ID = "01936c00-0000-7000-8000-000000000003";
const MESSAGE_ID = "01936c00-0000-7000-8000-000000000004";
const CHANNEL_ID = "01936c00-0000-7000-8000-000000000005";

function createFakeDb(
  handler: (sql: string, values?: unknown[]) => { rows?: unknown[]; rowCount?: number | null },
): DatabaseDependency & { connect: () => Promise<unknown> } {
  const client = {
    query: async (sql: string, values?: unknown[]) => handler(sql, values),
    release: () => undefined,
  };
  return {
    query: async (sql: string, values?: unknown[]) => handler(sql, values),
    connect: async () => client,
  };
}

describe("Valkey configuration and producer options", () => {
  it("defaults VALKEY_URL to localhost outside production", () => {
    const cfg = getConfig({ ...BASE_ENV, VALKEY_URL: undefined });
    expect(cfg.VALKEY_URL).toBe("redis://localhost:6379");
    expect(cfg.USE_MEMORY_VALKEY).toBe(false);
  });

  it("fails fast in production when VALKEY_URL is not explicitly set and USE_MEMORY_VALKEY is false", () => {
    expect(() =>
      getConfig({
        ...BASE_ENV,
        NODE_ENV: "production",
        VALKEY_URL: undefined,
        USE_MEMORY_VALKEY: "false",
      }),
    ).toThrow(/VALKEY_URL must be explicitly set/);
  });

  it("allows production config without VALKEY_URL when USE_MEMORY_VALKEY=true", () => {
    const cfg = getConfig({
      ...BASE_ENV,
      NODE_ENV: "production",
      VALKEY_URL: undefined,
      USE_MEMORY_VALKEY: "true",
    });
    expect(cfg.USE_MEMORY_VALKEY).toBe(true);
  });

  it("configures fail-fast options for producers without altering worker options", () => {
    const producerOpts = buildBullMqProducerRedisOptions("redis://localhost:6380");
    expect(producerOpts.enableOfflineQueue).toBe(false);
    expect(producerOpts.maxRetriesPerRequest).toBe(3);

    const workerOpts = buildBullMqRedisOptions("redis://localhost:6380");
    expect(workerOpts.maxRetriesPerRequest).toBeNull();
  });

  it("buildBullMqJobId joins segments with '-' and rejects ':'", () => {
    expect(buildBullMqJobId("reminder", "abc-123")).toBe("reminder-abc-123");
    expect(() => buildBullMqJobId("reminder:abc", "123")).toThrow(/must not contain ':'/);
  });

  it("closeRedisClientSafely falls back to disconnect() when quit() rejects or client is not ready", async () => {
    const rejectingClient = {
      status: "ready",
      quit: vi.fn(async () => {
        throw new Error("Stream isn't writeable");
      }),
      disconnect: vi.fn(),
    };
    await expect(closeRedisClientSafely(rejectingClient)).resolves.toBeUndefined();
    expect(rejectingClient.quit).toHaveBeenCalledTimes(1);
    expect(rejectingClient.disconnect).toHaveBeenCalledTimes(1);

    const notReadyClient = {
      status: "reconnecting",
      quit: vi.fn(async () => "OK"),
      disconnect: vi.fn(),
    };
    await expect(closeRedisClientSafely(notReadyClient)).resolves.toBeUndefined();
    expect(notReadyClient.quit).not.toHaveBeenCalled();
    expect(notReadyClient.disconnect).toHaveBeenCalledTimes(1);
  });

  it("warnIfEphemeralLocalStorage warns in production when STORAGE_DRIVER is local or unset", () => {
    const warn = vi.fn();
    warnIfEphemeralLocalStorage({ NODE_ENV: "production", STORAGE_DRIVER: "local" }, warn);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toBe(
      "STORAGE_DRIVER=local: uploads are lost on redeploy on ephemeral hosts",
    );

    warn.mockClear();
    warnIfEphemeralLocalStorage({ NODE_ENV: "production", STORAGE_DRIVER: "s3" }, warn);
    expect(warn).not.toHaveBeenCalled();
  });

  it("buildS3ClientConfig supports S3_FORCE_PATH_STYLE with and without custom endpoint", () => {
    const r2Cfg = buildS3ClientConfig({
      endpoint: "https://acct.r2.cloudflarestorage.com/",
      bucket: "empulz",
      accessKeyId: "ak",
      secretAccessKey: "sk",
      forcePathStyle: false,
    });
    expect(r2Cfg.forcePathStyle).toBe(false);
    expect(r2Cfg.requestChecksumCalculation).toBe("WHEN_REQUIRED");

    const awsWithPathStyle = buildS3ClientConfig({
      region: "us-east-1",
      bucket: "empulz",
      accessKeyId: "ak",
      secretAccessKey: "sk",
      forcePathStyle: true,
    });
    expect(awsWithPathStyle.forcePathStyle).toBe(true);
  });
});

describe("Shim mode and enqueue failure handling", () => {
  it("disables importerDispatcher in shim mode and returns 503 without touching localhost", async () => {
    const shimValkey = createMemoryValkeyClient();
    const db = createFakeDb((sql) => {
      if (sql.includes("FROM sessions")) {
        return { rows: [{ id: SESSION_ID, user_id: USER_ID, revoked_at: null }], rowCount: 1 };
      }
      if (sql.includes("FROM users")) {
        return { rows: [{ id: USER_ID, status: "active" }], rowCount: 1 };
      }
      if (sql.includes("FROM workspace_members")) {
        return { rows: [{ role: "owner", status: "active" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const app = await buildApp({ db, valkey: shimValkey, config: testConfig }, { logger: false });
    const token = await signAccessToken(
      { userId: USER_ID, sessionId: SESSION_ID },
      testConfig.JWT_ACCESS_SECRET,
    );

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${WORKSPACE_ID}/importer/jobs`,
      headers: {
        origin: "http://localhost:5173",
        authorization: `Bearer ${token}`,
      },
      payload: { sourceType: "slack", fileStorageKey: "imports/test.zip" },
    });

    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("SERVICE_UNAVAILABLE");
    await app.close();
    await shimValkey.quit();
  });

  it("forgot-password returns 200 and logs error without email/token when emailDispatcher fails", async () => {
    const logs: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        logs.push(chunk.toString());
        cb();
      },
    });
    const valkey = createMemoryValkeyClient();
    const db = createFakeDb((sql) => {
      if (sql.includes("FROM users")) {
        return {
          rows: [{ id: USER_ID, email: "alice@example.com", display_name: "Alice" }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    });

    const app = await buildApp(
      {
        db,
        valkey,
        config: testConfig,
        emailDispatcher: {
          enqueue: async () => {
            throw new Error("Redis down");
          },
        },
      },
      { logger: { level: "error", stream } },
    );

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/forgot-password",
      headers: { origin: "http://localhost:5173" },
      payload: { email: "alice@example.com" },
    });

    expect(res.statusCode).toBe(200);
    const logText = logs.join("\n");
    expect(logText).toContain("Failed to enqueue password reset email job");
    expect(logText).toContain(USER_ID);
    expect(logText).not.toContain("alice@example.com");

    await app.close();
    await valkey.quit();
  });

  it("signup returns 201 and logs error without email/token when emailDispatcher fails", async () => {
    const logs: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        logs.push(chunk.toString());
        cb();
      },
    });
    const valkey = createMemoryValkeyClient();
    const db = createFakeDb((sql) => {
      if (sql.includes("FROM users WHERE email")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("INSERT INTO users")) {
        return {
          rows: [
            {
              id: USER_ID,
              email: "bob@example.com",
              display_name: "Bob",
              email_verified: false,
              status: "active",
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes("INSERT INTO sessions")) {
        return { rows: [{ id: SESSION_ID }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    const app = await buildApp(
      {
        db,
        valkey,
        config: testConfig,
        emailDispatcher: {
          enqueue: async () => {
            throw new Error("Redis down");
          },
        },
      },
      { logger: { level: "error", stream } },
    );

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/signup",
      headers: { origin: "http://localhost:5173" },
      payload: {
        email: "bob@example.com",
        password: "StrongPassword123!",
        displayName: "Bob",
      },
    });

    expect(res.statusCode).toBe(201);
    const logText = logs.join("\n");
    expect(logText).toContain("Failed to enqueue verification email job");
    expect(logText).toContain(USER_ID);
    expect(logText).not.toContain("bob@example.com");

    await app.close();
    await valkey.quit();
  });

  it("workspace email invite returns 201 and logs error without email when emailDispatcher fails", async () => {
    const logs: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        logs.push(chunk.toString());
        cb();
      },
    });
    const valkey = createMemoryValkeyClient();
    const INVITE_ID = "01936c00-0000-7000-8000-000000000009";
    const db = createFakeDb((sql) => {
      if (sql.includes("FROM sessions")) {
        return { rows: [{ id: SESSION_ID, user_id: USER_ID, revoked_at: null }], rowCount: 1 };
      }
      if (sql.includes("FROM users WHERE id")) {
        return { rows: [{ id: USER_ID, status: "active", display_name: "Owner" }], rowCount: 1 };
      }
      if (sql.includes("INNER JOIN users u ON u.id = wm.user_id")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("FROM workspace_members")) {
        return { rows: [{ role: "owner", status: "active" }], rowCount: 1 };
      }
      if (sql.includes("FROM workspaces")) {
        return {
          rows: [{ workspace_name: "Acme", inviter_name: "Owner", allowed_email_domains: null }],
          rowCount: 1,
        };
      }
      if (sql.includes("INSERT INTO workspace_invites")) {
        return {
          rows: [
            {
              id: INVITE_ID,
              email: "invitee@example.com",
              role: "member",
              expires_at: new Date(Date.now() + 86_400_000),
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const app = await buildApp(
      {
        db,
        valkey,
        config: testConfig,
        emailDispatcher: {
          enqueue: async () => {
            throw new Error("Redis down");
          },
        },
      },
      { logger: { level: "error", stream } },
    );
    const token = await signAccessToken(
      { userId: USER_ID, sessionId: SESSION_ID },
      testConfig.JWT_ACCESS_SECRET,
    );

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${WORKSPACE_ID}/invites`,
      headers: {
        origin: "http://localhost:5173",
        authorization: `Bearer ${token}`,
      },
      payload: { email: "invitee@example.com", role: "member" },
    });

    expect(res.statusCode).toBe(201);
    const logText = logs.join("\n");
    expect(logText).toContain("Failed to enqueue workspace invite email job");
    expect(logText).toContain(INVITE_ID);
    expect(logText).not.toContain("invitee@example.com");

    await app.close();
    await valkey.quit();
  });

  it("reminder enqueue failure marks DB row failed and returns 503", async () => {
    const valkey = createMemoryValkeyClient();
    const queries: string[] = [];
    const db = createFakeDb((sql) => {
      queries.push(sql);
      if (sql.includes("FROM sessions")) {
        return { rows: [{ id: SESSION_ID, user_id: USER_ID, revoked_at: null }], rowCount: 1 };
      }
      if (sql.includes("FROM users")) {
        return { rows: [{ id: USER_ID, status: "active" }], rowCount: 1 };
      }
      if (sql.includes("FROM workspace_members")) {
        return { rows: [{ role: "owner", status: "active" }], rowCount: 1 };
      }
      if (sql.includes("FROM messages")) {
        return { rows: [{ id: MESSAGE_ID, channel_id: CHANNEL_ID }], rowCount: 1 };
      }
      if (sql.includes("FROM channels")) {
        return {
          rows: [{ id: CHANNEL_ID, workspace_id: WORKSPACE_ID, type: "public" }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    });

    const app = await buildApp(
      {
        db,
        valkey,
        config: testConfig,
        reminderDispatcher: {
          enqueueDelayed: async () => {
            throw new Error("Redis down");
          },
          cancelJob: vi.fn(async () => undefined),
        },
      },
      { logger: false },
    );
    const token = await signAccessToken(
      { userId: USER_ID, sessionId: SESSION_ID },
      testConfig.JWT_ACCESS_SECRET,
    );

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${WORKSPACE_ID}/messages/${MESSAGE_ID}/remind`,
      headers: {
        origin: "http://localhost:5173",
        authorization: `Bearer ${token}`,
      },
      payload: {
        dueAt: new Date(Date.now() + 120_000).toISOString(),
      },
    });

    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("SERVICE_UNAVAILABLE");
    expect(queries.some((q) => q.includes("UPDATE message_reminders SET status = 'failed'"))).toBe(
      true,
    );

    await app.close();
    await valkey.quit();
  });

  it("workspace export enqueue failure marks DB row failed and returns 503", async () => {
    const valkey = createMemoryValkeyClient();
    const queries: string[] = [];
    const EXPORT_ID = "01936c00-0000-7000-8000-000000000010";
    const db = createFakeDb((sql) => {
      queries.push(sql);
      if (sql.includes("FROM sessions")) {
        return { rows: [{ id: SESSION_ID, user_id: USER_ID, revoked_at: null }], rowCount: 1 };
      }
      if (sql.includes("FROM users")) {
        return { rows: [{ id: USER_ID, status: "active" }], rowCount: 1 };
      }
      if (sql.includes("FROM workspace_members")) {
        return { rows: [{ role: "owner", status: "active" }], rowCount: 1 };
      }
      if (sql.includes("FROM workspace_exports") && sql.includes("created_at >")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("INSERT INTO workspace_exports")) {
        return {
          rows: [
            {
              id: EXPORT_ID,
              workspace_id: WORKSPACE_ID,
              requester_id: USER_ID,
              status: "pending",
              storage_key: null,
              file_size_bytes: null,
              error_message: null,
              expires_at: new Date(Date.now() + 86_400_000),
              created_at: new Date(),
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    });

    const app = await buildApp(
      {
        db,
        valkey,
        config: testConfig,
        workspaceExportDispatcher: {
          enqueue: async () => {
            throw new Error("Redis down");
          },
        },
      },
      { logger: false },
    );
    const token = await signAccessToken(
      { userId: USER_ID, sessionId: SESSION_ID },
      testConfig.JWT_ACCESS_SECRET,
    );

    const res = await app.inject({
      method: "POST",
      url: `/api/v1/workspaces/${WORKSPACE_ID}/export`,
      headers: {
        origin: "http://localhost:5173",
        authorization: `Bearer ${token}`,
      },
    });

    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("SERVICE_UNAVAILABLE");
    expect(queries.some((q) => q.includes("UPDATE workspace_exports SET status = 'failed'"))).toBe(
      true,
    );

    await app.close();
    await valkey.quit();
  });
});
