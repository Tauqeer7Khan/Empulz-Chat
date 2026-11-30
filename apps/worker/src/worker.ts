import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import {
  GITHUB_UNFURL_QUEUE_NAME,
  GOOGLE_CALENDAR_SYNC_QUEUE_NAME,
  type GitHubUnfurlJobPayload,
  type GoogleCalendarSyncJobPayload,
} from "@empulz/shared";
import { processGitHubUnfurlJob, syncMemberGoogleCalendar } from "@empulz/api/integrations";

export { createDataExportWorker, type CreateDataExportWorkerOptions } from "./export-worker.js";
export {
  createMessageReminderWorker,
  type CreateMessageReminderWorkerOptions,
} from "./reminder-worker.js";

export {
  createEmailDeliveryWorker,
  processEmailDeliveryJob,
  renderPasswordResetEmail,
  renderVerificationEmail,
  type CreateEmailWorkerOptions,
  type EmailMailTransport,
} from "./email-worker.js";
export {
  createGoogleDriveUnfurlWorker,
  type CreateGoogleDriveUnfurlWorkerOptions,
} from "./gdrive-worker.js";
export {
  createPushNotificationWorker,
  processPushNotificationJob,
  type CreatePushWorkerOptions,
  type WebPushSender,
} from "./push-worker.js";

export interface WorkerLogger {
  info?: (obj: unknown, msg?: string) => void;
  warn?: (obj: unknown, msg: string) => void;
  error: (obj: unknown, msg: string) => void;
}

export interface CreateGitHubUnfurlWorkerOptions {
  db: Pool;
  valkey: Pick<Redis, "publish">;
  connection: Redis;
  encryptionKey?: string;
  fetchImpl?: typeof fetch;
  logger?: WorkerLogger;
  concurrency?: number;
  autorun?: boolean;
}

export interface CreateGoogleCalendarSyncWorkerOptions {
  db: Pool;
  valkey: Pick<Redis, "publish">;
  connection: Redis;
  encryptionKey?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  logger?: WorkerLogger;
  concurrency?: number;
  autorun?: boolean;
}

/**
 * Builds the BullMQ worker that processes GitHub link unfurl jobs.
 */
export function createGitHubUnfurlWorker(
  options: CreateGitHubUnfurlWorkerOptions,
): Worker<GitHubUnfurlJobPayload> {
  const worker = new Worker<GitHubUnfurlJobPayload>(
    GITHUB_UNFURL_QUEUE_NAME,
    async (job: Job<GitHubUnfurlJobPayload>) => {
      return processGitHubUnfurlJob(job.data, {
        db: options.db,
        valkey: {
          ping: async () => "PONG",
          publish: (channel, message) => options.valkey.publish(channel, message),
        },
        encryptionKey: options.encryptionKey,
        fetchImpl: options.fetchImpl,
        logger: options.logger,
      });
    },
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 5,
      autorun: options.autorun ?? true,
    },
  );

  worker.on("failed", (job, err) => {
    options.logger?.error(
      { jobId: job?.id, messageId: job?.data?.messageId, err },
      "GitHub unfurl BullMQ job failed",
    );
  });

  return worker;
}

/**
 * Builds the BullMQ worker that executes scheduled Google Calendar FreeBusy sync jobs.
 */
export function createGoogleCalendarSyncWorker(
  options: CreateGoogleCalendarSyncWorkerOptions,
): Worker<GoogleCalendarSyncJobPayload> {
  const worker = new Worker<GoogleCalendarSyncJobPayload>(
    GOOGLE_CALENDAR_SYNC_QUEUE_NAME,
    async (job: Job<GoogleCalendarSyncJobPayload>) => {
      return syncMemberGoogleCalendar(job.data, {
        db: options.db,
        valkey: {
          ping: async () => "PONG",
          publish: (channel, message) => options.valkey.publish(channel, message),
        },
        encryptionKey: options.encryptionKey,
        googleClientId: options.googleClientId,
        googleClientSecret: options.googleClientSecret,
        fetchImpl: options.fetchImpl,
        now: options.now,
        logger: options.logger,
      });
    },
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 3,
      autorun: options.autorun ?? true,
    },
  );

  worker.on("failed", (job, err) => {
    options.logger?.error(
      {
        jobId: job?.id,
        workspaceId: job?.data?.workspaceId,
        userId: job?.data?.userId,
        err,
      },
      "Google Calendar sync BullMQ job failed",
    );
  });

  return worker;
}
