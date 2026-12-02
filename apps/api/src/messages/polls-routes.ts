import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool, PoolClient } from "pg";
import {
  createPollSchema,
  votePollSchema,
  z,
  type PollDto,
  type PollOptionDto,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { canAccessChannel, createRequireWorkspaceMember, hasRole } from "../authz/index.js";
import { isChannelFrozen } from "../channels/moderation-store.js";
import { createBlockLoginDemoUserPreHandler } from "../login-demo/guard.js"; // LOGIN-DEMO (removable)
import { channelParamSchema, genericOkSchema, openApiDoc } from "../openapi.js";
import { allocateChannelSeq, appendChannelEvent } from "../realtime/channel-events.js";
import { publishWorkspaceEvent } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";

const pollParamSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID"),
  pollId: z.string().uuid("Invalid poll ID"),
});

interface PollRow {
  id: string;
  workspace_id: string;
  channel_id: string;
  message_id: string;
  creator_id: string;
  question: string;
  is_multiple_choice: boolean;
  is_anonymous: boolean;
  closed_at: Date | string | null;
  created_at: Date | string;
}

interface PollOptionRow {
  id: string;
  poll_id: string;
  text: string;
  position: number;
}

interface PollVoteRow {
  poll_id: string;
  option_id: string;
  user_id: string;
  display_name: string | null;
}

export async function buildPollsByMessageIds(
  client: PoolClient,
  messageIds: string[],
  viewerUserId?: string,
): Promise<Map<string, PollDto>> {
  const map = new Map<string, PollDto>();
  if (messageIds.length === 0) return map;

  const pollsRes = await client.query<PollRow>(
    `SELECT id, workspace_id, channel_id, message_id, creator_id, question,
            is_multiple_choice, is_anonymous, closed_at, created_at
     FROM polls
     WHERE message_id = ANY($1::uuid[])`,
    [messageIds],
  );
  if (pollsRes.rows.length === 0) return map;

  const pollIds = pollsRes.rows.map((p) => p.id);
  const [optionsRes, votesRes] = await Promise.all([
    client.query<PollOptionRow>(
      `SELECT id, poll_id, text, position
       FROM poll_options
       WHERE poll_id = ANY($1::uuid[])
       ORDER BY position ASC, id ASC`,
      [pollIds],
    ),
    client.query<PollVoteRow>(
      `SELECT pv.poll_id, pv.option_id, pv.user_id, u.display_name
       FROM poll_votes pv
       LEFT JOIN users u ON u.id = pv.user_id
       WHERE pv.poll_id = ANY($1::uuid[])`,
      [pollIds],
    ),
  ]);

  const optionsByPoll = new Map<string, PollOptionRow[]>();
  for (const opt of optionsRes.rows) {
    const arr = optionsByPoll.get(opt.poll_id) ?? [];
    arr.push(opt);
    optionsByPoll.set(opt.poll_id, arr);
  }

  const votesByPoll = new Map<string, PollVoteRow[]>();
  for (const v of votesRes.rows) {
    const arr = votesByPoll.get(v.poll_id) ?? [];
    arr.push(v);
    votesByPoll.set(v.poll_id, arr);
  }

  for (const p of pollsRes.rows) {
    const opts = optionsByPoll.get(p.id) ?? [];
    const votes = votesByPoll.get(p.id) ?? [];

    const userVotes = viewerUserId
      ? votes.filter((v) => v.user_id === viewerUserId).map((v) => v.option_id)
      : [];

    const mappedOptions: PollOptionDto[] = opts.map((opt) => {
      const optVotes = votes.filter((v) => v.option_id === opt.id);
      const base: PollOptionDto = {
        id: opt.id,
        text: opt.text,
        position: Number(opt.position),
        voteCount: optVotes.length,
      };
      if (!p.is_anonymous) {
        base.voters = optVotes.map((v) => ({
          userId: v.user_id,
          displayName: v.display_name ?? "Member",
        }));
      }
      return base;
    });

    const dto: PollDto = {
      id: p.id,
      workspaceId: p.workspace_id,
      channelId: p.channel_id,
      messageId: p.message_id,
      creatorId: p.creator_id,
      question: p.question,
      isMultipleChoice: Boolean(p.is_multiple_choice),
      isAnonymous: Boolean(p.is_anonymous),
      closedAt:
        p.closed_at === null
          ? null
          : p.closed_at instanceof Date
            ? p.closed_at.toISOString()
            : new Date(p.closed_at).toISOString(),
      createdAt:
        p.created_at instanceof Date
          ? p.created_at.toISOString()
          : new Date(p.created_at).toISOString(),
      totalVotes: votes.length,
      userVotes,
      options: mappedOptions,
    };

    map.set(p.message_id, dto);
  }

  return map;
}

