import crypto from "node:crypto";
import multipart from "@fastify/multipart";
import { Queue } from "bullmq";
import type { FastifyPluginAsync } from "fastify";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember, requireRole } from "../authz/index.js";
import { openApiDoc, workspaceIdParamSchema } from "../openapi.js";
import { createBullMqValkeyClient } from "../realtime/valkey.js";
import { withTenantContext } from "../security/rls-context.js";
import { createSafeStorageKey, createStorageService } from "../storage/storage-service.js";
import { IMPORTER_QUEUE_NAME, jobRowToDto, type ImportJobRow } from "./import-service.js";

const sourceTypeSchema = z.enum(["slack", "pumble"]);

const jsonCreateImportJobSchema = z.object({
  sourceType: sourceTypeSchema,
  fileStorageKey: z.string().trim().min(1).max(500),
});

const importJobIdParamSchema = workspaceIdParamSchema.extend({
  jobId: z.string().uuid(),
});

export const importerRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;
  const valkey = deps.valkey as unknown as Redis;
  const storageService = deps.storageService ?? createStorageService({ config, valkey });

  await fastify.register(multipart, {
    limits: {
      fileSize: 50 * 1024 * 1024, // 50 MB max zip archive
      files: 1,
    },
  });

  let queueConn: ReturnType<typeof createBullMqValkeyClient> | null = null;
  let importQueue: Queue | null = null;

  function getImportQueue(): Queue | null {
    if (!config.VALKEY_URL) return null;
    if (!importQueue) {
      queueConn = createBullMqValkeyClient(config.VALKEY_URL);
      importQueue = new Queue(IMPORTER_QUEUE_NAME, {
        connection: queueConn,
        defaultJobOptions: {
          attempts: 2,
          backoff: { type: "exponential", delay: 2_000 },
          removeOnComplete: true,
          removeOnFail: 50,
        },
      });
    }
    return importQueue;
  }

  fastify.addHook("onClose", async () => {
    if (importQueue) {
      await importQueue.close();
      importQueue = null;
    }
    if (queueConn) {
      await queueConn.quit();
      queueConn = null;
    }
  });

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // POST /workspaces/:workspaceId/importer/jobs
  fastify.post(
    "/workspaces/:workspaceId/importer/jobs",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Upload a Slack/Pumble export archive or enqueue an import job",
        bearerAuth: true,
        params: workspaceIdParamSchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      let sourceType: "slack" | "pumble" = "slack";
      let fileStorageKey = "";

      if (request.isMultipart()) {
        let uploadedBuffer: Buffer | null = null;
        let uploadedFilename = "export.zip";
        let rawSourceType: string | undefined;

        for await (const part of request.parts()) {
          if (part.type === "file") {
            uploadedBuffer = await part.toBuffer();
            uploadedFilename = part.filename || "export.zip";
          } else if (part.fieldname === "sourceType" && typeof part.value === "string") {
            rawSourceType = part.value;
          }
        }

        const parsedSource = sourceTypeSchema.safeParse(rawSourceType);
        if (!parsedSource.success) {
          return reply.status(400).send({
            error: {
              code: "VALIDATION_ERROR",
              message: "sourceType must be 'slack' or 'pumble'",
              requestId: request.id,
            },
          });
        }
        if (!uploadedBuffer || uploadedBuffer.length === 0) {
          return reply.status(400).send({
            error: {
              code: "VALIDATION_ERROR",
              message: "A non-empty .zip archive file is required",
              requestId: request.id,
            },
          });
        }

        sourceType = parsedSource.data;
        fileStorageKey = createSafeStorageKey(
          workspaceId,
          `import-${crypto.randomUUID()}`,
          uploadedFilename,
        );

        if (!storageService.writeObject) {
          return reply.status(500).send({
            error: {
              code: "STORAGE_UNAVAILABLE",
              message: "Storage adapter does not support direct object writes",
              requestId: request.id,
            },
          });
        }

        await storageService.writeObject({
          storageKey: fileStorageKey,
          body: uploadedBuffer,
          mimeType: "application/zip",
          fileName: uploadedFilename,
        });
      } else {
        const parsed = jsonCreateImportJobSchema.parse(request.body);
        sourceType = parsed.sourceType;
        fileStorageKey = parsed.fileStorageKey;
      }

      const jobRow = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<ImportJobRow>(
            `INSERT INTO workspace_import_jobs (
               workspace_id, source_type, status, file_storage_key, created_by
             ) VALUES ($1, $2, 'pending', $3, $4)
             RETURNING *`,
            [workspaceId, sourceType, fileStorageKey, principal.userId],
          );
          return res.rows[0]!;
        },
      );

      await valkey.set(`importer:job_ws:${jobRow.id}`, workspaceId, "EX", 86_400);

      try {
        const queue = getImportQueue();
        if (queue) {
          await queue.add(
            IMPORTER_QUEUE_NAME,
            { jobId: jobRow.id, workspaceId },
            { jobId: `ws-import-${jobRow.id}` },
          );
        }
      } catch (err) {
        request.log.warn({ err, jobId: jobRow.id }, "Failed to enqueue workspace import job");
      }

      return reply.status(201).send({ job: jobRowToDto(jobRow) });
    },
  );

  // GET /workspaces/:workspaceId/importer/jobs
  fastify.get(
    "/workspaces/:workspaceId/importer/jobs",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "List workspace import jobs",
        bearerAuth: true,
        params: workspaceIdParamSchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      const jobs = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<ImportJobRow>(
            `SELECT * FROM workspace_import_jobs
             WHERE workspace_id = $1
             ORDER BY created_at DESC
             LIMIT 50`,
            [workspaceId],
          );
          return res.rows.map(jobRowToDto);
        },
      );

      return reply.status(200).send({ jobs });
    },
  );

  // GET /workspaces/:workspaceId/importer/jobs/:jobId
  fastify.get(
    "/workspaces/:workspaceId/importer/jobs/:jobId",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Get status and progress of a specific workspace import job",
        bearerAuth: true,
        params: importJobIdParamSchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const { jobId } = importJobIdParamSchema.parse(request.params);

      const job = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<ImportJobRow>(
            `SELECT * FROM workspace_import_jobs
             WHERE id = $1 AND workspace_id = $2
             LIMIT 1`,
            [jobId, workspaceId],
          );
          return res.rows[0] ? jobRowToDto(res.rows[0]) : null;
        },
      );

      if (!job) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Import job not found", requestId: request.id },
        });
      }

      return reply.status(200).send({ job });
    },
  );
};
