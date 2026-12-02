import type { FastifyReply, FastifyRequest } from "fastify";
import type { DatabaseDependency } from "../app.js";
import { LOGIN_DEMO_EMAIL_DOMAIN } from "./personas.js";

export const LOGIN_DEMO_ACTION_BLOCKED_CODE = "LOGIN_DEMO_ACTION_BLOCKED" as const;
export const LOGIN_DEMO_ACTION_BLOCKED_MESSAGE = "This action is disabled for Login Demo accounts.";

/** Return true when the email belongs to the synthetic Login Demo domain. */
export function isLoginDemoEmail(email: string | null | undefined): boolean {
  if (typeof email !== "string") {
    return false;
  }
  return email.trim().toLowerCase().endsWith(LOGIN_DEMO_EMAIL_DOMAIN);
}

/** Send a uniform 403 error when a Login Demo account attempts a disabled action. */
export function sendLoginDemoBlocked(reply: FastifyReply, requestId: string): FastifyReply {
  return reply.status(403).send({
    error: {
      code: LOGIN_DEMO_ACTION_BLOCKED_CODE,
      message: LOGIN_DEMO_ACTION_BLOCKED_MESSAGE,
      requestId,
    },
  });
}

export async function isLoginDemoUser(db: DatabaseDependency, userId: string): Promise<boolean> {
  const res = await db.query(
    `SELECT email
     FROM users
     WHERE id = $1 AND deleted_at IS NULL`,
    [userId],
  );
  const row = res.rows?.[0] as { email?: string } | undefined;
  return isLoginDemoEmail(row?.email);
}

/**
 * Create a Fastify preHandler blocking authenticated Login Demo accounts.
 * When `predicate` is given, only requests matching the predicate are blocked.
 */
export function createBlockLoginDemoUserPreHandler(
  db: DatabaseDependency,
  predicate?: (request: FastifyRequest) => boolean,
) {
  return async function blockLoginDemoUser(request: FastifyRequest, reply: FastifyReply) {
    if (predicate && !predicate(request)) {
      return;
    }

    const userId = request.principal?.userId;
    if (!userId) {
      return;
    }

    if (await isLoginDemoUser(db, userId)) {
      return sendLoginDemoBlocked(reply, request.id);
    }
  };
}

/**
 * Create a Fastify preHandler blocking unauthenticated requests targeting a Login Demo email.
 */
export function createBlockLoginDemoEmailBodyPreHandler() {
  return async function blockLoginDemoEmailBody(request: FastifyRequest, reply: FastifyReply) {
    const body = request.body as { email?: unknown } | undefined;
    if (typeof body?.email === "string" && isLoginDemoEmail(body.email)) {
      return sendLoginDemoBlocked(reply, request.id);
    }
  };
}

/** Return true when a workspace invite request uses the email invitation branch. */
export function isEmailInviteRequest(request: FastifyRequest): boolean {
  return Boolean(request.body && typeof request.body === "object" && "email" in request.body);
}
