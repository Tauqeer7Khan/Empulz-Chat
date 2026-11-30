import type { FastifyPluginAsync } from "fastify";
import type { Redis } from "ioredis";
import type { Pool, PoolClient } from "pg";
import {
  sendMessageSchema,
  editMessageSchema,
  markChannelReadSchema,
  listMessagesQuerySchema,
  listThreadQuerySchema,
  pinnedMessagesResponseSchema,
  threadMessagesResponseSchema,
  extractRoleMentions,
  extractSpecialMentions,
  reactionEmojiSchema,
  MAX_DISTINCT_REACTIONS_PER_MESSAGE,
  WS_PRESENCE_SNAPSHOT_LIMIT,
  WS_PROTOCOL_VERSION,
  z,
  type AttachmentDto,
  type MessageUnfurlDto,
  type ParsedMentionDto,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRateLimiter, type ValkeyRateLimitClient } from "../auth/rate-limiter.js";
import {
  createRequireWorkspaceMember,
  canAccessChannel,
  canModifyMessage,
  hasRole,
  type ChannelAccessResult,
} from "../authz/index.js";
import { extractGitHubTargets } from "../integrations/github-unfurl.js";
import { extractGoogleDriveTargets } from "../integrations/gdrive-unfurl.js";
import { withTenantContext } from "../security/rls-context.js";
import { recordTenantAuditLog } from "../workspaces/audit.js";
import {
  CTRL_USER_CHANNEL,
  publishControlEvent,
  publishWorkspaceEvent,
} from "../realtime/events.js";
import { getWorkspaceOnlineUsers } from "../realtime/presence.js";
import type { MessageDto, PublicMessageDto } from "../realtime/channel-events.js";
import { buildAttachmentUrl } from "../storage/storage-service.js";
import {
  channelParamSchema,
  genericOkSchema,
  messageDtoSchema,
  messageParamSchema,
  openApiDoc,
  pinMessageResponseSchema,
  reactionParamSchema,
  unpinMessageResponseSchema,
} from "../openapi.js";

interface RawHydratedAttachment {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  storageKey: string;
  createdAt: Date | string;
}

interface HydratedMessageRow {
  id: string;
  channel_id: string;
  author_id: string;
  client_msg_id: string;
  kind: "user" | "system";
  body: string;
  parent_id: string | null;
  reply_count: number;
  last_reply_at: Date | null;
  pinned_at: Date | null;
  pinned_by: string | null;
  pinned_by_name: string | null;
  edited_at: Date | null;
  deleted_at: Date | null;
  created_at: Date;
  author_display_name: string;
  reactions: Array<{ emoji: string; count: number; reactedByMe: boolean }> | null;
  mentions: string[] | null;
  user_mentions: Array<{ type: "user"; id: string; name: string }> | null;
  unfurls: MessageUnfurlDto[] | null;
  attachments: RawHydratedAttachment[] | null;
}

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

/**
 * Updates `channels.last_message_id` and `channels.last_message_at` forward-only.
 */
export async function advanceChannelLastMessage(
  client: PoolClient,
  channelId: string,
  messageId: string,
  createdAt: Date | string,
): Promise<void> {
  await client.query(
    `UPDATE channels
     SET last_message_id = $1, last_message_at = $2
     WHERE id = $3
       AND (last_message_id IS NULL OR last_message_id < $1)`,
    [messageId, createdAt, channelId],
  );
}

const MESSAGE_LATERAL_JOINS = `
  JOIN users u ON u.id = p.author_id
  LEFT JOIN users pin_u ON pin_u.id = p.pinned_by
  LEFT JOIN LATERAL (
    SELECT json_agg(
      json_build_object(
        'emoji', agg.emoji,
        'count', agg.cnt,
        'reactedByMe', agg.reacted_by_me
      )
      ORDER BY agg.first_created_at ASC, agg.emoji ASC
    ) AS reactions
    FROM (
      SELECT
        mr.emoji,
        COUNT(*)::int AS cnt,
        BOOL_OR(mr.user_id = $viewerId::uuid) AS reacted_by_me,
        MIN(mr.created_at) AS first_created_at
      FROM message_reactions mr
      WHERE mr.message_id = p.id
      GROUP BY mr.emoji
    ) agg
  ) r ON TRUE
  LEFT JOIN LATERAL (
    SELECT
      json_agg(mm.user_id ORDER BY mm.user_id ASC) AS mentions,
      json_agg(
        json_build_object('type', 'user', 'id', mm.user_id, 'name', mu.display_name)
        ORDER BY mm.user_id ASC
      ) AS user_mentions
    FROM message_mentions mm
    JOIN users mu ON mu.id = mm.user_id
    WHERE mm.message_id = p.id
  ) mn ON TRUE
  LEFT JOIN LATERAL (
    SELECT json_agg(
      json_build_object(
        'id', lu.id,
        'messageId', lu.message_id,
        'url', lu.url,
        'provider', lu.provider,
        'kind', lu.kind,
        'title', lu.title,
        'subtitle', lu.subtitle,
        'state', lu.state,
        'metadata', lu.metadata,
        'fetchedAt', lu.fetched_at
      )
      ORDER BY lu.fetched_at ASC, lu.id ASC
    ) AS unfurls
    FROM link_unfurls lu
    WHERE lu.message_id = p.id
  ) uf ON TRUE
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
    WHERE att.message_id = p.id
      AND att.status = 'ready'
  ) atch ON TRUE
`;

function toPublicDto(row: HydratedMessageRow): PublicMessageDto {
  const specialMentions = row.deleted_at ? [] : extractSpecialMentions(row.body);
  const userMentions = row.deleted_at || !Array.isArray(row.user_mentions) ? [] : row.user_mentions;
  const parsedMentions: ParsedMentionDto[] = [
    ...userMentions,
    ...specialMentions.map((handle) => ({ type: "broadcast" as const, handle })),
  ];

  return {
    id: row.id,
    channelId: row.channel_id,
    authorId: row.author_id,
    author: { displayName: row.author_display_name },
    kind: row.kind,
    body: row.deleted_at ? null : row.body,
    parentId: row.parent_id ?? null,
    replyCount: Number(row.reply_count ?? 0),
    lastReplyAt: row.last_reply_at ?? null,
    pinnedAt: row.pinned_at ?? null,
    pinnedBy: row.pinned_by ?? null,
    pinnedByName: row.pinned_by_name ?? null,
    createdAt: row.created_at,
    editedAt: row.edited_at,
    deletedAt: row.deleted_at,
    reactions: Array.isArray(row.reactions) ? row.reactions : [],
    mentions: Array.isArray(row.mentions) ? row.mentions : [],
    specialMentions,
    parsedMentions,
    unfurls: row.deleted_at ? [] : Array.isArray(row.unfurls) ? row.unfurls : [],
    attachments: row.deleted_at ? [] : mapAttachmentRows(row.attachments),
  };
}

function toViewerDto(row: HydratedMessageRow, viewerUserId: string): MessageDto {
  const dto = toPublicDto(row);
  if (row.author_id === viewerUserId) {
    return { ...dto, clientMsgId: row.client_msg_id };
  }
  return dto;
}

