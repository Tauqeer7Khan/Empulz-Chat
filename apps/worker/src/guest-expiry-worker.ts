import { Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { BULLMQ_QUEUE_STREAMS_OPTIONS, MAINTENANCE_JOB_RETENTION } from "@empulz/shared";
import { purgeExpiredGuestMemberships } from "@empulz/api/integrations";
import { attachQueueErrorHandler, attachWorkerHandlers } from "./bullmq.js";
import type { WorkerLogger } from "./worker.js";

export const GUEST_EXPIRY_QUEUE_NAME = "guest-membership-expiry";

export interface CreateGuestExpiryWorkerOptions {
  db: Pool;
  connection: Redis;
  valkey?: Pick<Redis, "publish">;
  logger?: WorkerLogger;
  autorun?: boolean;
}

export async function registerGuestExpiryCron(connection: Redis): Promise<Queue> {
  const queue = new Queue(GUEST_EXPIRY_QUEUE_NAME, {
    connection,
    defaultJobOptions: { ...MAINTENANCE_JOB_RETENTION },
    streams: BULLMQ_QUEUE_STREAMS_OPTIONS,
  });
  attachQueueErrorHandler(queue, GUEST_EXPIRY_QUEUE_NAME);
  await queue.upsertJobScheduler(
    "hourly-guest-expiry",
    { pattern: "0 * * * *" },
    {
      name: "revoke_expired_guest_memberships",
      data: {},
      opts: { ...MAINTENANCE_JOB_RETENTION },
    },
  );
  return queue;
}

export function createGuestExpiryWorker(options: CreateGuestExpiryWorkerOptions): Worker {
  const worker = new Worker(
    GUEST_EXPIRY_QUEUE_NAME,
    async () => {
      return purgeExpiredGuestMemberships(options.db, options.valkey);
    },
    {
      connection: options.connection,
      concurrency: 1,
      autorun: options.autorun ?? true,
    },
  );

  attachWorkerHandlers(worker, GUEST_EXPIRY_QUEUE_NAME, options.logger);

  return worker;
}
