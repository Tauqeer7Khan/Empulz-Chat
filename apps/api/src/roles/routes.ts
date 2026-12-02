import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import {
  channelOverwriteDtoSchema,
  createRoleRequestSchema,
  createRoleSchema,
  reviewRoleRequestSchema,
  upsertChannelOverwriteSchema,
  z,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import {
  canAccessChannel,
  createRequireWorkspaceMember,
  hasRole,
  type WorkspaceRole,
} from "../authz/index.js";
import {
  channelParamSchema,
  openApiDoc,
  roleDtoSchema,
  roleRequestDtoSchema,
  roleRequestParamSchema,
  roleRequestsListResponseSchema,
  workspaceIdParamSchema,
} from "../openapi.js";
import {
  CTRL_MEMBERSHIP_CHANNEL,
  publishControlEvent,
  publishWorkspaceEvent,
} from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";
import { recordTenantAuditLog } from "../workspaces/audit.js";

const listRoleRequestsQuerySchema = z.object({
  status: z.enum(["pending", "approved", "rejected"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});

interface RoleRequestJoinedRow {
  id: string;
  workspace_id: string;
  user_id: string;
  user_display_name: string;
  user_email: string;
  role_id: string;
  role_name: string;
  role_color: string;
  status: "pending" | "approved" | "rejected";
  reason: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Date;
}

function serializeRoleRequest(row: RoleRequestJoinedRow) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    userId: row.user_id,
    userDisplayName: row.user_display_name,
    userEmail: row.user_email,
    roleId: row.role_id,
    roleName: row.role_name,
    roleColor: row.role_color,
    status: row.status,
    reason: row.reason ?? null,
    reviewedBy: row.reviewed_by ?? null,
    reviewedAt: row.reviewed_at ? new Date(row.reviewed_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export const roleRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (fastify, opts) => {
  const { deps } = opts;
  const { db, valkey, config } = deps;
  const pool = db as unknown as Pool;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // GET /workspaces/:workspaceId/roles
  fastify.get(
    "/workspaces/:workspaceId/roles",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "List custom workspace roles",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: z.object({ roles: z.array(roleDtoSchema) }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;

      const rolesList = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const res = await client.query<{
            id: string;
            workspace_id: string;
            name: string;
            color: string;
            is_mentionable: boolean;
            permissions_bitwise: string;
            created_at: Date;
          }>(
            `SELECT id, workspace_id, name, color, is_mentionable, permissions_bitwise, created_at
             FROM roles
             WHERE workspace_id = $1
             ORDER BY name ASC`,
            [workspaceId],
          );
          return res.rows.map((r) => ({
            id: r.id,
            workspaceId: r.workspace_id,
            name: r.name,
            color: r.color,
            isMentionable: Boolean(r.is_mentionable),
            permissionsBitwise: r.permissions_bitwise ?? "0",
            createdAt: new Date(r.created_at).toISOString(),
          }));
        },
      );

      return reply.status(200).send({ roles: rolesList });
    },
  );

  // POST /workspaces/:workspaceId/roles
  fastify.post(
    "/workspaces/:workspaceId/roles",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Create a custom workspace role (admin/owner only)",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: createRoleSchema,
        response: { 201: z.object({ role: roleDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      if (!hasRole(workspaceRole, "admin")) {
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Only workspace admins or owners can create roles",
            requestId: request.id,
          },
        });
      }

      const body = createRoleSchema.parse(request.body);
      const roleId = crypto.randomUUID();

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          try {
            const res = await client.query<{
              id: string;
              workspace_id: string;
              name: string;
              color: string;
              is_mentionable: boolean;
              permissions_bitwise: string;
              created_at: Date;
            }>(
              `INSERT INTO roles (id, workspace_id, name, color, is_mentionable, permissions_bitwise)
               VALUES ($1, $2, $3, $4, $5, $6)
               RETURNING id, workspace_id, name, color, is_mentionable, permissions_bitwise, created_at`,
              [
                roleId,
                workspaceId,
                body.name,
                body.color,
                body.isMentionable,
                body.permissionsBitwise ?? "0",
              ],
            );
            const row = res.rows[0]!;
            await recordTenantAuditLog(client, {
              workspaceId,
              actorId: principal.userId,
              actorType: "user",
              action: "role.created",
              metadata: { roleId, name: body.name },
              ipAddress: request.ip,
              userAgent: request.headers["user-agent"],
            });
            return {
              role: {
                id: row.id,
                workspaceId: row.workspace_id,
                name: row.name,
                color: row.color,
                isMentionable: Boolean(row.is_mentionable),
                permissionsBitwise: row.permissions_bitwise ?? "0",
                createdAt: new Date(row.created_at).toISOString(),
              },
            };
          } catch (err: unknown) {
            if ((err as { code?: string }).code === "23505") {
              return { error: "CONFLICT" as const };
            }
            throw err;
          }
        },
      );

      if ("error" in result) {
        return reply.status(409).send({
          error: {
            code: "CONFLICT",
            message: "A role with this name already exists in this workspace",
            requestId: request.id,
          },
        });
      }

      return reply.status(201).send({ role: result.role });
    },
  );

  // POST /workspaces/:workspaceId/role-requests
  fastify.post(
    "/workspaces/:workspaceId/role-requests",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Submit a request for a workspace role",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: createRoleRequestSchema,
        response: { 201: z.object({ request: roleRequestDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const principal = request.principal!;
      const body = createRoleRequestSchema.parse(request.body);

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const roleRes = await client.query<{ id: string; name: string; color: string }>(
            `SELECT id, name, color FROM roles WHERE id = $1 AND workspace_id = $2`,
            [body.roleId, workspaceId],
          );
          const roleRow = roleRes.rows[0];
          if (!roleRow) {
            return { error: "ROLE_NOT_FOUND" as const };
          }

          const alreadyAssigned = await client.query(
            `SELECT 1 FROM member_roles
             WHERE workspace_id = $1 AND user_id = $2 AND role_id = $3`,
            [workspaceId, principal.userId, body.roleId],
          );
          if (alreadyAssigned.rows.length > 0) {
            return { error: "ALREADY_HAS_ROLE" as const };
          }

          let insertedId: string;
          try {
            const insRes = await client.query<{ id: string }>(
              `INSERT INTO role_requests (workspace_id, user_id, role_id, status, reason)
               VALUES ($1, $2, $3, 'pending', $4)
               RETURNING id`,
              [workspaceId, principal.userId, body.roleId, body.reason ?? null],
            );
            insertedId = insRes.rows[0]!.id;
          } catch (err: unknown) {
            if ((err as { code?: string }).code === "23505") {
              return { error: "PENDING_EXISTS" as const };
            }
            throw err;
          }

          const joinedRes = await client.query<RoleRequestJoinedRow>(
            `SELECT rr.id, rr.workspace_id, rr.user_id,
                    u.display_name AS user_display_name, u.email AS user_email,
                    rr.role_id, r.name AS role_name, r.color AS role_color,
                    rr.status, rr.reason, rr.reviewed_by, rr.reviewed_at, rr.created_at
             FROM role_requests rr
             JOIN users u ON u.id = rr.user_id
             JOIN roles r ON r.id = rr.role_id
             WHERE rr.id = $1`,
            [insertedId],
          );

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: "role.request_created",
            metadata: { requestId: insertedId, roleId: body.roleId, roleName: roleRow.name },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return { request: serializeRoleRequest(joinedRes.rows[0]!) };
        },
      );

      if ("error" in result) {
        if (result.error === "ROLE_NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Role not found", requestId: request.id },
          });
        }
        return reply.status(409).send({
          error: {
            code: "CONFLICT",
            message:
              result.error === "ALREADY_HAS_ROLE"
                ? "You already hold this role"
                : "A pending request for this role already exists",
            requestId: request.id,
          },
        });
      }

      await publishWorkspaceEvent(
        valkey,
        {
          type: "role_request.created",
          workspaceId,
          data: result.request,
        },
        request.log,
      );

      return reply.status(201).send({ request: result.request });
    },
  );

  // GET /workspaces/:workspaceId/role-requests
  fastify.get(
    "/workspaces/:workspaceId/role-requests",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "List role requests in workspace (admin/owner only)",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        querystring: listRoleRequestsQuerySchema,
        response: { 200: roleRequestsListResponseSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      if (!hasRole(workspaceRole, "admin")) {
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Only workspace admins or owners can view role requests",
            requestId: request.id,
          },
        });
      }

      const query = listRoleRequestsQuerySchema.parse(request.query);

      const { items, nextCursor } = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const params: unknown[] = [workspaceId];
          const conditions: string[] = ["rr.workspace_id = $1"];

          if (query.status) {
            params.push(query.status);
            conditions.push(`rr.status = $${params.length}`);
          }
          if (query.cursor) {
            params.push(query.cursor);
            conditions.push(`rr.id < $${params.length}`);
          }
          params.push(query.limit + 1);

          const res = await client.query<RoleRequestJoinedRow>(
            `SELECT rr.id, rr.workspace_id, rr.user_id,
                    u.display_name AS user_display_name, u.email AS user_email,
                    rr.role_id, r.name AS role_name, r.color AS role_color,
                    rr.status, rr.reason, rr.reviewed_by, rr.reviewed_at, rr.created_at
             FROM role_requests rr
             JOIN users u ON u.id = rr.user_id
             JOIN roles r ON r.id = rr.role_id
             WHERE ${conditions.join(" AND ")}
             ORDER BY rr.id DESC
             LIMIT $${params.length}`,
            params,
          );

          const hasMore = res.rows.length > query.limit;
          const sliced = hasMore ? res.rows.slice(0, query.limit) : res.rows;
          return {
            items: sliced.map(serializeRoleRequest),
            nextCursor: hasMore && sliced.length > 0 ? sliced[sliced.length - 1]!.id : null,
          };
        },
      );

      return reply.status(200).send({ items, nextCursor });
    },
  );

  // POST /workspaces/:workspaceId/role-requests/:requestId/review
  fastify.post(
    "/workspaces/:workspaceId/role-requests/:requestId/review",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Approve or reject a pending role request (admin/owner only)",
        bearerAuth: true,
        params: roleRequestParamSchema,
        body: reviewRoleRequestSchema,
        response: { 200: z.object({ request: roleRequestDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const { requestId } = request.params as { requestId: string };
      const principal = request.principal!;

      if (!hasRole(workspaceRole, "admin")) {
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Only workspace admins or owners can review role requests",
            requestId: request.id,
          },
        });
      }

      if (!z.string().uuid().safeParse(requestId).success) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Role request not found", requestId: request.id },
        });
      }

      const body = reviewRoleRequestSchema.parse(request.body);
      const nextStatus = body.action === "approve" ? "approved" : "rejected";

      const result = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const reqRes = await client.query<{
            id: string;
            user_id: string;
            role_id: string;
            status: string;
          }>(
            `SELECT id, user_id, role_id, status
             FROM role_requests
             WHERE id = $1 AND workspace_id = $2
             FOR UPDATE`,
            [requestId, workspaceId],
          );
          const reqRow = reqRes.rows[0];
          if (!reqRow) {
            return { error: "NOT_FOUND" as const };
          }
          if (reqRow.status !== "pending") {
            return { error: "ALREADY_REVIEWED" as const };
          }

          if (body.action === "approve") {
            await client.query(
              `INSERT INTO member_roles (workspace_id, user_id, role_id)
               VALUES ($1, $2, $3)
               ON CONFLICT DO NOTHING`,
              [workspaceId, reqRow.user_id, reqRow.role_id],
            );
            await client.query(
              `UPDATE workspace_members
               SET permissions_version = permissions_version + 1
               WHERE workspace_id = $1 AND user_id = $2`,
              [workspaceId, reqRow.user_id],
            );
          }

          await client.query(
            `UPDATE role_requests
             SET status = $1,
                 reviewed_by = $2,
                 reviewed_at = now(),
                 reason = COALESCE($3, reason)
             WHERE id = $4`,
            [nextStatus, principal.userId, body.reason ?? null, requestId],
          );

          const joinedRes = await client.query<RoleRequestJoinedRow>(
            `SELECT rr.id, rr.workspace_id, rr.user_id,
                    u.display_name AS user_display_name, u.email AS user_email,
                    rr.role_id, r.name AS role_name, r.color AS role_color,
                    rr.status, rr.reason, rr.reviewed_by, rr.reviewed_at, rr.created_at
             FROM role_requests rr
             JOIN users u ON u.id = rr.user_id
             JOIN roles r ON r.id = rr.role_id
             WHERE rr.id = $1`,
            [requestId],
          );

          await recordTenantAuditLog(client, {
            workspaceId,
            actorId: principal.userId,
            actorType: "user",
            action: body.action === "approve" ? "role.request_approved" : "role.request_rejected",
            metadata: {
              requestId,
              targetUserId: reqRow.user_id,
              roleId: reqRow.role_id,
            },
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });

          return { request: serializeRoleRequest(joinedRes.rows[0]!) };
        },
      );

      if ("error" in result) {
        if (result.error === "NOT_FOUND") {
          return reply.status(404).send({
            error: { code: "NOT_FOUND", message: "Role request not found", requestId: request.id },
          });
        }
        return reply.status(409).send({
          error: {
            code: "CONFLICT",
            message: "Role request has already been reviewed",
            requestId: request.id,
          },
        });
      }

      await publishWorkspaceEvent(
        valkey,
        {
          type: "role_request.reviewed",
          workspaceId,
          data: result.request,
        },
        request.log,
      );

      return reply.status(200).send({ request: result.request });
    },
  );

  // GET /workspaces/:workspaceId/channels/:channelId/permissions
  fastify.get(
    "/workspaces/:workspaceId/channels/:channelId/permissions",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "List permission overwrites for a channel (and its category)",
        bearerAuth: true,
        params: channelParamSchema,
        response: { 200: z.object({ overwrites: z.array(channelOverwriteDtoSchema) }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const { channelId } = channelParamSchema.parse(request.params);

      const rows = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const access = await canAccessChannel(
            client,
            { userId: principal.userId, workspaceRole },
            channelId,
            "manage",
          );
          if (!access.allowed) return { denied: access.reason ?? "FORBIDDEN" } as const;

          const chRes = await client.query<{ category_id: string | null }>(
            `SELECT category_id FROM channels WHERE id = $1 AND workspace_id = $2`,
            [channelId, workspaceId],
          );
          const categoryId = chRes.rows[0]?.category_id ?? null;

          const owRes = await client.query<{
            id: string;
            workspace_id: string;
            channel_id: string | null;
            category_id: string | null;
            target_type: "role" | "user";
            target_id: string;
            allow_permissions: string;
            deny_permissions: string;
            created_at: Date;
          }>(
            `SELECT id, workspace_id, channel_id, category_id, target_type, target_id,
                    allow_permissions, deny_permissions, created_at
             FROM channel_permission_overwrites
             WHERE workspace_id = $1
               AND (channel_id = $2 OR (channel_id IS NULL AND category_id = $3))
             ORDER BY created_at ASC`,
            [workspaceId, channelId, categoryId],
          );

          return {
            overwrites: owRes.rows.map((r) => ({
              id: r.id,
              workspaceId: r.workspace_id,
              channelId: r.channel_id,
              categoryId: r.category_id,
              targetType: r.target_type,
              targetId: r.target_id,
              allowPermissions: r.allow_permissions,
              denyPermissions: r.deny_permissions,
              createdAt: new Date(r.created_at).toISOString(),
            })),
          };
        },
      );

      if ("denied" in rows) {
        const status = rows.denied === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send({
          error: { code: rows.denied, message: "Forbidden", requestId: request.id },
        });
      }

      return reply.status(200).send({ overwrites: rows.overwrites });
    },
  );

  // PUT /workspaces/:workspaceId/channels/:channelId/permissions
  fastify.put(
    "/workspaces/:workspaceId/channels/:channelId/permissions",
    {
      ...openApiDoc({
        tags: ["Channels"],
        summary: "Set role or user permission overwrite for a channel or category",
        bearerAuth: true,
        params: channelParamSchema,
        body: upsertChannelOverwriteSchema,
        response: { 200: z.object({ overwrite: channelOverwriteDtoSchema }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      const { channelId } = channelParamSchema.parse(request.params);
      const body = upsertChannelOverwriteSchema.parse(request.body);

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
          if (!access.allowed) return { denied: access.reason ?? "FORBIDDEN" } as const;

          const targetChannelId = body.categoryId ? null : channelId;
          const targetCategoryId = body.categoryId ?? null;

          // Snapshot pre-change read access for affected workspace members
          const affectedChannelIdsRes = targetChannelId
            ? { rows: [{ id: targetChannelId }] }
            : await client.query<{ id: string }>(
                `SELECT id FROM channels WHERE workspace_id = $1 AND category_id = $2`,
                [workspaceId, targetCategoryId],
              );
          const affectedChannelIds = affectedChannelIdsRes.rows.map((r) => r.id);
          const membersRes = await client.query<{ user_id: string; role: WorkspaceRole }>(
            `SELECT user_id, role FROM workspace_members WHERE workspace_id = $1`,
            [workspaceId],
          );
          const beforeAccess = new Map<string, boolean>();
          for (const m of membersRes.rows) {
            for (const chId of affectedChannelIds) {
              const acc = await canAccessChannel(
                client,
                { userId: m.user_id, workspaceRole: m.role },
                chId,
                "read",
              );
              beforeAccess.set(`${m.user_id}:${chId}`, acc.allowed);
            }
          }

          const existingRes = await client.query<{ id: string }>(
            `SELECT id
             FROM channel_permission_overwrites
             WHERE workspace_id = $1
               AND channel_id IS NOT DISTINCT FROM $2
               AND category_id IS NOT DISTINCT FROM $3
               AND target_type = $4
               AND target_id = $5
             LIMIT 1`,
            [workspaceId, targetChannelId, targetCategoryId, body.targetType, body.targetId],
          );

          let savedRow: {
            id: string;
            workspace_id: string;
            channel_id: string | null;
            category_id: string | null;
            target_type: "role" | "user";
            target_id: string;
            allow_permissions: string;
            deny_permissions: string;
            created_at: Date;
          };

          if (existingRes.rows[0]) {
            const updRes = await client.query<typeof savedRow>(
              `UPDATE channel_permission_overwrites
               SET allow_permissions = $1, deny_permissions = $2
               WHERE id = $3
               RETURNING id, workspace_id, channel_id, category_id, target_type, target_id,
                         allow_permissions, deny_permissions, created_at`,
              [body.allowPermissions, body.denyPermissions, existingRes.rows[0].id],
            );
            savedRow = updRes.rows[0]!;
          } else {
            const insRes = await client.query<typeof savedRow>(
              `INSERT INTO channel_permission_overwrites (
                 workspace_id, channel_id, category_id, target_type, target_id,
                 allow_permissions, deny_permissions
               ) VALUES ($1, $2, $3, $4, $5, $6, $7)
               RETURNING id, workspace_id, channel_id, category_id, target_type, target_id,
                         allow_permissions, deny_permissions, created_at`,
              [
                workspaceId,
                targetChannelId,
                targetCategoryId,
                body.targetType,
                body.targetId,
                body.allowPermissions,
                body.denyPermissions,
              ],
            );
            savedRow = insRes.rows[0]!;
          }

          const accessChanges: Array<{ userId: string; channelId: string; allowed: boolean }> = [];
          for (const m of membersRes.rows) {
            for (const chId of affectedChannelIds) {
              const acc = await canAccessChannel(
                client,
                { userId: m.user_id, workspaceRole: m.role },
                chId,
                "read",
              );
              const prev = beforeAccess.get(`${m.user_id}:${chId}`) ?? false;
              if (prev !== acc.allowed) {
                accessChanges.push({ userId: m.user_id, channelId: chId, allowed: acc.allowed });
              }
            }
          }

          return {
            accessChanges,
            overwrite: {
              id: savedRow.id,
              workspaceId: savedRow.workspace_id,
              channelId: savedRow.channel_id,
              categoryId: savedRow.category_id,
              targetType: savedRow.target_type,
              targetId: savedRow.target_id,
              allowPermissions: savedRow.allow_permissions,
              denyPermissions: savedRow.deny_permissions,
              createdAt: new Date(savedRow.created_at).toISOString(),
            },
          };
        },
      );

      if ("denied" in result) {
        const status = result.denied === "NOT_FOUND" ? 404 : 403;
        return reply.status(status).send({
          error: { code: result.denied, message: "Forbidden", requestId: request.id },
        });
      }

      for (const change of result.accessChanges) {
        await publishControlEvent(
          valkey,
          CTRL_MEMBERSHIP_CHANNEL,
          {
            type: "channel.access_updated",
            workspaceId,
            userId: change.userId,
            channelId: change.channelId,
            allowed: change.allowed,
          },
          request.log,
        );
      }

      return reply.status(200).send({ overwrite: result.overwrite });
    },
  );

  // DELETE /workspaces/:workspaceId/members/:userId/roles/:roleId
  fastify.delete(
    "/workspaces/:workspaceId/members/:userId/roles/:roleId",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Remove a custom role from a member and evict revoked channel access",
        bearerAuth: true,
        params: z.object({
          workspaceId: z.string().uuid(),
          userId: z.string().uuid(),
          roleId: z.string().uuid(),
        }),
        response: { 200: z.object({ status: z.literal("ok") }) },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId, role: workspaceRole } = request.membership!;
      const principal = request.principal!;
      if (!hasRole(workspaceRole, "admin")) {
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Only workspace admins or owners can remove member roles",
            requestId: request.id,
          },
        });
      }

      const { userId: targetUserId, roleId } = z
        .object({ userId: z.string().uuid(), roleId: z.string().uuid() })
        .parse(request.params);

      const evictedChannels = await withTenantContext(
        pool,
        { workspaceId, userId: principal.userId },
        async (_tx, client) => {
          const targetRes = await client.query<{ role: WorkspaceRole }>(
            `SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
            [workspaceId, targetUserId],
          );
          const targetWsRole = targetRes.rows[0]?.role;
          if (!targetWsRole) return [];

          const chRes = await client.query<{ id: string }>(
            `SELECT id FROM channels WHERE workspace_id = $1 AND type <> 'dm'`,
            [workspaceId],
          );
          const beforeAllowed = new Set<string>();
          for (const ch of chRes.rows) {
            const acc = await canAccessChannel(
              client,
              { userId: targetUserId, workspaceRole: targetWsRole },
              ch.id,
              "read",
            );
            if (acc.allowed) beforeAllowed.add(ch.id);
          }

          await client.query(
            `DELETE FROM member_roles
             WHERE workspace_id = $1 AND user_id = $2 AND role_id = $3`,
            [workspaceId, targetUserId, roleId],
          );
          await client.query(
            `UPDATE workspace_members
             SET permissions_version = permissions_version + 1
             WHERE workspace_id = $1 AND user_id = $2`,
            [workspaceId, targetUserId],
          );

          const revoked: string[] = [];
          for (const chId of beforeAllowed) {
            const acc = await canAccessChannel(
              client,
              { userId: targetUserId, workspaceRole: targetWsRole },
              chId,
              "read",
            );
            if (!acc.allowed) {
              revoked.push(chId);
            }
          }
          return revoked;
        },
      );

      for (const chId of evictedChannels) {
        await publishControlEvent(
          valkey,
          CTRL_MEMBERSHIP_CHANNEL,
          {
            type: "member.evicted",
            workspaceId,
            userId: targetUserId,
            channelId: chId,
            reason: "role_removed",
          },
          request.log,
        );
        await publishControlEvent(
          valkey,
          CTRL_MEMBERSHIP_CHANNEL,
          {
            type: "channel.access_updated",
            workspaceId,
            userId: targetUserId,
            channelId: chId,
            allowed: false,
          },
          request.log,
        );
      }

      return reply.status(200).send({ status: "ok" });
    },
  );
};
