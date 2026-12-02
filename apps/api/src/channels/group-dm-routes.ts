import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import {
  addGroupDmMemberSchema,
  createGroupDmSchema,
  updateGroupDmSchema,
  z,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember } from "../authz/index.js";
import { withTenantContext } from "../security/rls-context.js";
import { channelParamSchema, openApiDoc, workspaceIdParamSchema } from "../openapi.js";
import { allocateChannelSeq, appendChannelEvent } from "../realtime/channel-events.js";
import { recordTenantAuditLog } from "../workspaces/audit.js";
import {
  CTRL_MEMBERSHIP_CHANNEL,
  publishControlEvent,
  publishWorkspaceEvent,
} from "../realtime/events.js";

const MAX_GROUP_DM_MEMBERS = 9;

interface MemberRow {
  id: string;
  display_name: string;
  avatar_url: string | null;
}

interface ChannelRow {
  id: string;
  workspace_id: string;
  type: "dm";
  name: string | null;
  is_group_dm: boolean;
  created_by: string;
  archived_at: Date | null;
  created_at: Date;
}

function mapGroupMember(row: MemberRow) {
  return {
    id: row.id,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
  };
}

function mapGroupChannel(row: ChannelRow, members?: MemberRow[]) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    type: "dm" as const,
    isGroupDm: true,
    name: row.name,
    createdBy: row.created_by,
    archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    ...(members ? { members: members.map(mapGroupMember) } : {}),
  };
}

