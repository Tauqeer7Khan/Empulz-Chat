import { fileURLToPath } from "node:url";
import pg from "pg";
import { Redis } from "ioredis";
import { getConfig } from "@empulz/api/integrations";
import {
  createDataExportWorker,
  createEmailDeliveryWorker,
  createGitHubUnfurlWorker,
  createGoogleCalendarSyncWorker,
  createGoogleDriveUnfurlWorker,
  createMessageReminderWorker,
  createPushNotificationWorker,
} from "./worker.js";

export {
  createDataExportWorker,
  createEmailDeliveryWorker,
  createGitHubUnfurlWorker,
  createGoogleCalendarSyncWorker,
  createGoogleDriveUnfurlWorker,
  createMessageReminderWorker,
  createPushNotificationWorker,
} from "./worker.js";

function writeLog(level: "info" | "warn" | "error", msg: string, obj?: unknown): void {
  const line = JSON.stringify({ level, msg, data: obj, ts: new Date().toISOString() }) + "\n";
  if (level === "error") {
    process.stderr.write(line);
  } else {
    process.stdout.write(line);
  }
}

export async function startWorker() {
  const config = getConfig();

  const db = new pg.Pool({
    connectionString: config.DATABASE_URL,
    max: 10,
  });

  const valkey = new Redis(config.VALKEY_URL, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: false,
  });

  const queueConnection = new Redis(config.VALKEY_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  });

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

  writeLog(
    "info",
    "Empulz Chat workers started (github-unfurl, gdrive-unfurl, google-calendar-sync, email_delivery, push_notifications, data_export, message-reminder-delivery).",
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
        calendarWorker.close(),
        emailWorker.close(),
        pushWorker.close(),
        dataExportWorker.close(),
        reminderWorker.close(),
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
