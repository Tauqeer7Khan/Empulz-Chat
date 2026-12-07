import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { canAccessChannel, createRequireWorkspaceMember } from "../authz/index.js";
import { channelParamSchema, openApiDoc, workspaceIdParamSchema } from "../openapi.js";
import { withTenantContext } from "../security/rls-context.js";
import { generateChannelSummary } from "./ai-service.js";
import { synthesizeSearchAnswer, type SearchMatchInput } from "./search-synthesizer.js";

const summaryQuerySchema = z.object({
  since: z.enum(["24h", "unread", "all"]).optional().default("24h"),
  limit: z.coerce.number().int().min(1).max(100).optional().default(100),
});

const searchSynthesisBodySchema = z.object({
  query: z.string().trim().min(1).max(300),
  channelIds: z.array(z.string().uuid()).max(50).optional(),
});

export const aiRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (fastify, opts) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // GET /workspaces/:workspaceId/channels/:channelId/ai/summary
  fastify.get(
    "/workspaces/:workspaceId/channels/:channelId/ai/summary",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Generate or retrieve a Catch-Me-Up AI summary for a channel",
        bearerAuth: true,
        params: channelParamSchema,
        querystring: summaryQuerySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const { channelId } = channelParamSchema.parse(request.params);
      const { since, limit } = summaryQuerySchema.parse(request.query);

      const outcome = await generateChannelSummary(pool, {
        workspaceId,
        channelId,
        userId: principal.userId,
        workspaceRole,
        since,
        limit,
        apiKey: config.OPENAI_API_KEY ?? config.AI_API_KEY,
        fetchImpl: deps.fetchImpl,
      });

      if (!outcome.ok) {
        return reply.status(outcome.status).send({
          error: {
            code: outcome.code,
            message: outcome.message,
            requestId: request.id,
          },
        });
      }

      return reply.status(200).send({ summary: outcome.summary });
    },
  );

  // POST /workspaces/:workspaceId/ai/search-synthesis
  fastify.post(
    "/workspaces/:workspaceId/ai/search-synthesis",
    {
      ...openApiDoc({
        tags: ["Search"],
        summary: "Perform permission-filtered search and synthesize an AI answer with citations",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: searchSynthesisBodySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const body = searchSynthesisBodySchema.parse(request.body);

      const matches = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const chRes = await client.query<{ id: string }>(
            body.channelIds && body.channelIds.length > 0
              ? `SELECT id FROM channels WHERE workspace_id = $1 AND id = ANY($2::uuid[])`
              : `SELECT id FROM channels WHERE workspace_id = $1 AND type IN ('public', 'private')`,
            body.channelIds && body.channelIds.length > 0
              ? [workspaceId, body.channelIds]
              : [workspaceId],
          );

          const accessibleChannelIds: string[] = [];
          for (const row of chRes.rows) {
            const access = await canAccessChannel(
              client,
              { userId: principal.userId, workspaceRole },
              row.id,
              "read",
            );
            if (access.allowed) {
              accessibleChannelIds.push(row.id);
            }
          }

          if (accessibleChannelIds.length === 0) return [];

          const likePattern = `%${body.query.replace(/[%_\\]/g, "\\$&")}%`;
          const msgRes = await client.query<{
            id: string;
            channel_id: string;
            channel_name: string | null;
            author_name: string;
            body: string;
            created_at: Date;
          }>(
            `SELECT m.id,
                    m.channel_id,
                    c.name AS channel_name,
                    u.display_name AS author_name,
                    m.body,
                    m.created_at
             FROM messages m
             JOIN channels c ON c.id = m.channel_id
             JOIN users u ON u.id = m.author_id
             WHERE m.workspace_id = $1
               AND m.channel_id = ANY($2::uuid[])
               AND m.deleted_at IS NULL
               AND m.ephemeral_expires_at IS NULL
               AND m.is_one_time_view = false
               AND m.encrypted_secret_payload IS NULL
               AND m.kind = 'user'
               AND (
                 to_tsvector('english', m.body) @@ plainto_tsquery('english', $3)
                 OR m.body ILIKE $4 ESCAPE '\\'
               )
             ORDER BY m.created_at DESC
             LIMIT 10`,
            [workspaceId, accessibleChannelIds, body.query, likePattern],
          );

          return msgRes.rows.map((r): SearchMatchInput => ({
            id: r.id,
            channelId: r.channel_id,
            channelName: r.channel_name ?? "channel",
            authorName: r.author_name,
            body: r.body,
            createdAt: r.created_at,
          }));
        },
      );

      const synthesis = await synthesizeSearchAnswer(body.query, matches, {
        apiKey: config.OPENAI_API_KEY ?? config.AI_API_KEY,
        fetchImpl: deps.fetchImpl,
      });

      return reply.status(200).send(synthesis);
    },
  );
};
