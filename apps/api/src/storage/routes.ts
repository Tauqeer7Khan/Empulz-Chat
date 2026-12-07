import crypto from "node:crypto";
import path from "node:path";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import type { Redis } from "ioredis";
import { type AttachmentDto, presignAttachmentSchema, z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember, replyIfTimedOut } from "../authz/index.js";
import { withTenantContext } from "../security/rls-context.js";
import {
  attachmentDtoSchema,
  attachmentParamSchema,
  genericOkSchema,
  openApiDoc,
  storageFileParamSchema,
  storageUploadParamSchema,
  workspaceIdParamSchema,
} from "../openapi.js";
import {
  buildAttachmentUrl,
  createStorageService,
  createSafeStorageKey,
  StorageEmptyPayloadError,
  StoragePayloadTooLargeError,
} from "./storage-service.js";
import type { Readable } from "node:stream";

function parseUuidParam(value: string | undefined): string | null {
  if (!value || !z.string().uuid().safeParse(value).success) {
    return null;
  }
  return value;
}

function sanitizeHeaderFilename(fileName: string): string {
  const base = path.basename(fileName).replace(/["\r\n\\]/g, "_");
  return base || "download";
}

export const storageRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;
  const valkey = deps.valkey as unknown as Redis;

  const storageService =
    deps.storageService ??
    createStorageService({
      config,
      storageDir: deps.storageDir,
      valkey,
    });

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // POST /workspaces/:workspaceId/attachments/presign
  fastify.post(
    "/workspaces/:workspaceId/attachments/presign",
    {
      ...openApiDoc({
        tags: ["Attachments"],
        summary: "Create presigned direct upload URL for an attachment",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: presignAttachmentSchema,
        response: {
          201: z.object({
            data: z.object({
              uploadUrl: z.string(),
              attachmentId: z.string().uuid(),
              storageKey: z.string(),
            }),
          }),
        },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      if (replyIfTimedOut(request, reply)) return;
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const body = presignAttachmentSchema.parse(request.body);

      const storageKey = createSafeStorageKey(workspaceId, crypto.randomUUID(), body.fileName);

      const inserted = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{ id: string }>(
            `INSERT INTO attachments (
               workspace_id, uploader_id, file_name, file_size, mime_type, storage_key, status
             ) VALUES ($1, $2, $3, $4, $5, $6, 'pending')
             RETURNING id`,
            [
              workspaceId,
              principal.userId,
              body.fileName,
              body.fileSize,
              body.mimeType,
              storageKey,
            ],
          );
          return res.rows[0]!;
        },
      );

      const { uploadUrl } = await storageService.createUploadPresignedUrl({
        attachmentId: inserted.id,
        workspaceId,
        uploaderId: principal.userId,
        storageKey,
        fileName: body.fileName,
        fileSize: body.fileSize,
        mimeType: body.mimeType,
      });

      return reply.status(201).send({
        data: {
          uploadUrl,
          attachmentId: inserted.id,
          storageKey,
        },
      });
    },
  );

  // POST /workspaces/:workspaceId/attachments/:attachmentId/complete
  fastify.post(
    "/workspaces/:workspaceId/attachments/:attachmentId/complete",
    {
      ...openApiDoc({
        tags: ["Attachments"],
        summary: "Finalize uploaded attachment and mark it ready",
        bearerAuth: true,
        params: attachmentParamSchema,
        response: {
          200: z.object({ data: z.object({ attachment: attachmentDtoSchema }) }),
        },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      if (replyIfTimedOut(request, reply)) return;
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const attachmentId = parseUuidParam(
        (request.params as { attachmentId?: string }).attachmentId,
      );
      if (!attachmentId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Attachment not found", requestId: request.id },
        });
      }

      const existing = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{
            id: string;
            uploader_id: string;
            file_name: string;
            file_size: number;
            mime_type: string;
            storage_key: string;
            status: "pending" | "ready";
            created_at: Date;
          }>(
            `SELECT id, uploader_id, file_name, file_size, mime_type, storage_key, status, created_at
             FROM attachments
             WHERE id = $1 AND workspace_id = $2`,
            [attachmentId, workspaceId],
          );
          return res.rows[0] ?? null;
        },
      );

      if (!existing || existing.uploader_id !== principal.userId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Attachment not found", requestId: request.id },
        });
      }

      const existsOnDisk = await storageService.fileExists(existing.storage_key);
      if (!existsOnDisk) {
        return reply.status(400).send({
          error: {
            code: "ATTACHMENT_NOT_UPLOADED",
            message: "Attachment file has not been uploaded to storage yet",
            requestId: request.id,
          },
        });
      }

      const completed = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{
            id: string;
            file_name: string;
            file_size: number;
            mime_type: string;
            storage_key: string;
            thumbnail_storage_key: string | null;
            width: number | null;
            height: number | null;
            quarantine_status: "pending" | "clean" | "infected";
            created_at: Date;
          }>(
            `UPDATE attachments
             SET status = 'ready'
             WHERE id = $1 AND workspace_id = $2 AND uploader_id = $3
             RETURNING id, file_name, file_size, mime_type, storage_key, thumbnail_storage_key, width, height, quarantine_status, created_at`,
            [attachmentId, workspaceId, principal.userId],
          );
          return res.rows[0]!;
        },
      );

      if (deps.mediaDispatcher) {
        try {
          await deps.mediaDispatcher.enqueue({
            attachmentId: completed.id,
            workspaceId,
            storageKey: completed.storage_key,
            mimeType: completed.mime_type,
          });
        } catch (err) {
          request.log.warn(
            { err, attachmentId: completed.id },
            "Failed to enqueue media processing job",
          );
        }
      }

      const dto: AttachmentDto = {
        id: completed.id,
        fileName: completed.file_name,
        fileSize: completed.file_size,
        mimeType: completed.mime_type,
        url: buildAttachmentUrl(completed.storage_key),
        thumbnailUrl: completed.thumbnail_storage_key
          ? buildAttachmentUrl(completed.thumbnail_storage_key)
          : null,
        width: completed.width,
        height: completed.height,
        quarantineStatus: completed.quarantine_status,
        createdAt: completed.created_at,
      };

      return reply.status(200).send({ data: { attachment: dto } });
    },
  );

  // Encapsulated streaming PUT plugin so Fastify never buffers upload payloads into memory
  await fastify.register(async (uploadScope) => {
    uploadScope.addContentTypeParser("*", (_req, payload, done) => {
      done(null, payload);
    });

    uploadScope.put(
      "/storage/upload/:uploadToken",
      openApiDoc({
        tags: ["Attachments"],
        summary: "Stream file payload directly to presigned storage target",
        params: storageUploadParamSchema,
        response: {
          200: z.object({
            data: z.object({
              storageKey: z.string(),
              bytesWritten: z.number().int(),
            }),
          }),
        },
      }),
      async (request, reply) => {
        const uploadToken = (request.params as { uploadToken?: string }).uploadToken ?? "";
        const tokenPayload = await storageService.consumeUploadToken(uploadToken);
        if (!tokenPayload) {
          // Drain stream cleanly before responding
          (request.body as Readable | undefined)?.resume?.();
          return reply.status(404).send({
            error: {
              code: "INVALID_UPLOAD_TOKEN",
              message: "Upload token is invalid or expired",
              requestId: request.id,
            },
          });
        }

        const stream = request.body as Readable;
        try {
          const { bytesWritten } = await storageService.writeUploadStream(tokenPayload, stream);
          return reply.status(200).send({
            data: {
              storageKey: tokenPayload.storageKey,
              bytesWritten,
            },
          });
        } catch (err) {
          if (err instanceof StoragePayloadTooLargeError) {
            return reply.status(413).send({
              error: { code: err.code, message: err.message, requestId: request.id },
            });
          }
          if (err instanceof StorageEmptyPayloadError) {
            return reply.status(400).send({
              error: { code: err.code, message: err.message, requestId: request.id },
            });
          }
          throw err;
        }
      },
    );
  });

  // GET /storage/files/:storageKey
  fastify.get(
    "/storage/files/:storageKey",
    openApiDoc({
      tags: ["Attachments"],
      summary: "Stream stored attachment file",
      params: storageFileParamSchema,
      response: { 200: genericOkSchema },
    }),
    async (request, reply) => {
      const rawKey = (request.params as { storageKey?: string }).storageKey ?? "";
      let decodedKey: string;
      try {
        decodedKey = decodeURIComponent(rawKey);
      } catch {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "File not found", requestId: request.id },
        });
      }

      if (decodedKey.startsWith("export--")) {
        const exportRes = await db.query(
          `SELECT id FROM data_export_jobs
           WHERE storage_key = $1
             AND status = 'completed'
             AND expires_at IS NOT NULL
             AND expires_at > now()
           LIMIT 1`,
          [decodedKey],
        );
        if (!exportRes.rows || exportRes.rows.length === 0) {
          return reply.status(404).send({
            error: {
              code: "NOT_FOUND",
              message: "Data export file not found or expired",
              requestId: request.id,
            },
          });
        }
      } else if (decodedKey.startsWith("ws-export--")) {
        const exportWorkspaceId = decodedKey.split("--")[1];
        const validWorkspaceId =
          exportWorkspaceId && z.string().uuid().safeParse(exportWorkspaceId).success
            ? exportWorkspaceId
            : null;
        if (!validWorkspaceId) {
          return reply.status(404).send({
            error: {
              code: "NOT_FOUND",
              message: "Workspace export file not found or expired",
              requestId: request.id,
            },
          });
        }
        const wsExportFound = await withTenantContext(
          pool,
          { workspaceId: validWorkspaceId },
          async (_tx, client) => {
            const wsExportRes = await client.query<{ id: string }>(
              `SELECT id FROM workspace_exports
               WHERE storage_key = $1
                 AND workspace_id = $2
                 AND status = 'completed'
                 AND expires_at > now()
               LIMIT 1`,
              [decodedKey, validWorkspaceId],
            );
            return wsExportRes.rows.length > 0;
          },
        );
        if (!wsExportFound) {
          return reply.status(404).send({
            error: {
              code: "NOT_FOUND",
              message: "Workspace export file not found or expired",
              requestId: request.id,
            },
          });
        }
      }

      if (!decodedKey.startsWith("export--") && !decodedKey.startsWith("ws-export--")) {
        const prefixWorkspaceId = decodedKey.split("--")[0];
        if (prefixWorkspaceId && z.string().uuid().safeParse(prefixWorkspaceId).success) {
          const quarantined = await withTenantContext(
            pool,
            { workspaceId: prefixWorkspaceId },
            async (_tx, client) => {
              const res = await client.query<{ quarantine_status: string }>(
                `SELECT quarantine_status
                 FROM attachments
                 WHERE (storage_key = $1 OR thumbnail_storage_key = $1)
                   AND workspace_id = $2
                 LIMIT 1`,
                [decodedKey, prefixWorkspaceId],
              );
              return res.rows[0]?.quarantine_status === "infected";
            },
          );
          if (quarantined) {
            return reply.status(403).send({
              error: {
                code: "ATTACHMENT_INFECTED",
                message: "Attachment has been quarantined and cannot be served",
                requestId: request.id,
              },
            });
          }
        }
      }

      if (storageService.driver === "s3") {
        const exists = await storageService.fileExists(decodedKey);
        if (!exists) {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "File not found", requestId: request.id },
          });
        }
        const presignedUrl = await storageService.createDownloadPresignedUrl(decodedKey);
        if (!presignedUrl) {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "File not found", requestId: request.id },
          });
        }
        return reply.redirect(presignedUrl, 302);
      }

      const download = await storageService.openDownload(decodedKey);
      if (!download) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "File not found", requestId: request.id },
        });
      }

      const safeFileName = sanitizeHeaderFilename(download.fileName);
      const disposition =
        download.mimeType === "application/zip" || decodedKey.startsWith("export--")
          ? "attachment"
          : "inline";

      reply.header("Content-Type", download.mimeType);
      reply.header("Content-Length", String(download.size));
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("Content-Disposition", `${disposition}; filename="${safeFileName}"`);
      reply.header("Cache-Control", "private, max-age=3600");

      return reply.send(download.stream);
    },
  );
};
