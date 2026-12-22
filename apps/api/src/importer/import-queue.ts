import { Queue, type JobsOptions } from "bullmq";
import { BULLMQ_QUEUE_STREAMS_OPTIONS, closeRedisClientSafely } from "@empulz/shared";
import { attachQueueErrorHandler, createBullMqValkeyClient } from "../realtime/valkey.js";
import { IMPORTER_QUEUE_NAME } from "./import-service.js";

export const DEFAULT_IMPORTER_JOB_OPTIONS: JobsOptions = {
  attempts: 2,
  backoff: {
    type: "exponential",
    delay: 2_000,
  },
  removeOnComplete: true,
  removeOnFail: 50,
};

export interface ImporterJobPayload {
  jobId: string;
  workspaceId: string;
}

export interface ImporterDispatcher {
  enqueue(payload: ImporterJobPayload): Promise<void>;
  close?: () => Promise<void>;
}

/**
 * Creates a BullMQ Queue and dispatcher for workspace Slack/Pumble import jobs.
 */
export function createBullMqImporterDispatcher(valkeyUrl: string): ImporterDispatcher {
  const connection = createBullMqValkeyClient(valkeyUrl);

  const queue = new Queue<ImporterJobPayload>(IMPORTER_QUEUE_NAME, {
    connection,
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
    defaultJobOptions: DEFAULT_IMPORTER_JOB_OPTIONS,
  });
  attachQueueErrorHandler(queue, IMPORTER_QUEUE_NAME);

  return {
    async enqueue(payload: ImporterJobPayload): Promise<void> {
      await queue.add(IMPORTER_QUEUE_NAME, payload, {
        jobId: `ws-import-${payload.jobId}`,
      });
    },
    async close(): Promise<void> {
      await queue.close();
      await closeRedisClientSafely(connection);
    },
  };
}
