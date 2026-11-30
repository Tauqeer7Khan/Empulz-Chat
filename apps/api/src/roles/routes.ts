import crypto from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import {
  createRoleRequestSchema,
  createRoleSchema,
  reviewRoleRequestSchema,
  z,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember, hasRole } from "../authz/index.js";
import {
  openApiDoc,
  roleDtoSchema,
  roleRequestDtoSchema,
  roleRequestParamSchema,
  roleRequestsListResponseSchema,
  workspaceIdParamSchema,
} from "../openapi.js";
import { publishWorkspaceEvent } from "../realtime/events.js";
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
            created_at: Date;
          }>(
            `SELECT id, workspace_id, name, color, is_mentionable, created_at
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
              created_at: Date;
            }>(
              `INSERT INTO roles (id, workspace_id, name, color, is_mentionable)
               VALUES ($1, $2, $3, $4, $5)
               RETURNING id, workspace_id, name, color, is_mentionable, created_at`,
              [roleId, workspaceId, body.name, body.color, body.isMentionable],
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
};
