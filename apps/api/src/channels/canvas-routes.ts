import type { FastifyPluginAsync, FastifyReply } from "fastify";
import type { Pool, PoolClient } from "pg";
import {
  EMPTY_CANVAS_CONTENT,
  canvasHistoryQuerySchema,
  canvasHistoryResponseSchema,
  canvasResponseSchema,
  putCanvasBodySchema,
  z,
  type CanvasContent,
  type WorkspaceRole,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRateLimiter, type ValkeyRateLimitClient } from "../auth/rate-limiter.js";
import {
  canAccessChannel,
  createRequireWorkspaceMember,
  hasRole,
  type ChannelAccessResult,
  type ChannelAction,
} from "../authz/index.js";
import { channelParamSchema, openApiDoc } from "../openapi.js";
import { publishWorkspaceEvent } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";
import { recordTenantAuditLog } from "../workspaces/audit.js";

interface CanvasRow {
  id: string;
  channel_id: string;
  content: CanvasContent;
  version: number;
  updated_by: string | null;
  updated_at: Date;
}

interface CanvasVersionRow {
  id: string;
  version: number;
  content: CanvasContent;
  created_by: string | null;
  created_at: Date;
}

type ChannelCheckResult =
  | { kind: "ok"; isAnnouncement: boolean }
  | { kind: "denied"; reason: NonNullable<ChannelAccessResult["reason"]> }
  | { kind: "not_supported" };

const versionConflictErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
    currentVersion: z.number().int().min(0),
  }),
});

function mapDenial(reason: ChannelAccessResult["reason"]): {
  status: 403 | 404;
  code: string;
  message: string;
} {
  if (reason === "CHANNEL_ARCHIVED") {
    return {
      status: 403,
      code: "CHANNEL_ARCHIVED",
      message: "Channel is archived and read-only",
    };
  }
  if (reason === "NOT_CHANNEL_MEMBER") {
    return {
      status: 403,
      code: "NOT_CHANNEL_MEMBER",
      message: "Join the channel before modifying its canvas",
    };
  }
  if (reason === "FORBIDDEN") {
    return { status: 403, code: "FORBIDDEN", message: "Forbidden" };
  }
  return { status: 404, code: "NOT_FOUND", message: "Channel not found" };
}

async function resolveCanvasChannel(
  client: PoolClient,
  params: {
    workspaceId: string;
    channelId: string;
    userId: string;
    workspaceRole: WorkspaceRole;
  },
  action: ChannelAction,
): Promise<ChannelCheckResult> {
  const access = await canAccessChannel(
    client,
    { userId: params.userId, workspaceRole: params.workspaceRole },
    params.channelId,
    action,
  );
  if (!access.allowed) {
    return { kind: "denied", reason: access.reason ?? "NOT_FOUND" };
  }

  const chRes = await client.query<{
    type: string;
    is_group_dm: boolean;
    is_announcement: boolean;
  }>(
    `SELECT type, is_group_dm, is_announcement
     FROM channels
     WHERE id = $1 AND workspace_id = $2`,
    [params.channelId, params.workspaceId],
  );
  const ch = chRes.rows[0];
  if (!ch) {
    return { kind: "denied", reason: "NOT_FOUND" };
  }
  if (ch.type === "dm") {
    return { kind: "not_supported" };
  }
  return { kind: "ok", isAnnouncement: Boolean(ch.is_announcement) };
}

function sendChannelFailure(
  reply: FastifyReply,
  requestId: string,
  failure: Extract<ChannelCheckResult, { kind: "denied" | "not_supported" }>,
) {
  if (failure.kind === "not_supported") {
    return reply.status(400).send({
      error: {
        code: "CANVAS_NOT_SUPPORTED",
        message: "Canvas is not supported on direct message channels",
        requestId,
      },
    });
  }
  const mapped = mapDenial(failure.reason);
  return reply.status(mapped.status).send({
    error: { code: mapped.code, message: mapped.message, requestId },
  });
}

