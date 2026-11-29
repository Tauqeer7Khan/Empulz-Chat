import { Queue, type JobsOptions } from "bullmq";
import { Redis } from "ioredis";
import {
  GDRIVE_UNFURL_QUEUE_NAME,
  GITHUB_UNFURL_QUEUE_NAME,
  type GDriveUnfurlJobPayload,
  type GitHubUnfurlJobPayload,
} from "@empulz/shared";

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
  enqueueGDrive?: (payload: GDriveUnfurlJobPayload) => Promise<void>;
  close?: () => Promise<void>;
}

/**
 * Creates BullMQ Queues and dispatchers for GitHub & Google Drive link unfurls backed by Valkey.
 */
export function createBullMqUnfurlDispatcher(valkeyUrl: string): UnfurlDispatcher {
  const connection = new Redis(valkeyUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  });

  const githubQueue = new Queue<GitHubUnfurlJobPayload>(GITHUB_UNFURL_QUEUE_NAME, {
    connection,
    defaultJobOptions: DEFAULT_UNFURL_JOB_OPTIONS,
  });

  const gdriveQueue = new Queue<GDriveUnfurlJobPayload>(GDRIVE_UNFURL_QUEUE_NAME, {
    connection,
    defaultJobOptions: DEFAULT_UNFURL_JOB_OPTIONS,
  });

  return {
    async enqueue(payload: GitHubUnfurlJobPayload): Promise<void> {
      await githubQueue.add(GITHUB_UNFURL_QUEUE_NAME, payload, {
        jobId: `unfurl-${payload.messageId}`,
      });
    },
    async enqueueGDrive(payload: GDriveUnfurlJobPayload): Promise<void> {
      await gdriveQueue.add(GDRIVE_UNFURL_QUEUE_NAME, payload, {
        jobId: `gdrive-unfurl-${payload.messageId}`,
      });
    },
    async close(): Promise<void> {
      await Promise.all([githubQueue.close(), gdriveQueue.close()]);
      await connection.quit();
    },
  };
}
