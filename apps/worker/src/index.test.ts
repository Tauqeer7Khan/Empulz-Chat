import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { ServerEnv } from "@empulz/shared";
import { startWorker } from "./index.js";
import {
  createAccountPurgeWorker,
  createAnalyticsRollupWorker,
  createCalendarDigestWorker,
  createCalendarReminderWorker,
  createDataExportWorker,
  createEmailDeliveryWorker,
  createEphemeralPurgeWorker,
  createGenericUnfurlWorker,
  createGitHubUnfurlWorker,
  createGoogleCalendarSyncWorker,
  createGoogleDriveUnfurlWorker,
  createGuestExpiryWorker,
  createMediaProcessingWorker,
  createMessageReminderWorker,
  createPushNotificationWorker,
  createScheduledMessageWorker,
  createWorkspaceExportWorker,
  createWorkspaceImporterWorker,
} from "./worker.js";

function createFakeRedis(initialStatus: "ready" | "wait" = "ready") {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    status: initialStatus,
    options: { maxRetriesPerRequest: null },
    quit: vi.fn(async () => "OK"),
    disconnect: vi.fn(),
    publish: vi.fn(async () => 1),
    get: vi.fn(async () => null),
    set: vi.fn(async () => "OK"),
    getdel: vi.fn(async () => null),
    eval: vi.fn(async () => null),
  });
}

function createFakeDb() {
  return {
    query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
    end: vi.fn(async () => undefined),
  };
}

const baseConfig: ServerEnv = {
  NODE_ENV: "test",
  PORT: 4000,
  LOG_LEVEL: "info",
  WEB_ORIGIN: "http://localhost:5173",
  DATABASE_URL: "postgresql://empulz_app:pw@localhost:5433/empulz_chat",
  DATABASE_MIGRATION_URL: "postgresql://empulz:pw@localhost:5433/empulz_chat",
  VALKEY_URL: "redis://localhost:6380",
  USE_MEMORY_VALKEY: false,
  WORKERS_ENABLED: true,
  WORKERS_DISABLED_QUEUES: "",
  REDIS_STARTUP_TIMEOUT_MS: 200,
  EMAIL_PROVIDER: "smtp",
  S3_FORCE_PATH_STYLE: false,
  GOOGLE_CALENDAR_SYNC_INTERVAL_MS: 600_000,
  GOOGLE_CALENDAR_SYNC_INACTIVE_DAYS: 0,
  AUTO_VERIFY_EMAIL: false,
  LOGIN_DEMO_ENABLED: false,
  LOGIN_DEMO_ALLOW_PRODUCTION: false,
  JWT_ACCESS_SECRET: "k8xL9pQ2mZ4vB7cD1eF3aH5jK6nM8oP0qR2sT4uV6wX8",
  JWT_REFRESH_SECRET: "y9zB1cD3eF5gH7jK9mN1oP3qR5sT7uV9wX1yZ3aB5cD7",
  GITHUB_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/github/callback",
  GOOGLE_REDIRECT_URI: "http://localhost:4000/api/v1/integrations/google/callback",
};

