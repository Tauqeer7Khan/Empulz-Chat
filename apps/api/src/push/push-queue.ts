import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import { PUSH_DELIVERY_QUEUE_NAME, type PushNotificationJobPayload } from "@empulz/shared";

export const DEFAULT_PUSH_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: {
    type: "exponential",
    delay: 1_000,
  },
  removeOnComplete: true,
  removeOnFail: 100,
};

export interface PushDispatcher {
  enqueue(payload: PushNotificationJobPayload): Promise<void>;
  close?: () => Promise<void>;
}

/**
 * Creates a BullMQ Queue and dispatcher for outbound Web Push notifications.
 */
export function createBullMqPushDispatcher(valkeyUrl: string): PushDispatcher {
  const connection = new Redis(valkeyUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  });

  const queue = new Queue<PushNotificationJobPayload>(PUSH_DELIVERY_QUEUE_NAME, {
    connection,
    defaultJobOptions: DEFAULT_PUSH_JOB_OPTIONS,
  });

  return {
    async enqueue(payload: PushNotificationJobPayload): Promise<void> {
      await queue.add(payload.type, payload);
    },
    async close(): Promise<void> {
      await queue.close();
      await connection.quit();
    },
  };
}
