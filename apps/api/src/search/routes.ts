import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import {
  parseSearchQuery,
  searchMessagesQuerySchema,
  z,
  type AttachmentDto,
  type SearchMessageItemDto,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRateLimiter, type ValkeyRateLimitClient } from "../auth/rate-limiter.js";
import { createRequireWorkspaceMember } from "../authz/index.js";
import { withTenantContext } from "../security/rls-context.js";
import { buildAttachmentUrl } from "../storage/storage-service.js";
import { openApiDoc, searchMessagesResponseSchema, workspaceIdParamSchema } from "../openapi.js";

export interface SearchRoutesOptions {
  deps: AppDependencies;
}

interface RawHydratedAttachment {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  storageKey: string;
  createdAt: Date | string;
}

interface SearchRow {
  id: string;
  channel_id: string;
  channel_name: string | null;
  channel_type: "public" | "private" | "dm";
  author_id: string;
  author_display_name: string | null;
  author_avatar_url: string | null;
  body: string;
  created_at: Date;
  edited_at: Date | null;
  attachments: RawHydratedAttachment[] | null;
}

const uuidSchema = z.string().uuid();

function mapAttachmentRows(rows: RawHydratedAttachment[] | null | undefined): AttachmentDto[] {
  if (!Array.isArray(rows)) return [];
  return rows.map((a) => ({
    id: a.id,
    fileName: a.fileName,
    fileSize: a.fileSize,
    mimeType: a.mimeType,
    url: buildAttachmentUrl(a.storageKey),
    createdAt: a.createdAt,
  }));
}

