import type { FastifyPluginAsync } from "fastify";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember } from "../authz/index.js";
import { openApiDoc, workspaceIdParamSchema } from "../openapi.js";
import { getTrendingGifs, searchGifs } from "./gif-service.js";

const trendingQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
});

const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
});

export const gifRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (fastify, opts) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;
  const valkey = deps.valkey as unknown as Redis;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // GET /workspaces/:workspaceId/gifs/trending?limit=20
  fastify.get(
    "/workspaces/:workspaceId/gifs/trending",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Get trending GIFs via server-side privacy proxy",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        querystring: trendingQuerySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { limit } = trendingQuerySchema.parse(request.query);
      const gifs = await getTrendingGifs(valkey, limit, {
        giphyApiKey: config.GIPHY_API_KEY,
        tenorApiKey: config.TENOR_API_KEY,
        fetchImpl: deps.fetchImpl,
      });
      return reply.status(200).send({ gifs });
    },
  );

  // GET /workspaces/:workspaceId/gifs/search?q=...&limit=20
  fastify.get(
    "/workspaces/:workspaceId/gifs/search",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Search GIFs via server-side privacy proxy",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        querystring: searchQuerySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { q, limit } = searchQuerySchema.parse(request.query);
      const gifs = await searchGifs(valkey, q, limit, {
        giphyApiKey: config.GIPHY_API_KEY,
        tenorApiKey: config.TENOR_API_KEY,
        fetchImpl: deps.fetchImpl,
      });
      return reply.status(200).send({ gifs });
    },
  );
};
