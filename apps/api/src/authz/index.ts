import type { FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z, type WorkspaceRole } from "@empulz/shared";
import { withTenantContext } from "../security/rls-context.js";

declare module "fastify" {
  interface FastifyRequest {
    membership?: {
      workspaceId: string;
      userId: string;
      role: WorkspaceRole;
    };
  }
}

export * from "./channel-access.js";
export { type WorkspaceRole } from "@empulz/shared";

export const roleRank: Record<WorkspaceRole, number> = {
  member: 1,
  admin: 2,
  owner: 3,
};

export function hasRole(role: WorkspaceRole, minRole: WorkspaceRole): boolean {
  return (roleRank[role] ?? 0) >= (roleRank[minRole] ?? 0);
}

export function requireRole(minRole: WorkspaceRole) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const membership = request.membership;
    if (!membership || !hasRole(membership.role, minRole)) {
      return reply.status(403).send({
        error: {
          code: "FORBIDDEN",
          message: "Forbidden",
          requestId: request.id,
        },
      });
    }
  };
}

export function createRequireWorkspaceMember(db: Pool) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const principal = request.principal;
    if (!principal) {
      return reply.status(401).send({
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required",
          requestId: request.id,
        },
      });
    }

    const params = request.params as { workspaceId?: string } | undefined;
    const workspaceId = params?.workspaceId;
    if (!workspaceId || !z.string().uuid().safeParse(workspaceId).success) {
      // Non-existent or invalid UUID -> same 403 to prevent existence leakage
      return reply.status(403).send({
        error: {
          code: "FORBIDDEN",
          message: "Forbidden",
          requestId: request.id,
        },
      });
    }

    // Verify membership in DB under user's context
    const res = await withTenantContext(db, { userId: principal.userId }, async (_tx, client) => {
      return client.query(
        `SELECT workspace_id, user_id, role
         FROM workspace_members
         WHERE workspace_id = $1 AND user_id = $2`,
        [workspaceId, principal.userId],
      );
    });

    const member = res.rows[0] as
      { workspace_id: string; user_id: string; role: WorkspaceRole } | undefined;

    if (!member) {
      // Non-member -> same 403 (no existence leak)
      return reply.status(403).send({
        error: {
          code: "FORBIDDEN",
          message: "Forbidden",
          requestId: request.id,
        },
      });
    }

    request.membership = {
      workspaceId: member.workspace_id,
      userId: member.user_id,
      role: member.role,
    };
  };
}
