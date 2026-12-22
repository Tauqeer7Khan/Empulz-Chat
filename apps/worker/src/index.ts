import { fileURLToPath } from "node:url";
import type { Queue, Worker } from "bullmq";
import pg from "pg";
import {
  DATA_EXPORT_QUEUE_NAME,
  EMAIL_DELIVERY_QUEUE_NAME,
  GDRIVE_UNFURL_QUEUE_NAME,
  GENERIC_UNFURL_QUEUE_NAME,
  GITHUB_UNFURL_QUEUE_NAME,
  GOOGLE_CALENDAR_SYNC_QUEUE_NAME,
  MEDIA_PROCESSING_QUEUE_NAME,
  MESSAGE_REMINDER_QUEUE_NAME,
  PURGE_DELETED_ACCOUNTS_QUEUE_NAME,
  PUSH_DELIVERY_QUEUE_NAME,
  SCHEDULED_MESSAGE_QUEUE_NAME,
  WORKSPACE_EXPORT_QUEUE_NAME,
  type ServerEnv,
} from "@empulz/shared";
import {
  createErrorReporter,
  createStorageService,
  createTracer,
  getConfig,
} from "@empulz/api/integrations";
import {
  createBullMqConnection,
  createWorkerValkeyClient,
  waitForRedisReady,
  withTimeout,
} from "./bullmq.js";
import {
  ANALYTICS_QUEUE_NAME,
  CALENDAR_DAILY_DIGEST_QUEUE_NAME,
  CALENDAR_EARLY_REMINDERS_QUEUE_NAME,
  EPHEMERAL_PURGE_QUEUE_NAME,
  GUEST_EXPIRY_QUEUE_NAME,
  IMPORTER_QUEUE_NAME,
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
  registerAccountPurgeCron,
  registerAnalyticsRollupCron,
  registerCalendarDigestCron,
  registerCalendarReminderCron,
  registerEphemeralPurgeCron,
  registerGuestExpiryCron,
} from "./worker.js";

export {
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
  registerAccountPurgeCron,
  registerAnalyticsRollupCron,
  registerCalendarDigestCron,
  registerCalendarReminderCron,
  registerEphemeralPurgeCron,
  registerGuestExpiryCron,
} from "./worker.js";

function serializeLogData(obj: unknown): unknown {
  if (obj instanceof Error) {
    return {
      name: obj.name,
      message: obj.message,
      stack: obj.stack,
    };
  }
  return obj;
}

function writeLog(level: "info" | "warn" | "error", msg: string, obj?: unknown): void {
  const line =
    JSON.stringify({ level, msg, data: serializeLogData(obj), ts: new Date().toISOString() }) +
    "\n";
  if (level === "error") {
    process.stderr.write(line);
  } else {
    process.stdout.write(line);
  }
}