describe("worker error handlers and startup lifecycle", () => {
  it("attaches error, failed, and stalled handlers to all 18 Worker instances", async () => {
    const conn = createFakeRedis("wait");
    const db = createFakeDb();

    const workers = [
      createGitHubUnfurlWorker({ db: db as never, valkey: conn as never, connection: conn as never, autorun: false }),
      createGenericUnfurlWorker({ db: db as never, valkey: conn as never, connection: conn as never, autorun: false }),
      createGoogleCalendarSyncWorker({ db: db as never, valkey: conn as never, connection: conn as never, autorun: false }),
      createEmailDeliveryWorker({ connection: conn as never, transport: { sendMail: vi.fn() }, autorun: false }),
      createGoogleDriveUnfurlWorker({ db: db as never, valkey: conn as never, connection: conn as never, autorun: false }),
      createMediaProcessingWorker({ db: db as never, connection: conn as never, autorun: false }),
      createPushNotificationWorker({ db: db as never, valkey: conn as never, connection: conn as never, autorun: false }),
      createDataExportWorker({ db: db as never, valkey: conn as never, config: baseConfig, connection: conn as never, autorun: false }),
      createWorkspaceExportWorker({ db: db as never, valkey: conn as never, config: baseConfig, connection: conn as never, autorun: false }),
      createMessageReminderWorker({ db: db as never, valkey: conn as never, connection: conn as never, autorun: false }),
      createScheduledMessageWorker({ db: db as never, valkey: conn as never, connection: conn as never, autorun: false }),
      createAccountPurgeWorker({ db: db as never, connection: conn as never, autorun: false }),
      createCalendarReminderWorker({ db: db as never, valkey: conn as never, connection: conn as never, autorun: false }),
      createCalendarDigestWorker({ db: db as never, valkey: conn as never, connection: conn as never, autorun: false }),
      createEphemeralPurgeWorker({ db: db as never, connection: conn as never, autorun: false }),
      createGuestExpiryWorker({ db: db as never, valkey: conn as never, connection: conn as never, autorun: false }),
      createAnalyticsRollupWorker({ db: db as never, connection: conn as never, autorun: false }),
      createWorkspaceImporterWorker({ db: db as never, valkey: conn as never, connection: conn as never, autorun: false }),
    ];

    expect(workers).toHaveLength(18);
    for (const w of workers) {
      expect(w.listenerCount("error")).toBeGreaterThanOrEqual(1);
      expect(w.listenerCount("failed")).toBeGreaterThanOrEqual(1);
      expect(w.listenerCount("stalled")).toBeGreaterThanOrEqual(1);
      await w.close(true);
    }
  });

  it("stays idle and skips Redis/BullMQ when WORKERS_ENABLED=false", async () => {
    const db = createFakeDb();
    const createValkey = vi.fn();
    const createQueueConnection = vi.fn();
    const exit = vi.fn();
    const logs: Array<{ level: string; msg: string }> = [];

    const result = await startWorker({
      config: { ...baseConfig, WORKERS_ENABLED: false },
      createDb: () => db as never,
      createValkey,
      createQueueConnection,
      exit,
      skipProcessSignals: true,
      log: (level, msg) => logs.push({ level, msg }),
    });

    expect(createValkey).not.toHaveBeenCalled();
    expect(createQueueConnection).not.toHaveBeenCalled();
    expect(result.workers).toHaveLength(0);
    expect(result.cronQueues).toHaveLength(0);
    expect(logs.some((l) => l.level === "warn" && l.msg.includes("WORKERS_ENABLED=false"))).toBe(true);

    await result.shutdown("SIGTERM");
    expect(db.end).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("logs ephemeral storage warning in production when STORAGE_DRIVER=local", async () => {
    const db = createFakeDb();
    const logs: Array<{ level: string; msg: string }> = [];
    const result = await startWorker({
      config: { ...baseConfig, NODE_ENV: "production", STORAGE_DRIVER: "local", WORKERS_ENABLED: false },
      createDb: () => db as never,
      exit: vi.fn(),
      skipProcessSignals: true,
      log: (level, msg) => logs.push({ level, msg }),
    });
    expect(
      logs.some(
        (l) =>
          l.level === "warn" &&
          l.msg === "STORAGE_DRIVER=local: uploads are lost on redeploy on ephemeral hosts",
      ),
    ).toBe(true);
    await result.shutdown("SIGTERM");
  });

  it("exits with code 1 when Redis does not become ready within REDIS_STARTUP_TIMEOUT_MS", async () => {
    const db = createFakeDb();
    const valkey = createFakeRedis("wait");
    const queueConnection = createFakeRedis("wait");
    const exit = vi.fn();
    const logs: Array<{ level: string; msg: string }> = [];

    await startWorker({
      config: { ...baseConfig, REDIS_STARTUP_TIMEOUT_MS: 100 },
      createDb: () => db as never,
      createValkey: () => valkey as never,
      createQueueConnection: () => queueConnection as never,
      exit,
      autorun: false,
      skipProcessSignals: true,
      log: (level, msg) => logs.push({ level, msg }),
    });

    expect(exit).toHaveBeenCalledWith(1);
    expect(logs.some((l) => l.level === "error" && l.msg.includes("startup readiness failed"))).toBe(true);
    expect(db.end).toHaveBeenCalledTimes(1);
  });

  it("skips disabled queues (including non-cron and cron queues) via WORKERS_DISABLED_QUEUES", async () => {
    const db = createFakeDb();
    const valkey = createFakeRedis("ready");
    const queueConnection = createFakeRedis("ready");
    const exit = vi.fn();
    const logs: Array<{ level: string; msg: string; obj?: unknown }> = [];

    // Disable all 6 cron queues so startWorker does not invoke real Redis upsertJobScheduler,
    // plus 2 non-cron queues to verify filtering across both types.
    const disabled = [
      "purge_deleted_accounts",
      "calendar_early_reminders",
      "calendar_daily_digest",
      "ephemeral-message-purge",
      "guest-membership-expiry",
      "analytics_nightly_rollup",
      "email_delivery",
      "workspace_importer",
    ].join(",");

    const result = await startWorker({
      config: { ...baseConfig, WORKERS_DISABLED_QUEUES: disabled },
      createDb: () => db as never,
      createValkey: () => valkey as never,
      createQueueConnection: () => queueConnection as never,
      exit,
      autorun: false,
      skipProcessSignals: true,
      log: (level, msg, obj) => logs.push({ level, msg, obj }),
    });

    expect(exit).not.toHaveBeenCalled();
    expect(result.cronQueues).toHaveLength(0);
    expect(result.workers).toHaveLength(10);
    const workerNames = result.workers.map((w) => w.name);
    expect(workerNames).not.toContain("email_delivery");
    expect(workerNames).not.toContain("workspace_importer");
    expect(workerNames).not.toContain("ephemeral-message-purge");
    expect(logs.filter((l) => l.msg === "Skipping disabled queue worker")).toHaveLength(8);

    await Promise.all(result.workers.map((w) => w.close(true)));
  });
});
