import { Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { BULLMQ_QUEUE_STREAMS_OPTIONS, HIGH_FREQUENCY_JOB_RETENTION } from "@empulz/shared";
import { processCalendarDailyDigests } from "@empulz/api/integrations";
import {
  BULLMQ_LOW_OVERHEAD_WORKER_OPTIONS,
  attachQueueErrorHandler,
  attachWorkerHandlers,
} from "./bullmq.js";
import type { WorkerLogger } from "./worker.js";

export const CALENDAR_DAILY_DIGEST_QUEUE_NAME = "calendar_daily_digest";

export interface CreateCalendarDigestWorkerOptions {
  db: Pool;
  valkey: Pick<Redis, "publish">;
  connection: Redis;
  logger?: WorkerLogger;
  autorun?: boolean;
}

export async function registerCalendarDigestCron(connection: Redis): Promise<Queue> {
  const queue = new Queue(CALENDAR_DAILY_DIGEST_QUEUE_NAME, {
    connection,
    defaultJobOptions: { ...HIGH_FREQUENCY_JOB_RETENTION },
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
  });
  attachQueueErrorHandler(queue, CALENDAR_DAILY_DIGEST_QUEUE_NAME);
  await queue.upsertJobScheduler(
    "calendar-daily-digest-cron",
    { pattern: "*/15 * * * *" },
    {
      name: CALENDAR_DAILY_DIGEST_QUEUE_NAME,
      data: {},
      opts: { ...HIGH_FREQUENCY_JOB_RETENTION },
    },
  );
  return queue;
}

export function createCalendarDigestWorker(options: CreateCalendarDigestWorkerOptions): Worker {
  const worker = new Worker(
    CALENDAR_DAILY_DIGEST_QUEUE_NAME,
    async () => {
      return processCalendarDailyDigests(options.db, options.valkey);
    },
    {
      ...BULLMQ_LOW_OVERHEAD_WORKER_OPTIONS,
      connection: options.connection,
      concurrency: 1,
      autorun: options.autorun ?? true,
    },
  );

  attachWorkerHandlers(worker, CALENDAR_DAILY_DIGEST_QUEUE_NAME, options.logger);

  return worker;
}
