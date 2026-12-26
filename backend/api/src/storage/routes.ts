import crypto from "node:crypto";
import path from "node:path";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import type { Redis } from "ioredis";
import {
  MAX_ATTACHMENT_SIZE_BYTES,
  type AttachmentDto,
  type WorkspaceRole,
  presignAttachmentSchema,
  z,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { FILE_SESSION_COOKIE_NAME, verifyFileCookieToken } from "../auth/cookies.js";
import { verifyAccessToken } from "../auth/jwt.js";
import { createRequireAuth } from "../auth/middleware.js";
import {
  canAccessChannel,
  createRequireWorkspaceMember,
  hasRole,
  replyIfTimedOut,
} from "../authz/index.js";
import { withTenantContext } from "../security/rls-context.js";
import {
  createAvatarImage,
  PROCESSABLE_IMAGE_MIMES,
  processMediaAttachment,
} from "./media-processor.js";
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

const listFilesQuerySchema = z.object({
  type: z.enum(["all", "photos", "videos", "docs", "links"]).default("all"),
  sort: z.enum(["latest", "oldest"]).default("latest"),
  workspaceId: z.string().uuid().optional(),
  mine: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
type ListFilesQuery = z.infer<typeof listFilesQuerySchema>;

interface SharedItemRow {
  id: string;
  message_id: string;
  created_at: Date;
  channel_id: string;
  channel_name: string | null;
  channel_type: "public" | "private" | "dm";
  sender_name: string;
  /** Only for links */
  body: string | null;
  /** The rest only for files */
  file_name: string | null;
  file_size: number | null;
  mime_type: string | null;
  storage_key: string | null;
  thumbnail_storage_key: string | null;
}

// A GIF is sent as its web address on the last line of a message; it is not a link someone shared
const GIF_LAST_LINE = String.raw`https?://\S+\.(gif|webp)(\?\S*)?\s*$`;

function findLinks(body: string): string[] {
  const text = body.replace(new RegExp(GIF_LAST_LINE, "i"), "");
  const found = text.match(/https?:\/\/[^\s<>"'`)\]]+/gi) ?? [];
  return [...new Set(found.map((link) => link.replace(/[.,;:!?*]+$/, "")))];
}

const FILE_TYPE_SQL = {
  all: "TRUE",
  photos: "att.mime_type LIKE 'image/%'",
  videos: "att.mime_type LIKE 'video/%'",
  docs: "att.mime_type NOT LIKE 'image/%' AND att.mime_type NOT LIKE 'video/%'",
};

/** Parameters: workspace, user, only own ones, cursor, limit. */
function sharedItemsSql(type: ListFilesQuery["type"], sort: ListFilesQuery["sort"]): string {
  const isLinks = type === "links";
  const id = isLinks ? "m.id" : "att.id";
  const sender = isLinks ? "m.author_id" : "att.uploader_id";
  return `
    SELECT ${id} AS id, m.id AS message_id,
           c.id AS channel_id, c.name AS channel_name, c.type AS channel_type,
           u.display_name AS sender_name,
           ${
             isLinks
               ? `m.created_at, m.body, NULL AS file_name, NULL AS file_size, NULL AS mime_type,
                  NULL AS storage_key, NULL AS thumbnail_storage_key`
               : `att.created_at, NULL AS body, att.file_name, att.file_size, att.mime_type,
                  att.storage_key, att.thumbnail_storage_key`
           }
    FROM messages m
    ${isLinks ? "" : "INNER JOIN attachments att ON att.message_id = m.id"}
    INNER JOIN channels c ON c.id = m.channel_id
    INNER JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $2
    INNER JOIN users u ON u.id = ${sender}
    WHERE m.workspace_id = $1
      AND m.deleted_at IS NULL
      -- One-time and disappearing messages must not leave their contents behind in this list
      AND NOT m.is_one_time_view
      AND m.ephemeral_expires_at IS NULL
      AND ($3::boolean IS FALSE OR ${sender} = $2)
      AND ($4::uuid IS NULL OR ${id} ${sort === "latest" ? "<" : ">"} $4)
      AND ${
        isLinks
          ? `m.kind = 'user' AND regexp_replace(m.body, '${GIF_LAST_LINE}', '', 'i') ~* 'https?://[^[:space:]]'`
          : `att.status = 'ready' AND att.quarantine_status <> 'infected' AND ${FILE_TYPE_SQL[type]}`
      }
    ORDER BY ${id} ${sort === "latest" ? "DESC" : "ASC"}
    LIMIT $5`;
}

function avatarStorageKey(userId: string): string {
  return `avatar--${userId}.webp`;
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

  /** Signed file_session cookie (images can't send a header) or Authorization Bearer token. */
  async function authenticateFileRequest(
    request: FastifyRequest,
  ): Promise<{ userId: string; sessionId: string } | null> {
    let sessionPrincipal: { userId: string; sessionId: string } | null = null;
    const rawFileCookie = request.cookies?.[FILE_SESSION_COOKIE_NAME];
    if (rawFileCookie) {
      sessionPrincipal = verifyFileCookieToken(rawFileCookie, config.JWT_ACCESS_SECRET);
    }
    if (!sessionPrincipal) {
      const authHeader = request.headers.authorization;
      if (authHeader && authHeader.startsWith("Bearer ")) {
        const token = authHeader.slice(7).trim();
        if (token) {
          try {
            const verified = await verifyAccessToken(token, config.JWT_ACCESS_SECRET);
            sessionPrincipal = { userId: verified.userId, sessionId: verified.sessionId };
          } catch {
            sessionPrincipal = null;
          }
        }
      }
    }
    if (!sessionPrincipal) return null;

    const activeSession = await db.query(
      `SELECT id FROM sessions
       WHERE id = $1
         AND user_id = $2
         AND revoked_at IS NULL
         AND expires_at > now()
       LIMIT 1`,
      [sessionPrincipal.sessionId, sessionPrincipal.userId],
    );
    return activeSession.rows && activeSession.rows.length > 0 ? sessionPrincipal : null;
  }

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

  // GET /files: files or links from the caller's channels in all their servers
  fastify.get(
    "/files",
    {
      ...openApiDoc({
        tags: ["Attachments"],
        summary: "List files or links sent in joined channels of all own workspaces",
        bearerAuth: true,
        querystring: listFilesQuerySchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const { userId } = request.principal!;
      const query = listFilesQuerySchema.parse(request.query ?? {});
      const { limit } = query;

      const workspaces = await withTenantContext(pool, { userId }, async (_tx, client) => {
        const res = await client.query<{ id: string; name: string }>(
          `SELECT w.id, w.name
           FROM workspaces w
           INNER JOIN workspace_members wm ON wm.workspace_id = w.id
           WHERE wm.user_id = $1 AND ($2::uuid IS NULL OR w.id = $2)`,
          [userId, query.workspaceId ?? null],
        );
        return res.rows;
      });

      // Row security shows one workspace at a time, so each is asked for a page and those are merged.
      // Ids are UUIDv7: their order is the order in time, in every workspace.
      const rows: Array<SharedItemRow & { workspace: { id: string; name: string } }> = [];
      for (const workspace of workspaces) {
        const found = await withTenantContext(
          pool,
          { workspaceId: workspace.id, userId },
          async (_tx, client) => {
            const res = await client.query<SharedItemRow>(sharedItemsSql(query.type, query.sort), [
              workspace.id,
              userId,
              query.mine,
              query.cursor ?? null,
              limit + 1,
            ]);
            return res.rows;
          },
        );
        rows.push(...found.map((row) => ({ ...row, workspace })));
      }
      const direction = query.sort === "latest" ? -1 : 1;
      rows.sort((a, b) => (a.id < b.id ? -1 : 1) * direction);

      const page = rows.slice(0, limit);
      return reply.status(200).send({
        items: page.map((r) => ({
          id: r.id,
          messageId: r.message_id,
          channelId: r.channel_id,
          channelName: r.channel_type === "dm" ? null : r.channel_name,
          workspaceId: r.workspace.id,
          workspaceName: r.workspace.name,
          senderName: r.sender_name,
          createdAt: r.created_at,
          links: r.body === null ? [] : findLinks(r.body),
          file:
            r.storage_key === null
              ? null
              : {
                  id: r.id,
                  fileName: r.file_name,
                  fileSize: r.file_size,
                  mimeType: r.mime_type,
                  url: buildAttachmentUrl(r.storage_key),
                  thumbnailUrl: r.thumbnail_storage_key
                    ? buildAttachmentUrl(r.thumbnail_storage_key)
                    : null,
                },
        })),
        nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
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

      if (!deps.mediaDispatcher) {
        try {
          const outcome = await processMediaAttachment(
            {
              attachmentId: existing.id,
              workspaceId,
              storageKey: existing.storage_key,
              mimeType: existing.mime_type,
            },
            { db: pool, storageService, logger: request.log },
          );
          if (outcome.quarantineStatus === "infected") {
            return reply.status(422).send({
              error: {
                code: "ATTACHMENT_INFECTED",
                message: "Attachment failed security scan and was quarantined",
                requestId: request.id,
              },
            });
          }
        } catch (err) {
          request.log.warn(
            { err, attachmentId: existing.id },
            "Inline media processing failed; rejecting upload",
          );
          return reply.status(422).send({
            error: {
              code: "IMAGE_PROCESSING_FAILED",
              message: "Image could not be safely processed; upload rejected",
              requestId: request.id,
            },
          });
        }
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

  // POST /me/avatar (the image itself is the body; remove it with PATCH /me { avatarUrl: null })
  await fastify.register(async (avatarScope) => {
    avatarScope.addContentTypeParser(
      [...PROCESSABLE_IMAGE_MIMES],
      { parseAs: "buffer", bodyLimit: MAX_ATTACHMENT_SIZE_BYTES },
      (_req, payload, done) => done(null, payload),
    );

    avatarScope.post(
      "/me/avatar",
      {
        ...openApiDoc({
          tags: ["Auth"],
          summary: "Upload own profile picture (PNG, JPEG or WebP body)",
          bearerAuth: true,
          response: { 200: z.object({ avatarUrl: z.string() }) },
        }),
        bodyLimit: MAX_ATTACHMENT_SIZE_BYTES,
        preHandler: [requireAuth],
      },
      async (request, reply) => {
        const { userId } = request.principal!;
        const image = Buffer.isBuffer(request.body) ? await createAvatarImage(request.body) : null;
        if (!image) {
          return reply.status(422).send({
            error: {
              code: "IMAGE_PROCESSING_FAILED",
              message: "Please choose a PNG, JPG or WebP picture",
              requestId: request.id,
            },
          });
        }

        await storageService.writeObject!({
          storageKey: avatarStorageKey(userId),
          body: image,
          mimeType: "image/webp",
          fileName: "avatar.webp",
        });
        // One file per user; the version makes browsers fetch a changed picture
        const avatarUrl = `/api/v1/storage/files/avatars/${userId}?v=${Date.now()}`;
        await db.query("UPDATE users SET avatar_url = $1 WHERE id = $2 AND deleted_at IS NULL", [
          avatarUrl,
          userId,
        ]);
        return reply.status(200).send({ avatarUrl });
      },
    );
  });

  // GET /storage/files/avatars/:userId (below /storage/files, where the file cookie is sent)
  fastify.get(
    "/storage/files/avatars/:userId",
    openApiDoc({
      tags: ["Attachments"],
      summary: "Profile picture of a user, for signed-in users",
      params: z.object({ userId: z.string() }),
      response: { 200: genericOkSchema },
    }),
    async (request, reply) => {
      const userId = parseUuidParam((request.params as { userId?: string }).userId);
      const hasPicture =
        userId &&
        (await authenticateFileRequest(request)) &&
        (
          await db.query(
            "SELECT 1 FROM users WHERE id = $1 AND avatar_url IS NOT NULL AND deleted_at IS NULL",
            [userId],
          )
        ).rows?.length;
      const download = hasPicture
        ? await storageService.openDownload(avatarStorageKey(userId))
        : null;
      if (!download) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "File not found", requestId: request.id },
        });
      }
      reply.header("Content-Type", "image/webp");
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("Cache-Control", "private, max-age=31536000, immutable");
      return reply.send(download.stream);
    },
  );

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

      const sessionPrincipal = await authenticateFileRequest(request);
      if (!sessionPrincipal) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "File not found", requestId: request.id },
        });
      }

      if (decodedKey.startsWith("export--")) {
        const exportRes = await db.query(
          `SELECT id FROM data_export_jobs
           WHERE storage_key = $1
             AND user_id = $2
             AND status = 'completed'
             AND expires_at IS NOT NULL
             AND expires_at > now()
           LIMIT 1`,
          [decodedKey, sessionPrincipal.userId],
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
        const wsExportAllowed = await withTenantContext(
          pool,
          { workspaceId: validWorkspaceId, userId: sessionPrincipal.userId },
          async (_tx, client) => {
            const memberRes = await client.query<{ role: WorkspaceRole }>(
              `SELECT role FROM workspace_members
               WHERE workspace_id = $1 AND user_id = $2
               LIMIT 1`,
              [validWorkspaceId, sessionPrincipal.userId],
            );
            const role = memberRes.rows[0]?.role;
            if (!hasRole(role, "admin")) {
              return false;
            }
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
        if (!wsExportAllowed) {
          return reply.status(404).send({
            error: {
              code: "NOT_FOUND",
              message: "Workspace export file not found or expired",
              requestId: request.id,
            },
          });
        }
      } else {
        const prefixWorkspaceId = decodedKey.split("--")[0];
        if (!prefixWorkspaceId || !z.string().uuid().safeParse(prefixWorkspaceId).success) {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "File not found", requestId: request.id },
          });
        }

        const accessOutcome = await withTenantContext(
          pool,
          { workspaceId: prefixWorkspaceId, userId: sessionPrincipal.userId },
          async (_tx, client) => {
            const memberRes = await client.query<{ role: WorkspaceRole }>(
              `SELECT role FROM workspace_members
               WHERE workspace_id = $1 AND user_id = $2
               LIMIT 1`,
              [prefixWorkspaceId, sessionPrincipal.userId],
            );
            const memberRole = memberRes.rows[0]?.role;
            if (!memberRole) {
              return "denied" as const;
            }

            const attRes = await client.query<{
              quarantine_status: string;
              status: string;
              uploader_id: string;
              message_id: string | null;
            }>(
              `SELECT quarantine_status, status, uploader_id, message_id
               FROM attachments
               WHERE (storage_key = $1 OR thumbnail_storage_key = $1)
                 AND workspace_id = $2
               LIMIT 1`,
              [decodedKey, prefixWorkspaceId],
            );
            const att = attRes.rows[0];
            if (!att) {
              return "denied" as const;
            }
            if (att.quarantine_status === "infected") {
              return "infected" as const;
            }
            if (att.status !== "ready") {
              return "denied" as const;
            }

            if (att.message_id) {
              const msgRes = await client.query<{ channel_id: string }>(
                `SELECT channel_id FROM messages
                 WHERE id = $1 AND workspace_id = $2 AND deleted_at IS NULL
                 LIMIT 1`,
                [att.message_id, prefixWorkspaceId],
              );
              const channelId = msgRes.rows[0]?.channel_id;
              if (!channelId) {
                return "denied" as const;
              }
              const channelCheck = await canAccessChannel(
                client,
                {
                  userId: sessionPrincipal.userId,
                  workspaceRole: memberRole,
                },
                channelId,
                "read",
              );
              return channelCheck.allowed ? ("allowed" as const) : ("denied" as const);
            }

            return att.uploader_id === sessionPrincipal.userId
              ? ("allowed" as const)
              : ("denied" as const);
          },
        );

        if (accessOutcome === "infected") {
          return reply.status(403).send({
            error: {
              code: "ATTACHMENT_INFECTED",
              message: "Attachment has been quarantined and cannot be served",
              requestId: request.id,
            },
          });
        }
        if (accessOutcome !== "allowed") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "File not found", requestId: request.id },
          });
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
