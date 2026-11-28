import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import { EMAIL_DELIVERY_QUEUE_NAME, type VerifyEmailJobPayload } from "@empulz/shared";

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
  enqueue(payload: VerifyEmailJobPayload): Promise<void>;
  close?: () => Promise<void>;
}

/**
 * Creates a BullMQ Queue and dispatcher for outbound verification emails.
 */
export function createBullMqEmailDispatcher(valkeyUrl: string): EmailDispatcher {
  const connection = new Redis(valkeyUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  });

  const queue = new Queue<VerifyEmailJobPayload>(EMAIL_DELIVERY_QUEUE_NAME, {
    connection,
    defaultJobOptions: DEFAULT_EMAIL_JOB_OPTIONS,
  });

  return {
    async enqueue(payload: VerifyEmailJobPayload): Promise<void> {
      await queue.add("verify-email", payload);
    },
    async close(): Promise<void> {
      await queue.close();
      await connection.quit();
    },
  };
}
