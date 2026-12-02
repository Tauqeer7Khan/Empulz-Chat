import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import {
  freezeChannelSchema,
  reportMessageSchema,
  resolveModerationReportSchema,
  z,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { canAccessChannel, createRequireWorkspaceMember, requireRole } from "../authz/index.js";
import { createBlockLoginDemoUserPreHandler } from "../login-demo/guard.js"; // LOGIN-DEMO (removable)
import {
  channelParamSchema,
  genericOkSchema,
  openApiDoc,
  workspaceIdParamSchema,
} from "../openapi.js";
import { publishWorkspaceEvent } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";
import { recordTenantAuditLog } from "../workspaces/audit.js";
import {
  createMessageReport,
  getMessageReport,
  listMessageReports,
  saveMessageReport,
  setChannelFrozen,
  type MessageReportStatus,
} from "./moderation-store.js";

const messageReportParamSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID"),
  messageId: z.string().uuid("Invalid message ID"),
});

const moderationReportParamSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID"),
  reportId: z.string().uuid("Invalid report ID"),
});

const listReportsQuerySchema = z.object({
  status: z.enum(["pending", "dismissed", "actioned"]).optional(),
});

export const moderationRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  options,
) => {
  const { db, valkey, config } = options.deps;
  const pool = db as unknown as Pool;
  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);
  const blockLoginDemoUser = createBlockLoginDemoUserPreHandler(db);

  // PATCH /workspaces/:workspaceId/channels/:channelId/freeze
  fastify.patch(
    "/workspaces/:workspaceId/channels/:channelId/freeze",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Freeze or unfreeze a channel (moderator/admin only)",
        bearerAuth: true,
        params: channelParamSchema,
        body: freezeChannelSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, blockLoginDemoUser, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId, channelId } = channelParamSchema.parse(request.params);
      const body = freezeChannelSchema.parse(request.body);
      const userId = request.principal!.userId;

      const found = await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
        const res = await client.query<{ id: string }>(
          `SELECT id FROM channels WHERE id = $1 AND workspace_id = $2`,
          [channelId, workspaceId],
        );
        if (res.rows.length === 0) {
          return false;
        }
        await recordTenantAuditLog(client, {
          workspaceId,
          actorId: userId,
          action: body.frozen ? "channel.frozen" : "channel.unfrozen",
          metadata: { channelId, frozen: body.frozen },
          ipAddress: request.ip,
        });
        return true;
      });

      if (!found) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Channel not found",
            requestId: request.id,
          },
        });
      }

      await setChannelFrozen(valkey, channelId, body.frozen);

      await publishWorkspaceEvent(
        valkey,
        {
          type: "channel.updated",
          workspaceId,
          channelId,
          data: {
            channel: { id: channelId, isFrozen: body.frozen },
            is_frozen: body.frozen,
          },
        },
        request.log,
      );

      return reply.status(200).send({
        channel: {
          id: channelId,
          workspaceId,
          isFrozen: body.frozen,
        },
      });
    },
  );

  // POST /workspaces/:workspaceId/messages/:messageId/report
  fastify.post(
    "/workspaces/:workspaceId/messages/:messageId/report",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Report a message for moderation review",
        bearerAuth: true,
        params: messageReportParamSchema,
        body: reportMessageSchema,
        response: { 201: genericOkSchema },
      }),
      preHandler: [requireAuth, blockLoginDemoUser, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, messageId } = messageReportParamSchema.parse(request.params);
      const body = reportMessageSchema.parse(request.body);
      const userId = request.principal!.userId;
      const workspaceRole = request.membership!.role;

      const target = await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
        const msgRes = await client.query<{
          id: string;
          channel_id: string;
          author_id: string | null;
          author_name: string | null;
          body: string | null;
        }>(
          `SELECT m.id, m.channel_id, m.author_id, u.display_name AS author_name, m.body
             FROM messages m
             LEFT JOIN users u ON u.id = m.author_id
             WHERE m.id = $1 AND m.workspace_id = $2 AND m.deleted_at IS NULL`,
          [messageId, workspaceId],
        );
        const msg = msgRes.rows[0];
        if (!msg) {
          return { error: "NOT_FOUND" as const };
        }

        const access = await canAccessChannel(
          client,
          { userId, workspaceRole },
          msg.channel_id,
          "read",
        );
        if (!access.allowed) {
          return { error: "NOT_FOUND" as const };
        }

        const reporterRes = await client.query<{ display_name: string; email: string }>(
          `SELECT display_name, email FROM users WHERE id = $1`,
          [userId],
        );
        const reporter = reporterRes.rows[0];

        return {
          error: null,
          msg,
          reporterName: reporter?.display_name ?? "Member",
          reporterEmail: reporter?.email ?? "",
        };
      });

      if (target.error) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Message not found",
            requestId: request.id,
          },
        });
      }

      const rawPreview = (target.msg.body ?? "").trim();
      const messagePreview =
        rawPreview.length > 200 ? `${rawPreview.slice(0, 197)}...` : rawPreview;

      const report = await createMessageReport(valkey, {
        workspaceId,
        channelId: target.msg.channel_id,
        messageId,
        reporterId: userId,
        reporterName: target.reporterName,
        reporterEmail: target.reporterEmail,
        targetUserId: target.msg.author_id,
        targetUserName: target.msg.author_name,
        messagePreview,
        reason: body.reason,
        details: body.details ?? null,
      });

      await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
        await recordTenantAuditLog(client, {
          workspaceId,
          actorId: userId,
          action: "message.reported",
          metadata: {
            reportId: report.id,
            messageId,
            channelId: target.msg.channel_id,
            reason: body.reason,
          },
          ipAddress: request.ip,
        });
      });

      return reply.status(201).send({ report });
    },
  );

  // GET /workspaces/:workspaceId/moderation/reports
  fastify.get(
    "/workspaces/:workspaceId/moderation/reports",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "List moderation reports (moderator/admin only)",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        querystring: listReportsQuerySchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId } = workspaceIdParamSchema.parse(request.params);
      const query = listReportsQuerySchema.parse(request.query ?? {});
      const reports = await listMessageReports(
        valkey,
        workspaceId,
        query.status as MessageReportStatus | undefined,
      );
      return reply.status(200).send({ reports });
    },
  );

  // POST /workspaces/:workspaceId/moderation/reports/:reportId/resolve
  fastify.post(
    "/workspaces/:workspaceId/moderation/reports/:reportId/resolve",
    {
      ...openApiDoc({
        tags: ["Messages"],
        summary: "Resolve a moderation report (moderator/admin only)",
        bearerAuth: true,
        params: moderationReportParamSchema,
        body: resolveModerationReportSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, blockLoginDemoUser, requireWorkspaceMember, requireRole("admin")],
    },
    async (request, reply) => {
      const { workspaceId, reportId } = moderationReportParamSchema.parse(request.params);
      const body = resolveModerationReportSchema.parse(request.body);
      const userId = request.principal!.userId;

      const existing = await getMessageReport(valkey, workspaceId, reportId);
      if (!existing) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Moderation report not found",
            requestId: request.id,
          },
        });
      }

      const shouldDeleteMessage =
        body.action === "delete_message" || body.action === "delete_and_warn";
      const shouldWarnUser =
        body.action === "warn_user" || body.action === "delete_and_warn" || Boolean(body.warnUser);

      let deletedMessage = false;
      await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
        if (shouldDeleteMessage) {
          const delRes = await client.query<{ id: string }>(
            `UPDATE messages
             SET deleted_at = now(),
                 body = ''
             WHERE id = $1
               AND workspace_id = $2
               AND deleted_at IS NULL
             RETURNING id`,
            [existing.messageId, workspaceId],
          );
          deletedMessage = delRes.rows.length > 0;
        }

        if (shouldWarnUser && existing.targetUserId) {
          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: userId,
            action: "user.warned",
            metadata: {
              reportId,
              targetUserId: existing.targetUserId,
              messageId: existing.messageId,
              note: body.note ?? null,
            },
            ipAddress: request.ip,
          });
        }

        await recordTenantAuditLog(client, {
          workspaceId,
          actorId: userId,
          action: "moderation.report_resolved",
          metadata: {
            reportId,
            action: body.action,
            deletedMessage,
            warnedUser: shouldWarnUser,
          },
          ipAddress: request.ip,
        });
      });

      if (deletedMessage) {
        await publishWorkspaceEvent(
          valkey,
          {
            type: "message.deleted",
            workspaceId,
            channelId: existing.channelId,
            data: {
              messageId: existing.messageId,
              channelId: existing.channelId,
              deletedBy: userId,
            },
          },
          request.log,
        );
      }

      const updated = {
        ...existing,
        status: (body.action === "dismiss" ? "dismissed" : "actioned") as MessageReportStatus,
        resolutionAction: body.action,
        resolutionNote: body.note ?? null,
        resolvedBy: userId,
        resolvedAt: new Date().toISOString(),
      };
      await saveMessageReport(valkey, updated);

      return reply.status(200).send({ report: updated });
    },
  );
};
