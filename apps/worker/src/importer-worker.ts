import { Worker } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import {
  IMPORTER_QUEUE_NAME,
  processWorkspaceImport,
  type StorageService,
} from "@empulz/api/integrations";
import { attachWorkerHandlers } from "./bullmq.js";
import type { WorkerLogger } from "./worker.js";

export { IMPORTER_QUEUE_NAME };

export interface CreateWorkspaceImporterWorkerOptions {
  db: Pool;
  valkey: Pick<Redis, "get" | "set" | "getdel" | "eval">;
  connection: Redis;
  storageService?: StorageService;
  logger?: WorkerLogger;
  concurrency?: number;
  autorun?: boolean;
}

export function createWorkspaceImporterWorker(
  options: CreateWorkspaceImporterWorkerOptions,
): Worker {
  const worker = new Worker(
    IMPORTER_QUEUE_NAME,
    async (job) => {
      const data = job.data as { jobId: string; workspaceId?: string };
      return processWorkspaceImport(options.db, options.valkey, data.jobId, {
        workspaceId: data.workspaceId,
        storageService: options.storageService,
      });
    },
    {
      connection: options.connection,
      concurrency: options.concurrency ?? 1,
      autorun: options.autorun ?? true,
    },
  );

  attachWorkerHandlers(worker, IMPORTER_QUEUE_NAME, options.logger);

  return worker;
}
