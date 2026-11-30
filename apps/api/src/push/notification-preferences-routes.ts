import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import {
  updateChannelNotificationPrefSchema,
  updateUserDndScheduleSchema,
  z,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember } from "../authz/index.js";
import { withTenantContext } from "../security/rls-context.js";
import { channelParamSchema, openApiDoc, workspaceIdParamSchema } from "../openapi.js";

interface ChannelPrefRow {
  level: "all" | "mentions_only" | "nothing" | "muted";
  muted_until: Date | null;
}

interface DndScheduleRow {
  start_time: string;
  end_time: string;
  timezone: string;
  is_enabled: boolean;
}

export const notificationPreferencesRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // GET /workspaces/:workspaceId/channels/:channelId/notification-preference
  fastify.get(
    "/workspaces/:workspaceId/channels/:channelId/notification-preference",
    {
      ...openApiDoc({
        tags: ["Push"],
        summary: "Get current user's notification preference for a channel",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: z.object({ preference: z.any() }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const { channelId } = channelParamSchema.parse(request.params);

      const result = await withTenantContext(
        pool,
        { userId: principal.userId, workspaceId },
        async (_tx, client) => {
          const chRes = await client.query(
            `SELECT 1 FROM channels WHERE id = $1 AND workspace_id = app_current_workspace_id()`,
            [channelId],
          );
          if (chRes.rows.length === 0) return { error: "NOT_FOUND" as const };

          const prefRes = await client.query<ChannelPrefRow>(
            `SELECT level, muted_until
             FROM channel_notification_preferences
             WHERE user_id = $1 AND channel_id = $2`,
            [principal.userId, channelId],
          );
          const row = prefRes.rows[0];
          return {
            preference: {
              level: row?.level ?? "all",
              mutedUntil: row?.muted_until ? row.muted_until.toISOString() : null,
            },
          };
        },
      );

      if ("error" in result) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      return reply.status(200).send({ preference: result.preference });
    },
  );

  // PUT /workspaces/:workspaceId/channels/:channelId/notification-preference
  fastify.put(
    "/workspaces/:workspaceId/channels/:channelId/notification-preference",
    {
      ...openApiDoc({
        tags: ["Push"],
        summary: "Update current user's notification preference for a channel",
        bearerAuth: true,
        params: channelParamSchema,
        body: updateChannelNotificationPrefSchema,
        response: { 200: z.object({ preference: z.any() }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const { channelId } = channelParamSchema.parse(request.params);
      const body = updateChannelNotificationPrefSchema.parse(request.body);

      const mutedUntilDate =
        body.level === "muted" && body.mutedUntil ? new Date(body.mutedUntil) : null;

      const result = await withTenantContext(
        pool,
        { userId: principal.userId, workspaceId },
        async (_tx, client) => {
          const chRes = await client.query(
            `SELECT 1 FROM channels WHERE id = $1 AND workspace_id = app_current_workspace_id()`,
            [channelId],
          );
          if (chRes.rows.length === 0) return { error: "NOT_FOUND" as const };

          const upsertRes = await client.query<ChannelPrefRow>(
            `INSERT INTO channel_notification_preferences (workspace_id, channel_id, user_id, level, muted_until)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (user_id, channel_id)
             DO UPDATE SET
               level = EXCLUDED.level,
               muted_until = EXCLUDED.muted_until,
               updated_at = now()
             RETURNING level, muted_until`,
            [workspaceId, channelId, principal.userId, body.level, mutedUntilDate],
          );
          const row = upsertRes.rows[0]!;
          return {
            preference: {
              level: row.level,
              mutedUntil: row.muted_until ? row.muted_until.toISOString() : null,
            },
          };
        },
      );

      if ("error" in result) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      return reply.status(200).send({ preference: result.preference });
    },
  );

  // GET /workspaces/:workspaceId/users/me/dnd-schedule
  fastify.get(
    "/workspaces/:workspaceId/users/me/dnd-schedule",
    {
      ...openApiDoc({
        tags: ["Push"],
        summary: "Get caller's DND schedule for the workspace",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: z.object({ schedule: z.any() }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      const schedule = await withTenantContext(
        pool,
        { userId: principal.userId, workspaceId },
        async (_tx, client) => {
          const res = await client.query<DndScheduleRow>(
            `SELECT start_time, end_time, timezone, is_enabled
             FROM user_dnd_schedules
             WHERE user_id = $1 AND workspace_id = app_current_workspace_id()`,
            [principal.userId],
          );
          const row = res.rows[0];
          if (!row) {
            return {
              startTime: "22:00",
              endTime: "08:00",
              timezone: "UTC",
              isEnabled: false,
            };
          }
          return {
            startTime: row.start_time,
            endTime: row.end_time,
            timezone: row.timezone,
            isEnabled: Boolean(row.is_enabled),
          };
        },
      );

      return reply.status(200).send({ schedule });
    },
  );

  // PUT /workspaces/:workspaceId/users/me/dnd-schedule
  fastify.put(
    "/workspaces/:workspaceId/users/me/dnd-schedule",
    {
      ...openApiDoc({
        tags: ["Push"],
        summary: "Upsert caller's DND schedule for the workspace",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: updateUserDndScheduleSchema,
        response: { 200: z.object({ schedule: z.any() }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const body = updateUserDndScheduleSchema.parse(request.body);

      const schedule = await withTenantContext(
        pool,
        { userId: principal.userId, workspaceId },
        async (_tx, client) => {
          const res = await client.query<DndScheduleRow>(
            `INSERT INTO user_dnd_schedules (user_id, workspace_id, start_time, end_time, timezone, is_enabled)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (user_id, workspace_id)
             DO UPDATE SET
               start_time = EXCLUDED.start_time,
               end_time = EXCLUDED.end_time,
               timezone = EXCLUDED.timezone,
               is_enabled = EXCLUDED.is_enabled,
               updated_at = now()
             RETURNING start_time, end_time, timezone, is_enabled`,
            [
              principal.userId,
              workspaceId,
              body.startTime,
              body.endTime,
              body.timezone,
              body.isEnabled,
            ],
          );
          const row = res.rows[0]!;
          return {
            startTime: row.start_time,
            endTime: row.end_time,
            timezone: row.timezone,
            isEnabled: Boolean(row.is_enabled),
          };
        },
      );

      return reply.status(200).send({ schedule });
    },
  );
};
