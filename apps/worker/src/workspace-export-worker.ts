import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import type * as archiverNS from "archiver";
import { Worker, type Job } from "bullmq";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import {
  WORKSPACE_EXPORT_QUEUE_NAME,
  workspaceExportJobSchema,
  type WorkspaceExportJobPayload,
} from "@empulz/shared";
import {
  collectWorkspaceExportFiles,
  completeWorkspaceExport,
  createStorageService,
  failWorkspaceExport,
  getConfig,
  markWorkspaceExportProcessing,
  type StorageService,
} from "@empulz/api/integrations";
import type { WorkerLogger } from "./worker.js";

export interface CreateWorkspaceExportWorkerOptions {
  db: Pool;
  valkey: Pick<Redis, "set" | "getdel" | "eval">;
  connection: Redis;
  config?: ReturnType<typeof getConfig>;
  storageDir?: string;
  storageService?: StorageService;
  logger?: WorkerLogger;
  concurrency?: number;
  autorun?: boolean;
}

async function buildWorkspaceExportZipBuffer(data: {
  workspace: unknown;
  channels: unknown[];
  messagesByChannel: Record<string, unknown[]>;
}): Promise<Buffer> {
  const require = createRequire(import.meta.url);
  const archiver = require("archiver") as (
    format: "zip",
    options?: archiverNS.ArchiverOptions,
  ) => archiverNS.Archiver;
  return new Promise((resolve, reject) => {
    const archive = archiver("zip", { zlib: { level: 6 } });
    const stream = new PassThrough();
    const chunks: Buffer[] = [];

    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
    archive.on("error", reject);

    archive.pipe(stream);
    archive.append(JSON.stringify(data.workspace, null, 2), { name: "workspace.json" });
    archive.append(JSON.stringify(data.channels, null, 2), { name: "channels.json" });

    for (const [channelId, messages] of Object.entries(data.messagesByChannel)) {
      archive.append(JSON.stringify(messages, null, 2), {
        name: `messages/${channelId}.json`,
      });
    }

    archive.finalize().catch(reject);
  });
}

export async function processWorkspaceExportJob(
  rawPayload: unknown,
  deps: { db: Pool; storageService: StorageService; logger?: WorkerLogger },
): Promise<{ storageKey: string; fileSizeBytes: number }> {
  const parsedPayload = workspaceExportJobSchema.parse(rawPayload);
  const payload = await markWorkspaceExportProcessing(deps.db, parsedPayload);
  try {
    const exportData = await collectWorkspaceExportFiles(deps.db, payload);
    const zipBuffer = await buildWorkspaceExportZipBuffer(exportData);
    return await completeWorkspaceExport(deps.db, deps.storageService, payload, zipBuffer);
  } catch (err) {
    await failWorkspaceExport(deps.db, payload, err);
    throw err;
  }
}

export function createWorkspaceExportWorker(
  options: CreateWorkspaceExportWorkerOptions,
): Worker<WorkspaceExportJobPayload> {
  const storageService =
    options.storageService ??
    createStorageService({
      config: options.config ?? getConfig(),
      storageDir: options.storageDir,
      valkey: options.valkey,
    });

  const worker = new Worker<WorkspaceExportJobPayload>(
    WORKSPACE_EXPORT_QUEUE_NAME,
    async (job: Job<WorkspaceExportJobPayload>) => {
      return processWorkspaceExportJob(job.data, {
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
      {
        jobId: job?.id,
        exportId: job?.data?.exportId,
        workspaceId: job?.data?.workspaceId,
        err,
      },
      "Workspace export job failed",
    );
  });

  return worker;
}
