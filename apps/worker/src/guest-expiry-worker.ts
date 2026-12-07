import { Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { purgeExpiredGuestMemberships } from "@empulz/api/integrations";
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
  const queue = new Queue(GUEST_EXPIRY_QUEUE_NAME, { connection });
  await queue.upsertJobScheduler(
    "hourly-guest-expiry",
    { pattern: "0 * * * *" },
    { name: "revoke_expired_guest_memberships", data: {} },
  );
  return queue;
}

export function createGuestExpiryWorker(options: CreateGuestExpiryWorkerOptions): Worker {
  const worker = new Worker(
    GUEST_EXPIRY_QUEUE_NAME,
    async () => {
      return purgeExpiredGuestMemberships(options.db, options.valkey ?? options.connection);
    },
    {
      connection: options.connection,
      concurrency: 1,
      autorun: options.autorun ?? true,
    },
  );

  worker.on("failed", (job, err) => {
    options.logger?.error({ jobId: job?.id, err }, "Guest membership expiry job failed");
  });

  return worker;
}
