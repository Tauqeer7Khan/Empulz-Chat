import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import {
  createReminderSchema,
  listSavedMessagesQuerySchema,
  saveMessageSchema,
  z,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { canAccessChannel, createRequireWorkspaceMember } from "../authz/index.js";
import {
  messageReminderDtoSchema,
  openApiDoc,
  reminderParamSchema,
  savedMessageDtoSchema,
  workspaceIdParamSchema,
  workspaceMessageParamSchema,
} from "../openapi.js";
import { withTenantContext } from "../security/rls-context.js";

interface SavedMessageJoinedRow {
  id: string;
  workspace_id: string;
  user_id: string;
  message_id: string;
  note: string | null;
  created_at: Date;
  msg_id: string;
  channel_id: string;
  channel_name: string | null;
  channel_type: "public" | "private" | "dm";
  body: string | null;
  msg_created_at: Date;
  author_id: string;
  author_display_name: string;
  author_avatar_url: string | null;
}

function serializeSavedMessage(row: SavedMessageJoinedRow) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    messageId: row.message_id,
    note: row.note ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    message: {
      id: row.msg_id,
      channelId: row.channel_id,
      channelName: row.channel_name ?? null,
      channelType: row.channel_type,
      body: row.body ?? null,
      createdAt: new Date(row.msg_created_at).toISOString(),
      author: {
        id: row.author_id,
        displayName: row.author_display_name,
        avatarUrl: row.author_avatar_url ?? null,
      },
    },
  };
}

interface ReminderRow {
  id: string;
  workspace_id: string;
  user_id: string;
  message_id: string;
  due_at: Date;
  status: "pending" | "completed" | "cancelled";
  bullmq_job_id: string | null;
  created_at: Date;
}

