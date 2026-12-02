import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { SCHEDULED_MESSAGE_QUEUE_NAME, type ScheduledMessageJobPayload } from "@empulz/shared";
import { processScheduledMessageJob } from "@empulz/api/integrations";
import { BULLMQ_LOW_OVERHEAD_WORKER_OPTIONS } from "./bullmq.js";
import type { WorkerLogger } from "./worker.js";

export interface CreateScheduledMessageWorkerOptions {
  db: Pool;
  valkey: Pick<Redis, "publish">;
  connection: Redis;
  logger?: WorkerLogger;
  concurrency?: number;
  autorun?: boolean;
}

export function createScheduledMessageWorker(
  options: CreateScheduledMessageWorkerOptions,
): Worker<ScheduledMessageJobPayload> {
  const worker = new Worker<ScheduledMessageJobPayload>(
    SCHEDULED_MESSAGE_QUEUE_NAME,
    async (job: Job<ScheduledMessageJobPayload>) => {
      return processScheduledMessageJob(options.db, options.valkey, job.data);
    },
    {
      ...BULLMQ_LOW_OVERHEAD_WORKER_OPTIONS,
      connection: options.connection,
      concurrency: options.concurrency ?? 4,
      autorun: options.autorun ?? true,
    },
  );

  worker.on("failed", (job, err) => {
    options.logger?.error(
      {
        jobId: job?.id,
        scheduledMessageId: job?.data?.scheduledMessageId,
        err,
      },
      "Scheduled message job failed",
    );
  });

  return worker;
}
