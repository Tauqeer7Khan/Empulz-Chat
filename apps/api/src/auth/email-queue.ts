import { Queue, type JobsOptions } from "bullmq";
import {
  BULLMQ_QUEUE_STREAMS_OPTIONS,
  EMAIL_DELIVERY_QUEUE_NAME,
  closeRedisClientSafely,
  type EmailDeliveryJobPayload,
} from "@empulz/shared";
import { attachQueueErrorHandler, createBullMqValkeyClient } from "../realtime/valkey.js";

export const DEFAULT_EMAIL_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: {
    type: "exponential",
    delay: 1_000,
  },
  removeOnComplete: true,
  removeOnFail: 100,
};

export interface EmailDispatcher {
  enqueue(payload: EmailDeliveryJobPayload): Promise<void>;
  close?: () => Promise<void>;
}

/**
 * Creates a BullMQ Queue and dispatcher for outbound transactional emails.
 */
export function createBullMqEmailDispatcher(valkeyUrl: string): EmailDispatcher {
  const connection = createBullMqValkeyClient(valkeyUrl);

  const queue = new Queue<EmailDeliveryJobPayload>(EMAIL_DELIVERY_QUEUE_NAME, {
    connection,
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
    defaultJobOptions: DEFAULT_EMAIL_JOB_OPTIONS,
  });
  attachQueueErrorHandler(queue, EMAIL_DELIVERY_QUEUE_NAME);

  return {
    async enqueue(payload: EmailDeliveryJobPayload): Promise<void> {
      const jobName = payload.type === "reset_password" ? "reset-password" : "verify-email";
      await queue.add(jobName, payload);
    },
    async close(): Promise<void> {
      await queue.close();
      await closeRedisClientSafely(connection);
    },
  };
}