function serializeReminder(row: ReminderRow) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    messageId: row.message_id,
    dueAt: new Date(row.due_at).toISOString(),
    status: row.status,
    bullmqJobId: row.bullmq_job_id ?? null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export const savedRemindersRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // POST /workspaces/:workspaceId/messages/:messageId/save
  fastify.post(
    "/workspaces/:workspaceId/messages/:messageId/save",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Bookmark/save a message with an optional personal note",
        bearerAuth: true,
        params: workspaceMessageParamSchema,
        body: saveMessageSchema,
        response: { 201: z.object({ savedMessage: savedMessageDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { messageId } = request.params as { messageId: string };
      const principal = request.principal!;

      if (!z.string().uuid().safeParse(messageId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      const body = saveMessageSchema.parse(request.body ?? {});

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const msgRes = await client.query<{ id: string; channel_id: string }>(
            `SELECT id, channel_id FROM messages WHERE id = $1 AND workspace_id = $2`,
            [messageId, workspaceId],
          );
          const msgRow = msgRes.rows[0];
          if (!msgRow) {
            return { error: "NOT_FOUND" as const };
          }

          const access = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            msgRow.channel_id,
            "read",
          );
          if (!access.allowed) {
            return { error: "FORBIDDEN" as const };
          }

          const upsertedRes = await client.query<{ id: string }>(
            `INSERT INTO saved_messages (id, workspace_id, user_id, message_id, note)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (user_id, message_id)
             DO UPDATE SET note = COALESCE(EXCLUDED.note, saved_messages.note)
             RETURNING id`,
            [crypto.randomUUID(), workspaceId, principal.userId, messageId, body.note ?? null],
          );
          const savedId = upsertedRes.rows[0]!.id;

          const joinedRes = await client.query<SavedMessageJoinedRow>(
            `SELECT sm.id, sm.workspace_id, sm.user_id, sm.message_id, sm.note, sm.created_at,
                    m.id AS msg_id, m.channel_id, c.name AS channel_name, c.type AS channel_type,
                    CASE WHEN m.deleted_at IS NULL THEN m.body ELSE NULL END AS body,
                    m.created_at AS msg_created_at,
                    u.id AS author_id, u.display_name AS author_display_name, u.avatar_url AS author_avatar_url
             FROM saved_messages sm
             JOIN messages m ON m.id = sm.message_id AND m.workspace_id = sm.workspace_id
             JOIN channels c ON c.id = m.channel_id AND c.workspace_id = m.workspace_id
             JOIN users u ON u.id = m.author_id
             WHERE sm.id = $1`,
            [savedId],
          );

          return { savedMessage: serializeSavedMessage(joinedRes.rows[0]!) };
        },
      );

      if ("error" in result) {
        if (result.error === "FORBIDDEN") {
          return reply.status(403).send({
            error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
          });
        }
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      return reply.status(201).send({ savedMessage: result.savedMessage });
    },
  );

  // DELETE /workspaces/:workspaceId/messages/:messageId/save
  fastify.delete(
    "/workspaces/:workspaceId/messages/:messageId/save",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Remove a message from saved items",
        bearerAuth: true,
        params: workspaceMessageParamSchema,
        response: { 204: z.undefined() },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const { messageId } = request.params as { messageId: string };
      const principal = request.principal!;

      if (!z.string().uuid().safeParse(messageId).success) {
        return reply.status(204).send();
      }

      await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) =>
          client.query(
            `DELETE FROM saved_messages
           WHERE workspace_id = $1 AND user_id = $2 AND message_id = $3`,
            [workspaceId, principal.userId, messageId],
          ),
      );

      return reply.status(204).send();
    },
  );

  // GET /workspaces/:workspaceId/saved-messages
  fastify.get(
    "/workspaces/:workspaceId/saved-messages",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "List saved messages for current user with keyset pagination",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        querystring: listSavedMessagesQuerySchema,
        response: {
          200: z.object({
            items: z.array(savedMessageDtoSchema),
            nextCursor: z.string().uuid().nullable(),
          }),
        },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const query = listSavedMessagesQuerySchema.parse(request.query);

      const { items, nextCursor } = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const params: unknown[] = [workspaceId, principal.userId];
          const conditions = ["sm.workspace_id = $1", "sm.user_id = $2"];
          if (query.cursor) {
            params.push(query.cursor);
            conditions.push(`sm.id < $${params.length}`);
          }
          params.push(query.limit + 1);

          const res = await client.query<SavedMessageJoinedRow>(
            `SELECT sm.id, sm.workspace_id, sm.user_id, sm.message_id, sm.note, sm.created_at,
                    m.id AS msg_id, m.channel_id, c.name AS channel_name, c.type AS channel_type,
                    CASE WHEN m.deleted_at IS NULL THEN m.body ELSE NULL END AS body,
                    m.created_at AS msg_created_at,
                    u.id AS author_id, u.display_name AS author_display_name, u.avatar_url AS author_avatar_url
             FROM saved_messages sm
             JOIN messages m ON m.id = sm.message_id AND m.workspace_id = sm.workspace_id
             JOIN channels c ON c.id = m.channel_id AND c.workspace_id = m.workspace_id
             JOIN users u ON u.id = m.author_id
             WHERE ${conditions.join(" AND ")}
             ORDER BY sm.id DESC
             LIMIT $${params.length}`,
            params,
          );

          const hasMore = res.rows.length > query.limit;
          const sliced = hasMore ? res.rows.slice(0, query.limit) : res.rows;
          return {
            items: sliced.map(serializeSavedMessage),
            nextCursor: hasMore && sliced.length > 0 ? sliced[sliced.length - 1]!.id : null,
          };
        },
      );

      return reply.status(200).send({ items, nextCursor });
    },
  );

  // POST /workspaces/:workspaceId/messages/:messageId/remind
  fastify.post(
    "/workspaces/:workspaceId/messages/:messageId/remind",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Schedule a delayed reminder for a message",
        bearerAuth: true,
        params: workspaceMessageParamSchema,
        body: createReminderSchema,
        response: { 201: z.object({ reminder: messageReminderDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { messageId } = request.params as { messageId: string };
      const principal = request.principal!;

      if (!z.string().uuid().safeParse(messageId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      const body = createReminderSchema.parse(request.body);
      const nowMs = Date.now();
      const dueAtMs =
        body.delaySeconds !== undefined
          ? nowMs + body.delaySeconds * 1000
          : new Date(body.dueAt!).getTime();

      const delayMs = dueAtMs - nowMs;
      if (Number.isNaN(dueAtMs) || delayMs < 55_000) {
        return reply.status(400).send({
          error: {
            code: "VALIDATION_ERROR",
            message: "Reminder due time must be at least 60 seconds in the future",
            requestId: request.id,
          },
        });
      }

      const reminderId = crypto.randomUUID();
      const dueAtDate = new Date(dueAtMs);

      const accessCheck = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const msgRes = await client.query<{ id: string; channel_id: string }>(
            `SELECT id, channel_id FROM messages WHERE id = $1 AND workspace_id = $2`,
            [messageId, workspaceId],
          );
          const msgRow = msgRes.rows[0];
          if (!msgRow) {
            return { error: "NOT_FOUND" as const };
          }
          const access = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            msgRow.channel_id,
            "read",
          );
          if (!access.allowed) {
            return { error: "FORBIDDEN" as const };
          }

          await client.query(
            `INSERT INTO message_reminders (id, workspace_id, user_id, message_id, due_at, status)
             VALUES ($1, $2, $3, $4, $5, 'pending')`,
            [reminderId, workspaceId, principal.userId, messageId, dueAtDate],
          );

          return { ok: true as const };
        },
      );

      if ("error" in accessCheck) {
        if (accessCheck.error === "FORBIDDEN") {
          return reply.status(403).send({
            error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
          });
        }
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Message not found", requestId: request.id },
        });
      }

      let bullmqJobId: string | null = null;
      if (deps.reminderDispatcher) {
        try {
          bullmqJobId = await deps.reminderDispatcher.enqueueDelayed(
            {
              reminderId,
              workspaceId,
              userId: principal.userId,
              messageId,
            },
            delayMs,
          );
        } catch (err) {
          request.log.error(
            { err, workspaceId, reminderId },
            "Failed to enqueue message reminder job",
          );
          await withTenantContext(
            pool,
            { workspaceId, userId: principal.userId },
            async (_tx, client) => {
              await client.query(`UPDATE message_reminders SET status = 'failed' WHERE id = $1`, [
                reminderId,
              ]);
            },
          ).catch(() => undefined);
          return reply.status(503).send({
            error: {
              code: "SERVICE_UNAVAILABLE",
              message: "Reminder queue is temporarily unavailable. Please retry.",
              requestId: request.id,
            },
          });
        }
      }

      const updatedReminder = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<ReminderRow>(
            `UPDATE message_reminders
             SET bullmq_job_id = $1
             WHERE id = $2
             RETURNING id, workspace_id, user_id, message_id, due_at, status, bullmq_job_id, created_at`,
            [bullmqJobId, reminderId],
          );
          return serializeReminder(res.rows[0]!);
        },
      );

      return reply.status(201).send({ reminder: updatedReminder });
    },
  );

  // DELETE /workspaces/:workspaceId/reminders/:reminderId
  fastify.delete(
    "/workspaces/:workspaceId/reminders/:reminderId",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Cancel a pending message reminder",
        bearerAuth: true,
        params: reminderParamSchema,
        response: { 204: z.undefined() },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const { reminderId } = request.params as { reminderId: string };
      const principal = request.principal!;

      if (!z.string().uuid().safeParse(reminderId).success) {
        return reply.status(204).send();
      }

      const cancelledJobId = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{ bullmq_job_id: string | null }>(
            `UPDATE message_reminders
             SET status = 'cancelled'
             WHERE id = $1 AND workspace_id = $2 AND user_id = $3 AND status = 'pending'
             RETURNING bullmq_job_id`,
            [reminderId, workspaceId, principal.userId],
          );
          return res.rows[0]?.bullmq_job_id ?? null;
        },
      );

      if (cancelledJobId && deps.reminderDispatcher) {
        await deps.reminderDispatcher.cancelJob(cancelledJobId);
      }

      return reply.status(204).send();
    },
  );

  // GET /workspaces/:workspaceId/reminders
  fastify.get(
    "/workspaces/:workspaceId/reminders",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "List active pending reminders for current user in workspace",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: z.object({ items: z.array(messageReminderDtoSchema) }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      const items = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<ReminderRow>(
            `SELECT id, workspace_id, user_id, message_id, due_at, status, bullmq_job_id, created_at
             FROM message_reminders
             WHERE workspace_id = $1 AND user_id = $2 AND status = 'pending'
             ORDER BY due_at ASC`,
            [workspaceId, principal.userId],
          );
          return res.rows.map(serializeReminder);
        },
      );

      return reply.status(200).send({ items });
    },
  );
};