export const groupDmRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, valkey, config } = deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // POST /workspaces/:workspaceId/group-dms
  fastify.post(
    "/workspaces/:workspaceId/group-dms",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Create a Group Direct Message (MPIM)",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: createGroupDmSchema,
        response: { 201: z.object({ channel: z.any() }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const body = createGroupDmSchema.parse(request.body);

      const distinctOtherIds = Array.from(new Set(body.memberIds));
      if (distinctOtherIds.includes(principal.userId)) {
        return reply.status(400).send({
          error: {
            code: "VALIDATION_ERROR",
            message: "memberIds must exclude the caller",
            requestId: request.id,
          },
        });
      }
      if (distinctOtherIds.length < 2 || distinctOtherIds.length > 8) {
        return reply.status(400).send({
          error: {
            code: "VALIDATION_ERROR",
            message: "Group DM requires 2 to 8 distinct other workspace members",
            requestId: request.id,
          },
        });
      }

      const allUserIds = [principal.userId, ...distinctOtherIds];

      const result = await withTenantContext(
        pool,
        { userId: principal.userId, workspaceId },
        async (_tx, client) => {
          const membersRes = await client.query<MemberRow>(
            `SELECT u.id, u.display_name, u.avatar_url
             FROM workspace_members wm
             JOIN users u ON u.id = wm.user_id
             WHERE wm.workspace_id = app_current_workspace_id()
               AND wm.user_id = ANY($1::uuid[])
               AND u.deleted_at IS NULL`,
            [allUserIds],
          );

          if (membersRes.rows.length !== allUserIds.length) {
            return { error: "INVALID_MEMBERS" as const };
          }

          const memberMap = new Map(membersRes.rows.map((r) => [r.id, r]));
          const orderedMembers = allUserIds.map((id) => memberMap.get(id)!);
          const autoName = orderedMembers
            .map((m) => m.display_name)
            .join(", ")
            .slice(0, 64);
          const finalName = body.name ? body.name.trim() : autoName;

          const chRes = await client.query<ChannelRow>(
            `INSERT INTO channels (workspace_id, type, name, is_group_dm, dm_hash, created_by)
             VALUES ($1, 'dm', $2, true, NULL, $3)
             RETURNING id, workspace_id, type, name, is_group_dm, created_by, archived_at, created_at`,
            [workspaceId, finalName, principal.userId],
          );
          const channel = chRes.rows[0]!;

          await client.query(
            `INSERT INTO channel_members (channel_id, workspace_id, user_id)
             SELECT $1, $2, UNNEST($3::uuid[])`,
            [channel.id, workspaceId, allUserIds],
          );

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            action: "channel.created",
            metadata: {
              channelId: channel.id,
              type: "dm",
              isGroupDm: true,
              memberCount: allUserIds.length,
            },
          });

          return { channel: mapGroupChannel(channel, orderedMembers) };
        },
      );

      if ("error" in result) {
        return reply.status(400).send({
          error: {
            code: "INVALID_MEMBERS",
            message: "One or more selected users are not active members of this workspace",
            requestId: request.id,
          },
        });
      }

      for (const memberId of allUserIds) {
        await publishControlEvent(
          valkey,
          CTRL_MEMBERSHIP_CHANNEL,
          {
            type: "channel.member_added",
            workspaceId,
            channelId: result.channel.id,
            userId: memberId,
          },
          request.log,
        );
      }

      await publishWorkspaceEvent(
        valkey,
        {
          type: "channel.created",
          workspaceId,
          channelId: result.channel.id,
          data: { channel: result.channel, memberIds: allUserIds },
        },
        request.log,
      );

      return reply.status(201).send({ channel: result.channel });
    },
  );

  // POST /workspaces/:workspaceId/group-dms/:channelId/members
  fastify.post(
    "/workspaces/:workspaceId/group-dms/:channelId/members",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Add a member to a Group DM",
        bearerAuth: true,
        params: channelParamSchema,
        body: addGroupDmMemberSchema,
        response: { 200: z.object({ channel: z.any(), member: z.any() }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const { channelId } = channelParamSchema.parse(request.params);
      const body = addGroupDmMemberSchema.parse(request.body);

      const result = await withTenantContext(
        pool,
        { userId: principal.userId, workspaceId },
        async (_tx, client) => {
          const chRes = await client.query<ChannelRow>(
            `SELECT id, workspace_id, type, name, is_group_dm, created_by, archived_at, created_at
             FROM channels
             WHERE id = $1 AND workspace_id = app_current_workspace_id() AND is_group_dm = true`,
            [channelId],
          );
          const channel = chRes.rows[0];
          if (!channel) return { error: "NOT_FOUND" as const };
          if (channel.archived_at) return { error: "ARCHIVED" as const };

          const callerMemberRes = await client.query(
            `SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
            [channelId, principal.userId],
          );
          if (callerMemberRes.rows.length === 0) return { error: "FORBIDDEN" as const };

          const targetRes = await client.query<MemberRow>(
            `SELECT u.id, u.display_name, u.avatar_url
             FROM workspace_members wm
             JOIN users u ON u.id = wm.user_id
             WHERE wm.workspace_id = app_current_workspace_id()
               AND wm.user_id = $1
               AND u.deleted_at IS NULL`,
            [body.userId],
          );
          const targetUser = targetRes.rows[0];
          if (!targetUser) return { error: "INVALID_MEMBER" as const };

          const currentMembersRes = await client.query<{ user_id: string }>(
            `SELECT user_id FROM channel_members WHERE channel_id = $1 FOR UPDATE`,
            [channelId],
          );
          if (currentMembersRes.rows.some((r) => r.user_id === body.userId)) {
            return { error: "ALREADY_MEMBER" as const };
          }
          if (currentMembersRes.rows.length >= MAX_GROUP_DM_MEMBERS) {
            return { error: "LIMIT_REACHED" as const };
          }

          await client.query(
            `INSERT INTO channel_members (channel_id, workspace_id, user_id)
             VALUES ($1, $2, $3)`,
            [channelId, workspaceId, body.userId],
          );

          const clientMsgId = crypto.randomUUID();
          const seq = await allocateChannelSeq(client, channelId);
          const msgRes = await client.query(
            `INSERT INTO messages (workspace_id, channel_id, seq, author_id, client_msg_id, kind, body)
             VALUES ($1, $2, $3, $4, $5, 'system', $6)
             RETURNING id, workspace_id, channel_id, seq, author_id, client_msg_id, kind, body, created_at`,
            [
              workspaceId,
              channelId,
              seq,
              principal.userId,
              clientMsgId,
              `<@${body.userId}> was added to the group`,
            ],
          );
          const sysMsg = msgRes.rows[0] as {
            id: string;
            workspace_id: string;
            channel_id: string;
            seq: string | number;
            author_id: string;
            client_msg_id: string;
            kind: "system";
            body: string;
            created_at: Date;
          };
          await appendChannelEvent(client, {
            workspaceId,
            channelId,
            seq,
            type: "message.created",
            messageId: sysMsg.id,
            actorUserId: principal.userId,
            payload: { messageId: sysMsg.id, kind: "system", addedUserId: body.userId },
          });

          await client.query(
            `UPDATE channels SET last_message_id = $1, last_message_at = $2 WHERE id = $3`,
            [sysMsg.id, sysMsg.created_at, channelId],
          );

          return {
            channel: mapGroupChannel(channel),
            member: mapGroupMember(targetUser),
            systemMessage: {
              id: sysMsg.id,
              workspaceId: sysMsg.workspace_id,
              channelId: sysMsg.channel_id,
              seq: Number(sysMsg.seq),
              authorId: sysMsg.author_id,
              clientMsgId: sysMsg.client_msg_id,
              kind: sysMsg.kind,
              body: sysMsg.body,
              createdAt: sysMsg.created_at.toISOString(),
            },
          };
        },
      );

      if ("error" in result) {
        if (result.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Group DM not found", requestId: request.id },
          });
        }
        if (result.error === "FORBIDDEN") {
          return reply.status(403).send({
            error: {
              code: "FORBIDDEN",
              message: "Only members of this Group DM can add members",
              requestId: request.id,
            },
          });
        }
        if (result.error === "ALREADY_MEMBER") {
          return reply.status(409).send({
            error: {
              code: "CONFLICT",
              message: "User is already a member of this Group DM",
              requestId: request.id,
            },
          });
        }
        const message =
          result.error === "LIMIT_REACHED"
            ? "Group DM cannot exceed 9 members"
            : result.error === "ARCHIVED"
              ? "Group DM is archived"
              : "User is not an active member of this workspace";
        return reply.status(400).send({
          error: { code: result.error, message, requestId: request.id },
        });
      }

      await publishControlEvent(
        valkey,
        CTRL_MEMBERSHIP_CHANNEL,
        {
          type: "channel.member_added",
          workspaceId,
          channelId,
          userId: body.userId,
        },
        request.log,
      );

      await publishWorkspaceEvent(
        valkey,
        {
          type: "channel.member_joined",
          workspaceId,
          channelId,
          data: { channelId, userId: body.userId, member: result.member },
        },
        request.log,
      );

      await publishWorkspaceEvent(
        valkey,
        {
          type: "message.created",
          workspaceId,
          channelId,
          data: result.systemMessage,
        },
        request.log,
      );

      return reply.status(200).send({ channel: result.channel, member: result.member });
    },
  );

  // DELETE /workspaces/:workspaceId/group-dms/:channelId/leave
  fastify.delete(
    "/workspaces/:workspaceId/group-dms/:channelId/leave",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Leave a Group DM",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 204: z.void() },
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
          const chRes = await client.query<ChannelRow>(
            `SELECT id, workspace_id, type, name, is_group_dm, created_by, archived_at, created_at
             FROM channels
             WHERE id = $1 AND workspace_id = app_current_workspace_id() AND is_group_dm = true`,
            [channelId],
          );
          if (!chRes.rows[0]) return { error: "NOT_FOUND" as const };

          const delRes = await client.query(
            `DELETE FROM channel_members
             WHERE channel_id = $1 AND user_id = $2
             RETURNING user_id`,
            [channelId, principal.userId],
          );
          if (delRes.rows.length === 0) return { error: "FORBIDDEN" as const };

          const clientMsgId = crypto.randomUUID();
          const seq = await allocateChannelSeq(client, channelId);
          const msgRes = await client.query(
            `INSERT INTO messages (workspace_id, channel_id, seq, author_id, client_msg_id, kind, body)
             VALUES ($1, $2, $3, $4, $5, 'system', $6)
             RETURNING id, workspace_id, channel_id, seq, author_id, client_msg_id, kind, body, created_at`,
            [
              workspaceId,
              channelId,
              seq,
              principal.userId,
              clientMsgId,
              `<@${principal.userId}> left the group`,
            ],
          );
          const sysMsg = msgRes.rows[0] as {
            id: string;
            workspace_id: string;
            channel_id: string;
            seq: string | number;
            author_id: string;
            client_msg_id: string;
            kind: "system";
            body: string;
            created_at: Date;
          };
          await appendChannelEvent(client, {
            workspaceId,
            channelId,
            seq,
            type: "message.created",
            messageId: sysMsg.id,
            actorUserId: principal.userId,
            payload: { messageId: sysMsg.id, kind: "system", leftUserId: principal.userId },
          });

          const remRes = await client.query<{ count: string }>(
            `SELECT COUNT(*)::text AS count FROM channel_members WHERE channel_id = $1`,
            [channelId],
          );
          const remainingCount = Number(remRes.rows[0]?.count ?? "0");

          if (remainingCount === 0) {
            await client.query(
              `UPDATE channels
               SET archived_at = NOW(), archived_by = $1, last_message_id = $2, last_message_at = $3
               WHERE id = $4`,
              [principal.userId, sysMsg.id, sysMsg.created_at, channelId],
            );
          } else {
            await client.query(
              `UPDATE channels SET last_message_id = $1, last_message_at = $2 WHERE id = $3`,
              [sysMsg.id, sysMsg.created_at, channelId],
            );
          }

          return {
            archived: remainingCount === 0,
            systemMessage: {
              id: sysMsg.id,
              workspaceId: sysMsg.workspace_id,
              channelId: sysMsg.channel_id,
              seq: Number(sysMsg.seq),
              authorId: sysMsg.author_id,
              clientMsgId: sysMsg.client_msg_id,
              kind: sysMsg.kind,
              body: sysMsg.body,
              createdAt: sysMsg.created_at.toISOString(),
            },
          };
        },
      );

      if ("error" in result) {
        if (result.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Group DM not found", requestId: request.id },
          });
        }
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "You are not a member of this Group DM",
            requestId: request.id,
          },
        });
      }

      await publishControlEvent(
        valkey,
        CTRL_MEMBERSHIP_CHANNEL,
        {
          type: "channel.member_removed",
          workspaceId,
          channelId,
          userId: principal.userId,
        },
        request.log,
      );

      await publishWorkspaceEvent(
        valkey,
        {
          type: "channel.member_left",
          workspaceId,
          channelId,
          data: { channelId, userId: principal.userId, archived: result.archived },
        },
        request.log,
      );

      await publishWorkspaceEvent(
        valkey,
        {
          type: "message.created",
          workspaceId,
          channelId,
          data: result.systemMessage,
        },
        request.log,
      );

      return reply.status(204).send();
    },
  );

  // PATCH /workspaces/:workspaceId/group-dms/:channelId
  fastify.patch(
    "/workspaces/:workspaceId/group-dms/:channelId",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Update Group DM name",
        bearerAuth: true,
        params: channelParamSchema,
        body: updateGroupDmSchema,
        response: { 200: z.object({ channel: z.any() }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const { channelId } = channelParamSchema.parse(request.params);
      const body = updateGroupDmSchema.parse(request.body);

      const result = await withTenantContext(
        pool,
        { userId: principal.userId, workspaceId },
        async (_tx, client) => {
          const memberRes = await client.query(
            `SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
            [channelId, principal.userId],
          );
          if (memberRes.rows.length === 0) {
            const existsRes = await client.query(
              `SELECT 1 FROM channels WHERE id = $1 AND workspace_id = app_current_workspace_id() AND is_group_dm = true`,
              [channelId],
            );
            return existsRes.rows.length === 0
              ? { error: "NOT_FOUND" as const }
              : { error: "FORBIDDEN" as const };
          }

          const updRes = await client.query<ChannelRow>(
            `UPDATE channels
             SET name = $1
             WHERE id = $2 AND workspace_id = app_current_workspace_id() AND is_group_dm = true
             RETURNING id, workspace_id, type, name, is_group_dm, created_by, archived_at, created_at`,
            [body.name.trim(), channelId],
          );
          if (!updRes.rows[0]) return { error: "NOT_FOUND" as const };

          return { channel: mapGroupChannel(updRes.rows[0]) };
        },
      );

      if ("error" in result) {
        if (result.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Group DM not found", requestId: request.id },
          });
        }
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Only members of this Group DM can rename it",
            requestId: request.id,
          },
        });
      }

      await publishWorkspaceEvent(
        valkey,
        {
          type: "channel.updated",
          workspaceId,
          channelId,
          data: { channel: result.channel },
        },
        request.log,
      );

      return reply.status(200).send({ channel: result.channel });
    },
  );
};
