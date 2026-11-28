import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import { EMAIL_DELIVERY_QUEUE_NAME, type EmailDeliveryJobPayload } from "@empulz/shared";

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
  const connection = new Redis(valkeyUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  });

  const queue = new Queue<EmailDeliveryJobPayload>(EMAIL_DELIVERY_QUEUE_NAME, {
    connection,
    defaultJobOptions: DEFAULT_EMAIL_JOB_OPTIONS,
  });

  return {
    async enqueue(payload: EmailDeliveryJobPayload): Promise<void> {
      const jobName = payload.type === "reset_password" ? "reset-password" : "verify-email";
      await queue.add(jobName, payload);
    },
    async close(): Promise<void> {
      await queue.close();
      await connection.quit();
    },
  };
}
