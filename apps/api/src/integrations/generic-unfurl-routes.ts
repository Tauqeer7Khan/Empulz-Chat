import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { unfurlRequestSchema, z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { canAccessChannel } from "../authz/channel-access.js";
import { withTenantContext } from "../security/rls-context.js";
import { openApiDoc } from "../openapi.js";
import { SsrfBlockedError, unfurlGenericUrl } from "./generic-unfurl.js";

const genericUnfurlResponseSchema = z.object({
  data: z.object({
    unfurl: z.object({
      url: z.string(),
      title: z.string(),
      description: z.string().nullable(),
      image: z.string().nullable(),
      siteName: z.string().nullable(),
      favicon: z.string().nullable(),
    }),
  }),
});

export const genericUnfurlRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;
  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);

  // POST /api/v1/unfurl
  fastify.post(
    "/unfurl",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "SSRF-hardened generic URL OpenGraph unfurler",
        bearerAuth: true,
        body: unfurlRequestSchema,
        response: { 200: genericUnfurlResponseSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const body = unfurlRequestSchema.parse(request.body);

      let meta;
      try {
        meta = await unfurlGenericUrl(body.url, { fetchImpl: deps.fetchImpl });
      } catch (err) {
        if (err instanceof SsrfBlockedError) {
          return reply.status(422).send({
            error: {
              code: err.code,
              message: err.message,
              requestId: request.id,
            },
          });
        }
        return reply.status(400).send({
          error: {
            code: "UNFURL_FAILED",
            message: err instanceof Error ? err.message : "Failed to unfurl URL",
            requestId: request.id,
          },
        });
      }

      if (body.workspaceId && body.channelId && body.messageId) {
        await withTenantContext(
          pool,
          { workspaceId: body.workspaceId, userId: principal.userId },
          async (_tx, client) => {
            const memberRes = await client.query<{ role: "owner" | "admin" | "member" }>(
              `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
              [body.workspaceId, principal.userId],
            );
            const role = memberRes.rows[0]?.role;
            if (!role) return;

            const access = await canAccessChannel(
              client,
              { userId: principal.userId, workspaceRole: role },
              body.channelId!,
              "read",
            );
            if (!access.allowed) return;

            await client.query(
              `INSERT INTO link_unfurls (
                 message_id, channel_id, workspace_id, url, provider, kind, title, subtitle, state, metadata
               ) VALUES ($1, $2, $3, $4, 'generic', 'generic_link', $5, $6, NULL, $7::jsonb)
               ON CONFLICT (message_id, url) DO NOTHING`,
              [
                body.messageId,
                body.channelId,
                body.workspaceId,
                meta.url,
                meta.title,
                meta.description,
                JSON.stringify({
                  image: meta.image,
                  siteName: meta.siteName,
                  favicon: meta.favicon,
                }),
              ],
            );
          },
        );
      }

      return reply.status(200).send({
        data: {
          unfurl: meta,
        },
      });
    },
  );
};
