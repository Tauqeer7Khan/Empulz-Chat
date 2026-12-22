import { Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { BULLMQ_QUEUE_STREAMS_OPTIONS, HIGH_FREQUENCY_JOB_RETENTION } from "@empulz/shared";
import { processCalendarEarlyReminders } from "@empulz/api/integrations";
import {
  BULLMQ_LOW_OVERHEAD_WORKER_OPTIONS,
  attachQueueErrorHandler,
  attachWorkerHandlers,
} from "./bullmq.js";
import type { WorkerLogger } from "./worker.js";

export const CALENDAR_EARLY_REMINDERS_QUEUE_NAME = "calendar_early_reminders";

export interface CreateCalendarReminderWorkerOptions {
  db: Pool;
  valkey: Pick<Redis, "publish">;
  connection: Redis;
  logger?: WorkerLogger;
  autorun?: boolean;
}

export async function registerCalendarReminderCron(connection: Redis): Promise<Queue> {
  const queue = new Queue(CALENDAR_EARLY_REMINDERS_QUEUE_NAME, {
    connection,
    defaultJobOptions: { ...HIGH_FREQUENCY_JOB_RETENTION },
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
  });
  attachQueueErrorHandler(queue, CALENDAR_EARLY_REMINDERS_QUEUE_NAME);
  await queue.upsertJobScheduler(
    "calendar-early-reminders-cron",
    { pattern: "* * * * *" },
    {
      name: CALENDAR_EARLY_REMINDERS_QUEUE_NAME,
      data: {},
      opts: { ...HIGH_FREQUENCY_JOB_RETENTION },
    },
  );
  return queue;
}

export function createCalendarReminderWorker(options: CreateCalendarReminderWorkerOptions): Worker {
  const worker = new Worker(
    CALENDAR_EARLY_REMINDERS_QUEUE_NAME,
    async () => {
      return processCalendarEarlyReminders(options.db, options.valkey);
    },
    {
      ...BULLMQ_LOW_OVERHEAD_WORKER_OPTIONS,
      connection: options.connection,
      concurrency: 1,
      autorun: options.autorun ?? true,
    },
  );

  attachWorkerHandlers(worker, CALENDAR_EARLY_REMINDERS_QUEUE_NAME, options.logger);

  return worker;
}
