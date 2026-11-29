import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import {
  createChannelSchema,
  updateChannelSchema,
  addChannelMemberSchema,
  createDmSchema,
  z,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember, canAccessChannel, hasRole } from "../authz/index.js";
import { withTenantContext } from "../security/rls-context.js";
import {
  channelDtoSchema,
  channelMemberParamSchema,
  channelParamSchema,
  genericOkSchema,
  openApiDoc,
  workspaceIdParamSchema,
} from "../openapi.js";
import { recordTenantAuditLog } from "../workspaces/audit.js";
import { channelEvents } from "../realtime/channel-events.js";
import {
  CTRL_MEMBERSHIP_CHANNEL,
  publishControlEvent,
  publishWorkspaceEvent,
} from "../realtime/events.js";

export const channelRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, valkey, config } = deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // POST /workspaces/:workspaceId/channels
  fastify.post(
    "/workspaces/:workspaceId/channels",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Create a public or private channel",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: createChannelSchema,
        response: { 201: z.object({ channel: channelDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const body = createChannelSchema.parse(request.body);

      try {
        const result = await withTenantContext(
          pool,
          { workspaceId, userId: principal.userId },
          async (_tx, client) => {
            const channelId = crypto.randomUUID();

            let channelRow;
            try {
              const res = await client.query(
                `INSERT INTO channels (id, workspace_id, type, name, topic, created_by)
                 VALUES ($1, $2, $3, $4, $5, $6)
                 RETURNING id, workspace_id, type, name, topic, created_by, archived_at, created_at`,
                [
                  channelId,
                  workspaceId,
                  body.type,
                  body.name,
                  body.topic ?? null,
                  principal.userId,
                ],
              );
              channelRow = res.rows[0];
            } catch (err: unknown) {
              const pgErr = err as { code?: string };
              if (pgErr.code === "23505") {
                return { error: "CONFLICT" as const };
              }
              throw err;
            }

            // Creator auto-joins channel
            await client.query(
              `INSERT INTO channel_members (channel_id, workspace_id, user_id)
               VALUES ($1, $2, $3)`,
              [channelId, workspaceId, principal.userId],
            );

            const systemMessage = await channelEvents.onMemberJoined(client, {
              workspaceId,
              channelId,
              userId: principal.userId,
            });

            await recordTenantAuditLog(client, {
              workspaceId,
              actorId: principal.userId,
              actorType: "user",
              action: "channel.created",
              metadata: {
                channelId,
                name: body.name,
                type: body.type,
              },
              ipAddress: request.ip,
              userAgent: request.headers["user-agent"],
            });

            return {
              systemMessage,
              channel: {
                id: channelRow.id,
                workspaceId: channelRow.workspace_id,
                type: channelRow.type,
                name: channelRow.name,
                topic: channelRow.topic,
                createdBy: channelRow.created_by,
                archivedAt: channelRow.archived_at,
                createdAt: channelRow.created_at,
                isMember: true,
              },
            };
          },
        );

        if ("error" in result && result.error === "CONFLICT") {
          return reply.status(409).send({
            error: {
              code: "CONFLICT",
              message: "A channel with this name already exists in this workspace",
              requestId: request.id,
            },
          });
        }

        if ("systemMessage" in result && result.systemMessage) {
          await publishControlEvent(
            valkey,
            CTRL_MEMBERSHIP_CHANNEL,
            {
              type: "channel.member_added",
              workspaceId,
              channelId: result.channel.id,
              userId: principal.userId,
            },
            request.log,
          );
          await publishWorkspaceEvent(
            valkey,
            {
              type: "message.created",
              workspaceId,
              channelId: result.channel.id,
              data: result.systemMessage,
            },
            request.log,
          );
        }

        return reply.status(201).send({ channel: result.channel });
      } catch (err: unknown) {
        const pgErr = err as { code?: string };
        if (pgErr.code === "23505") {
          return reply.status(409).send({
            error: {
              code: "CONFLICT",
              message: "A channel with this name already exists in this workspace",
              requestId: request.id,
            },
          });
        }
        throw err;
      }
    },
  );

  // GET /workspaces/:workspaceId/channels
  // Single query returning public non-archived + joined private + user DMs
  fastify.get(
    "/workspaces/:workspaceId/channels",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "List visible workspace channels and DMs",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: z.object({ channels: z.array(channelDtoSchema) }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      const channels = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query(
            `SELECT 
               c.id,
               c.workspace_id,
               c.type,
               c.name,
               c.topic,
               c.description,
               c.created_by,
               c.dm_hash,
               c.archived_at,
               c.archived_by,
               c.created_at,
               c.last_message_id,
               c.last_message_at,
               my_m.last_read_message_id,
               my_m.unread_mention_count,
               (my_m.user_id IS NOT NULL) AS is_member,
               dm_other.other_user_id,
               dm_other.other_user_display_name
             FROM channels c
             LEFT JOIN channel_members my_m 
               ON my_m.channel_id = c.id 
              AND my_m.user_id = $1
             LEFT JOIN LATERAL (
               SELECT 
                 u.id AS other_user_id,
                 u.display_name AS other_user_display_name
               FROM channel_members other_cm
               JOIN users u ON u.id = other_cm.user_id
               WHERE other_cm.channel_id = c.id
                 AND (
                   (other_cm.user_id <> $1)
                   OR
                   NOT EXISTS (
                     SELECT 1 FROM channel_members sub_cm 
                     WHERE sub_cm.channel_id = c.id AND sub_cm.user_id <> $1
                   )
                 )
               LIMIT 1
             ) dm_other ON c.type = 'dm'
             WHERE c.workspace_id = app_current_workspace_id()
               AND (
                 (c.type = 'public' AND (c.archived_at IS NULL OR my_m.user_id IS NOT NULL))
                 OR
                 (c.type = 'private' AND my_m.user_id IS NOT NULL)
                 OR
                 (c.type = 'dm' AND my_m.user_id IS NOT NULL)
               )
             ORDER BY 
               CASE c.type 
                 WHEN 'public' THEN 1 
                 WHEN 'private' THEN 2 
                 WHEN 'dm' THEN 3 
               END,
               c.name ASC,
               c.created_at ASC`,
            [principal.userId],
          );

          interface ChannelListRow {
            id: string;
            workspace_id: string;
            type: "public" | "private" | "dm";
            name: string | null;
            topic: string | null;
            description: string | null;
            created_by: string;
            dm_hash: string | null;
            archived_at: Date | null;
            archived_by: string | null;
            created_at: Date;
            last_message_id: string | null;
            last_message_at: Date | null;
            last_read_message_id: string | null;
            unread_mention_count: number | null;
            is_member: boolean;
            other_user_id: string | null;
            other_user_display_name: string | null;
          }

          return (res.rows as ChannelListRow[]).map((row) => {
            const isMember = Boolean(row.is_member);
            const hasUnread =
              isMember &&
              row.last_message_id !== null &&
              (row.last_read_message_id === null || row.last_message_id > row.last_read_message_id);
            const mentionCount = isMember ? Number(row.unread_mention_count ?? 0) : 0;

            if (row.type === "dm") {
              return {
                id: row.id,
                workspaceId: row.workspace_id,
                type: "dm",
                dmHash: row.dm_hash,
                createdAt: row.created_at,
                lastMessageId: row.last_message_id,
                lastMessageAt: row.last_message_at,
                lastReadMessageId: row.last_read_message_id,
                hasUnread,
                mentionCount,
                isMember: true,
                otherUser: row.other_user_id
                  ? {
                      id: row.other_user_id,
                      displayName: row.other_user_display_name,
                    }
                  : null,
              };
            }
            return {
              id: row.id,
              workspaceId: row.workspace_id,
              type: row.type,
              name: row.name,
              topic: row.topic,
              description: row.description,
              createdBy: row.created_by,
              archivedAt: row.archived_at,
              archivedBy: row.archived_by,
              createdAt: row.created_at,
              lastMessageId: row.last_message_id,
              lastMessageAt: row.last_message_at,
              lastReadMessageId: isMember ? row.last_read_message_id : null,
              hasUnread,
              mentionCount,
              isMember,
            };
          });
        },
      );

      return reply.status(200).send({ channels });
    },
  );

  // GET /workspaces/:workspaceId/channels/:channelId
  fastify.get(
    "/workspaces/:workspaceId/channels/:channelId",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Get channel details",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: z.object({ channel: channelDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { channelId } = request.params as { channelId: string };
      const principal = request.principal!;

      if (!channelId || !z.string().uuid().safeParse(channelId).success) {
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
            return { error: access.reason ?? "NOT_FOUND" };
          }

          const res = await client.query(
            `SELECT 
               c.id, c.workspace_id, c.type, c.name, c.topic, c.description, c.created_by,
               c.dm_hash, c.archived_at, c.archived_by, c.created_at,
               (cm.user_id IS NOT NULL) AS is_member
             FROM channels c
             LEFT JOIN channel_members cm ON cm.channel_id = c.id AND cm.user_id = $2
             WHERE c.id = $1`,
            [channelId, principal.userId],
          );

          const row = res.rows[0];
          return {
            channel: {
              id: row.id,
              workspaceId: row.workspace_id,
              type: row.type,
              name: row.name,
              topic: row.topic,
              description: row.description ?? null,
              createdBy: row.created_by,
              archivedAt: row.archived_at,
              archivedBy: row.archived_by ?? null,
              createdAt: row.created_at,
              isMember: Boolean(row.is_member),
            },
          };
        },
      );

      if ("error" in result) {
        if (result.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
          });
        }
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
        });
      }

      return reply.status(200).send(result);
    },
  );

  // POST /workspaces/:workspaceId/channels/:channelId/join (public only)
  fastify.post(
    "/workspaces/:workspaceId/channels/:channelId/join",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Join a public channel",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { channelId } = request.params as { channelId: string };
      const principal = request.principal!;

      if (!channelId || !z.string().uuid().safeParse(channelId).success) {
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
            return { error: access.reason ?? "NOT_FOUND" };
          }

          const chRes = await client.query(`SELECT type FROM channels WHERE id = $1`, [channelId]);
          const channel = chRes.rows[0];
          if (!channel) {
            return { error: "NOT_FOUND" };
          }
          if (channel.type !== "public") {
            return { error: "ONLY_PUBLIC_JOINABLE" };
          }

          const joinInsert = await client.query(
            `INSERT INTO channel_members (channel_id, workspace_id, user_id, last_read_message_id)
             SELECT c.id, $2, $3, c.last_message_id
             FROM channels c
             WHERE c.id = $1
             ON CONFLICT (channel_id, user_id) DO NOTHING
             RETURNING user_id`,
            [channelId, workspaceId, principal.userId],
          );

          const systemMessage =
            joinInsert.rows.length > 0
              ? await channelEvents.onMemberJoined(client, {
                  workspaceId,
                  channelId,
                  userId: principal.userId,
                })
              : null;

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "channel.joined",
            metadata: { channelId },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return { status: "ok", systemMessage };
        },
      );

      if ("error" in result) {
        if (result.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
          });
        }
        if (result.error === "ONLY_PUBLIC_JOINABLE") {
          return reply.status(400).send({
            error: {
              code: "BAD_REQUEST",
              message: "Only public channels can be joined directly",
              requestId: request.id,
            },
          });
        }
      }

      if ("systemMessage" in result && result.systemMessage) {
        await publishControlEvent(
          valkey,
          CTRL_MEMBERSHIP_CHANNEL,
          {
            type: "channel.member_added",
            workspaceId,
            channelId,
            userId: principal.userId,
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
      }

      return reply.status(200).send({ status: "ok" });
    },
  );

  // POST /workspaces/:workspaceId/channels/:channelId/leave (not DM; #general not leavable)
  fastify.post(
    "/workspaces/:workspaceId/channels/:channelId/leave",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Leave a channel",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const { channelId } = request.params as { channelId: string };
      const principal = request.principal!;

      if (!channelId || !z.string().uuid().safeParse(channelId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      let shouldPublishChannelRemoved = false;

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const chRes = await client.query(`SELECT id, type, name FROM channels WHERE id = $1`, [
            channelId,
          ]);
          const channel = chRes.rows[0];
          if (!channel) {
            return { error: "NOT_FOUND" };
          }

          if (channel.type === "dm") {
            return { error: "CANNOT_LEAVE_DM" };
          }

          if (channel.name === "general") {
            return { error: "CANNOT_LEAVE_GENERAL" };
          }

          const delRes = await client.query(
            `DELETE FROM channel_members WHERE channel_id = $1 AND user_id = $2 RETURNING 1`,
            [channelId, principal.userId],
          );

          if ((delRes.rowCount ?? 0) === 0) {
            if (channel.type === "private") {
              return { error: "NOT_FOUND" };
            }
            return { error: "NOT_A_MEMBER" };
          }

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "channel.left",
            metadata: { channelId },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          shouldPublishChannelRemoved = true;

          return { status: "ok" };
        },
      );

      if ("error" in result) {
        if (result.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
          });
        }
        if (result.error === "CANNOT_LEAVE_DM") {
          return reply.status(400).send({
            error: {
              code: "BAD_REQUEST",
              message: "Cannot leave a direct message",
              requestId: request.id,
            },
          });
        }
        if (result.error === "CANNOT_LEAVE_GENERAL") {
          return reply.status(400).send({
            error: { code: "BAD_REQUEST", message: "Cannot leave #general", requestId: request.id },
          });
        }
        if (result.error === "NOT_A_MEMBER") {
          return reply.status(400).send({
            error: {
              code: "BAD_REQUEST",
              message: "Not a member of this channel",
              requestId: request.id,
            },
          });
        }
      }

      if (shouldPublishChannelRemoved) {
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
      }

      return reply.status(200).send({ status: "ok" });
    },
  );

  // POST /workspaces/:workspaceId/channels/:channelId/members (private channels: existing channel member may add a workspace member)
  fastify.post(
    "/workspaces/:workspaceId/channels/:channelId/members",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Add workspace member to channel",
        bearerAuth: true,
        params: channelParamSchema,
        body: addChannelMemberSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const { channelId } = request.params as { channelId: string };
      const principal = request.principal!;
      const body = addChannelMemberSchema.parse(request.body);

      if (!channelId || !z.string().uuid().safeParse(channelId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const chRes = await client.query(`SELECT id, type, name FROM channels WHERE id = $1`, [
            channelId,
          ]);
          const channel = chRes.rows[0];
          if (!channel) {
            return { error: "NOT_FOUND" };
          }

          if (channel.type !== "private") {
            return { error: "ONLY_PRIVATE_ALLOWS_MEMBER_ADD" };
          }

          // Caller must be an existing channel member (or admin+)
          const callerMemRes = await client.query(
            `SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
            [channelId, principal.userId],
          );
          if (callerMemRes.rows.length === 0) {
            // Private channel: non-members cannot see it -> 404
            return { error: "NOT_FOUND" };
          }

          // Target user must be an active workspace member
          const targetMemRes = await client.query(
            `SELECT 1 FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
            [workspaceId, body.userId],
          );
          if (targetMemRes.rows.length === 0) {
            return { error: "TARGET_NOT_WORKSPACE_MEMBER" };
          }

          const addInsert = await client.query(
            `INSERT INTO channel_members (channel_id, workspace_id, user_id, last_read_message_id)
             SELECT c.id, $2, $3, c.last_message_id
             FROM channels c
             WHERE c.id = $1
             ON CONFLICT (channel_id, user_id) DO NOTHING
             RETURNING user_id`,
            [channelId, workspaceId, body.userId],
          );

          const systemMessage =
            addInsert.rows.length > 0
              ? await channelEvents.onMemberJoined(client, {
                  workspaceId,
                  channelId,
                  userId: body.userId,
                })
              : null;

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "channel.member_added",
            metadata: { channelId, targetUserId: body.userId },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return { status: "ok", systemMessage };
        },
      );

      if ("error" in result) {
        if (result.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
          });
        }
        if (result.error === "ONLY_PRIVATE_ALLOWS_MEMBER_ADD") {
          return reply.status(400).send({
            error: {
              code: "BAD_REQUEST",
              message: "Members can only be added to private channels",
              requestId: request.id,
            },
          });
        }
        if (result.error === "TARGET_NOT_WORKSPACE_MEMBER") {
          return reply.status(404).send({
            error: {
              code: "NOT_FOUND",
              message: "User is not a member of this workspace",
              requestId: request.id,
            },
          });
        }
      }

      if ("systemMessage" in result && result.systemMessage) {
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
            type: "message.created",
            workspaceId,
            channelId,
            data: result.systemMessage,
          },
          request.log,
        );
      }

      return reply.status(201).send({ status: "ok" });
    },
  );

  // GET /workspaces/:workspaceId/channels/:channelId/members
  fastify.get(
    "/workspaces/:workspaceId/channels/:channelId/members",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "List channel members",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { channelId } = request.params as { channelId: string };
      const principal = request.principal!;

      if (!channelId || !z.string().uuid().safeParse(channelId).success) {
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
            return { error: access.reason ?? "NOT_FOUND" };
          }

          const res = await client.query(
            `SELECT 
               cm.channel_id,
               cm.user_id,
               cm.joined_at,
               u.display_name,
               u.email,
               wm.role AS workspace_role
             FROM channel_members cm
             JOIN users u ON u.id = cm.user_id
             JOIN workspace_members wm ON wm.workspace_id = cm.workspace_id AND wm.user_id = cm.user_id
             WHERE cm.channel_id = $1 AND cm.workspace_id = app_current_workspace_id()
             ORDER BY cm.joined_at ASC`,
            [channelId],
          );

          const isCallerAdmin = hasRole(workspaceRole, "admin");

          interface MemberRow {
            user_id: string;
            display_name: string;
            email: string;
            workspace_role: string;
            joined_at: Date;
          }

          return {
            members: (res.rows as MemberRow[]).map((row) => ({
              userId: row.user_id,
              displayName: row.display_name,
              email: isCallerAdmin ? row.email : undefined,
              role: row.workspace_role,
              joinedAt: row.joined_at,
            })),
          };
        },
      );

      if ("error" in result) {
        if (result.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
          });
        }
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
        });
      }

      return reply.status(200).send(result);
    },
  );

  // PATCH /workspaces/:workspaceId/channels/:channelId (manage: topic?, name?)
  fastify.patch(
    "/workspaces/:workspaceId/channels/:channelId",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Update channel name or topic",
        bearerAuth: true,
        params: channelParamSchema,
        body: updateChannelSchema,
        response: { 200: z.object({ channel: channelDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { channelId } = request.params as { channelId: string };
      const principal = request.principal!;
      const body = updateChannelSchema.parse(request.body);

      if (!channelId || !z.string().uuid().safeParse(channelId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      try {
        const result = await withTenantContext(
          pool,
          { workspaceId, userId: principal.userId },
          async (_tx, client) => {
            const isTopicOnlyUpdate = body.name === undefined && body.description === undefined;
            const access = await canAccessChannel(
              client,
              { userId: principal.userId, workspaceRole },
              channelId,
              "manage",
            );

            let permitted = access.allowed;
            if (!permitted && access.reason === "FORBIDDEN" && isTopicOnlyUpdate) {
              const memCheck = await client.query(
                `SELECT 1 FROM channel_members WHERE channel_id = $1 AND user_id = $2`,
                [channelId, principal.userId],
              );
              permitted = memCheck.rows.length > 0;
            }

            if (!permitted) {
              return { error: access.reason ?? "NOT_FOUND" };
            }

            const chRes = await client.query(
              `SELECT id, type, name, topic, description FROM channels WHERE id = $1`,
              [channelId],
            );
            const channel = chRes.rows[0];
            if (!channel) {
              return { error: "NOT_FOUND" };
            }

            if (channel.type === "dm") {
              return { error: "CANNOT_UPDATE_DM" };
            }

            if (channel.name === "general" && body.name !== undefined && body.name !== "general") {
              return { error: "CANNOT_RENAME_GENERAL" };
            }

            const newName = body.name ?? channel.name;
            const newTopic = body.topic !== undefined ? body.topic : channel.topic;
            const newDescription =
              body.description !== undefined ? body.description : channel.description;

            let updRes;
            try {
              updRes = await client.query(
                `UPDATE channels 
                 SET name = $1, topic = $2, description = $3
                 WHERE id = $4 
                 RETURNING id, workspace_id, type, name, topic, description, created_by, archived_at, archived_by, created_at`,
                [newName, newTopic, newDescription, channelId],
              );
            } catch (err: unknown) {
              const pgErr = err as { code?: string };
              if (pgErr.code === "23505") {
                return { error: "CONFLICT" };
              }
              throw err;
            }

            const updated = updRes.rows[0];

            await recordTenantAuditLog(client, {
              workspaceId,
              actorId: principal.userId,
              actorType: "user",
              action: "channel.updated",
              metadata: { channelId, changes: body },
              ipAddress: request.ip,
              userAgent: request.headers["user-agent"],
            });

            return {
              channel: {
                id: updated.id,
                workspaceId: updated.workspace_id,
                type: updated.type,
                name: updated.name,
                topic: updated.topic,
                description: updated.description ?? null,
                createdBy: updated.created_by,
                archivedAt: updated.archived_at,
                archivedBy: updated.archived_by ?? null,
                createdAt: updated.created_at,
              },
            };
          },
        );

        if ("error" in result) {
          if (result.error === "NOT_FOUND") {
            return reply.status(404).send({
              error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
            });
          }
          if (result.error === "FORBIDDEN") {
            return reply.status(403).send({
              error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
            });
          }
          if (result.error === "CANNOT_UPDATE_DM") {
            return reply.status(400).send({
              error: {
                code: "BAD_REQUEST",
                message: "Cannot update direct messages",
                requestId: request.id,
              },
            });
          }
          if (result.error === "CANNOT_RENAME_GENERAL") {
            return reply.status(400).send({
              error: {
                code: "BAD_REQUEST",
                message: "Cannot rename #general",
                requestId: request.id,
              },
            });
          }
          if (result.error === "CONFLICT") {
            return reply.status(409).send({
              error: {
                code: "CONFLICT",
                message: "A channel with this name already exists in this workspace",
                requestId: request.id,
              },
            });
          }
        }

        if ("channel" in result) {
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
        }

        return reply.status(200).send(result);
      } catch (err: unknown) {
        const pgErr = err as { code?: string };
        if (pgErr.code === "23505") {
          return reply.status(409).send({
            error: {
              code: "CONFLICT",
              message: "A channel with this name already exists in this workspace",
              requestId: request.id,
            },
          });
        }
        throw err;
      }
    },
  );

  // POST /workspaces/:workspaceId/channels/:channelId/archive (admin+; #general cannot be archived)
  fastify.post(
    "/workspaces/:workspaceId/channels/:channelId/archive",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Archive a channel",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: z.object({ channel: channelDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { channelId } = request.params as { channelId: string };
      const principal = request.principal!;

      if (!channelId || !z.string().uuid().safeParse(channelId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const readAccess = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            channelId,
            "read",
          );
          if (!readAccess.allowed) {
            return { error: readAccess.reason ?? "NOT_FOUND" };
          }
          if (!hasRole(workspaceRole, "admin")) {
            return { error: "FORBIDDEN" as const };
          }

          const chRes = await client.query(
            `SELECT id, workspace_id, type, name, topic, description, created_by, archived_at, archived_by, created_at
             FROM channels WHERE id = $1`,
            [channelId],
          );
          const channel = chRes.rows[0];
          if (!channel) {
            return { error: "NOT_FOUND" };
          }

          if (channel.name === "general") {
            return { error: "CANNOT_ARCHIVE_GENERAL" };
          }

          if (channel.type === "dm") {
            return { error: "CANNOT_ARCHIVE_DM" };
          }

          if (channel.archived_at !== null) {
            return {
              status: "ok",
              alreadyArchived: true,
              channel: {
                id: channel.id,
                workspaceId: channel.workspace_id,
                type: channel.type,
                name: channel.name,
                topic: channel.topic,
                description: channel.description ?? null,
                createdBy: channel.created_by,
                archivedAt: channel.archived_at,
                archivedBy: channel.archived_by ?? null,
                createdAt: channel.created_at,
              },
            };
          }

          const upd = await client.query(
            `UPDATE channels
             SET archived_at = NOW(), archived_by = $2
             WHERE id = $1
             RETURNING id, workspace_id, type, name, topic, description, created_by, archived_at, archived_by, created_at`,
            [channelId, principal.userId],
          );
          const updated = upd.rows[0];

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "channel.archived",
            metadata: { channelId },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return {
            status: "ok",
            alreadyArchived: false,
            channel: {
              id: updated.id,
              workspaceId: updated.workspace_id,
              type: updated.type,
              name: updated.name,
              topic: updated.topic,
              description: updated.description ?? null,
              createdBy: updated.created_by,
              archivedAt: updated.archived_at,
              archivedBy: updated.archived_by ?? null,
              createdAt: updated.created_at,
            },
          };
        },
      );

      if ("error" in result) {
        if (result.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
          });
        }
        if (result.error === "FORBIDDEN") {
          return reply.status(403).send({
            error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
          });
        }
        if (result.error === "CANNOT_ARCHIVE_GENERAL") {
          return reply.status(400).send({
            error: {
              code: "BAD_REQUEST",
              message: "Cannot archive #general",
              requestId: request.id,
            },
          });
        }
        if (result.error === "CANNOT_ARCHIVE_DM") {
          return reply.status(400).send({
            error: {
              code: "BAD_REQUEST",
              message: "Cannot archive direct messages",
              requestId: request.id,
            },
          });
        }
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
        });
      }

      if (!result.alreadyArchived) {
        await publishWorkspaceEvent(
          valkey,
          {
            type: "channel.archived",
            workspaceId,
            channelId,
            data: {
              channelId,
              archivedAt: result.channel.archivedAt,
              archivedBy: result.channel.archivedBy,
            },
          },
          request.log,
        );
      }

      return reply.status(200).send({ status: "ok", channel: result.channel });
    },
  );

  // POST /workspaces/:workspaceId/channels/:channelId/unarchive (admin+)
  fastify.post(
    "/workspaces/:workspaceId/channels/:channelId/unarchive",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Unarchive a channel",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: z.object({ channel: channelDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { channelId } = request.params as { channelId: string };
      const principal = request.principal!;

      if (!channelId || !z.string().uuid().safeParse(channelId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
        });
      }

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const readAccess = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            channelId,
            "read",
          );
          if (!readAccess.allowed) {
            return { error: readAccess.reason ?? "NOT_FOUND" };
          }
          if (!hasRole(workspaceRole, "admin")) {
            return { error: "FORBIDDEN" as const };
          }

          const chRes = await client.query(
            `SELECT id, workspace_id, type, name, topic, description, created_by, archived_at, archived_by, created_at
             FROM channels WHERE id = $1`,
            [channelId],
          );
          const channel = chRes.rows[0];
          if (!channel) {
            return { error: "NOT_FOUND" };
          }

          if (channel.archived_at === null) {
            return {
              status: "ok",
              alreadyUnarchived: true,
              channel: {
                id: channel.id,
                workspaceId: channel.workspace_id,
                type: channel.type,
                name: channel.name,
                topic: channel.topic,
                description: channel.description ?? null,
                createdBy: channel.created_by,
                archivedAt: null,
                archivedBy: null,
                createdAt: channel.created_at,
              },
            };
          }

          const upd = await client.query(
            `UPDATE channels
             SET archived_at = NULL, archived_by = NULL
             WHERE id = $1
             RETURNING id, workspace_id, type, name, topic, description, created_by, archived_at, archived_by, created_at`,
            [channelId],
          );
          const updated = upd.rows[0];

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "channel.unarchived",
            metadata: { channelId },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return {
            status: "ok",
            alreadyUnarchived: false,
            channel: {
              id: updated.id,
              workspaceId: updated.workspace_id,
              type: updated.type,
              name: updated.name,
              topic: updated.topic,
              description: updated.description ?? null,
              createdBy: updated.created_by,
              archivedAt: null,
              archivedBy: null,
              createdAt: updated.created_at,
            },
          };
        },
      );

      if ("error" in result) {
        if (result.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Channel not found", requestId: request.id },
          });
        }
        if (result.error === "FORBIDDEN") {
          return reply.status(403).send({
            error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
          });
        }
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
        });
      }

      if (!result.alreadyUnarchived) {
        await publishWorkspaceEvent(
          valkey,
          {
            type: "channel.unarchived",
            workspaceId,
            channelId,
            data: { channelId, channel: result.channel },
          },
          request.log,
        );
      }

      return reply.status(200).send({ status: "ok", channel: result.channel });
    },
  );

  // DELETE /workspaces/:workspaceId/channels/:channelId/members/:userId (Admin/Owner or Creator moderation)
  fastify.delete(
    "/workspaces/:workspaceId/channels/:channelId/members/:userId",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Remove a member from a channel (Admin/Owner or Channel Creator)",
        bearerAuth: true,
        params: channelMemberParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const { channelId, userId: targetUserId } = channelMemberParamSchema.parse(request.params);

      const result = await withTenantContext(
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
            return { error: access.reason ?? "NOT_FOUND" };
          }

          const chRes = await client.query<{ id: string; type: string; name: string | null }>(
            `SELECT id, type, name FROM channels WHERE id = $1`,
            [channelId],
          );
          const channel = chRes.rows[0];
          if (!channel) {
            return { error: "NOT_FOUND" };
          }
          if (channel.type === "dm") {
            return { error: "CANNOT_REMOVE_FROM_DM" };
          }

          const delRes = await client.query<{ user_id: string }>(
            `DELETE FROM channel_members
             WHERE channel_id = $1 AND user_id = $2
             RETURNING user_id`,
            [channelId, targetUserId],
          );
          if (delRes.rows.length === 0) {
            return { error: "MEMBER_NOT_FOUND" };
          }

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "channel.member_removed",
            metadata: { channelId, targetUserId },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return { ok: true as const };
        },
      );

      if ("error" in result) {
        if (result.error === "FORBIDDEN") {
          return reply.status(403).send({
            error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
          });
        }
        if (result.error === "CANNOT_REMOVE_FROM_DM") {
          return reply.status(400).send({
            error: {
              code: "BAD_REQUEST",
              message: "Cannot remove members from direct messages",
              requestId: request.id,
            },
          });
        }
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Channel member not found", requestId: request.id },
        });
      }

      await publishControlEvent(
        valkey,
        CTRL_MEMBERSHIP_CHANNEL,
        {
          type: "channel.member_removed",
          workspaceId,
          channelId,
          userId: targetUserId,
        },
        request.log,
      );

      await publishWorkspaceEvent(
        valkey,
        {
          type: "channel.member_removed",
          workspaceId,
          channelId,
          data: { channelId, userId: targetUserId },
        },
        request.log,
      );

      return reply.status(200).send({ ok: true, status: "ok" });
    },
  );

  // POST /workspaces/:workspaceId/dms (find-or-create 1-on-1, self-DM allowed, race-safe ON CONFLICT DO NOTHING)
  fastify.post(
    "/workspaces/:workspaceId/dms",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Create or get direct message channel",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: createDmSchema,
        response: { 200: z.object({ channel: channelDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const body = createDmSchema.parse(request.body);

      const targetUserId = body.userId;

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          // Verify target user is active member of this workspace
          const targetMemRes = await client.query(
            `SELECT u.id, u.display_name 
             FROM workspace_members wm 
             JOIN users u ON u.id = wm.user_id 
             WHERE wm.workspace_id = $1 AND wm.user_id = $2`,
            [workspaceId, targetUserId],
          );

          const targetUser = targetMemRes.rows[0];
          if (!targetUser) {
            return { error: "NOT_FOUND" as const };
          }

          // Compute dm_hash
          const isSelfDm = principal.userId === targetUserId;
          const memberUserIds = isSelfDm
            ? [principal.userId]
            : [principal.userId, targetUserId].sort();

          const dmHash = crypto
            .createHash("sha256")
            .update(`${workspaceId}:${memberUserIds.join(":")}`)
            .digest("hex");

          const newChannelId = crypto.randomUUID();

          // Race-safe insert ON CONFLICT DO NOTHING
          await client.query(
            `INSERT INTO channels (id, workspace_id, type, name, dm_hash, created_by)
             VALUES ($1, $2, 'dm', NULL, $3, $4)
             ON CONFLICT (workspace_id, dm_hash) WHERE type = 'dm' DO NOTHING`,
            [newChannelId, workspaceId, dmHash, principal.userId],
          );

          // Select channel (either freshly inserted or pre-existing)
          const chRes = await client.query(
            `SELECT id, workspace_id, type, dm_hash, created_by, created_at
             FROM channels
             WHERE workspace_id = $1 AND dm_hash = $2 AND type = 'dm'`,
            [workspaceId, dmHash],
          );
          const channel = chRes.rows[0];

          // Ensure members exist and track newly inserted userIds
          const addedUserIds: string[] = [];
          for (const uid of memberUserIds) {
            const insRes = await client.query(
              `INSERT INTO channel_members (channel_id, workspace_id, user_id, last_read_message_id)
               SELECT c.id, $2, $3, c.last_message_id
               FROM channels c
               WHERE c.id = $1
               ON CONFLICT (channel_id, user_id) DO NOTHING
               RETURNING user_id`,
              [channel.id, workspaceId, uid],
            );
            if (insRes.rows.length > 0) {
              addedUserIds.push(uid);
            }
          }

          return {
            addedUserIds,
            channel: {
              id: channel.id,
              workspaceId: channel.workspace_id,
              type: "dm",
              dmHash: channel.dm_hash,
              createdAt: channel.created_at,
              isMember: true,
              otherUser: {
                id: targetUser.id,
                displayName: targetUser.display_name,
              },
            },
          };
        },
      );

      if ("error" in result && result.error === "NOT_FOUND") {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Target user is not a member of this workspace",
            requestId: request.id,
          },
        });
      }

      if ("addedUserIds" in result && Array.isArray(result.addedUserIds)) {
        for (const uid of result.addedUserIds) {
          await publishControlEvent(
            valkey,
            CTRL_MEMBERSHIP_CHANNEL,
            {
              type: "channel.member_added",
              workspaceId,
              channelId: result.channel.id,
              userId: uid,
            },
            request.log,
          );
        }
      }

      return reply.status(200).send({ channel: result.channel });
    },
  );
};
