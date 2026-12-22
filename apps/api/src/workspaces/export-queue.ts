import { Queue, type JobsOptions } from "bullmq";
import {
  BULLMQ_QUEUE_STREAMS_OPTIONS,
  WORKSPACE_EXPORT_QUEUE_NAME,
  closeRedisClientSafely,
  type WorkspaceExportJobPayload,
} from "@empulz/shared";
import { attachQueueErrorHandler, createBullMqValkeyClient } from "../realtime/valkey.js";

export const DEFAULT_WORKSPACE_EXPORT_JOB_OPTIONS: JobsOptions = {
  attempts: 2,
  backoff: {
    type: "exponential",
    delay: 2_000,
  },
  removeOnComplete: true,
  removeOnFail: 50,
};

export interface WorkspaceExportDispatcher {
  enqueue(payload: WorkspaceExportJobPayload): Promise<void>;
  close?: () => Promise<void>;
}

export function createBullMqWorkspaceExportDispatcher(
  valkeyUrl: string,
): WorkspaceExportDispatcher {
  const connection = createBullMqValkeyClient(valkeyUrl);

  const queue = new Queue<WorkspaceExportJobPayload>(WORKSPACE_EXPORT_QUEUE_NAME, {
    connection,
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
    defaultJobOptions: DEFAULT_WORKSPACE_EXPORT_JOB_OPTIONS,
  });
  attachQueueErrorHandler(queue, WORKSPACE_EXPORT_QUEUE_NAME);

  return {
    async enqueue(payload: WorkspaceExportJobPayload): Promise<void> {
      await queue.add(WORKSPACE_EXPORT_QUEUE_NAME, payload, {
        jobId: `ws-export-${payload.exportId}`,
      });
    },
    async close(): Promise<void> {
      await queue.close();
      await closeRedisClientSafely(connection);
    },
  };
}
