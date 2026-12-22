import { Queue, type JobsOptions } from "bullmq";
import {
  BULLMQ_QUEUE_STREAMS_OPTIONS,
  MEDIA_PROCESSING_QUEUE_NAME,
  closeRedisClientSafely,
  type MediaProcessingJobPayload,
} from "@empulz/shared";
import { attachQueueErrorHandler, createBullMqValkeyClient } from "../realtime/valkey.js";

export const DEFAULT_MEDIA_JOB_OPTIONS: JobsOptions = {
  attempts: 2,
  backoff: {
    type: "exponential",
    delay: 1_000,
  },
  removeOnComplete: true,
  removeOnFail: 100,
};

export interface MediaDispatcher {
  enqueue(payload: MediaProcessingJobPayload): Promise<void>;
  close?: () => Promise<void>;
}

/**
 * Creates a BullMQ Queue and dispatcher for attachment media processing (EXIF strip, WebP thumb, AV scan).
 */
export function createBullMqMediaDispatcher(valkeyUrl: string): MediaDispatcher {
  const connection = createBullMqValkeyClient(valkeyUrl);

  const queue = new Queue<MediaProcessingJobPayload>(MEDIA_PROCESSING_QUEUE_NAME, {
    connection,
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
    defaultJobOptions: DEFAULT_MEDIA_JOB_OPTIONS,
  });
  attachQueueErrorHandler(queue, MEDIA_PROCESSING_QUEUE_NAME);

  return {
    async enqueue(payload: MediaProcessingJobPayload): Promise<void> {
      await queue.add(MEDIA_PROCESSING_QUEUE_NAME, payload, {
        jobId: `media-${payload.attachmentId}`,
      });
    },
    async close(): Promise<void> {
      await queue.close();
      await closeRedisClientSafely(connection);
    },
  };
}