async function fetchHydratedMessageById(
  client: PoolClient,
  channelId: string,
  messageId: string,
  viewerUserId: string,
): Promise<HydratedMessageRow | null> {
  const sql = `
    WITH p AS (
      SELECT
        m.id,
        m.channel_id,
        m.author_id,
        m.client_msg_id,
        m.kind,
        m.body,
        m.parent_id,
        m.reply_count,
        m.last_reply_at,
        m.pinned_at,
        m.pinned_by,
        m.edited_at,
        m.deleted_at,
        m.created_at
      FROM messages m
      WHERE m.channel_id = $1 AND m.id = $2
    )
    SELECT
      p.id,
      p.channel_id,
      p.author_id,
      p.client_msg_id,
      p.kind,
      p.body,
      p.parent_id,
      p.reply_count,
      p.last_reply_at,
      p.pinned_at,
      p.pinned_by,
      pin_u.display_name AS pinned_by_name,
      p.edited_at,
      p.deleted_at,
      p.created_at,
      u.display_name AS author_display_name,
      COALESCE(r.reactions, '[]'::json) AS reactions,
      COALESCE(mn.mentions, '[]'::json) AS mentions,
      COALESCE(mn.user_mentions, '[]'::json) AS user_mentions,
      COALESCE(uf.unfurls, '[]'::json) AS unfurls,
      COALESCE(atch.attachments, '[]'::json) AS attachments
    FROM p
    ${MESSAGE_LATERAL_JOINS.replace("$viewerId::uuid", "$3::uuid")}
  `;

  const res = await client.query<HydratedMessageRow>(sql, [channelId, messageId, viewerUserId]);
  return res.rows[0] ?? null;
}

function mapChannelAccessDenial(reason: ChannelAccessResult["reason"]): {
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
      message: "Join the channel before posting or reacting",
    };
  }
  if (reason === "FORBIDDEN") {
    return { status: 403, code: "FORBIDDEN", message: "Forbidden" };
  }
  return { status: 404, code: "NOT_FOUND", message: "Channel not found" };
}

function parseUuidParam(value: string | undefined): string | null {
  if (!value || !z.string().uuid().safeParse(value).success) {
    return null;
  }
  return value;
}

