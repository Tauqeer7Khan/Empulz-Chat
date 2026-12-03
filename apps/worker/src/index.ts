import { fileURLToPath } from "node:url";
import pg from "pg";
import { /* createErrorReporter, createTracer, */ getConfig } from "@empulz/api/integrations";
/*
import { createBullMqConnection, createWorkerValkeyClient } from "./bullmq.js";
import {
  createAccountPurgeWorker,
  createCalendarDigestWorker,
  createCalendarReminderWorker,
  createDataExportWorker,
  createEmailDeliveryWorker,
  createGenericUnfurlWorker,
  createGitHubUnfurlWorker,
  createGoogleCalendarSyncWorker,
  createGoogleDriveUnfurlWorker,
  createMediaProcessingWorker,
  createMessageReminderWorker,
  createPushNotificationWorker,
  createScheduledMessageWorker,
  createWorkspaceExportWorker,
  registerAccountPurgeCron,
  registerCalendarDigestCron,
  registerCalendarReminderCron,
} from "./worker.js";
*/

export {
  createAccountPurgeWorker,
  createCalendarDigestWorker,
  createCalendarReminderWorker,
  createDataExportWorker,
  createEmailDeliveryWorker,
  createGenericUnfurlWorker,
  createGitHubUnfurlWorker,
  createGoogleCalendarSyncWorker,
  createGoogleDriveUnfurlWorker,
  createMediaProcessingWorker,
  createMessageReminderWorker,
  createPushNotificationWorker,
  createScheduledMessageWorker,
  createWorkspaceExportWorker,
  registerAccountPurgeCron,
  registerCalendarDigestCron,
  registerCalendarReminderCron,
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

export async function startWorker() {
  const _config = getConfig();
  /*
  const tracer = createTracer({
    endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
    serviceName: config.OTEL_SERVICE_NAME ?? "empulz-worker",
  });
  const errorReporter = createErrorReporter({
    dsn: config.SENTRY_DSN,
    serviceName: config.OTEL_SERVICE_NAME ?? "empulz-worker",
    logger: {
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });
  */

  const db = new pg.Pool({
    connectionString: _config.DATABASE_URL,
    max: 10,
  });

  // Redis/Valkey & BullMQ workers disabled (external Redis token limit reached)
  writeLog("info", "Empulz Worker started in idle mode (Redis/BullMQ disabled).");

  const keepAlive = setInterval(() => {}, 60_000);

  let isShuttingDown = false;
  async function shutdown(signal: string) {
    if (isShuttingDown) return;
    isShuttingDown = true;
    writeLog("info", `Received ${signal}, shutting down worker...`);
    clearInterval(keepAlive);
    try {
      await db.end();
      process.exit(0);
    } catch (err) {
      writeLog("error", "Worker shutdown error", err);
      process.exit(1);
    }
  }

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  return {
    db,
    shutdown,
  };
  /*
  const valkey = createWorkerValkeyClient(config.VALKEY_URL);
  valkey.on("error", (err) => writeLog("error", "Worker Valkey connection error", err));

  const queueConnection = createBullMqConnection(config.VALKEY_URL);
  queueConnection.on("error", (err) =>
    writeLog("error", "Worker BullMQ Redis connection error", err),
  );

  const githubWorker = createGitHubUnfurlWorker({
    db,
    valkey,
    connection: queueConnection,
    encryptionKey: config.APP_ENCRYPTION_KEY,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });

  const calendarWorker = createGoogleCalendarSyncWorker({
    db,
    valkey,
    connection: queueConnection,
    encryptionKey: config.APP_ENCRYPTION_KEY,
    googleClientId: config.GOOGLE_CLIENT_ID,
    googleClientSecret: config.GOOGLE_CLIENT_SECRET,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });

  const emailWorker = createEmailDeliveryWorker({
    connection: queueConnection,
    mailpitHost: config.MAILPIT_HOST,
    mailpitPort: config.MAILPIT_SMTP_PORT,
    emailFrom: config.EMAIL_FROM,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });

  const pushWorker = createPushNotificationWorker({
    db,
    connection: queueConnection,
    vapidPublicKey: config.VAPID_PUBLIC_KEY,
    vapidPrivateKey: config.VAPID_PRIVATE_KEY,
    vapidSubject: config.VAPID_SUBJECT,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });

  const gdriveWorker = createGoogleDriveUnfurlWorker({
    db,
    valkey,
    connection: queueConnection,
    apiKey: config.GOOGLE_DRIVE_API_KEY,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });

  const dataExportWorker = createDataExportWorker({
    db,
    valkey,
    config,
    connection: queueConnection,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });

  const reminderWorker = createMessageReminderWorker({
    db,
    valkey,
    connection: queueConnection,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });

  const mediaWorker = createMediaProcessingWorker({
    db,
    config,
    valkey,
    connection: queueConnection,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });

  const genericUnfurlWorker = createGenericUnfurlWorker({
    db,
    valkey,
    connection: queueConnection,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });

  const workspaceExportWorker = createWorkspaceExportWorker({
    db,
    valkey,
    config,
    connection: queueConnection,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });

  const accountPurgeWorker = createAccountPurgeWorker({
    db,
    connection: queueConnection,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });
  const accountPurgeQueue = await registerAccountPurgeCron(queueConnection);

  const scheduledMessageWorker = createScheduledMessageWorker({
    db,
    valkey,
    connection: queueConnection,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });

  const calendarReminderWorker = createCalendarReminderWorker({
    db,
    valkey,
    connection: queueConnection,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });
  const calendarReminderQueue = await registerCalendarReminderCron(queueConnection);

  const calendarDigestWorker = createCalendarDigestWorker({
    db,
    valkey,
    connection: queueConnection,
    logger: {
      info: (obj, msg) => writeLog("info", msg ?? "", obj),
      warn: (obj, msg) => writeLog("warn", msg, obj),
      error: (obj, msg) => writeLog("error", msg, obj),
    },
  });
  const calendarDigestQueue = await registerCalendarDigestCron(queueConnection);

  for (const w of [
    githubWorker,
    calendarWorker,
    emailWorker,
    pushWorker,
    gdriveWorker,
    dataExportWorker,
    reminderWorker,
    mediaWorker,
    genericUnfurlWorker,
    workspaceExportWorker,
    accountPurgeWorker,
    scheduledMessageWorker,
    calendarReminderWorker,
    calendarDigestWorker,
  ]) {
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

  writeLog(
    "info",
    "Empulz Chat workers started (github-unfurl, gdrive-unfurl, google-calendar-sync, email_delivery, push_notifications, data_export, message-reminder-delivery, media_processing).",
  );

  let shuttingDown = false;
  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    writeLog("info", `Shutting down worker on ${signal}`);

    const forceTimer = setTimeout(() => {
      writeLog("error", "Worker graceful shutdown timed out after 10s");
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    try {
      await Promise.all([
        githubWorker.close(),
        gdriveWorker.close(),
        genericUnfurlWorker.close(),
        mediaWorker.close(),
        calendarWorker.close(),
        emailWorker.close(),
        pushWorker.close(),
        dataExportWorker.close(),
        reminderWorker.close(),
        workspaceExportWorker.close(),
        accountPurgeWorker.close(),
        accountPurgeQueue.close(),
        scheduledMessageWorker.close(),
        calendarReminderWorker.close(),
        calendarReminderQueue.close(),
        calendarDigestWorker.close(),
        calendarDigestQueue.close(),
      ]);
      await queueConnection.quit();
      await valkey.quit();
      await db.end();
      process.exit(0);
    } catch (err) {
      writeLog("error", "Worker shutdown error", err);
      process.exit(1);
    }
  }

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  return {
    githubWorker,
    gdriveWorker,
    calendarWorker,
    emailWorker,
    pushWorker,
    dataExportWorker,
    reminderWorker,
    workspaceExportWorker,
    accountPurgeWorker,
    scheduledMessageWorker,
    calendarReminderWorker,
    calendarDigestWorker,
    mediaWorker,
    genericUnfurlWorker,
    db,
    valkey,
    queueConnection,
    shutdown,
  };
  */
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  startWorker().catch((err) => {
    writeLog("error", "Fatal worker startup error", err);
    process.exit(1);
  });
}
