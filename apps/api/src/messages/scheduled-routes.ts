import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { createScheduledMessageSchema, z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { canAccessChannel, createRequireWorkspaceMember } from "../authz/index.js";
import { createBlockLoginDemoUserPreHandler } from "../login-demo/guard.js"; // LOGIN-DEMO (removable)
import { channelParamSchema, genericOkSchema, openApiDoc } from "../openapi.js";
import { withTenantContext } from "../security/rls-context.js";

const scheduledIdParamSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID"),
  id: z.string().uuid("Invalid scheduled message ID"),
});

const MIN_SCHEDULE_LEAD_MS = 60 * 1000;
const MAX_SCHEDULE_LEAD_MS = 30 * 24 * 60 * 60 * 1000;

export const scheduledRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  options,
) => {
  const { db, config } = options.deps;
  const pool = db as unknown as Pool;
  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);
  const blockLoginDemoUser = createBlockLoginDemoUserPreHandler(db);

  // POST /workspaces/:workspaceId/channels/:channelId/scheduled-messages
  fastify.post(
    "/workspaces/:workspaceId/channels/:channelId/scheduled-messages",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Schedule a message to be sent in a channel later",
        bearerAuth: true,
        params: channelParamSchema,
        body: createScheduledMessageSchema,
        response: { 201: genericOkSchema },
      }),
      preHandler: [requireAuth, blockLoginDemoUser, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, channelId } = channelParamSchema.parse(request.params);
      const body = createScheduledMessageSchema.parse(request.body);
      const userId = request.principal!.userId;
      const workspaceRole = request.membership!.role;

      const scheduledAtMs = new Date(body.scheduledFor).getTime();
      const delayMs = scheduledAtMs - Date.now();
      if (
        Number.isNaN(scheduledAtMs) ||
        delayMs < MIN_SCHEDULE_LEAD_MS ||
        delayMs > MAX_SCHEDULE_LEAD_MS
      ) {
        return reply.status(400).send({
          error: {
            code: "INVALID_SCHEDULE_TIME",
            message: "Scheduled time must be between 60 seconds and 30 days in the future",
            requestId: request.id,
          },
        });
      }

      const created = await withTenantContext(
        pool,
        { workspaceId, userId },
        async (_tx, client) => {
          const access = await canAccessChannel(
            client,
            { userId, workspaceRole },
            channelId,
            "post",
          );
          if (!access.allowed) {
            return { error: access.reason ?? "NOT_FOUND" };
          }

          const res = await client.query<{
            id: string;
            workspace_id: string;
            channel_id: string;
            user_id: string;
            body: string;
            scheduled_for: Date;
            status: string;
            created_at: Date;
          }>(
            `INSERT INTO scheduled_messages (workspace_id, channel_id, user_id, body, scheduled_for)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, workspace_id, channel_id, user_id, body, scheduled_for, status, created_at`,
            [workspaceId, channelId, userId, body.body, new Date(scheduledAtMs)],
          );

          return { error: null, row: res.rows[0]! };
        },
      );

      if (created.error) {
        const status = created.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send({
          error: {
            code: created.error,
            message: status === 403 ? "Cannot schedule in this channel" : "Channel not found",
            requestId: request.id,
          },
        });
      }

      const row = created.row!;
      if (options.deps.scheduledMessageDispatcher) {
        try {
          await options.deps.scheduledMessageDispatcher.enqueue(
            {
              scheduledMessageId: row.id,
              workspaceId,
              channelId,
              userId,
            },
            delayMs,
          );
        } catch (err) {
          await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
            await client.query(`UPDATE scheduled_messages SET status = 'failed' WHERE id = $1`, [
              row.id,
            ]);
          }).catch(() => {});
          throw err;
        }
      }

      return reply.status(201).send({
        scheduledMessage: {
          id: row.id,
          workspaceId: row.workspace_id,
          channelId: row.channel_id,
          userId: row.user_id,
          body: row.body,
          scheduledFor: row.scheduled_for.toISOString(),
          status: row.status,
          createdAt: row.created_at.toISOString(),
        },
      });
    },
  );

  // GET /workspaces/:workspaceId/channels/:channelId/scheduled-messages
  fastify.get(
    "/workspaces/:workspaceId/channels/:channelId/scheduled-messages",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "List current user's pending scheduled messages for a channel",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, channelId } = channelParamSchema.parse(request.params);
      const userId = request.principal!.userId;

      const rows = await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
        const res = await client.query<{
          id: string;
          workspace_id: string;
          channel_id: string;
          user_id: string;
          body: string;
          scheduled_for: Date;
          status: string;
          created_at: Date;
        }>(
          `SELECT id, workspace_id, channel_id, user_id, body, scheduled_for, status, created_at
           FROM scheduled_messages
           WHERE workspace_id = $1
             AND channel_id = $2
             AND user_id = $3
             AND status = 'pending'
           ORDER BY scheduled_for ASC`,
          [workspaceId, channelId, userId],
        );
        return res.rows;
      });

      return reply.status(200).send({
        scheduledMessages: rows.map((row) => ({
          id: row.id,
          workspaceId: row.workspace_id,
          channelId: row.channel_id,
          userId: row.user_id,
          body: row.body,
          scheduledFor: row.scheduled_for.toISOString(),
          status: row.status,
          createdAt: row.created_at.toISOString(),
        })),
      });
    },
  );

  // DELETE /workspaces/:workspaceId/scheduled-messages/:id
  fastify.delete(
    "/workspaces/:workspaceId/scheduled-messages/:id",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Cancel a pending scheduled message",
        bearerAuth: true,
        params: scheduledIdParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, blockLoginDemoUser, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, id } = scheduledIdParamSchema.parse(request.params);
      const userId = request.principal!.userId;

      const cancelled = await withTenantContext(
        pool,
        { workspaceId, userId },
        async (_tx, client) => {
          const res = await client.query<{ id: string }>(
            `UPDATE scheduled_messages
             SET status = 'cancelled'
             WHERE id = $1
               AND workspace_id = $2
               AND user_id = $3
               AND status = 'pending'
             RETURNING id`,
            [id, workspaceId, userId],
          );
          return res.rows.length > 0;
        },
      );

      if (!cancelled) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Pending scheduled message not found",
            requestId: request.id,
          },
        });
      }

      if (options.deps.scheduledMessageDispatcher) {
        await options.deps.scheduledMessageDispatcher.cancel(id);
      }

      return reply.status(200).send({ ok: true });
    },
  );
};
