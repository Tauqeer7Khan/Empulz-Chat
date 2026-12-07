import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember, requireRole } from "../authz/index.js";
import type { TopAnalyticsChannel } from "../db/schema/analytics.js";
import { openApiDoc, workspaceIdParamSchema } from "../openapi.js";
import { withTenantContext } from "../security/rls-context.js";
import { runDailyAnalyticsRollup } from "./rollup-service.js";

const overviewQuerySchema = z.object({
  days: z.coerce
    .number()
    .int()
    .refine((v) => v === 7 || v === 14 || v === 30 || v === 90, {
      message: "days must be one of 7, 14, 30, or 90",
    })
    .optional()
    .default(14),
});

const refreshBodySchema = z
  .object({
    targetDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "targetDate must be YYYY-MM-DD")
      .optional(),
  })
  .optional()
  .default({});

export const analyticsRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // GET /workspaces/:workspaceId/analytics/overview
  fastify.get(
    "/workspaces/:workspaceId/analytics/overview",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Get workspace analytics overview, time series, and top channels",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        querystring: overviewQuerySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const { days } = overviewQuerySchema.parse(request.query);

      const data = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const rollupRes = await client.query<{
            date: string;
            daily_active_users: number;
            total_messages: number;
            public_messages: number;
            private_messages: number;
            dm_messages: number;
            files_uploaded: number;
            top_channels: TopAnalyticsChannel[] | null;
          }>(
            `SELECT
               date::text AS date,
               daily_active_users,
               total_messages,
               public_messages,
               private_messages,
               dm_messages,
               files_uploaded,
               top_channels
             FROM analytics_daily_rollups
             WHERE workspace_id = $1
               AND date >= (CURRENT_DATE - ($2::int - 1))
             ORDER BY date ASC`,
            [workspaceId, days],
          );

          const activeChRes = await client.query<{ active_count: number }>(
            `SELECT COUNT(*)::integer AS active_count
             FROM channels
             WHERE workspace_id = $1 AND archived_at IS NULL`,
            [workspaceId],
          );

          const timeSeries = rollupRes.rows.map((r) => ({
            date: r.date,
            activeUsers: r.daily_active_users,
            totalMessages: r.total_messages,
            publicMessages: r.public_messages,
            privateMessages: r.private_messages,
            dmMessages: r.dm_messages,
            filesUploaded: r.files_uploaded,
          }));

          const totalMessages = timeSeries.reduce((acc, r) => acc + r.totalMessages, 0);
          const filesShared = timeSeries.reduce((acc, r) => acc + r.filesUploaded, 0);
          const activeUsersAvg =
            timeSeries.length > 0
              ? Math.round(
                  (timeSeries.reduce((acc, r) => acc + r.activeUsers, 0) / timeSeries.length) * 10,
                ) / 10
              : 0;

          const channelTotals = new Map<string, TopAnalyticsChannel>();
          for (const row of rollupRes.rows) {
            const list = Array.isArray(row.top_channels) ? row.top_channels : [];
            for (const ch of list) {
              const prev = channelTotals.get(ch.channelId);
              if (prev) {
                prev.messageCount += ch.messageCount;
              } else {
                channelTotals.set(ch.channelId, {
                  channelId: ch.channelId,
                  name: ch.name,
                  messageCount: ch.messageCount,
                });
              }
            }
          }

          const topChannels = Array.from(channelTotals.values())
            .sort((a, b) => b.messageCount - a.messageCount || a.name.localeCompare(b.name))
            .slice(0, 5);

          return {
            summary: {
              totalMessages,
              activeUsersAvg,
              filesShared,
              activeChannelsCount: Number(activeChRes.rows[0]?.active_count ?? 0),
            },
            timeSeries,
            topChannels,
          };
        },
      );

      return reply.status(200).send(data);
    },
  );

  // POST /workspaces/:workspaceId/analytics/refresh
  fastify.post(
    "/workspaces/:workspaceId/analytics/refresh",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Trigger on-demand daily analytics rollup calculation",
        bearerAuth: true,
        params: workspaceIdParamSchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const body = refreshBodySchema.parse(request.body ?? {});
      const targetDate = body.targetDate ?? new Date().toISOString().slice(0, 10);
      const result = await runDailyAnalyticsRollup(pool, targetDate);
      return reply.status(200).send({ ok: true, ...result });
    },
  );
};
