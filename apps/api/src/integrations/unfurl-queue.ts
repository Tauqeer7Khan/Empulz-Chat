import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import { GITHUB_UNFURL_QUEUE_NAME, type GitHubUnfurlJobPayload } from "@empulz/shared";

export const DEFAULT_UNFURL_JOB_OPTIONS: JobsOptions = {
  attempts: 2,
  backoff: {
    type: "exponential",
    delay: 1_000,
  },
  removeOnComplete: true,
  removeOnFail: 100,
};

export interface UnfurlDispatcher {
  enqueue(payload: GitHubUnfurlJobPayload): Promise<void>;
  close?: () => Promise<void>;
}

/**
 * Creates a BullMQ Queue and dispatcher backed by the configured Valkey URL.
 */
export function createBullMqUnfurlDispatcher(valkeyUrl: string): UnfurlDispatcher {
  const connection = new Redis(valkeyUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  });

  const queue = new Queue<GitHubUnfurlJobPayload>(GITHUB_UNFURL_QUEUE_NAME, {
    connection,
    defaultJobOptions: DEFAULT_UNFURL_JOB_OPTIONS,
  });

  return {
    async enqueue(payload: GitHubUnfurlJobPayload): Promise<void> {
      await queue.add(GITHUB_UNFURL_QUEUE_NAME, payload, {
        jobId: `unfurl-${payload.messageId}`,
      });
    },
    async close(): Promise<void> {
      await queue.close();
      await connection.quit();
    },
  };
}
