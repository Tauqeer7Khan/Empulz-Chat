import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { GDRIVE_UNFURL_QUEUE_NAME, type GDriveUnfurlJobPayload } from "@empulz/shared";
import { processGoogleDriveUnfurlJob } from "@empulz/api/integrations";
import type { WorkerLogger } from "./worker.js";

export interface CreateGoogleDriveUnfurlWorkerOptions {
  db: Pool;
  valkey: Pick<Redis, "publish">;
  connection: Redis;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  logger?: WorkerLogger;
  concurrency?: number;
  autorun?: boolean;
}

/**
 * Builds the BullMQ worker that processes `gdrive-unfurl` link preview jobs.
 */
export function createGoogleDriveUnfurlWorker(
  options: CreateGoogleDriveUnfurlWorkerOptions,
): Worker<GDriveUnfurlJobPayload> {
  const worker = new Worker<GDriveUnfurlJobPayload>(
    GDRIVE_UNFURL_QUEUE_NAME,
    async (job: Job<GDriveUnfurlJobPayload>) => {
      return processGoogleDriveUnfurlJob(job.data, {
        db: options.db,
        valkey: {
          ping: async () => "PONG",
          publish: (channel, message) => options.valkey.publish(channel, message),
        },
        apiKey: options.apiKey,
        fetchImpl: options.fetchImpl,
        logger: options.logger,
      });
    },
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 5,
      autorun: options.autorun ?? true,
    },
  );

  worker.on("failed", (job, err) => {
    options.logger?.error(
      { jobId: job?.id, messageId: job?.data?.messageId, err },
      "Google Drive unfurl BullMQ job failed",
    );
  });

  return worker;
}
