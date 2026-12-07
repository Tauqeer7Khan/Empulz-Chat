import { Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { runDailyAnalyticsRollup } from "@empulz/api/integrations";
import type { WorkerLogger } from "./worker.js";

export const ANALYTICS_QUEUE_NAME = "analytics_nightly_rollup";

export interface CreateAnalyticsWorkerOptions {
  db: Pool;
  connection: Redis;
  logger?: WorkerLogger;
  autorun?: boolean;
}

export async function registerAnalyticsRollupCron(connection: Redis): Promise<Queue> {
  const queue = new Queue(ANALYTICS_QUEUE_NAME, { connection });
  await queue.upsertJobScheduler(
    "nightly-analytics-rollup",
    { pattern: "0 1 * * *" },
    { name: "compute_daily_analytics_rollup", data: {} },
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

  worker.on("failed", (job, err) => {
    options.logger?.error({ jobId: job?.id, err }, "Analytics nightly rollup job failed");
  });

  return worker;
}