export function parseDisabledQueues(raw: string): Set<string> {
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

export interface StartWorkerDeps {
  config?: ServerEnv;
  createDb?: (connectionString: string) => pg.Pool;
  createValkey?: (url: string) => ReturnType<typeof createWorkerValkeyClient>;
  createQueueConnection?: (url: string) => ReturnType<typeof createBullMqConnection>;
  exit?: (code: number) => never | void;
  autorun?: boolean;
  skipProcessSignals?: boolean;
  log?: (level: "info" | "warn" | "error", msg: string, obj?: unknown) => void;
}

export async function startWorker(deps: StartWorkerDeps = {}) {
  const config = deps.config ?? getConfig();
  const log = deps.log ?? writeLog;
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const autorun = deps.autorun ?? true;

  if (config.NODE_ENV === "production" && (config.STORAGE_DRIVER ?? "local") === "local") {
    log("warn", "STORAGE_DRIVER=local: uploads are lost on redeploy on ephemeral hosts");
  }

  const db = deps.createDb
    ? deps.createDb(config.DATABASE_URL)
    : new pg.Pool({
        connectionString: config.DATABASE_URL,
        max: 10,
      });

  if (!config.WORKERS_ENABLED) {
    log(
      "warn",
      "WORKERS_ENABLED=false: Empulz Worker running in idle mode (all BullMQ workers and crons disabled).",
    );

    const keepAlive = setInterval(() => {}, 60_000);
    let isShuttingDown = false;
    async function shutdown(signal: string) {
      if (isShuttingDown) return;
      isShuttingDown = true;
      log("info", `Received ${signal}, shutting down idle worker...`);
      clearInterval(keepAlive);
      try {
        await db.end();
        exit(0);
      } catch (err) {
        log("error", "Worker shutdown error", err);
        exit(1);
      }
    }

    if (!deps.skipProcessSignals) {
      process.on("SIGTERM", () => void shutdown("SIGTERM"));
      process.on("SIGINT", () => void shutdown("SIGINT"));
    }

    return { db, workers: [] as Worker[], cronQueues: [] as Queue[], shutdown };
  }

  const tracer = createTracer({
    endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
    serviceName: config.OTEL_SERVICE_NAME ?? "empulz-worker",
  });
  const errorReporter = createErrorReporter({
    dsn: config.SENTRY_DSN,
    serviceName: config.OTEL_SERVICE_NAME ?? "empulz-worker",
    logger: {
      error: (obj, msg) => log("error", msg, obj),
    },
  });

  const valkey = deps.createValkey
    ? deps.createValkey(config.VALKEY_URL)
    : createWorkerValkeyClient(config.VALKEY_URL);
  valkey.on("error", (err: Error & { code?: string }) =>
    log("error", "Worker Valkey connection error", { message: err.message, code: err.code }),
  );

  const queueConnection = deps.createQueueConnection
    ? deps.createQueueConnection(config.VALKEY_URL)
    : createBullMqConnection(config.VALKEY_URL);
  queueConnection.on("error", (err: Error & { code?: string }) =>
    log("error", "Worker BullMQ Redis connection error", { message: err.message, code: err.code }),
  );

  const startupTimeoutMs = config.REDIS_STARTUP_TIMEOUT_MS;
  try {
    await Promise.all([
      waitForRedisReady(valkey, startupTimeoutMs, "valkey"),
      waitForRedisReady(queueConnection, startupTimeoutMs, "queueConnection"),
    ]);
  } catch (err) {
    log("error", "Worker Redis startup readiness failed", err);
    await Promise.allSettled([queueConnection.quit(), valkey.quit(), db.end()]);
    exit(1);
    return { db, valkey, queueConnection, workers: [] as Worker[], cronQueues: [] as Queue[], shutdown: async () => {} };
  }

  const disabledQueues = parseDisabledQueues(config.WORKERS_DISABLED_QUEUES);
  const logger = {
    info: (obj: unknown, msg?: string) => log("info", msg ?? "", obj),
    warn: (obj: unknown, msg: string) => log("warn", msg, obj),
    error: (obj: unknown, msg: string) => log("error", msg, obj),
  };

  const workers: Worker[] = [];
  const cronQueues: Queue[] = [];
  const activeQueueNames: string[] = [];

  const isEnabled = (queueName: string): boolean => {
    if (disabledQueues.has(queueName)) {
      log("info", "Skipping disabled queue worker", { queue: queueName });
      return false;
    }
    return true;
  };

  if (isEnabled(GITHUB_UNFURL_QUEUE_NAME)) {
    workers.push(
      createGitHubUnfurlWorker({
        db,
        valkey,
        connection: queueConnection,
        encryptionKey: config.APP_ENCRYPTION_KEY,
        logger,
        autorun,
      }),
    );
    activeQueueNames.push(GITHUB_UNFURL_QUEUE_NAME);
  }

  if (isEnabled(GOOGLE_CALENDAR_SYNC_QUEUE_NAME)) {
    workers.push(
      createGoogleCalendarSyncWorker({
        db,
        valkey,
        connection: queueConnection,
        encryptionKey: config.APP_ENCRYPTION_KEY,
        googleClientId: config.GOOGLE_CLIENT_ID,
        googleClientSecret: config.GOOGLE_CLIENT_SECRET,
        inactiveDays: config.GOOGLE_CALENDAR_SYNC_INACTIVE_DAYS,
        logger,
        autorun,
      }),
    );
    activeQueueNames.push(GOOGLE_CALENDAR_SYNC_QUEUE_NAME);
  }

  if (isEnabled(EMAIL_DELIVERY_QUEUE_NAME)) {
    const mailHost = config.MAILPIT_HOST ?? "127.0.0.1";
    if (
      config.NODE_ENV === "production" &&
      config.EMAIL_PROVIDER === "smtp" &&
      (mailHost === "localhost" || mailHost === "127.0.0.1")
    ) {
      log(
        "warn",
        "WARNING: EMAIL_PROVIDER=smtp with localhost/127.0.0.1 in production; outbound emails will fail unless SMTP is reachable or EMAIL_PROVIDER=resend is configured.",
      );
    }
    workers.push(
      createEmailDeliveryWorker({
        connection: queueConnection,
        emailProvider: config.EMAIL_PROVIDER,
        resendApiKey: config.RESEND_API_KEY,
        mailpitHost: config.MAILPIT_HOST,
        mailpitPort: config.MAILPIT_SMTP_PORT,
        emailFrom: config.EMAIL_FROM,
        logger,
        autorun,
      }),
    );
    activeQueueNames.push(EMAIL_DELIVERY_QUEUE_NAME);
  }

  if (isEnabled(PUSH_DELIVERY_QUEUE_NAME)) {
    workers.push(
      createPushNotificationWorker({
        db,
        valkey,
        connection: queueConnection,
        vapidPublicKey: config.VAPID_PUBLIC_KEY,
        vapidPrivateKey: config.VAPID_PRIVATE_KEY,
        vapidSubject: config.VAPID_SUBJECT,
        logger,
        autorun,
      }),
    );
    activeQueueNames.push(PUSH_DELIVERY_QUEUE_NAME);
  }

  if (isEnabled(GDRIVE_UNFURL_QUEUE_NAME)) {
    workers.push(
      createGoogleDriveUnfurlWorker({
        db,
        valkey,
        connection: queueConnection,
        apiKey: config.GOOGLE_DRIVE_API_KEY,
        logger,
        autorun,
      }),
    );
    activeQueueNames.push(GDRIVE_UNFURL_QUEUE_NAME);
  }

  if (isEnabled(DATA_EXPORT_QUEUE_NAME)) {
    workers.push(
      createDataExportWorker({
        db,
        valkey,
        config,
        connection: queueConnection,
        logger,
        autorun,
      }),
    );
    activeQueueNames.push(DATA_EXPORT_QUEUE_NAME);
  }

  if (isEnabled(MESSAGE_REMINDER_QUEUE_NAME)) {
    workers.push(
      createMessageReminderWorker({
        db,
        valkey,
        connection: queueConnection,
        logger,
        autorun,
      }),
    );
    activeQueueNames.push(MESSAGE_REMINDER_QUEUE_NAME);
  }

  if (isEnabled(MEDIA_PROCESSING_QUEUE_NAME)) {
    workers.push(
      createMediaProcessingWorker({
        db,
        config,
        valkey,
        connection: queueConnection,
        logger,
        autorun,
      }),
    );
    activeQueueNames.push(MEDIA_PROCESSING_QUEUE_NAME);
  }

  if (isEnabled(GENERIC_UNFURL_QUEUE_NAME)) {
    workers.push(
      createGenericUnfurlWorker({
        db,
        valkey,
        connection: queueConnection,
        logger,
        autorun,
      }),
    );
    activeQueueNames.push(GENERIC_UNFURL_QUEUE_NAME);
  }

  if (isEnabled(WORKSPACE_EXPORT_QUEUE_NAME)) {
    workers.push(
      createWorkspaceExportWorker({
        db,
        valkey,
        config,
        connection: queueConnection,
        logger,
        autorun,
      }),
    );
    activeQueueNames.push(WORKSPACE_EXPORT_QUEUE_NAME);
  }

  if (isEnabled(SCHEDULED_MESSAGE_QUEUE_NAME)) {
    workers.push(
      createScheduledMessageWorker({
        db,
        valkey,
        connection: queueConnection,
        logger,
        autorun,
      }),
    );
    activeQueueNames.push(SCHEDULED_MESSAGE_QUEUE_NAME);
  }

  if (isEnabled(IMPORTER_QUEUE_NAME)) {
    workers.push(
      createWorkspaceImporterWorker({
        db,
        valkey,
        connection: queueConnection,
        storageService: createStorageService({ config, valkey }),
        logger,
        autorun,
      }),
    );
    activeQueueNames.push(IMPORTER_QUEUE_NAME);
  }

  try {
    if (isEnabled(PURGE_DELETED_ACCOUNTS_QUEUE_NAME)) {
      workers.push(createAccountPurgeWorker({ db, connection: queueConnection, logger, autorun }));
      cronQueues.push(
        await withTimeout(
          registerAccountPurgeCron(queueConnection),
          startupTimeoutMs,
          `registerCron:${PURGE_DELETED_ACCOUNTS_QUEUE_NAME}`,
        ),
      );
      activeQueueNames.push(PURGE_DELETED_ACCOUNTS_QUEUE_NAME);
    }

    if (isEnabled(CALENDAR_EARLY_REMINDERS_QUEUE_NAME)) {
      workers.push(
        createCalendarReminderWorker({ db, valkey, connection: queueConnection, logger, autorun }),
      );
      cronQueues.push(
        await withTimeout(
          registerCalendarReminderCron(queueConnection),
          startupTimeoutMs,
          `registerCron:${CALENDAR_EARLY_REMINDERS_QUEUE_NAME}`,
        ),
      );
      activeQueueNames.push(CALENDAR_EARLY_REMINDERS_QUEUE_NAME);
    }

    if (isEnabled(CALENDAR_DAILY_DIGEST_QUEUE_NAME)) {
      workers.push(
        createCalendarDigestWorker({ db, valkey, connection: queueConnection, logger, autorun }),
      );
      cronQueues.push(
        await withTimeout(
          registerCalendarDigestCron(queueConnection),
          startupTimeoutMs,
          `registerCron:${CALENDAR_DAILY_DIGEST_QUEUE_NAME}`,
        ),
      );
      activeQueueNames.push(CALENDAR_DAILY_DIGEST_QUEUE_NAME);
    }

    if (isEnabled(EPHEMERAL_PURGE_QUEUE_NAME)) {
      workers.push(createEphemeralPurgeWorker({ db, connection: queueConnection, logger, autorun }));
      cronQueues.push(
        await withTimeout(
          registerEphemeralPurgeCron(queueConnection),
          startupTimeoutMs,
          `registerCron:${EPHEMERAL_PURGE_QUEUE_NAME}`,
        ),
      );
      activeQueueNames.push(EPHEMERAL_PURGE_QUEUE_NAME);
    }

    if (isEnabled(GUEST_EXPIRY_QUEUE_NAME)) {
      workers.push(
        createGuestExpiryWorker({ db, valkey, connection: queueConnection, logger, autorun }),
      );
      cronQueues.push(
        await withTimeout(
          registerGuestExpiryCron(queueConnection),
          startupTimeoutMs,
          `registerCron:${GUEST_EXPIRY_QUEUE_NAME}`,
        ),
      );
      activeQueueNames.push(GUEST_EXPIRY_QUEUE_NAME);
    }

    if (isEnabled(ANALYTICS_QUEUE_NAME)) {
      workers.push(createAnalyticsRollupWorker({ db, connection: queueConnection, logger, autorun }));
      cronQueues.push(
        await withTimeout(
          registerAnalyticsRollupCron(queueConnection),
          startupTimeoutMs,
          `registerCron:${ANALYTICS_QUEUE_NAME}`,
        ),
      );
      activeQueueNames.push(ANALYTICS_QUEUE_NAME);
    }
  } catch (err) {
    log("error", "Worker cron registration failed", err);
    await Promise.allSettled([
      ...workers.map((w) => w.close()),
      ...cronQueues.map((q) => q.close()),
      queueConnection.quit(),
      valkey.quit(),
      db.end(),
    ]);
    exit(1);
    return { db, valkey, queueConnection, workers, cronQueues, shutdown: async () => {} };
  }

  for (const w of workers) {
    const jobSpans = new Map<string, ReturnType<typeof tracer.startSpan>>();
    w.on("active", (job) => {
      if (job.id) {
        jobSpans.set(
          job.id,
          tracer.startSpan("bullmq.job", { "bullmq.queue": w.name, "bullmq.job_id": job.id }),
        );
      }
    });
    w.on("completed", (job) => {
      if (job.id) {
        jobSpans.get(job.id)?.end();
        jobSpans.delete(job.id);
      }
    });
    w.on("failed", (job, err) => {
      if (job?.id) {
        jobSpans.get(job.id)?.end(err);
        jobSpans.delete(job.id);
      }
      void errorReporter.captureException(err, {
        source: "worker",
        jobName: w.name,
      });
    });
  }

  log("info", "Empulz Chat workers started", { queues: activeQueueNames });

  let shuttingDown = false;
  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    log("info", `Shutting down worker on ${signal}`);

    const forceTimer = setTimeout(() => {
      log("error", "Worker graceful shutdown timed out after 10s");
      exit(1);
    }, 10_000);
    forceTimer.unref();

    try {
      await Promise.all([
        ...workers.map((w) => w.close()),
        ...cronQueues.map((q) => q.close()),
      ]);
      await queueConnection.quit();
      await valkey.quit();
      await db.end();
      clearTimeout(forceTimer);
      exit(0);
    } catch (err) {
      log("error", "Worker shutdown error", err);
      clearTimeout(forceTimer);
      exit(1);
    }
  }

  if (!deps.skipProcessSignals) {
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    process.on("SIGINT", () => void shutdown("SIGINT"));
  }

  return {
    workers,
    cronQueues,
    db,
    valkey,
    queueConnection,
    shutdown,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  startWorker().catch((err) => {
    writeLog("error", "Fatal worker startup error", err);
    process.exit(1);
  });
}
