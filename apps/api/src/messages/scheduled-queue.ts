import { Queue } from "bullmq";
import {
  BULLMQ_QUEUE_STREAMS_OPTIONS,
  SCHEDULED_MESSAGE_QUEUE_NAME,
  closeRedisClientSafely,
  type ScheduledMessageJobPayload,
} from "@empulz/shared";
import { attachQueueErrorHandler, createBullMqValkeyClient } from "../realtime/valkey.js";

export interface ScheduledMessageDispatcher {
  enqueue(payload: ScheduledMessageJobPayload, delayMs: number): Promise<void>;
  cancel(scheduledMessageId: string): Promise<void>;
  close?(): Promise<void>;
}

export function createBullMqScheduledMessageDispatcher(
  valkeyUrl: string,
): ScheduledMessageDispatcher {
  const connection = createBullMqValkeyClient(valkeyUrl);

  const queue = new Queue<ScheduledMessageJobPayload>(SCHEDULED_MESSAGE_QUEUE_NAME, {
    connection,
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: "exponential", delay: 2000 },
      removeOnComplete: true,
      removeOnFail: 20,
    },
  });
  attachQueueErrorHandler(queue, SCHEDULED_MESSAGE_QUEUE_NAME);

  return {
    async enqueue(payload, delayMs) {
      await queue.add("send_scheduled_message", payload, {
        jobId: payload.scheduledMessageId,
        delay: Math.max(0, Math.floor(delayMs)),
        attempts: 3,
        backoff: { type: "exponential", delay: 2000 },
        removeOnComplete: true,
        removeOnFail: 20,
      });
    },
    async cancel(scheduledMessageId) {
      const job = await queue.getJob(scheduledMessageId);
      if (job) {
        await job.remove();
      }
    },
    async close() {
      await queue.close();
      await closeRedisClientSafely(connection);
    },
  };
}
