import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { MESSAGE_REMINDER_QUEUE_NAME, type MessageReminderJobPayload } from "@empulz/shared";
import { processMessageReminderJob } from "@empulz/api/integrations";
import type { WorkerLogger } from "./worker.js";

export interface CreateMessageReminderWorkerOptions {
  db: Pool;
  valkey: Pick<Redis, "publish">;
  connection: Redis;
  logger?: WorkerLogger;
  concurrency?: number;
  autorun?: boolean;
}

/**
 * Builds the BullMQ worker that processes delayed `message-reminder-delivery` jobs.
 */
export function createMessageReminderWorker(
  options: CreateMessageReminderWorkerOptions,
): Worker<MessageReminderJobPayload> {
  const worker = new Worker<MessageReminderJobPayload>(
    MESSAGE_REMINDER_QUEUE_NAME,
    async (job: Job<MessageReminderJobPayload>) => {
      return processMessageReminderJob(job.data, {
        db: options.db,
        valkey: {
          publish: (channel, message) => options.valkey.publish(channel, message),
        },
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
      { jobId: job?.id, reminderId: job?.data?.reminderId, err },
      "Message reminder BullMQ job failed",
    );
  });

  return worker;
}
