import { Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { purgeExpiredEphemeralMessages } from "@empulz/api/integrations";
import { attachQueueErrorHandler, attachWorkerHandlers } from "./bullmq.js";
import type { WorkerLogger } from "./worker.js";

export const EPHEMERAL_PURGE_QUEUE_NAME = "ephemeral-message-purge";

export interface CreateEphemeralPurgeWorkerOptions {
  db: Pool;
  connection: Redis;
  logger?: WorkerLogger;
  autorun?: boolean;
}

export async function registerEphemeralPurgeCron(connection: Redis): Promise<Queue> {
  const queue = new Queue(EPHEMERAL_PURGE_QUEUE_NAME, { connection });
  attachQueueErrorHandler(queue, EPHEMERAL_PURGE_QUEUE_NAME);
  await queue.upsertJobScheduler(
    "hourly-ephemeral-purge",
    { pattern: "0 * * * *" },
    { name: "purge_expired_ephemeral_messages", data: {} },
  );
  return queue;
}

export function createEphemeralPurgeWorker(options: CreateEphemeralPurgeWorkerOptions): Worker {
  const worker = new Worker(
    EPHEMERAL_PURGE_QUEUE_NAME,
    async () => {
      return purgeExpiredEphemeralMessages(options.db);
    },
    {
      connection: options.connection,
      concurrency: 1,
      autorun: options.autorun ?? true,
    },
  );

  attachWorkerHandlers(worker, EPHEMERAL_PURGE_QUEUE_NAME, options.logger);

  return worker;
}
