import { Queue, type JobsOptions } from "bullmq";
import { attachQueueErrorHandler, createBullMqValkeyClient } from "../realtime/valkey.js";
import {
  BULLMQ_QUEUE_STREAMS_OPTIONS,
  GDRIVE_UNFURL_QUEUE_NAME,
  GENERIC_UNFURL_QUEUE_NAME,
  GITHUB_UNFURL_QUEUE_NAME,
  closeRedisClientSafely,
  type GDriveUnfurlJobPayload,
  type GenericUnfurlJobPayload,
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
  enqueueGeneric?: (payload: GenericUnfurlJobPayload) => Promise<void>;
  close?: () => Promise<void>;
}

/**
 * Creates BullMQ Queues and dispatchers for GitHub & Google Drive link unfurls backed by Valkey.
 */
export function createBullMqUnfurlDispatcher(valkeyUrl: string): UnfurlDispatcher {
  const connection = createBullMqValkeyClient(valkeyUrl);

  const githubQueue = new Queue<GitHubUnfurlJobPayload>(GITHUB_UNFURL_QUEUE_NAME, {
    connection,
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
    defaultJobOptions: DEFAULT_UNFURL_JOB_OPTIONS,
  });
  attachQueueErrorHandler(githubQueue, GITHUB_UNFURL_QUEUE_NAME);

  const gdriveQueue = new Queue<GDriveUnfurlJobPayload>(GDRIVE_UNFURL_QUEUE_NAME, {
    connection,
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
    defaultJobOptions: DEFAULT_UNFURL_JOB_OPTIONS,
  });
  attachQueueErrorHandler(gdriveQueue, GDRIVE_UNFURL_QUEUE_NAME);

  const genericQueue = new Queue<GenericUnfurlJobPayload>(GENERIC_UNFURL_QUEUE_NAME, {
    connection,
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
    defaultJobOptions: DEFAULT_UNFURL_JOB_OPTIONS,
  });
  attachQueueErrorHandler(genericQueue, GENERIC_UNFURL_QUEUE_NAME);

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
    async enqueueGeneric(payload: GenericUnfurlJobPayload): Promise<void> {
      await genericQueue.add(GENERIC_UNFURL_QUEUE_NAME, payload, {
        jobId: `generic-unfurl-${payload.messageId}`,
      });
    },
    async close(): Promise<void> {
      await Promise.all([githubQueue.close(), gdriveQueue.close(), genericQueue.close()]);
      await closeRedisClientSafely(connection);
    },
  };
}
