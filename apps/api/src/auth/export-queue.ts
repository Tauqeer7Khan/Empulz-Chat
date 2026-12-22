import { Queue, type JobsOptions } from "bullmq";
import {
  BULLMQ_QUEUE_STREAMS_OPTIONS,
  DATA_EXPORT_QUEUE_NAME,
  buildBullMqJobId,
  closeRedisClientSafely,
  type DataExportJobPayload,
} from "@empulz/shared";
import { attachQueueErrorHandler, createBullMqValkeyClient } from "../realtime/valkey.js";

export const DEFAULT_DATA_EXPORT_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: {
    type: "exponential",
    delay: 2_000,
  },
  removeOnComplete: true,
  removeOnFail: 100,
};

export interface DataExportDispatcher {
  enqueue(payload: DataExportJobPayload): Promise<void>;
  close?: () => Promise<void>;
}

/**
 * Creates a BullMQ Queue and dispatcher for background GDPR account data exports.
 */
export function createBullMqDataExportDispatcher(valkeyUrl: string): DataExportDispatcher {
  const connection = createBullMqValkeyClient(valkeyUrl);

  const queue = new Queue<DataExportJobPayload>(DATA_EXPORT_QUEUE_NAME, {
    connection,
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
    defaultJobOptions: DEFAULT_DATA_EXPORT_JOB_OPTIONS,
  });
  attachQueueErrorHandler(queue, DATA_EXPORT_QUEUE_NAME);

  return {
    async enqueue(payload: DataExportJobPayload): Promise<void> {
      await queue.add("account-data-export", payload, {
        jobId: buildBullMqJobId("data-export", payload.jobId),
      });
    },
    async close(): Promise<void> {
      await queue.close();
      await closeRedisClientSafely(connection);
    },
  };
}
