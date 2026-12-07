import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { canAccessChannel, createRequireWorkspaceMember } from "../authz/index.js";
import { channelParamSchema, genericOkSchema, openApiDoc } from "../openapi.js";
import { publishWorkspaceEvent } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";

const updateBriefBodySchema = z
  .object({
    content: z.string().trim().min(1, "Brief content is required").max(5000, "Max 5000 characters"),
  })
  .strict();

export const channelBriefRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  options,
) => {
  const { db, valkey, config } = options.deps;
  const pool = db as unknown as Pool;
  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // GET /workspaces/:workspaceId/channels/:channelId/brief
  fastify.get(
    "/workspaces/:workspaceId/channels/:channelId/brief",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Get channel orientation brief",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const { channelId } = channelParamSchema.parse(request.params);

      const outcome = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const access = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            channelId,
            "read",
          );
          if (!access.allowed) {
            return { denial: access.reason ?? "NOT_FOUND" };
          }

          const res = await client.query<{
            channel_id: string;
            content: string;
            author_name: string;
            updated_at: Date;
          }>(
            `SELECT cb.channel_id, cb.content, u.display_name AS author_name, cb.updated_at
             FROM channel_briefs cb
             JOIN users u ON u.id = cb.created_by_user_id
             WHERE cb.workspace_id = $1 AND cb.channel_id = $2
             LIMIT 1`,
            [workspaceId, channelId],
          );

          const row = res.rows[0];
          return {
            brief: row
              ? {
                  channelId: row.channel_id,
                  content: row.content,
                  authorName: row.author_name,
                  updatedAt: new Date(row.updated_at).toISOString(),
                }
              : null,
          };
        },
      );

      if ("denial" in outcome) {
        return reply.status(outcome.denial === "NOT_FOUND" ? 404 : 403).send({
          error: {
            code: outcome.denial,
            message: "You do not have access to this channel",
            requestId: request.id,
          },
        });
      }

      return reply.status(200).send({ brief: outcome.brief });
    },
  );

  // PUT /workspaces/:workspaceId/channels/:channelId/brief
  fastify.put(
    "/workspaces/:workspaceId/channels/:channelId/brief",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Create or update channel orientation brief",
        bearerAuth: true,
        params: channelParamSchema,
        body: updateBriefBodySchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const { channelId } = channelParamSchema.parse(request.params);
      const parsed = updateBriefBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: {
            code: "VALIDATION_ERROR",
            message: parsed.error.issues[0]?.message ?? "Invalid brief content",
            requestId: request.id,
          },
        });
      }

      const outcome = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const access = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            channelId,
            "manage",
          );
          if (!access.allowed) {
            return { denial: access.reason ?? "FORBIDDEN" };
          }

          const res = await client.query<{
            channel_id: string;
            content: string;
            updated_at: Date;
          }>(
            `INSERT INTO channel_briefs (workspace_id, channel_id, content, created_by_user_id, updated_at)
             VALUES ($1, $2, $3, $4, now())
             ON CONFLICT (workspace_id, channel_id) DO UPDATE
               SET content = EXCLUDED.content,
                   created_by_user_id = EXCLUDED.created_by_user_id,
                   updated_at = now()
             RETURNING channel_id, content, updated_at`,
            [workspaceId, channelId, parsed.data.content, principal.userId],
          );

          const userRes = await client.query<{ display_name: string }>(
            `SELECT display_name FROM users WHERE id = $1 LIMIT 1`,
            [principal.userId],
          );

          const row = res.rows[0]!;
          return {
            brief: {
              channelId: row.channel_id,
              content: row.content,
              authorName: userRes.rows[0]?.display_name ?? "Admin",
              updatedAt: new Date(row.updated_at).toISOString(),
            },
          };
        },
      );

      if ("denial" in outcome) {
        return reply.status(outcome.denial === "NOT_FOUND" ? 404 : 403).send({
          error: {
            code: outcome.denial,
            message: "You do not have permission to manage this channel brief",
            requestId: request.id,
          },
        });
      }

      await publishWorkspaceEvent(
        valkey,
        {
          type: "channel.brief_updated",
          workspaceId,
          channelId,
          data: outcome.brief,
        },
        request.log,
      );

      return reply.status(200).send({ brief: outcome.brief });
    },
  );

  // DELETE /workspaces/:workspaceId/channels/:channelId/brief
  fastify.delete(
    "/workspaces/:workspaceId/channels/:channelId/brief",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Delete channel orientation brief",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const { channelId } = channelParamSchema.parse(request.params);

      const outcome = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const access = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            channelId,
            "manage",
          );
          if (!access.allowed) {
            return { denial: access.reason ?? "FORBIDDEN" };
          }

          await client.query(
            `DELETE FROM channel_briefs
             WHERE workspace_id = $1 AND channel_id = $2`,
            [workspaceId, channelId],
          );

          return { ok: true as const };
        },
      );

      if ("denial" in outcome) {
        return reply.status(outcome.denial === "NOT_FOUND" ? 404 : 403).send({
          error: {
            code: outcome.denial,
            message: "You do not have permission to delete this channel brief",
            requestId: request.id,
          },
        });
      }

      await publishWorkspaceEvent(
        valkey,
        {
          type: "channel.brief_updated",
          workspaceId,
          channelId,
          data: null,
        },
        request.log,
      );

      return reply.status(200).send({ ok: true });
    },
  );
};