export const messageRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, valkey, config } = deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  const sendMessageRateLimiter = createRateLimiter(valkey as unknown as ValkeyRateLimitClient, {
    prefix: "msg_write",
    limit: 30,
    windowSeconds: 10,
    keyExtractor: (req) => req.principal?.userId ?? null,
  });

  // POST /workspaces/:workspaceId/channels/:channelId/messages
  fastify.post(
    "/workspaces/:workspaceId/channels/:channelId/messages",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Post a message (with optional mentions and attachments)",
        bearerAuth: true,
        params: channelParamSchema,
        body: sendMessageSchema,
        response: { 201: z.object({ message: messageDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember, sendMessageRateLimiter],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const channelId = parseUuidParam((request.params as { channelId?: string }).channelId);
      if (!channelId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      const body = sendMessageSchema.parse(request.body);
      const uniqueMentions = Array.from(new Set(body.mentions ?? []));
      const uniqueAttachmentIds = Array.from(new Set(body.attachmentIds ?? []));

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const access = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            channelId,
            "post",
          );
          if (!access.allowed) {
            return { denial: access.reason ?? "NOT_FOUND" };
          }

          const policyRes = await client.query<{
            is_announcement: boolean;
            slow_mode_seconds: number;
          }>(
            `SELECT is_announcement, slow_mode_seconds
             FROM channels
             WHERE id = $1 AND workspace_id = $2`,
            [channelId, workspaceId],
          );
          const channelPolicy = policyRes.rows[0];
          const slowModeSeconds = Number(channelPolicy?.slow_mode_seconds ?? 0);

          if (channelPolicy?.is_announcement && !hasRole(workspaceRole, "admin")) {
            return { error: "ANNOUNCEMENT_RESTRICTED" as const };
          }

          if (slowModeSeconds > 0 && !hasRole(workspaceRole, "admin")) {
            const slowModeKey = `slowmode:${channelId}:${principal.userId}`;
            const valkeyWithTtl = valkey as unknown as {
              ttl?: (key: string) => Promise<number>;
            };
            const remainingTtl =
              typeof valkeyWithTtl.ttl === "function" ? await valkeyWithTtl.ttl(slowModeKey) : -2;
            if (remainingTtl > 0) {
              return { error: "SLOW_MODE" as const, retryAfterSeconds: remainingTtl };
            }
          }

          // Validate parent message for thread replies (strictly 1-level flat threads)
          if (body.parentId) {
            const parentRes = await client.query<{ id: string; parent_id: string | null }>(
              `SELECT id, parent_id
               FROM messages
               WHERE id = $1 AND channel_id = $2`,
              [body.parentId, channelId],
            );
            const parentRow = parentRes.rows[0];
            if (!parentRow) {
              return { error: "PARENT_NOT_FOUND" as const };
            }
            if (parentRow.parent_id !== null) {
              return { error: "CANNOT_NEST_THREADS" as const };
            }
          }

          // Pre-check idempotency & validate attachments BEFORE inserting so bad/hijacked attachmentIds fail atomically
          if (uniqueAttachmentIds.length > 0) {
            const existingCheck = await client.query<{ id: string }>(
              `SELECT id
               FROM messages
               WHERE channel_id = $1 AND author_id = $2 AND client_msg_id = $3`,
              [channelId, principal.userId, body.clientMsgId],
            );

            if (existingCheck.rows.length === 0) {
              const attRes = await client.query<{ id: string }>(
                `SELECT id
                 FROM attachments
                 WHERE workspace_id = $1
                   AND uploader_id = $2
                   AND status = 'ready'
                   AND message_id IS NULL
                   AND id = ANY($3::uuid[])
                 FOR UPDATE`,
                [workspaceId, principal.userId, uniqueAttachmentIds],
              );
              if (attRes.rows.length !== uniqueAttachmentIds.length) {
                return { error: "INVALID_ATTACHMENTS" as const };
              }
            }
          }

          // Persist-first with idempotency key (channel_id, author_id, client_msg_id)
          const insertRes = await client.query<{ id: string; created_at: Date }>(
            `INSERT INTO messages (workspace_id, channel_id, author_id, client_msg_id, kind, body, parent_id)
             VALUES ($1, $2, $3, $4, 'user', $5, $6)
             ON CONFLICT (channel_id, author_id, client_msg_id) DO NOTHING
             RETURNING id, created_at`,
            [
              workspaceId,
              channelId,
              principal.userId,
              body.clientMsgId,
              body.body,
              body.parentId ?? null,
            ],
          );

          const isNew = insertRes.rows.length > 0;
          let messageId: string;
          let parentMeta: { replyCount: number; lastReplyAt: Date } | null = null;
          let pushMeta: {
            candidateUserIds: string[];
            channelType: string;
            channelName: string;
          } | null = null;

          if (isNew) {
            messageId = insertRes.rows[0]!.id;
            const createdAt = insertRes.rows[0]!.created_at;

            if (uniqueAttachmentIds.length > 0) {
              await client.query(
                `UPDATE attachments
                 SET message_id = $1
                 WHERE workspace_id = $2
                   AND uploader_id = $3
                   AND status = 'ready'
                   AND message_id IS NULL
                   AND id = ANY($4::uuid[])`,
                [messageId, workspaceId, principal.userId, uniqueAttachmentIds],
              );
            }

            if (body.parentId) {
              // Atomically update parent thread metadata; skip channel unread pointer for thread replies
              const updParent = await client.query<{ reply_count: number; last_reply_at: Date }>(
                `UPDATE messages
                 SET reply_count = reply_count + 1,
                     last_reply_at = NOW()
                 WHERE id = $1 AND channel_id = $2
                 RETURNING reply_count, last_reply_at`,
                [body.parentId, channelId],
              );
              if (updParent.rows[0]) {
                parentMeta = {
                  replyCount: Number(updParent.rows[0].reply_count),
                  lastReplyAt: updParent.rows[0].last_reply_at,
                };
              }
            } else {
              // Update channel latest user message pointer forward-only
              await advanceChannelLastMessage(client, channelId, messageId, createdAt);

              // Author has immediately read their own newly sent message
              await client.query(
                `UPDATE channel_members
                 SET last_read_message_id = $1
                 WHERE channel_id = $2
                   AND user_id = $3
                   AND (last_read_message_id IS NULL OR last_read_message_id < $1)`,
                [messageId, channelId, principal.userId],
              );
            }

            // Resolve direct user mentions + broadcast mentions (@channel, @everyone, @here)
            const specialMentions = extractSpecialMentions(body.body);
            const directRecipientIds: string[] = [];

            const chRes = await client.query<{ type: string; name: string }>(
              `SELECT type, name FROM channels WHERE id = $1`,
              [channelId],
            );
            const chType = chRes.rows[0]?.type ?? "public";
            const chName = chRes.rows[0]?.name ?? "";

            if (uniqueMentions.length > 0) {
              let insertedMentions: Array<{ user_id: string }>;
              if (chType === "public") {
                const mnRes = await client.query<{ user_id: string }>(
                  `INSERT INTO message_mentions (message_id, workspace_id, channel_id, user_id)
                   SELECT $1, $2, $3, wm.user_id
                   FROM workspace_members wm
                   WHERE wm.workspace_id = $2
                     AND wm.user_id = ANY($4::uuid[])
                   ON CONFLICT (message_id, user_id) DO NOTHING
                   RETURNING user_id`,
                  [messageId, workspaceId, channelId, uniqueMentions],
                );
                insertedMentions = mnRes.rows;
              } else {
                const mnRes = await client.query<{ user_id: string }>(
                  `INSERT INTO message_mentions (message_id, workspace_id, channel_id, user_id)
                   SELECT $1, $2, $3, cm.user_id
                   FROM channel_members cm
                   JOIN workspace_members wm
                     ON wm.workspace_id = cm.workspace_id AND wm.user_id = cm.user_id
                   WHERE cm.workspace_id = $2
                     AND cm.channel_id = $3
                     AND cm.user_id = ANY($4::uuid[])
                   ON CONFLICT (message_id, user_id) DO NOTHING
                   RETURNING user_id`,
                  [messageId, workspaceId, channelId, uniqueMentions],
                );
                insertedMentions = mnRes.rows;
              }

              for (const r of insertedMentions) {
                if (r.user_id !== principal.userId) {
                  directRecipientIds.push(r.user_id);
                }
              }
            }

            const pushCandidateSet = new Set<string>(directRecipientIds);
            if (chType === "dm") {
              const dmMembersRes = await client.query<{ user_id: string }>(
                `SELECT user_id
                 FROM channel_members
                 WHERE channel_id = $1 AND user_id <> $2`,
                [channelId, principal.userId],
              );
              for (const row of dmMembersRes.rows) {
                pushCandidateSet.add(row.user_id);
              }
            }
            pushMeta = {
              candidateUserIds: Array.from(pushCandidateSet),
              channelType: chType,
              channelName: chName,
            };

            if (!body.parentId) {
              const usersToIncrement = new Set<string>(directRecipientIds);
              const hasChannelBroadcast =
                specialMentions.includes("channel") || specialMentions.includes("everyone");
              const hasHereBroadcast = !hasChannelBroadcast && specialMentions.includes("here");

              if (hasChannelBroadcast || hasHereBroadcast) {
                const chMembersRes = await client.query<{ user_id: string }>(
                  `SELECT user_id
                   FROM channel_members
                   WHERE channel_id = $1 AND user_id <> $2`,
                  [channelId, principal.userId],
                );
                const otherMemberIds = chMembersRes.rows.map((r) => r.user_id);

                if (hasChannelBroadcast) {
                  for (const uid of otherMemberIds) {
                    usersToIncrement.add(uid);
                  }
                } else if (hasHereBroadcast && otherMemberIds.length > 0) {
                  try {
                    for (
                      let idx = 0;
                      idx < otherMemberIds.length;
                      idx += WS_PRESENCE_SNAPSHOT_LIMIT
                    ) {
                      const chunk = otherMemberIds.slice(idx, idx + WS_PRESENCE_SNAPSHOT_LIMIT);
                      const onlineIds = await getWorkspaceOnlineUsers(
                        valkey as unknown as Redis,
                        chunk,
                      );
                      for (const uid of onlineIds) {
                        usersToIncrement.add(uid);
                      }
                    }
                  } catch (err) {
                    request.log.warn({ err, channelId }, "Failed to resolve @here online presence");
                  }
                }
              }

              // Role mentions (@RoleName / @role-slug) fan-out to role holders in channel
              const mentionableRolesRes = await client.query<{ id: string; name: string }>(
                `SELECT id, name
                 FROM roles
                 WHERE workspace_id = $1 AND is_mentionable = true`,
                [workspaceId],
              );
              if (mentionableRolesRes.rows.length > 0) {
                const matchedRoleNames = new Set(
                  extractRoleMentions(
                    body.body,
                    mentionableRolesRes.rows.map((r) => r.name),
                  ),
                );
                const matchedRoleIds = mentionableRolesRes.rows
                  .filter((r) => matchedRoleNames.has(r.name))
                  .map((r) => r.id);

                if (matchedRoleIds.length > 0) {
                  const roleHoldersRes = await client.query<{ user_id: string }>(
                    `SELECT DISTINCT mr.user_id
                     FROM member_roles mr
                     JOIN channel_members cm
                       ON cm.channel_id = $1 AND cm.user_id = mr.user_id
                     WHERE mr.workspace_id = $2
                       AND mr.role_id = ANY($3::uuid[])
                       AND mr.user_id <> $4`,
                    [channelId, workspaceId, matchedRoleIds, principal.userId],
                  );
                  for (const row of roleHoldersRes.rows) {
                    usersToIncrement.add(row.user_id);
                    pushMeta.candidateUserIds.push(row.user_id);
                  }
                }
              }

              if (usersToIncrement.size > 0) {
                await client.query(
                  `UPDATE channel_members
                   SET unread_mention_count = unread_mention_count + 1
                   WHERE channel_id = $1
                     AND user_id = ANY($2::uuid[])`,
                  [channelId, Array.from(usersToIncrement)],
                );
              }
            }
          } else {
            const existingRes = await client.query<{ id: string }>(
              `SELECT id
               FROM messages
               WHERE channel_id = $1 AND author_id = $2 AND client_msg_id = $3`,
              [channelId, principal.userId, body.clientMsgId],
            );
            messageId = existingRes.rows[0]!.id;
          }

          const hydrated = await fetchHydratedMessageById(
            client,
            channelId,
            messageId,
            principal.userId,
          );

          return { isNew, hydrated: hydrated!, parentMeta, pushMeta, slowModeSeconds };
        },
      );

      if ("denial" in result) {
        const mapped = mapChannelAccessDenial(result.denial);
        return reply.status(mapped.status).send({
          error: { code: mapped.code, message: mapped.message, requestId: request.id },
        });
      }

      if ("error" in result) {
        if (result.error === "ANNOUNCEMENT_RESTRICTED") {
          return reply.status(403).send({
            error: {
              code: "ANNOUNCEMENT_CHANNEL_RESTRICTED",
              message: "Only workspace admins or owners can post in this announcement channel",
              requestId: request.id,
            },
          });
        }
        if (result.error === "SLOW_MODE") {
          reply.header("Retry-After", String(result.retryAfterSeconds));
          return reply.status(429).send({
            error: {
              code: "TOO_MANY_REQUESTS",
              message: `Slow mode is active. You can send another message in ${result.retryAfterSeconds}s.`,
              retryAfter: result.retryAfterSeconds,
              requestId: request.id,
            },
          });
        }
        if (result.error === "PARENT_NOT_FOUND") {
          return reply.status(404).send({
            error: {
              code: "NOT_FOUND",
              message: "Parent message not found",
              requestId: request.id,
            },
          });
        }
        if (result.error === "CANNOT_NEST_THREADS") {
          return reply.status(400).send({
            error: {
              code: "CANNOT_NEST_THREADS",
              message: "Cannot reply to a thread reply; threads are 1-level deep",
              requestId: request.id,
            },
          });
        }
        return reply.status(400).send({
          error: {
            code: "INVALID_ATTACHMENTS",
            message:
              "One or more attachments are missing, unready, already attached, or unauthorized",
            requestId: request.id,
          },
        });
      }

      if (result.isNew) {
        if (result.slowModeSeconds > 0 && !hasRole(workspaceRole, "admin")) {
          const slowModeKey = `slowmode:${channelId}:${principal.userId}`;
          const valkeyWithSet = valkey as unknown as {
            set?: (key: string, val: string, exFlag: "EX", ttl: number) => Promise<unknown>;
          };
          if (typeof valkeyWithSet.set === "function") {
            await valkeyWithSet.set(slowModeKey, "1", "EX", result.slowModeSeconds);
          }
        }
        const publicMessage = toPublicDto(result.hydrated);
        await publishWorkspaceEvent(
          valkey,
          {
            type: "message.created",
            workspaceId,
            channelId,
            data: publicMessage,
          },
          request.log,
        );

        if (body.parentId && result.parentMeta) {
          await publishWorkspaceEvent(
            valkey,
            {
              type: "message.thread_reply",
              workspaceId,
              channelId,
              data: {
                parentId: body.parentId,
                replyCount: result.parentMeta.replyCount,
                lastReplyAt: result.parentMeta.lastReplyAt,
                reply: publicMessage,
              },
            },
            request.log,
          );
        }

        if (result.hydrated.kind === "user" && deps.unfurlDispatcher) {
          const targets = extractGitHubTargets(body.body);
          if (targets.length > 0) {
            try {
              await deps.unfurlDispatcher.enqueue({
                workspaceId,
                channelId,
                messageId: result.hydrated.id,
                authorId: principal.userId,
                urls: targets.map((t) => t.canonicalUrl),
              });
            } catch (err) {
              request.log.warn(
                { err, messageId: result.hydrated.id },
                "Failed to enqueue GitHub unfurl job",
              );
            }
          }

          if (deps.unfurlDispatcher.enqueueGDrive) {
            const gdriveTargets = extractGoogleDriveTargets(body.body);
            if (gdriveTargets.length > 0) {
              try {
                await deps.unfurlDispatcher.enqueueGDrive({
                  workspaceId,
                  channelId,
                  messageId: result.hydrated.id,
                  authorId: principal.userId,
                  urls: gdriveTargets.map((t) => t.canonicalUrl),
                });
              } catch (err) {
                request.log.warn(
                  { err, messageId: result.hydrated.id },
                  "Failed to enqueue Google Drive unfurl job",
                );
              }
            }
          }
        }

        if (
          result.hydrated.kind === "user" &&
          deps.pushDispatcher &&
          result.pushMeta &&
          result.pushMeta.candidateUserIds.length > 0
        ) {
          try {
            const candidateIds = result.pushMeta.candidateUserIds;
            const onlineIds = new Set<string>();
            for (let idx = 0; idx < candidateIds.length; idx += WS_PRESENCE_SNAPSHOT_LIMIT) {
              const chunk = candidateIds.slice(idx, idx + WS_PRESENCE_SNAPSHOT_LIMIT);
              const chunkOnline = await getWorkspaceOnlineUsers(valkey as unknown as Redis, chunk);
              for (const uid of chunkOnline) {
                onlineIds.add(uid);
              }
            }

            const offlineRecipients = candidateIds.filter((uid) => !onlineIds.has(uid));
            if (offlineRecipients.length > 0) {
              const trimmedBody = body.body.trim();
              const excerpt =
                trimmedBody.length > 140 ? `${trimmedBody.slice(0, 137)}...` : trimmedBody;
              const title =
                result.pushMeta.channelType === "dm"
                  ? `Message from ${result.hydrated.author_display_name}`
                  : `${result.hydrated.author_display_name} mentioned you in #${result.pushMeta.channelName}`;
              const deepLinkUrl = `/w/${workspaceId}/c/${channelId}`;

              await Promise.all(
                offlineRecipients.map((userId) =>
                  deps.pushDispatcher!.enqueue({
                    type: "send_push",
                    userId,
                    title,
                    body: excerpt,
                    data: {
                      url: deepLinkUrl,
                      workspaceId,
                      channelId,
                      messageId: result.hydrated.id,
                      ...(body.parentId ? { parentId: body.parentId } : {}),
                    },
                  }),
                ),
              );
            }
          } catch (err) {
            request.log.warn(
              { err, messageId: result.hydrated.id },
              "Failed to enqueue offline push notification jobs",
            );
          }
        }
      }

      return reply.status(result.isNew ? 201 : 200).send({
        message: toViewerDto(result.hydrated, principal.userId),
      });
    },
  );

  // GET /workspaces/:workspaceId/channels/:channelId/messages
  // Keyset pagination strictly on id; single query with reactions & mentions aggregated
  fastify.get(
    "/workspaces/:workspaceId/channels/:channelId/messages",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "List channel messages with keyset pagination",
        bearerAuth: true,
        params: channelParamSchema,
        querystring: listMessagesQuerySchema,
        response: {
          200: z.object({
            messages: z.array(messageDtoSchema),
            hasMore: z.boolean(),
          }),
        },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const channelId = parseUuidParam((request.params as { channelId?: string }).channelId);
      if (!channelId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      const query = listMessagesQuerySchema.parse(request.query ?? {});
      const effectiveLimit = query.after ? (query.limit ?? 200) : (query.limit ?? 50);

      const result = await withTenantContext(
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

          const limitPlusOne = effectiveLimit + 1;
          let pageCte: string;
          let outerOrder: string;
          let params: unknown[];

          if (query.after) {
            pageCte = `
              WITH p AS (
                SELECT m.id, m.channel_id, m.author_id, m.client_msg_id, m.kind, m.body,
                       m.parent_id, m.reply_count, m.last_reply_at,
                       m.pinned_at, m.pinned_by,
                       m.edited_at, m.deleted_at, m.created_at
                FROM messages m
                WHERE m.channel_id = $1 AND m.parent_id IS NULL AND m.id > $2::uuid
                ORDER BY m.id ASC
                LIMIT $3
              )
            `;
            outerOrder = "ORDER BY p.id ASC";
            params = [channelId, query.after, limitPlusOne, principal.userId];
          } else if (query.before) {
            pageCte = `
              WITH p AS (
                SELECT m.id, m.channel_id, m.author_id, m.client_msg_id, m.kind, m.body,
                       m.parent_id, m.reply_count, m.last_reply_at,
                       m.pinned_at, m.pinned_by,
                       m.edited_at, m.deleted_at, m.created_at
                FROM messages m
                WHERE m.channel_id = $1 AND m.parent_id IS NULL AND m.id < $2::uuid
                ORDER BY m.id DESC
                LIMIT $3
              )
            `;
            outerOrder = "ORDER BY p.id DESC";
            params = [channelId, query.before, limitPlusOne, principal.userId];
          } else {
            pageCte = `
              WITH p AS (
                SELECT m.id, m.channel_id, m.author_id, m.client_msg_id, m.kind, m.body,
                       m.parent_id, m.reply_count, m.last_reply_at,
                       m.pinned_at, m.pinned_by,
                       m.edited_at, m.deleted_at, m.created_at
                FROM messages m
                WHERE m.channel_id = $1 AND m.parent_id IS NULL
                ORDER BY m.id DESC
                LIMIT $2
              )
            `;
            outerOrder = "ORDER BY p.id DESC";
            params = [channelId, limitPlusOne, principal.userId];
          }

          const viewerParam = query.after || query.before ? "$4::uuid" : "$3::uuid";
          const sql = `
            ${pageCte}
            SELECT
              p.id,
              p.channel_id,
              p.author_id,
              p.client_msg_id,
              p.kind,
              p.body,
              p.parent_id,
              p.reply_count,
              p.last_reply_at,
              p.pinned_at,
              p.pinned_by,
              pin_u.display_name AS pinned_by_name,
              p.edited_at,
              p.deleted_at,
              p.created_at,
              u.display_name AS author_display_name,
              COALESCE(r.reactions, '[]'::json) AS reactions,
              COALESCE(mn.mentions, '[]'::json) AS mentions,
              COALESCE(mn.user_mentions, '[]'::json) AS user_mentions,
              COALESCE(uf.unfurls, '[]'::json) AS unfurls,
              COALESCE(atch.attachments, '[]'::json) AS attachments
            FROM p
            ${MESSAGE_LATERAL_JOINS.replace("$viewerId::uuid", viewerParam)}
            ${outerOrder}
          `;

          const rowsRes = await client.query<HydratedMessageRow>(sql, params);
          const hasMore = rowsRes.rows.length > effectiveLimit;
          const sliced = rowsRes.rows.slice(0, effectiveLimit);
          const ascendingRows = query.after ? sliced : sliced.reverse();

          return {
            messages: ascendingRows.map((row) => toViewerDto(row, principal.userId)),
            hasMore,
          };
        },
      );

      if ("denial" in result) {
        const mapped = mapChannelAccessDenial(result.denial);
        return reply.status(mapped.status).send({
          error: { code: mapped.code, message: mapped.message, requestId: request.id },
        });
      }

      return reply.status(200).send(result);
    },
  );

  // GET /workspaces/:workspaceId/channels/:channelId/messages/:messageId/thread
  fastify.get(
    "/workspaces/:workspaceId/channels/:channelId/messages/:messageId/thread",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Get parent message and paginated thread replies",
        bearerAuth: true,
        params: messageParamSchema,
        querystring: listThreadQuerySchema,
        response: { 200: threadMessagesResponseSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const paramsObj = request.params as { channelId?: string; messageId?: string };
      const channelId = parseUuidParam(paramsObj.channelId);
      const messageId = parseUuidParam(paramsObj.messageId);
      if (!channelId || !messageId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      const query = listThreadQuerySchema.parse(request.query ?? {});
      const effectiveLimit = query.limit;

      const result = await withTenantContext(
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

          const parentRow = await fetchHydratedMessageById(
            client,
            channelId,
            messageId,
            principal.userId,
          );
          if (!parentRow) {
            return { error: "NOT_FOUND" as const };
          }
          if (parentRow.parent_id !== null) {
            return { error: "CANNOT_NEST_THREADS" as const };
          }

          const limitPlusOne = effectiveLimit + 1;
          const pageCte = query.cursor
            ? `
              WITH p AS (
                SELECT m.id, m.channel_id, m.author_id, m.client_msg_id, m.kind, m.body,
                       m.parent_id, m.reply_count, m.last_reply_at,
                       m.pinned_at, m.pinned_by,
                       m.edited_at, m.deleted_at, m.created_at
                FROM messages m
                WHERE m.channel_id = $1 AND m.parent_id = $2 AND m.id > $3::uuid
                ORDER BY m.id ASC
                LIMIT $4
              )
            `
            : `
              WITH p AS (
                SELECT m.id, m.channel_id, m.author_id, m.client_msg_id, m.kind, m.body,
                       m.parent_id, m.reply_count, m.last_reply_at,
                       m.pinned_at, m.pinned_by,
                       m.edited_at, m.deleted_at, m.created_at
                FROM messages m
                WHERE m.channel_id = $1 AND m.parent_id = $2
                ORDER BY m.id ASC
                LIMIT $3
              )
            `;
          const viewerParam = query.cursor ? "$5::uuid" : "$4::uuid";
          const sqlParams = query.cursor
            ? [channelId, messageId, query.cursor, limitPlusOne, principal.userId]
            : [channelId, messageId, limitPlusOne, principal.userId];

          const sql = `
            ${pageCte}
            SELECT
              p.id,
              p.channel_id,
              p.author_id,
              p.client_msg_id,
              p.kind,
              p.body,
              p.parent_id,
              p.reply_count,
              p.last_reply_at,
              p.pinned_at,
              p.pinned_by,
              pin_u.display_name AS pinned_by_name,
              p.edited_at,
              p.deleted_at,
              p.created_at,
              u.display_name AS author_display_name,
              COALESCE(r.reactions, '[]'::json) AS reactions,
              COALESCE(mn.mentions, '[]'::json) AS mentions,
              COALESCE(mn.user_mentions, '[]'::json) AS user_mentions,
              COALESCE(uf.unfurls, '[]'::json) AS unfurls,
              COALESCE(atch.attachments, '[]'::json) AS attachments
            FROM p
            ${MESSAGE_LATERAL_JOINS.replace("$viewerId::uuid", viewerParam)}
            ORDER BY p.id ASC
          `;

          const rowsRes = await client.query<HydratedMessageRow>(sql, sqlParams);
          const hasMore = rowsRes.rows.length > effectiveLimit;
          const sliced = rowsRes.rows.slice(0, effectiveLimit);
          const replies = sliced.map((row) => toViewerDto(row, principal.userId));
          const nextCursor = hasMore && replies.length > 0 ? replies[replies.length - 1]!.id : null;

          return {
            parentMessage: toViewerDto(parentRow, principal.userId),
            replies,
            nextCursor,
          };
        },
      );

      if ("denial" in result) {
        const mapped = mapChannelAccessDenial(result.denial);
        return reply.status(mapped.status).send({
          error: { code: mapped.code, message: mapped.message, requestId: request.id },
        });
      }

      if ("error" in result) {
        if (result.error === "CANNOT_NEST_THREADS") {
          return reply.status(400).send({
            error: {
              code: "CANNOT_NEST_THREADS",
              message: "Nested threads are not supported",
              requestId: request.id,
            },
          });
        }
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      return reply.status(200).send(result);
    },
  );

  // PATCH /workspaces/:workspaceId/channels/:channelId/messages/:messageId
  fastify.patch(
    "/workspaces/:workspaceId/channels/:channelId/messages/:messageId",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Edit message body",
        bearerAuth: true,
        params: messageParamSchema,
        body: editMessageSchema,
        response: { 200: z.object({ message: messageDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const p = request.params as { channelId?: string; messageId?: string };
      const channelId = parseUuidParam(p.channelId);
      const messageId = parseUuidParam(p.messageId);
      if (!channelId || !messageId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      const body = editMessageSchema.parse(request.body);

      const result = await withTenantContext(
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
            return { error: "CHANNEL_NOT_FOUND" as const };
          }

          const msgRes = await client.query<{
            id: string;
            author_id: string;
            body: string;
            deleted_at: Date | null;
          }>(
            `SELECT id, author_id, body, deleted_at
             FROM messages
             WHERE id = $1 AND channel_id = $2
             FOR UPDATE`,
            [messageId, channelId],
          );

          const existing = msgRes.rows[0];
          if (!existing) {
            return { error: "MESSAGE_NOT_FOUND" as const };
          }

          const authz = canModifyMessage(
            workspaceRole,
            principal.userId,
            { authorId: existing.author_id, deletedAt: existing.deleted_at },
            "edit",
          );
          if (!authz.allowed) {
            return { error: authz.reason ?? ("FORBIDDEN" as const) };
          }

          await client.query(
            `INSERT INTO message_edits (message_id, workspace_id, previous_body, edited_by)
             VALUES ($1, $2, $3, $4)`,
            [messageId, workspaceId, existing.body, principal.userId],
          );

          await client.query(
            `UPDATE messages
             SET body = $1, edited_at = now()
             WHERE id = $2 AND channel_id = $3`,
            [body.body, messageId, channelId],
          );

          const hydrated = await fetchHydratedMessageById(
            client,
            channelId,
            messageId,
            principal.userId,
          );
          return { hydrated: hydrated! };
        },
      );

      if ("error" in result) {
        if (result.error === "CHANNEL_NOT_FOUND" || result.error === "MESSAGE_NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
          });
        }
        if (result.error === "MESSAGE_DELETED") {
          return reply.status(409).send({
            error: {
              code: "CONFLICT",
              message: "Deleted messages cannot be edited",
              requestId: request.id,
            },
          });
        }
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
        });
      }

      await publishWorkspaceEvent(
        valkey,
        {
          type: "message.updated",
          workspaceId,
          channelId,
          data: toPublicDto(result.hydrated),
        },
        request.log,
      );

      return reply.status(200).send({
        message: toViewerDto(result.hydrated, principal.userId),
      });
    },
  );

  // DELETE /workspaces/:workspaceId/channels/:channelId/messages/:messageId
  fastify.delete(
    "/workspaces/:workspaceId/channels/:channelId/messages/:messageId",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Soft-delete a message",
        bearerAuth: true,
        params: messageParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const p = request.params as { channelId?: string; messageId?: string };
      const channelId = parseUuidParam(p.channelId);
      const messageId = parseUuidParam(p.messageId);
      if (!channelId || !messageId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      const result = await withTenantContext(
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
            return { error: "CHANNEL_NOT_FOUND" as const };
          }

          const msgRes = await client.query<{
            id: string;
            author_id: string;
            deleted_at: Date | null;
          }>(
            `SELECT id, author_id, deleted_at
             FROM messages
             WHERE id = $1 AND channel_id = $2
             FOR UPDATE`,
            [messageId, channelId],
          );

          const existing = msgRes.rows[0];
          if (!existing) {
            return { error: "MESSAGE_NOT_FOUND" as const };
          }

          const authz = canModifyMessage(
            workspaceRole,
            principal.userId,
            { authorId: existing.author_id, deletedAt: existing.deleted_at },
            "delete",
          );
          if (!authz.allowed) {
            return { error: "FORBIDDEN" as const };
          }

          const newlyDeleted = existing.deleted_at === null;
          if (newlyDeleted) {
            await client.query(
              `UPDATE messages
               SET deleted_at = now(), body = '', pinned_at = NULL, pinned_by = NULL
               WHERE id = $1 AND channel_id = $2`,
              [messageId, channelId],
            );

            // Audit ONLY admin/owner deletion of someone else's message
            if (existing.author_id !== principal.userId) {
              await recordTenantAuditLog(client, {
                workspaceId,
                actorId: principal.userId,
                actorType: "user",
                action: "message.deleted",
                metadata: {
                  channelId,
                  messageId,
                  targetAuthorId: existing.author_id,
                },
                ipAddress: request.ip,
                userAgent: request.headers["user-agent"],
              });
            }
          }

          const hydrated = await fetchHydratedMessageById(
            client,
            channelId,
            messageId,
            principal.userId,
          );
          return { newlyDeleted, hydrated: hydrated! };
        },
      );

      if ("error" in result) {
        if (result.error === "CHANNEL_NOT_FOUND" || result.error === "MESSAGE_NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
          });
        }
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
        });
      }

      if (result.newlyDeleted) {
        await publishWorkspaceEvent(
          valkey,
          {
            type: "message.deleted",
            workspaceId,
            channelId,
            data: toPublicDto(result.hydrated),
          },
          request.log,
        );
      }

      return reply.status(200).send({
        message: toViewerDto(result.hydrated, principal.userId),
      });
    },
  );

  // PUT /workspaces/:workspaceId/channels/:channelId/messages/:messageId/reactions/:emoji
  fastify.put(
    "/workspaces/:workspaceId/channels/:channelId/messages/:messageId/reactions/:emoji",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Add emoji reaction to message",
        bearerAuth: true,
        params: reactionParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const p = request.params as { channelId?: string; messageId?: string; emoji?: string };
      const channelId = parseUuidParam(p.channelId);
      const messageId = parseUuidParam(p.messageId);
      if (!channelId || !messageId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      const emoji = reactionEmojiSchema.parse(p.emoji);

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const access = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            channelId,
            "post",
          );
          if (!access.allowed) {
            return { denial: access.reason ?? "NOT_FOUND" };
          }

          // Lock parent message row to enforce max 20 distinct emoji race-safely and verify channel match
          const msgRes = await client.query<{ id: string; deleted_at: Date | null }>(
            `SELECT id, deleted_at FROM messages WHERE id = $1 AND channel_id = $2 FOR UPDATE`,
            [messageId, channelId],
          );
          const msg = msgRes.rows[0];
          if (!msg) {
            return { error: "MESSAGE_NOT_FOUND" as const };
          }
          if (msg.deleted_at) {
            return { error: "MESSAGE_DELETED" as const };
          }

          const countRes = await client.query<{ distinct_count: number; emoji_exists: boolean }>(
            `SELECT
               COUNT(DISTINCT emoji)::int AS distinct_count,
               COALESCE(BOOL_OR(emoji = $2), false) AS emoji_exists
             FROM message_reactions
             WHERE message_id = $1`,
            [messageId, emoji],
          );
          const stats = countRes.rows[0]!;
          if (!stats.emoji_exists && stats.distinct_count >= MAX_DISTINCT_REACTIONS_PER_MESSAGE) {
            return { error: "MAX_REACTIONS_EXCEEDED" as const };
          }

          const insertRes = await client.query<{ emoji: string }>(
            `INSERT INTO message_reactions (message_id, workspace_id, user_id, emoji)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (message_id, user_id, emoji) DO NOTHING
             RETURNING emoji`,
            [messageId, workspaceId, principal.userId, emoji],
          );

          return { added: insertRes.rows.length > 0 };
        },
      );

      if ("denial" in result) {
        const mapped = mapChannelAccessDenial(result.denial);
        return reply.status(mapped.status).send({
          error: { code: mapped.code, message: mapped.message, requestId: request.id },
        });
      }

      if ("error" in result) {
        if (result.error === "MESSAGE_NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
          });
        }
        if (result.error === "MESSAGE_DELETED") {
          return reply.status(409).send({
            error: {
              code: "CONFLICT",
              message: "Cannot react to a deleted message",
              requestId: request.id,
            },
          });
        }
        return reply.status(400).send({
          error: {
            code: "BAD_REQUEST",
            message: `Maximum ${MAX_DISTINCT_REACTIONS_PER_MESSAGE} distinct reactions per message exceeded`,
            requestId: request.id,
          },
        });
      }

      if (result.added) {
        await publishWorkspaceEvent(
          valkey,
          {
            type: "reaction.added",
            workspaceId,
            channelId,
            data: { messageId, userId: principal.userId, emoji },
          },
          request.log,
        );
      }

      return reply.status(200).send({ status: "ok" });
    },
  );

  // DELETE /workspaces/:workspaceId/channels/:channelId/messages/:messageId/reactions/:emoji
  fastify.delete(
    "/workspaces/:workspaceId/channels/:channelId/messages/:messageId/reactions/:emoji",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Remove emoji reaction from message",
        bearerAuth: true,
        params: reactionParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const p = request.params as { channelId?: string; messageId?: string; emoji?: string };
      const channelId = parseUuidParam(p.channelId);
      const messageId = parseUuidParam(p.messageId);
      if (!channelId || !messageId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      const emoji = reactionEmojiSchema.parse(p.emoji);

      const result = await withTenantContext(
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
            return { error: "NOT_FOUND" as const };
          }

          const msgRes = await client.query<{ id: string }>(
            `SELECT id FROM messages WHERE id = $1 AND channel_id = $2`,
            [messageId, channelId],
          );
          if (msgRes.rows.length === 0) {
            return { error: "NOT_FOUND" as const };
          }

          const delRes = await client.query<{ emoji: string }>(
            `DELETE FROM message_reactions
             WHERE message_id = $1 AND user_id = $2 AND emoji = $3
             RETURNING emoji`,
            [messageId, principal.userId, emoji],
          );

          return { removed: delRes.rows.length > 0 };
        },
      );

      if ("error" in result) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      if (result.removed) {
        await publishWorkspaceEvent(
          valkey,
          {
            type: "reaction.removed",
            workspaceId,
            channelId,
            data: { messageId, userId: principal.userId, emoji },
          },
          request.log,
        );
      }

      return reply.status(200).send({ status: "ok" });
    },
  );

  // POST /workspaces/:workspaceId/channels/:channelId/read { messageId }
  // Requires channel membership (archived allowed), moves last_read_message_id forward only,
  // recomputes unread_mention_count with bounded count (LIMIT 100), publishes read.updated to ctrl:user
  fastify.post(
    "/workspaces/:workspaceId/channels/:channelId/read",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Advance channel read pointer",
        bearerAuth: true,
        params: channelParamSchema,
        body: markChannelReadSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const channelId = parseUuidParam((request.params as { channelId?: string }).channelId);
      if (!channelId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      const body = markChannelReadSchema.parse(request.body);

      const result = await withTenantContext(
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

          const memRes = await client.query<{
            last_read_message_id: string | null;
          }>(
            `SELECT last_read_message_id
             FROM channel_members
             WHERE channel_id = $1 AND user_id = $2
             FOR UPDATE`,
            [channelId, principal.userId],
          );
          if (memRes.rows.length === 0) {
            return { denial: "NOT_CHANNEL_MEMBER" as const };
          }

          // Message must belong to this channel
          const msgRes = await client.query<{ id: string }>(
            `SELECT id FROM messages WHERE id = $1 AND channel_id = $2`,
            [body.messageId, channelId],
          );
          if (msgRes.rows.length === 0) {
            return { error: "MESSAGE_NOT_FOUND" as const };
          }

          const existingLastRead = memRes.rows[0]!.last_read_message_id;
          const nextLastReadId =
            !existingLastRead || existingLastRead < body.messageId
              ? body.messageId
              : existingLastRead;

          // Bounded mention count over (channel_id, user_id, message_id) index
          const mentionRes = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt
             FROM (
               SELECT message_id
               FROM message_mentions
               WHERE channel_id = $1
                 AND user_id = $2
                 AND message_id > $3::uuid
               ORDER BY message_id ASC
               LIMIT 100
             ) sub`,
            [channelId, principal.userId, nextLastReadId],
          );
          const mentionCount = mentionRes.rows[0]?.cnt ?? 0;

          await client.query(
            `UPDATE channel_members
             SET last_read_message_id = $1,
                 unread_mention_count = $2
             WHERE channel_id = $3 AND user_id = $4`,
            [nextLastReadId, mentionCount, channelId, principal.userId],
          );

          return { lastReadMessageId: nextLastReadId, mentionCount };
        },
      );

      if ("denial" in result) {
        const mapped = mapChannelAccessDenial(result.denial);
        return reply.status(mapped.status).send({
          error: { code: mapped.code, message: mapped.message, requestId: request.id },
        });
      }

      if ("error" in result) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      await publishControlEvent(
        valkey,
        CTRL_USER_CHANNEL,
        {
          v: WS_PROTOCOL_VERSION,
          type: "read.updated",
          userId: principal.userId,
          workspaceId,
          channelId,
          lastReadMessageId: result.lastReadMessageId,
          mentionCount: result.mentionCount,
        },
        request.log,
      );

      return reply.status(200).send(result);
    },
  );

  // POST /workspaces/:workspaceId/channels/:channelId/messages/:messageId/pin
  fastify.post(
    "/workspaces/:workspaceId/channels/:channelId/messages/:messageId/pin",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Pin a message to a channel",
        bearerAuth: true,
        params: messageParamSchema,
        response: { 200: pinMessageResponseSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const p = request.params as { channelId?: string; messageId?: string };
      const channelId = parseUuidParam(p.channelId);
      const messageId = parseUuidParam(p.messageId);
      if (!channelId || !messageId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const access = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            channelId,
            "post",
          );
          if (!access.allowed) {
            return { denial: access.reason ?? "NOT_FOUND" };
          }

          const msgRes = await client.query<{
            id: string;
            deleted_at: Date | null;
            pinned_at: Date | null;
          }>(
            `SELECT id, deleted_at, pinned_at
             FROM messages
             WHERE id = $1 AND channel_id = $2
             FOR UPDATE`,
            [messageId, channelId],
          );
          const existing = msgRes.rows[0];
          if (!existing) {
            return { error: "MESSAGE_NOT_FOUND" as const };
          }
          if (existing.deleted_at !== null) {
            return { error: "MESSAGE_DELETED" as const };
          }

          const newlyPinned = existing.pinned_at === null;
          if (newlyPinned) {
            const countRes = await client.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt
               FROM messages
               WHERE channel_id = $1 AND pinned_at IS NOT NULL`,
              [channelId],
            );
            if ((countRes.rows[0]?.cnt ?? 0) >= 50) {
              return { error: "PIN_LIMIT_REACHED" as const };
            }

            await client.query(
              `UPDATE messages
               SET pinned_at = now(), pinned_by = $3
               WHERE id = $1 AND channel_id = $2`,
              [messageId, channelId, principal.userId],
            );

            await recordTenantAuditLog(client, {
              workspaceId,
              actorId: principal.userId,
              actorType: "user",
              action: "message.pinned",
              metadata: { channelId, messageId },
              ipAddress: request.ip,
              userAgent: request.headers["user-agent"],
            });
          }

          const hydrated = await fetchHydratedMessageById(
            client,
            channelId,
            messageId,
            principal.userId,
          );
          return { newlyPinned, hydrated: hydrated! };
        },
      );

      if ("denial" in result) {
        const mapped = mapChannelAccessDenial(result.denial);
        return reply.status(mapped.status).send({
          error: { code: mapped.code, message: mapped.message, requestId: request.id },
        });
      }

      if ("error" in result) {
        if (result.error === "MESSAGE_NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
          });
        }
        if (result.error === "MESSAGE_DELETED") {
          return reply.status(409).send({
            error: {
              code: "CONFLICT",
              message: "Deleted messages cannot be pinned",
              requestId: request.id,
            },
          });
        }
        return reply.status(400).send({
          error: {
            code: "PIN_LIMIT_REACHED",
            message: "Maximum of 50 pinned messages reached for this channel",
            requestId: request.id,
          },
        });
      }

      if (result.newlyPinned) {
        const publicMessage = toPublicDto(result.hydrated);
        await publishWorkspaceEvent(
          valkey,
          {
            type: "message.pinned",
            workspaceId,
            channelId,
            data: {
              channelId,
              message: publicMessage,
              pinnedBy: {
                id: principal.userId,
                displayName: publicMessage.pinnedByName ?? null,
              },
            },
          },
          request.log,
        );
      }

      return reply.status(200).send({
        ok: true,
        message: toViewerDto(result.hydrated, principal.userId),
      });
    },
  );

  // DELETE /workspaces/:workspaceId/channels/:channelId/messages/:messageId/pin
  fastify.delete(
    "/workspaces/:workspaceId/channels/:channelId/messages/:messageId/pin",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Unpin a message from a channel",
        bearerAuth: true,
        params: messageParamSchema,
        response: { 200: unpinMessageResponseSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const p = request.params as { channelId?: string; messageId?: string };
      const channelId = parseUuidParam(p.channelId);
      const messageId = parseUuidParam(p.messageId);
      if (!channelId || !messageId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const access = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            channelId,
            "post",
          );
          if (!access.allowed) {
            return { denial: access.reason ?? "NOT_FOUND" };
          }

          const msgRes = await client.query<{
            id: string;
            pinned_at: Date | null;
            pinned_by: string | null;
          }>(
            `SELECT id, pinned_at, pinned_by
             FROM messages
             WHERE id = $1 AND channel_id = $2
             FOR UPDATE`,
            [messageId, channelId],
          );
          const existing = msgRes.rows[0];
          if (!existing) {
            return { error: "MESSAGE_NOT_FOUND" as const };
          }

          if (
            existing.pinned_at !== null &&
            existing.pinned_by !== principal.userId &&
            !hasRole(workspaceRole, "admin")
          ) {
            return { error: "FORBIDDEN" as const };
          }

          const newlyUnpinned = existing.pinned_at !== null;
          if (newlyUnpinned) {
            await client.query(
              `UPDATE messages
               SET pinned_at = NULL, pinned_by = NULL
               WHERE id = $1 AND channel_id = $2`,
              [messageId, channelId],
            );

            await recordTenantAuditLog(client, {
              workspaceId,
              actorId: principal.userId,
              actorType: "user",
              action: "message.unpinned",
              metadata: { channelId, messageId },
              ipAddress: request.ip,
              userAgent: request.headers["user-agent"],
            });
          }

          return { newlyUnpinned };
        },
      );

      if ("denial" in result) {
        const mapped = mapChannelAccessDenial(result.denial);
        return reply.status(mapped.status).send({
          error: { code: mapped.code, message: mapped.message, requestId: request.id },
        });
      }

      if ("error" in result) {
        if (result.error === "MESSAGE_NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
          });
        }
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
        });
      }

      if (result.newlyUnpinned) {
        await publishWorkspaceEvent(
          valkey,
          {
            type: "message.unpinned",
            workspaceId,
            channelId,
            data: { messageId, channelId },
          },
          request.log,
        );
      }

      return reply.status(200).send({ ok: true, messageId });
    },
  );

  // GET /workspaces/:workspaceId/channels/:channelId/pins
  fastify.get(
    "/workspaces/:workspaceId/channels/:channelId/pins",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "List pinned messages in a channel",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: pinnedMessagesResponseSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const channelId = parseUuidParam((request.params as { channelId?: string }).channelId);
      if (!channelId) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      const result = await withTenantContext(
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

          const sql = `
            WITH p AS (
              SELECT m.id, m.channel_id, m.author_id, m.client_msg_id, m.kind, m.body,
                     m.parent_id, m.reply_count, m.last_reply_at,
                     m.pinned_at, m.pinned_by,
                     m.edited_at, m.deleted_at, m.created_at
              FROM messages m
              WHERE m.channel_id = $1
                AND m.pinned_at IS NOT NULL
                AND m.deleted_at IS NULL
              ORDER BY m.pinned_at DESC, m.id DESC
              LIMIT 50
            )
            SELECT
              p.id,
              p.channel_id,
              p.author_id,
              p.client_msg_id,
              p.kind,
              p.body,
              p.parent_id,
              p.reply_count,
              p.last_reply_at,
              p.pinned_at,
              p.pinned_by,
              pin_u.display_name AS pinned_by_name,
              p.edited_at,
              p.deleted_at,
              p.created_at,
              u.display_name AS author_display_name,
              COALESCE(r.reactions, '[]'::json) AS reactions,
              COALESCE(mn.mentions, '[]'::json) AS mentions,
              COALESCE(mn.user_mentions, '[]'::json) AS user_mentions,
              COALESCE(uf.unfurls, '[]'::json) AS unfurls,
              COALESCE(atch.attachments, '[]'::json) AS attachments
            FROM p
            ${MESSAGE_LATERAL_JOINS.replace("$viewerId::uuid", "$2::uuid")}
            ORDER BY p.pinned_at DESC, p.id DESC
          `;

          const rowsRes = await client.query<HydratedMessageRow>(sql, [
            channelId,
            principal.userId,
          ]);
          return {
            pinnedMessages: rowsRes.rows.map((row) => toViewerDto(row, principal.userId)),
          };
        },
      );

      if ("denial" in result) {
        const mapped = mapChannelAccessDenial(result.denial);
        return reply.status(mapped.status).send({
          error: { code: mapped.code, message: mapped.message, requestId: request.id },
        });
      }

      return reply.status(200).send(result);
    },
  );
};
