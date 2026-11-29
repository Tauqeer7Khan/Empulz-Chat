import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { DATA_EXPORT_QUEUE_NAME, type DataExportJobPayload, type ServerEnv } from "@empulz/shared";
import {
  createStorageService,
  processDataExportJob,
  type StorageService,
} from "@empulz/api/integrations";
import type { WorkerLogger } from "./worker.js";

export interface CreateDataExportWorkerOptions {
  db: Pool;
  valkey: Pick<Redis, "set" | "getdel" | "eval">;
  config: ServerEnv;
  connection: Redis;
  storageDir?: string;
  storageService?: StorageService;
  logger?: WorkerLogger;
  concurrency?: number;
  autorun?: boolean;
}

/**
 * Builds the BullMQ worker that processes `data_export` GDPR account export jobs.
 */
export function createDataExportWorker(
  options: CreateDataExportWorkerOptions,
): Worker<DataExportJobPayload> {
  const storageService =
    options.storageService ??
    createStorageService({
      config: options.config,
      storageDir: options.storageDir,
      valkey: options.valkey,
    });

  const worker = new Worker<DataExportJobPayload>(
    DATA_EXPORT_QUEUE_NAME,
    async (job: Job<DataExportJobPayload>) => {
      return processDataExportJob(job.data, {
        db: options.db,
        storageService,
        logger: options.logger,
      });
    },
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 2,
      autorun: options.autorun ?? true,
    },
  );

  worker.on("failed", (job, err) => {
    options.logger?.error(
      { jobId: job?.id, exportJobId: job?.data?.jobId, userId: job?.data?.userId, err },
      "Account data export BullMQ job failed",
    );
  });

  return worker;
}
