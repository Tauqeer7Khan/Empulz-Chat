import { Queue, type JobsOptions } from "bullmq";
import {
  BULLMQ_QUEUE_STREAMS_OPTIONS,
  PUSH_DELIVERY_QUEUE_NAME,
  closeRedisClientSafely,
  type PushNotificationJobPayload,
} from "@empulz/shared";
import { attachQueueErrorHandler, createBullMqValkeyClient } from "../realtime/valkey.js";

export const DEFAULT_PUSH_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: {
    type: "exponential",
    delay: 1_000,
  },
  removeOnComplete: true,
  removeOnFail: 100,
};

export interface PushEnqueueOptions {
  delayMs?: number;
  jobId?: string;
}

export interface PushDispatcher {
  enqueue(payload: PushNotificationJobPayload, options?: PushEnqueueOptions): Promise<void>;
  close?: () => Promise<void>;
}

/**
 * Creates a BullMQ Queue and dispatcher for outbound Web Push notifications.
 */
export function createBullMqPushDispatcher(valkeyUrl: string): PushDispatcher {
  const connection = createBullMqValkeyClient(valkeyUrl);

  const queue = new Queue<PushNotificationJobPayload>(PUSH_DELIVERY_QUEUE_NAME, {
    connection,
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
    defaultJobOptions: DEFAULT_PUSH_JOB_OPTIONS,
  });
  attachQueueErrorHandler(queue, PUSH_DELIVERY_QUEUE_NAME);

  return {
    async enqueue(
      payload: PushNotificationJobPayload,
      options?: PushEnqueueOptions,
    ): Promise<void> {
      await queue.add(payload.type, payload, {
        ...(options?.delayMs && options.delayMs > 0 ? { delay: options.delayMs } : {}),
        ...(options?.jobId ? { jobId: options.jobId } : {}),
      });
    },
    async close(): Promise<void> {
      await queue.close();
      await closeRedisClientSafely(connection);
    },
  };
}