function serializeCanvas(row: CanvasRow) {
  return {
    channelId: row.channel_id,
    content: row.content,
    version: Number(row.version),
    updatedBy: row.updated_by ?? null,
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export const canvasRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, valkey, config } = deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  const canvasWriteRateLimiter = createRateLimiter(valkey as unknown as ValkeyRateLimitClient, {
    prefix: "canvas_write",
    limit: 10,
    windowSeconds: 10,
    keyExtractor: (req) => req.principal?.userId ?? null,
  });

  // GET /workspaces/:workspaceId/channels/:channelId/canvas
  fastify.get(
    "/workspaces/:workspaceId/channels/:channelId/canvas",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Get the current canvas for a channel",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: canvasResponseSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { channelId } = request.params as { channelId: string };
      const principal = request.principal!;

      if (!z.string().uuid().safeParse(channelId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const check = await resolveCanvasChannel(
            client,
            { workspaceId, channelId, userId: principal.userId, workspaceRole },
            "read",
          );
          if (check.kind !== "ok") return check;

          const canvasRes = await client.query<CanvasRow>(
            `SELECT id, channel_id, content, version, updated_by, updated_at
             FROM channel_canvases
             WHERE channel_id = $1 AND workspace_id = $2`,
            [channelId, workspaceId],
          );
          const row = canvasRes.rows[0];
          if (!row) {
            return {
              kind: "ok" as const,
              canvas: {
                channelId,
                content: EMPTY_CANVAS_CONTENT,
                version: 0,
                updatedBy: null,
                updatedAt: null,
              },
            };
          }

          return { kind: "ok" as const, canvas: serializeCanvas(row) };
        },
      );

      if (result.kind !== "ok") {
        return sendChannelFailure(reply, request.id, result);
      }

      return reply.status(200).send({ canvas: result.canvas });
    },
  );

  // PUT /workspaces/:workspaceId/channels/:channelId/canvas
  fastify.put(
    "/workspaces/:workspaceId/channels/:channelId/canvas",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Create or update a channel canvas with optimistic version concurrency",
        bearerAuth: true,
        params: channelParamSchema,
        body: putCanvasBodySchema,
        response: {
          200: canvasResponseSchema,
          409: versionConflictErrorSchema,
        },
      }),
      preHandler: [requireAuth, requireWorkspaceMember, canvasWriteRateLimiter],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { channelId } = request.params as { channelId: string };
      const principal = request.principal!;

      if (!z.string().uuid().safeParse(channelId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      const body = putCanvasBodySchema.parse(request.body);
      const serializedContent = JSON.stringify(body.content);

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const check = await resolveCanvasChannel(
            client,
            { workspaceId, channelId, userId: principal.userId, workspaceRole },
            "post",
          );
          if (check.kind !== "ok") return check;

          if (check.isAnnouncement && !hasRole(workspaceRole, "admin")) {
            return { kind: "announcement_restricted" as const };
          }

          let savedRow: CanvasRow | undefined;
          if (body.expectedVersion === 0) {
            const insRes = await client.query<CanvasRow>(
              `INSERT INTO channel_canvases (workspace_id, channel_id, content, version, updated_by)
               VALUES ($1, $2, $3::jsonb, 1, $4)
               ON CONFLICT (channel_id) DO NOTHING
               RETURNING id, channel_id, content, version, updated_by, updated_at`,
              [workspaceId, channelId, serializedContent, principal.userId],
            );
            savedRow = insRes.rows[0];
          } else {
            const updRes = await client.query<CanvasRow>(
              `UPDATE channel_canvases
               SET content = $1::jsonb,
                   version = version + 1,
                   updated_by = $2,
                   updated_at = now()
               WHERE channel_id = $3 AND workspace_id = $4 AND version = $5
               RETURNING id, channel_id, content, version, updated_by, updated_at`,
              [serializedContent, principal.userId, channelId, workspaceId, body.expectedVersion],
            );
            savedRow = updRes.rows[0];
          }

          if (!savedRow) {
            const curRes = await client.query<{ version: number }>(
              `SELECT version FROM channel_canvases WHERE channel_id = $1 AND workspace_id = $2`,
              [channelId, workspaceId],
            );
            const currentVersion = Number(curRes.rows[0]?.version ?? 0);
            return { kind: "conflict" as const, currentVersion };
          }

          await client.query(
            `INSERT INTO canvas_versions (workspace_id, canvas_id, content, version, created_by)
             VALUES ($1, $2, $3::jsonb, $4, $5)`,
            [workspaceId, savedRow.id, serializedContent, savedRow.version, principal.userId],
          );

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            action: "canvas.updated",
            metadata: { channelId, version: Number(savedRow.version) },
          });

          return { kind: "ok" as const, canvas: serializeCanvas(savedRow) };
        },
      );

      if (result.kind === "denied" || result.kind === "not_supported") {
        return sendChannelFailure(reply, request.id, result);
      }
      if (result.kind === "announcement_restricted") {
        return reply.status(403).send({
          error: {
            code: "ANNOUNCEMENT_CHANNEL_RESTRICTED",
            message:
              "Only workspace admins or owners can edit the canvas in this announcement channel",
            requestId: request.id,
          },
        });
      }
      if (result.kind === "conflict") {
        return reply.status(409).send({
          error: {
            code: "VERSION_CONFLICT",
            message: "Canvas has been modified by another edit",
            requestId: request.id,
            currentVersion: result.currentVersion,
          },
        });
      }

      await publishWorkspaceEvent(
        valkey,
        {
          type: "canvas.updated",
          workspaceId,
          channelId,
          ts: new Date().toISOString(),
          data: {
            version: result.canvas.version,
            lastEditedByUserId: principal.userId,
            updatedAt: result.canvas.updatedAt,
          },
        },
        request.log,
      );

      return reply.status(200).send({ canvas: result.canvas });
    },
  );

  // GET /workspaces/:workspaceId/channels/:channelId/canvas/history
  fastify.get(
    "/workspaces/:workspaceId/channels/:channelId/canvas/history",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "List version history for a channel canvas (keyset paginated)",
        bearerAuth: true,
        params: channelParamSchema,
        querystring: canvasHistoryQuerySchema,
        response: { 200: canvasHistoryResponseSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { channelId } = request.params as { channelId: string };
      const principal = request.principal!;

      if (!z.string().uuid().safeParse(channelId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      const query = canvasHistoryQuerySchema.parse(request.query);

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const check = await resolveCanvasChannel(
            client,
            { workspaceId, channelId, userId: principal.userId, workspaceRole },
            "read",
          );
          if (check.kind !== "ok") return check;

          const canvasRes = await client.query<{ id: string }>(
            `SELECT id FROM channel_canvases WHERE channel_id = $1 AND workspace_id = $2`,
            [channelId, workspaceId],
          );
          const canvasRow = canvasRes.rows[0];
          if (!canvasRow) {
            return { kind: "ok" as const, items: [], nextCursor: null };
          }

          const verRes = await client.query<CanvasVersionRow>(
            `SELECT id, version, content, created_by, created_at
             FROM canvas_versions
             WHERE canvas_id = $1
               AND ($2::uuid IS NULL OR id < $2::uuid)
             ORDER BY id DESC
             LIMIT $3`,
            [canvasRow.id, query.cursor ?? null, query.limit + 1],
          );

          const hasMore = verRes.rows.length > query.limit;
          const sliced = hasMore ? verRes.rows.slice(0, query.limit) : verRes.rows;

          return {
            kind: "ok" as const,
            items: sliced.map((row) => ({
              id: row.id,
              version: Number(row.version),
              content: row.content,
              createdBy: row.created_by ?? null,
              createdAt: new Date(row.created_at).toISOString(),
            })),
            nextCursor: hasMore && sliced.length > 0 ? sliced[sliced.length - 1]!.id : null,
          };
        },
      );

      if (result.kind !== "ok") {
        return sendChannelFailure(reply, request.id, result);
      }

      return reply.status(200).send({ items: result.items, nextCursor: result.nextCursor });
    },
  );
};
