import type { FastifyRequest, FastifyReply } from "fastify";
import type { DatabaseDependency } from "../app.js";
import { verifyAccessToken } from "./jwt.js";

declare module "fastify" {
  interface FastifyRequest {
    principal?: {
      userId: string;
      sessionId: string;
    };
  }
}

export function createRequireAuth(db: DatabaseDependency, jwtSecret: string) {
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return reply.status(401).send({
        error: {
          code: "UNAUTHORIZED",
          message: "Missing or invalid authorization header",
          requestId: request.id,
        },
      });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return reply.status(401).send({
        error: {
          code: "UNAUTHORIZED",
          message: "Bearer token missing",
          requestId: request.id,
        },
      });
    }

    let principal: { userId: string; sessionId: string };
    try {
      principal = await verifyAccessToken(token, jwtSecret);
    } catch {
      return reply.status(401).send({
        error: {
          code: "UNAUTHORIZED",
          message: "Invalid or expired access token",
          requestId: request.id,
        },
      });
    }

    // Verify in database that session exists, is not revoked/expired, and user is not deleted
    const sessionRes = await db.query(
      `SELECT id, user_id FROM sessions
       WHERE id = $1
         AND user_id = $2
         AND revoked_at IS NULL
         AND expires_at > now()
         AND EXISTS (
           SELECT 1 FROM users WHERE id = sessions.user_id AND deleted_at IS NULL
         )`,
      [principal.sessionId, principal.userId],
    );

    if (!sessionRes.rows || sessionRes.rows.length === 0) {
      return reply.status(401).send({
        error: {
          code: "UNAUTHORIZED",
          message: "Session is revoked or expired",
          requestId: request.id,
        },
      });
    }

    // Tenant context is intentionally NOT derived here.
    // It will later come strictly from principal + workspace membership check.
    request.principal = principal;
  };
}
