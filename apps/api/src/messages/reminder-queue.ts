import { Queue, type JobsOptions } from "bullmq";
import {
  BULLMQ_QUEUE_STREAMS_OPTIONS,
  MESSAGE_REMINDER_QUEUE_NAME,
  buildBullMqJobId,
  closeRedisClientSafely,
  type MessageReminderJobPayload,
} from "@empulz/shared";
import { attachQueueErrorHandler, createBullMqValkeyClient } from "../realtime/valkey.js";

export const DEFAULT_REMINDER_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: {
    type: "exponential",
    delay: 2_000,
  },
  removeOnComplete: true,
  removeOnFail: 100,
};

export interface ReminderDispatcher {
  enqueueDelayed(payload: MessageReminderJobPayload, delayMs: number): Promise<string>;
  cancelJob(jobId: string): Promise<void>;
  close?: () => Promise<void>;
}

/**
 * Creates a BullMQ Queue and dispatcher for delayed message reminder jobs.
 */
export function createBullMqReminderDispatcher(valkeyUrl: string): ReminderDispatcher {
  const connection = createBullMqValkeyClient(valkeyUrl);

  const queue = new Queue<MessageReminderJobPayload>(MESSAGE_REMINDER_QUEUE_NAME, {
    connection,
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
    defaultJobOptions: DEFAULT_REMINDER_JOB_OPTIONS,
  });
  attachQueueErrorHandler(queue, MESSAGE_REMINDER_QUEUE_NAME);

  return {
    async enqueueDelayed(payload: MessageReminderJobPayload, delayMs: number): Promise<string> {
      const jobId = buildBullMqJobId("reminder", payload.reminderId);
      const job = await queue.add("message-reminder", payload, {
        jobId,
        delay: Math.max(0, delayMs),
      });
      return job.id ?? jobId;
    },
    async cancelJob(jobId: string): Promise<void> {
      const job = await queue.getJob(jobId);
      if (job) {
        await job.remove();
      }
    },
    async close(): Promise<void> {
      await queue.close();
      await closeRedisClientSafely(connection);
    },
  };
}