async function buildPollById(
  client: PoolClient,
  pollId: string,
  viewerUserId?: string,
): Promise<PollDto | null> {
  const res = await client.query<{ message_id: string }>(
    `SELECT message_id FROM polls WHERE id = $1`,
    [pollId],
  );
  const msgId = res.rows[0]?.message_id;
  if (!msgId) return null;
  const map = await buildPollsByMessageIds(client, [msgId], viewerUserId);
  return map.get(msgId) ?? null;
}

export const pollsRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  options,
) => {
  const { db, valkey, config } = options.deps;
  const pool = db as unknown as Pool;
  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);
  const blockLoginDemoUser = createBlockLoginDemoUserPreHandler(db);

  // POST /workspaces/:workspaceId/channels/:channelId/polls
  fastify.post(
    "/workspaces/:workspaceId/channels/:channelId/polls",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Create a native poll message in a channel",
        bearerAuth: true,
        params: channelParamSchema,
        body: createPollSchema,
        response: { 201: genericOkSchema },
      }),
      preHandler: [requireAuth, blockLoginDemoUser, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, channelId } = channelParamSchema.parse(request.params);
      const body = createPollSchema.parse(request.body);
      const userId = request.principal!.userId;
      const workspaceRole = request.membership!.role;

      if (!hasRole(workspaceRole, "admin") && (await isChannelFrozen(valkey, channelId))) {
        return reply.status(403).send({
          error: {
            code: "CHANNEL_FROZEN",
            message: "This channel is currently frozen by a moderator.",
            requestId: request.id,
          },
        });
      }

      const result = await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
        const access = await canAccessChannel(client, { userId, workspaceRole }, channelId, "post");
        if (!access.allowed) {
          return { error: access.reason ?? "NOT_FOUND" };
        }

        const seq = await allocateChannelSeq(client, channelId);
        const clientMsgId = crypto.randomUUID();

        const msgRes = await client.query<{
          id: string;
          created_at: Date;
        }>(
          `INSERT INTO messages (workspace_id, channel_id, seq, author_id, client_msg_id, kind, body)
           VALUES ($1, $2, $3, $4, $5, 'poll', $6)
           RETURNING id, created_at`,
          [workspaceId, channelId, seq, userId, clientMsgId, body.question],
        );
        const msgRow = msgRes.rows[0]!;

        const closedAt =
          body.closesInSeconds !== undefined
            ? new Date(Date.now() + body.closesInSeconds * 1000)
            : null;

        const pollRes = await client.query<{ id: string }>(
          `INSERT INTO polls (workspace_id, channel_id, message_id, creator_id, question, is_multiple_choice, is_anonymous, closed_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id`,
          [
            workspaceId,
            channelId,
            msgRow.id,
            userId,
            body.question,
            Boolean(body.isMultipleChoice),
            Boolean(body.isAnonymous),
            closedAt,
          ],
        );
        const pollId = pollRes.rows[0]!.id;

        for (let i = 0; i < body.options.length; i++) {
          await client.query(
            `INSERT INTO poll_options (poll_id, text, position)
             VALUES ($1, $2, $3)`,
            [pollId, body.options[i]!, i],
          );
        }

        const userRes = await client.query<{ display_name: string }>(
          `SELECT display_name FROM users WHERE id = $1`,
          [userId],
        );
        const displayName = userRes.rows[0]?.display_name ?? "Member";
        const poll = await buildPollById(client, pollId, userId);

        const messageDto = {
          id: msgRow.id,
          channelId,
          seq,
          authorId: userId,
          clientMsgId,
          author: { displayName },
          kind: "poll" as const,
          body: body.question,
          poll,
          parentId: null,
          replyCount: 0,
          lastReplyAt: null,
          pinnedAt: null,
          pinnedBy: null,
          pinnedByName: null,
          createdAt: msgRow.created_at.toISOString(),
          editedAt: null,
          deletedAt: null,
          reactions: [],
          mentions: [],
          specialMentions: [],
          parsedMentions: [],
          unfurls: [],
          attachments: [],
        };

        await appendChannelEvent(client, {
          workspaceId,
          channelId,
          seq,
          type: "message.created",
          payload: messageDto,
        });

        return { error: null, messageDto, poll: poll! };
      });

      if (result.error) {
        const status = result.error === "FORBIDDEN" ? 403 : 404;
        return reply.status(status).send({
          error: {
            code: result.error,
            message: status === 403 ? "Cannot post in this channel" : "Channel not found",
            requestId: request.id,
          },
        });
      }

      const publicDto = { ...result.messageDto! };
      delete (publicDto as { clientMsgId?: string }).clientMsgId;
      await publishWorkspaceEvent(
        valkey,
        {
          type: "message.created",
          workspaceId,
          channelId,
          data: {
            ...publicDto,
            poll: { ...result.poll!, userVotes: [] },
          },
        },
        request.log,
      );

      return reply.status(201).send({
        message: result.messageDto,
        poll: result.poll,
      });
    },
  );

  // POST /workspaces/:workspaceId/polls/:pollId/vote
  fastify.post(
    "/workspaces/:workspaceId/polls/:pollId/vote",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Submit or update vote(s) on a poll",
        bearerAuth: true,
        params: pollParamSchema,
        body: votePollSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, blockLoginDemoUser, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, pollId } = pollParamSchema.parse(request.params);
      const body = votePollSchema.parse(request.body);
      const userId = request.principal!.userId;
      const workspaceRole = request.membership!.role;

      const uniqueOptionIds = [...new Set(body.optionIds)];

      const result = await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
        const pollRes = await client.query<{
          id: string;
          channel_id: string;
          is_multiple_choice: boolean;
          closed_at: Date | null;
        }>(
          `SELECT id, channel_id, is_multiple_choice, closed_at
           FROM polls
           WHERE id = $1 AND workspace_id = $2
           FOR UPDATE`,
          [pollId, workspaceId],
        );
        const pollRow = pollRes.rows[0];
        if (!pollRow) {
          return { error: "NOT_FOUND" as const };
        }

        const access = await canAccessChannel(
          client,
          { userId, workspaceRole },
          pollRow.channel_id,
          "read",
        );
        if (!access.allowed) {
          return { error: "NOT_FOUND" as const };
        }

        if (pollRow.closed_at && pollRow.closed_at.getTime() <= Date.now()) {
          return { error: "POLL_CLOSED" as const };
        }

        if (!pollRow.is_multiple_choice && uniqueOptionIds.length > 1) {
          return { error: "SINGLE_CHOICE_ONLY" as const };
        }

        const validOptsRes = await client.query<{ id: string }>(
          `SELECT id FROM poll_options WHERE poll_id = $1 AND id = ANY($2::uuid[])`,
          [pollId, uniqueOptionIds],
        );
        if (validOptsRes.rows.length !== uniqueOptionIds.length) {
          return { error: "INVALID_OPTION" as const };
        }

        await client.query(`DELETE FROM poll_votes WHERE poll_id = $1 AND user_id = $2`, [
          pollId,
          userId,
        ]);

        for (const optId of uniqueOptionIds) {
          await client.query(
            `INSERT INTO poll_votes (poll_id, option_id, user_id)
             VALUES ($1, $2, $3)
             ON CONFLICT (poll_id, option_id, user_id) DO NOTHING`,
            [pollId, optId, userId],
          );
        }

        const poll = await buildPollById(client, pollId, userId);
        return { error: null, poll: poll!, channelId: pollRow.channel_id };
      });

      if (result.error === "NOT_FOUND") {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Poll not found", requestId: request.id },
        });
      }
      if (result.error === "POLL_CLOSED") {
        return reply.status(400).send({
          error: { code: "POLL_CLOSED", message: "This poll is closed", requestId: request.id },
        });
      }
      if (result.error === "SINGLE_CHOICE_ONLY") {
        return reply.status(400).send({
          error: {
            code: "SINGLE_CHOICE_ONLY",
            message: "This poll only allows a single option",
            requestId: request.id,
          },
        });
      }
      if (result.error === "INVALID_OPTION") {
        return reply.status(400).send({
          error: { code: "INVALID_OPTION", message: "Invalid poll option", requestId: request.id },
        });
      }

      const voteCounts: Record<string, number> = {};
      for (const opt of result.poll!.options) {
        voteCounts[opt.id] = opt.voteCount;
      }

      await publishWorkspaceEvent(
        valkey,
        {
          type: "poll.updated",
          workspaceId,
          channelId: result.channelId!,
          data: {
            pollId,
            messageId: result.poll!.messageId,
            channelId: result.channelId!,
            voteCounts,
            totalVotes: result.poll!.totalVotes,
            poll: { ...result.poll!, userVotes: [] },
          },
        },
        request.log,
      );

      return reply.status(200).send({ poll: result.poll });
    },
  );

  // POST /workspaces/:workspaceId/polls/:pollId/close
  fastify.post(
    "/workspaces/:workspaceId/polls/:pollId/close",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Close a poll (creator or admin only)",
        bearerAuth: true,
        params: pollParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, blockLoginDemoUser, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, pollId } = pollParamSchema.parse(request.params);
      const userId = request.principal!.userId;
      const workspaceRole = request.membership!.role;

      const result = await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
        const pollRes = await client.query<{
          id: string;
          channel_id: string;
          creator_id: string;
        }>(
          `SELECT id, channel_id, creator_id
           FROM polls
           WHERE id = $1 AND workspace_id = $2
           FOR UPDATE`,
          [pollId, workspaceId],
        );
        const pollRow = pollRes.rows[0];
        if (!pollRow) {
          return { error: "NOT_FOUND" as const };
        }
        if (pollRow.creator_id !== userId && !hasRole(workspaceRole, "admin")) {
          return { error: "FORBIDDEN" as const };
        }

        await client.query(
          `UPDATE polls SET closed_at = COALESCE(closed_at, now()) WHERE id = $1`,
          [pollId],
        );

        const poll = await buildPollById(client, pollId, userId);
        return { error: null, poll: poll!, channelId: pollRow.channel_id };
      });

      if (result.error === "NOT_FOUND") {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Poll not found", requestId: request.id },
        });
      }
      if (result.error === "FORBIDDEN") {
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Only the poll creator or workspace admin can close this poll",
            requestId: request.id,
          },
        });
      }

      const voteCounts: Record<string, number> = {};
      for (const opt of result.poll!.options) {
        voteCounts[opt.id] = opt.voteCount;
      }

      await publishWorkspaceEvent(
        valkey,
        {
          type: "poll.updated",
          workspaceId,
          channelId: result.channelId!,
          data: {
            pollId,
            messageId: result.poll!.messageId,
            channelId: result.channelId!,
            voteCounts,
            totalVotes: result.poll!.totalVotes,
            poll: { ...result.poll!, userVotes: [] },
          },
        },
        request.log,
      );

      return reply.status(200).send({ poll: result.poll });
    },
  );
};
