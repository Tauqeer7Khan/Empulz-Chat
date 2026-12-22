import { Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { BULLMQ_QUEUE_STREAMS_OPTIONS, MAINTENANCE_JOB_RETENTION } from "@empulz/shared";
import { runDailyAnalyticsRollup } from "@empulz/api/integrations";
import { attachQueueErrorHandler, attachWorkerHandlers } from "./bullmq.js";
import type { WorkerLogger } from "./worker.js";

export const ANALYTICS_QUEUE_NAME = "analytics_nightly_rollup";

export interface CreateAnalyticsWorkerOptions {
  db: Pool;
  connection: Redis;
  logger?: WorkerLogger;
  autorun?: boolean;
}

export async function registerAnalyticsRollupCron(connection: Redis): Promise<Queue> {
  const queue = new Queue(ANALYTICS_QUEUE_NAME, {
    connection,
    defaultJobOptions: { ...MAINTENANCE_JOB_RETENTION },
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
  });
  attachQueueErrorHandler(queue, ANALYTICS_QUEUE_NAME);
  await queue.upsertJobScheduler(
    "nightly-analytics-rollup",
    { pattern: "0 1 * * *" },
    {
      name: "compute_daily_analytics_rollup",
      data: {},
      opts: { ...MAINTENANCE_JOB_RETENTION },
    },
  );
  return queue;
}

export function createAnalyticsRollupWorker(options: CreateAnalyticsWorkerOptions): Worker {
  const worker = new Worker(
    ANALYTICS_QUEUE_NAME,
    async (job) => {
      const targetDate =
        typeof (job.data as { targetDate?: unknown } | undefined)?.targetDate === "string"
          ? (job.data as { targetDate: string }).targetDate
          : undefined;
      return runDailyAnalyticsRollup(options.db, targetDate);
    },
    {
      connection: options.connection,
      concurrency: 1,
      autorun: options.autorun ?? true,
    },
  );

  attachWorkerHandlers(worker, ANALYTICS_QUEUE_NAME, options.logger);

  return worker;
}