export const searchRoutes: FastifyPluginAsync<SearchRoutesOptions> = async (fastify, opts) => {
  const { db, valkey, config } = opts.deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  const searchRateLimiter = createRateLimiter(valkey as unknown as ValkeyRateLimitClient, {
    prefix: "msg_search",
    limit: 20,
    windowSeconds: 60,
    keyExtractor: (req) => req.principal?.userId ?? null,
  });

  // GET /workspaces/:workspaceId/messages/search
  // Hybrid FTS + pg_trgm search with operators (in:, from:, has:, before:, after:)
  // Strictly scoped by tenant RLS and caller's channel_members rows using keyset cursor pagination
  fastify.get(
    "/workspaces/:workspaceId/messages/search",
    {
      ...openApiDoc({
        tags: ["Search"],
        summary: "Search messages across joined channels with operators and fuzzy matching",
        description:
          "Supports search operators (`in:#channel`, `from:@user`, `has:file|image|link`, `before:YYYY-MM-DD`, `after:YYYY-MM-DD`) and hybrid Postgres FTS + pg_trgm matching, strictly scoped to channels the caller has joined.",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        querystring: searchMessagesQuerySchema,
        response: { 200: searchMessagesResponseSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember, searchRateLimiter],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const query = searchMessagesQuerySchema.parse(request.query ?? {});
      const parsed = parseSearchQuery(query.q);

      const data = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const conditions: string[] = [
            "m.workspace_id = $2::uuid",
            "m.deleted_at IS NULL",
            "m.kind = 'user'",
          ];
          const params: unknown[] = [principal.userId, workspaceId];

          const pushParam = (val: unknown): string => {
            params.push(val);
            return `$${params.length}`;
          };

          if (query.channelId) {
            const p = pushParam(query.channelId);
            conditions.push(`m.channel_id = ${p}::uuid`);
          }

          if (parsed.channelFilter) {
            if (uuidSchema.safeParse(parsed.channelFilter).success) {
              const p = pushParam(parsed.channelFilter);
              conditions.push(`m.channel_id = ${p}::uuid`);
            } else {
              const p = pushParam(parsed.channelFilter);
              conditions.push(`LOWER(c.name) = LOWER(${p})`);
            }
          }

          if (query.authorId) {
            const p = pushParam(query.authorId);
            conditions.push(`m.author_id = ${p}::uuid`);
          }

          if (parsed.authorFilter) {
            if (uuidSchema.safeParse(parsed.authorFilter).success) {
              const p = pushParam(parsed.authorFilter);
              conditions.push(`m.author_id = ${p}::uuid`);
            } else {
              const p = pushParam(parsed.authorFilter);
              conditions.push(
                `(LOWER(u.display_name) = LOWER(${p}) OR LOWER(SPLIT_PART(u.email, '@', 1)) = LOWER(${p}) OR LOWER(REPLACE(u.display_name, ' ', '')) = LOWER(${p}))`,
              );
            }
          }

          if (parsed.hasFilter === "file") {
            conditions.push(
              `EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id AND a.status = 'ready')`,
            );
          } else if (parsed.hasFilter === "image") {
            conditions.push(
              `EXISTS (SELECT 1 FROM attachments a WHERE a.message_id = m.id AND a.status = 'ready' AND a.mime_type LIKE 'image/%')`,
            );
          } else if (parsed.hasFilter === "link") {
            conditions.push(
              `(EXISTS (SELECT 1 FROM link_unfurls lu WHERE lu.message_id = m.id) OR m.body ~* 'https?://[^\\s]+')`,
            );
          }

          if (parsed.afterDate) {
            const p = pushParam(parsed.afterDate);
            conditions.push(`m.created_at >= (${p}::date::timestamp AT TIME ZONE 'UTC')`);
          }

          if (parsed.beforeDate) {
            const p = pushParam(parsed.beforeDate);
            conditions.push(`m.created_at < (${p}::date::timestamp AT TIME ZONE 'UTC')`);
          }

          if (query.before) {
            const p = pushParam(query.before);
            conditions.push(`m.id < ${p}::uuid`);
          }

          if (parsed.textQuery.length > 0) {
            const isPhraseQuery = parsed.textQuery.includes('"');
            const p = pushParam(parsed.textQuery);
            if (isPhraseQuery) {
              conditions.push(
                `to_tsvector('english', m.body) @@ websearch_to_tsquery('english', ${p})`,
              );
            } else {
              await client.query(
                "SELECT set_config('pg_trgm.word_similarity_threshold', '0.5', true)",
              );
              conditions.push(
                `(to_tsvector('english', m.body) @@ websearch_to_tsquery('english', ${p}) OR (char_length(${p}) >= 3 AND ${p} <% m.body))`,
              );
            }
          }

          const limitParam = pushParam(query.limit + 1);

          const res = await client.query<SearchRow>(
            `SELECT
               m.id,
               m.channel_id,
               c.name AS channel_name,
               c.type AS channel_type,
               m.author_id,
               u.display_name AS author_display_name,
               u.avatar_url AS author_avatar_url,
               m.body,
               m.created_at,
               m.edited_at,
               COALESCE(atch.attachments, '[]'::json) AS attachments
             FROM messages m
             INNER JOIN channel_members cm
               ON cm.channel_id = m.channel_id
              AND cm.user_id = $1::uuid
             INNER JOIN channels c
               ON c.id = m.channel_id
              AND c.workspace_id = $2::uuid
             LEFT JOIN users u
               ON u.id = m.author_id
             LEFT JOIN LATERAL (
               SELECT json_agg(
                 json_build_object(
                   'id', att.id,
                   'fileName', att.file_name,
                   'fileSize', att.file_size,
                   'mimeType', att.mime_type,
                   'storageKey', att.storage_key,
                   'createdAt', att.created_at
                 )
                 ORDER BY att.created_at ASC, att.id ASC
               ) AS attachments
               FROM attachments att
               WHERE att.message_id = m.id
                 AND att.status = 'ready'
             ) atch ON TRUE
             WHERE ${conditions.join("\n               AND ")}
             ORDER BY m.id DESC
             LIMIT ${limitParam}`,
            params,
          );

          const hasMore = res.rows.length > query.limit;
          const sliced = res.rows.slice(0, query.limit);
          const nextCursor = hasMore && sliced.length > 0 ? sliced[sliced.length - 1]!.id : null;

          const items: SearchMessageItemDto[] = sliced.map((row) => ({
            id: row.id,
            channelId: row.channel_id,
            channelName: row.channel_name,
            channelType: row.channel_type,
            author: {
              id: row.author_id,
              displayName: row.author_display_name ?? "Unknown User",
              avatarUrl: row.author_avatar_url ?? null,
            },
            body: row.body,
            createdAt: row.created_at,
            editedAt: row.edited_at,
            attachments: mapAttachmentRows(row.attachments),
          }));

          return { items, nextCursor };
        },
      );

      return reply.status(200).send({ data });
    },
  );
};
