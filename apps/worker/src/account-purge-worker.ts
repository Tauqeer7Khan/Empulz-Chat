import { Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import {
  BULLMQ_QUEUE_STREAMS_OPTIONS,
  MAINTENANCE_JOB_RETENTION,
  PURGE_DELETED_ACCOUNTS_QUEUE_NAME,
} from "@empulz/shared";
import { purgeExpiredDeletedAccounts } from "@empulz/api/integrations";
import { attachQueueErrorHandler, attachWorkerHandlers } from "./bullmq.js";
import type { WorkerLogger } from "./worker.js";

export interface CreateAccountPurgeWorkerOptions {
  db: Pool;
  connection: Redis;
  logger?: WorkerLogger;
  autorun?: boolean;
}

export async function registerAccountPurgeCron(connection: Redis): Promise<Queue> {
  const queue = new Queue(PURGE_DELETED_ACCOUNTS_QUEUE_NAME, {
    connection,
    defaultJobOptions: { ...MAINTENANCE_JOB_RETENTION },
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
  });
  attachQueueErrorHandler(queue, PURGE_DELETED_ACCOUNTS_QUEUE_NAME);
  await queue.upsertJobScheduler(
    "daily-account-purge",
    { pattern: "0 2 * * *" },
    { name: "purge_deleted_accounts", data: {}, opts: { ...MAINTENANCE_JOB_RETENTION } },
  );
  return queue;
}

export function createAccountPurgeWorker(options: CreateAccountPurgeWorkerOptions): Worker {
  const worker = new Worker(
    PURGE_DELETED_ACCOUNTS_QUEUE_NAME,
    async () => {
      return purgeExpiredDeletedAccounts(options.db);
    },
    {
      connection: options.connection,
      concurrency: 1,
      autorun: options.autorun ?? true,
    },
  );

  attachWorkerHandlers(worker, PURGE_DELETED_ACCOUNTS_QUEUE_NAME, options.logger);

  return worker;
}
