import type { FastifyPluginAsync } from "fastify";
import type { Redis } from "ioredis";
import type { Pool, PoolClient } from "pg";
import {
  Permissions,
  hasPermission,
  hasRole,
  parsePermissionBits,
  roleRank,
  z,
  type WorkspaceRole,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember } from "../authz/index.js";
import { openApiDoc, workspaceIdParamSchema } from "../openapi.js";
import {
  CTRL_MEMBERSHIP_CHANNEL,
  publishControlEvent,
  publishWorkspaceEvent,
} from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";
import { recordTenantAuditLog } from "./audit.js";

const memberTimeoutParamSchema = workspaceIdParamSchema.extend({
  memberId: z.string().uuid(),
});

const timeoutBodySchema = z.object({
  durationSeconds: z
    .number()
    .int()
    .positive()
    .max(28 * 24 * 3600)
    .nullable(),
  reason: z.string().trim().max(500).optional(),
});

const historyQuerySchema = z.object({
  targetUserId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

async function getMemberCustomPermissionBits(
  client: PoolClient,
  workspaceId: string,
  userId: string,
): Promise<bigint> {
  const res = await client.query<{ permissions_bitwise: string }>(
    `SELECT r.permissions_bitwise
     FROM member_roles mr
     JOIN roles r ON r.id = mr.role_id AND r.workspace_id = mr.workspace_id
     WHERE mr.workspace_id = $1 AND mr.user_id = $2`,
    [workspaceId, userId],
  );
  return res.rows.reduce((acc, row) => acc | parsePermissionBits(row.permissions_bitwise), 0n);
}

export const workspaceModerationRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, config } = deps;
  const pool = db as unknown as Pool;
  const valkey = deps.valkey as unknown as Redis;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // POST /workspaces/:workspaceId/members/:memberId/timeout
  fastify.post(
    "/workspaces/:workspaceId/members/:memberId/timeout",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Timeout (mute) or clear timeout for a workspace member",
        bearerAuth: true,
        params: memberTimeoutParamSchema,
        body: timeoutBodySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: callerRole } = request.membership!;
      const principal = request.principal!;
      const { memberId } = memberTimeoutParamSchema.parse(request.params);
      const body = timeoutBodySchema.parse(request.body);

      if (memberId === principal.userId) {
        return reply.status(400).send({
          error: {
            code: "CANNOT_TIMEOUT_SELF",
            message: "You cannot timeout yourself",
            requestId: request.id,
          },
        });
      }

      const txResult = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const callerBits = await getMemberCustomPermissionBits(
            client,
            workspaceId,
            principal.userId,
          );
          const canModerate =
            hasRole(callerRole, "admin") ||
            hasPermission(callerBits, Permissions.ADMINISTRATOR) ||
            hasPermission(callerBits, Permissions.TIMEOUT_MEMBERS);

          if (!canModerate) {
            return { error: "FORBIDDEN" as const };
          }

          const targetRes = await client.query<{ user_id: string; role: WorkspaceRole }>(
            `SELECT user_id, role
             FROM workspace_members
             WHERE workspace_id = $1 AND user_id = $2`,
            [workspaceId, memberId],
          );
          const target = targetRes.rows[0];
          if (!target) {
            return { error: "NOT_FOUND" as const };
          }

          if (target.role === "owner") {
            return { error: "FORBIDDEN_HIERARCHY" as const };
          }

          // Built-in hierarchy: owner > admin > member.
          // Custom moderators (member role with TIMEOUT_MEMBERS) cannot timeout admins/owners or other moderators.
          if (target.role !== "member") {
            if (roleRank[callerRole] <= roleRank[target.role]) {
              return { error: "FORBIDDEN_HIERARCHY" as const };
            }
          } else if (!hasRole(callerRole, "admin")) {
            const targetBits = await getMemberCustomPermissionBits(client, workspaceId, memberId);
            if (
              hasPermission(targetBits, Permissions.ADMINISTRATOR) ||
              hasPermission(targetBits, Permissions.TIMEOUT_MEMBERS)
            ) {
              return { error: "FORBIDDEN_HIERARCHY" as const };
            }
          }

          const timeoutUntil =
            body.durationSeconds !== null
              ? new Date(Date.now() + body.durationSeconds * 1000)
              : null;
          const timeoutReason = body.durationSeconds !== null ? (body.reason ?? null) : null;

          await client.query(
            `UPDATE workspace_members
             SET timeout_until = $3::timestamptz,
                 timed_out_until = $3::timestamptz,
                 timeout_reason = $4
             WHERE workspace_id = $1 AND user_id = $2`,
            [workspaceId, memberId, timeoutUntil, timeoutReason],
          );

          const actionType = body.durationSeconds !== null ? "timeout" : "timeout_removed";
          const actionRes = await client.query<{
            id: string;
            created_at: Date;
          }>(
            `INSERT INTO moderation_actions (
               workspace_id, target_user_id, actor_id, action_type, duration_seconds, reason, expires_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id, created_at`,
            [
              workspaceId,
              memberId,
              principal.userId,
              actionType,
              body.durationSeconds,
              body.reason ?? null,
              timeoutUntil,
            ],
          );

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action:
              body.durationSeconds !== null
                ? "moderation.member_timeout"
                : "moderation.member_timeout_removed",
            metadata: {
              targetUserId: memberId,
              durationSeconds: body.durationSeconds,
              reason: body.reason ?? null,
              timeoutUntil: timeoutUntil?.toISOString() ?? null,
            },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return {
            actionId: actionRes.rows[0]!.id,
            targetUserId: memberId,
            timeoutUntil,
            timeoutReason,
          };
        },
      );

      if ("error" in txResult) {
        if (txResult.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Member not found", requestId: request.id },
          });
        }
        return reply.status(403).send({
          error: {
            code:
              txResult.error === "FORBIDDEN_HIERARCHY" ? "ROLE_HIERARCHY_VIOLATION" : "FORBIDDEN",
            message:
              txResult.error === "FORBIDDEN_HIERARCHY"
                ? "Cannot timeout a member with equal or higher role"
                : "Forbidden",
            requestId: request.id,
          },
        });
      }

      await publishControlEvent(valkey, CTRL_MEMBERSHIP_CHANNEL, {
        type: "member.timeout_updated",
        workspaceId,
        userId: memberId,
        timeoutUntil: txResult.timeoutUntil?.toISOString() ?? null,
      });

      await publishWorkspaceEvent(valkey, {
        type: "member.timeout_updated",
        workspaceId,
        data: {
          userId: memberId,
          timeoutUntil: txResult.timeoutUntil?.toISOString() ?? null,
          reason: txResult.timeoutReason,
        },
      });

      return reply.status(200).send({
        ok: true,
        actionId: txResult.actionId,
        member: {
          userId: memberId,
          timeoutUntil: txResult.timeoutUntil,
          timeoutReason: txResult.timeoutReason,
        },
      });
    },
  );

  // GET /workspaces/:workspaceId/moderation/history?targetUserId=...
  fastify.get(
    "/workspaces/:workspaceId/moderation/history",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "List workspace moderation action history",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        querystring: historyQuerySchema,
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: callerRole } = request.membership!;
      const principal = request.principal!;
      const { targetUserId, limit } = historyQuerySchema.parse(request.query);

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const callerBits = await getMemberCustomPermissionBits(
            client,
            workspaceId,
            principal.userId,
          );
          const canView =
            hasRole(callerRole, "admin") ||
            hasPermission(callerBits, Permissions.ADMINISTRATOR) ||
            hasPermission(callerBits, Permissions.TIMEOUT_MEMBERS);

          if (!canView) {
            return { error: "FORBIDDEN" as const };
          }

          const res = await client.query<{
            id: string;
            workspace_id: string;
            target_user_id: string;
            target_display_name: string | null;
            actor_id: string;
            actor_display_name: string | null;
            action_type: string;
            duration_seconds: number | null;
            reason: string | null;
            expires_at: Date | null;
            created_at: Date;
          }>(
            `SELECT
               ma.id,
               ma.workspace_id,
               ma.target_user_id,
               tu.display_name AS target_display_name,
               ma.actor_id,
               au.display_name AS actor_display_name,
               ma.action_type,
               ma.duration_seconds,
               ma.reason,
               ma.expires_at,
               ma.created_at
             FROM moderation_actions ma
             LEFT JOIN users tu ON tu.id = ma.target_user_id
             LEFT JOIN users au ON au.id = ma.actor_id
             WHERE ma.workspace_id = $1
               AND ($2::uuid IS NULL OR ma.target_user_id = $2)
             ORDER BY ma.created_at DESC
             LIMIT $3`,
            [workspaceId, targetUserId ?? null, limit],
          );

          return {
            items: res.rows.map((r) => ({
              id: r.id,
              workspaceId: r.workspace_id,
              targetUserId: r.target_user_id,
              targetDisplayName: r.target_display_name,
              actorId: r.actor_id,
              actorDisplayName: r.actor_display_name,
              actionType: r.action_type,
              durationSeconds: r.duration_seconds,
              reason: r.reason,
              expiresAt: r.expires_at,
              createdAt: r.created_at,
            })),
          };
        },
      );

      if ("error" in result) {
        return reply.status(403).send({
          error: { code: "FORBIDDEN", message: "Forbidden", requestId: request.id },
        });
      }

      return reply.status(200).send(result);
    },
  );
};
