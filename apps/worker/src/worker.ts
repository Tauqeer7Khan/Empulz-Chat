import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { GITHUB_UNFURL_QUEUE_NAME, type GitHubUnfurlJobPayload } from "@empulz/shared";
import { processGitHubUnfurlJob } from "@empulz/api/integrations";

export interface WorkerLogger {
  info?: (obj: unknown, msg?: string) => void;
  warn?: (obj: unknown, msg: string) => void;
  error: (obj: unknown, msg: string) => void;
}

export interface CreateGitHubUnfurlWorkerOptions {
  db: Pool;
  valkey: Pick<Redis, "publish">;
  connection: Redis;
  encryptionKey?: string;
  fetchImpl?: typeof fetch;
  logger?: WorkerLogger;
  concurrency?: number;
  autorun?: boolean;
}

/**
 * Builds the BullMQ worker that processes GitHub link unfurl jobs.
 */
export function createGitHubUnfurlWorker(
  options: CreateGitHubUnfurlWorkerOptions,
): Worker<GitHubUnfurlJobPayload> {
  const worker = new Worker<GitHubUnfurlJobPayload>(
    GITHUB_UNFURL_QUEUE_NAME,
    async (job: Job<GitHubUnfurlJobPayload>) => {
      return processGitHubUnfurlJob(job.data, {
        db: options.db,
        valkey: {
          ping: async () => "PONG",
          publish: (channel, message) => options.valkey.publish(channel, message),
        },
        encryptionKey: options.encryptionKey,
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
      "GitHub unfurl BullMQ job failed",
    );
  });

  return worker;
}
