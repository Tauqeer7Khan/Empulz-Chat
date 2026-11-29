import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import {
  changePasswordSchema,
  deleteAccountSchema,
  forgotPasswordRequestSchema,
  loginSchema,
  resetPasswordConfirmSchema,
  signupSchema,
  updateMeSchema,
  verifyEmailConfirmSchema,
  verifyEmailRequestSchema,
  z,
} from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import {
  activeSessionsResponseSchema,
  apiErrorSchema,
  authSessionResponseSchema,
  dataExportStatusResponseSchema,
  genericOkSchema,
  okMessageResponseSchema,
  openApiDoc,
  revokeOtherSessionsResponseSchema,
  sessionIdParamSchema,
  userSummarySchema,
} from "../openapi.js";
import { withTenantContext } from "../security/rls-context.js";
import { hashPassword, verifyPassword, dummyVerifyPassword } from "./argon2.js";
import { signAccessToken, verifyAccessToken } from "./jwt.js";
import {
  generateOpaqueToken,
  hashRefreshToken,
  hashEmail,
  hashVerificationToken,
} from "./tokens.js";
import { createWsTicket, type ValkeyTicketClient } from "./ws-ticket.js";
import { createRateLimiter, extractClientIp, type ValkeyRateLimitClient } from "./rate-limiter.js";
import { recordAccountAuditLog } from "./audit.js";
import { createRequireAuth } from "./middleware.js";
import { CTRL_SESSION_CHANNEL, publishControlEvent } from "../realtime/events.js";

export const authRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (fastify, opts) => {
  const { deps } = opts;
  const { db, valkey, config } = deps;

  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const dummyVerify = deps.dummyVerifyPassword ?? dummyVerifyPassword;

  // Rate limiters
  const rateLimitClient = valkey as unknown as ValkeyRateLimitClient;
  const trustProxy = config.TRUST_PROXY ?? false;

  const signupRateLimiter = createRateLimiter(rateLimitClient, {
    prefix: "signup",
    limit: 5,
    windowSeconds: 60, // 5 per min per IP
    keyExtractor: (req) => extractClientIp(req, trustProxy),
  });

  const loginRateLimiter = createRateLimiter(rateLimitClient, {
    prefix: "login",
    limit: 5,
    windowSeconds: 60, // 5 per min per IP and per email
    keyExtractor: (req) => {
      const body = req.body as { email?: string } | undefined;
      const keys = [`ip:${extractClientIp(req, trustProxy)}`];
      if (body?.email) {
        keys.push(`email:${hashEmail(body.email)}`);
      }
      return keys;
    },
  });

  const refreshRateLimiter = createRateLimiter(rateLimitClient, {
    prefix: "refresh",
    limit: 30,
    windowSeconds: 60, // 30 per min per IP
    keyExtractor: (req) => extractClientIp(req, trustProxy),
  });

  const verifyEmailRequestRateLimiter = createRateLimiter(rateLimitClient, {
    prefix: "verify_email_req",
    limit: 3,
    windowSeconds: 900, // 3 requests per 15 min per user/IP
    keyExtractor: (req) => {
      const keys = [`ip:${extractClientIp(req, trustProxy)}`];
      if (req.principal?.userId) {
        keys.push(`user:${req.principal.userId}`);
      }
      return keys;
    },
  });

  const exportDataRateLimiter = createRateLimiter(rateLimitClient, {
    prefix: "data_export",
    limit: 1,
    windowSeconds: 3600, // 1 GDPR export per hour per user
    keyExtractor: (req) =>
      req.principal?.userId
        ? [`user:${req.principal.userId}`]
        : [`ip:${extractClientIp(req, trustProxy)}`],
  });

  const forgotPasswordRateLimiter = createRateLimiter(rateLimitClient, {
    prefix: "forgot_password",
    limit: 3,
    windowSeconds: 900, // 3 requests per 15 min per IP/email
    keyExtractor: (req) => {
      const keys = [`ip:${extractClientIp(req, trustProxy)}`];
      const body = req.body as { email?: string } | undefined;
      if (typeof body?.email === "string" && body.email.trim()) {
        keys.push(`email:${hashEmail(body.email)}`);
      }
      return keys;
    },
  });

  async function tryAttachOptionalPrincipal(request: FastifyRequest): Promise<void> {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return;
    const token = authHeader.slice(7).trim();
    if (!token) return;
    try {
      const claims = await verifyAccessToken(token, config.JWT_ACCESS_SECRET);
      const sessionRes = await db.query(
        `SELECT revoked_at, expires_at FROM sessions WHERE id = $1 AND user_id = $2`,
        [claims.userId ? claims.sessionId : "", claims.userId],
      );
      const session = sessionRes.rows?.[0] as
        { revoked_at: Date | null; expires_at: Date } | undefined;
      if (session && !session.revoked_at && session.expires_at > new Date()) {
        request.principal = { userId: claims.userId, sessionId: claims.sessionId };
      }
    } catch {
      // Optional auth ignores invalid/expired tokens cleanly
    }
  }

  async function issueAndEnqueueVerification(user: {
    id: string;
    email: string;
    displayName: string;
  }): Promise<void> {
    const rawToken = generateOpaqueToken();
    const tokenHash = hashVerificationToken(rawToken);

    await db.query("DELETE FROM email_verification_tokens WHERE user_id = $1", [user.id]);
    await db.query(
      `INSERT INTO email_verification_tokens (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '24 hours')`,
      [user.id, tokenHash],
    );

    const verificationUrl = `${config.WEB_ORIGIN}/verify-email?token=${rawToken}`;
    await deps.emailDispatcher?.enqueue({
      type: "verify_email",
      email: user.email,
      displayName: user.displayName,
      token: rawToken,
      verificationUrl,
    });
  }

  function refreshCookieOptions() {
    return {
      httpOnly: true,
      sameSite: "strict" as const,
      secure: config.NODE_ENV === "production",
      path: "/api/v1/auth",
    };
  }

  // Helper to set the standard HttpOnly refresh cookie
  function setRefreshCookie(reply: FastifyReply, token: string) {
    reply.setCookie("refresh_token", token, {
      ...refreshCookieOptions(),
      maxAge: 30 * 24 * 60 * 60, // 30 days
    });
  }

  function clearRefreshCookie(reply: FastifyReply) {
    reply.clearCookie("refresh_token", refreshCookieOptions());
  }

  // POST /api/v1/auth/signup
  fastify.post(
    "/auth/signup",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Sign up a new account",
        body: signupSchema,
        response: { 201: authSessionResponseSchema },
      }),
      preHandler: [signupRateLimiter],
    },
    async (request, reply) => {
      const body = signupSchema.parse(request.body);

      // Check if email is already taken
      const existing = await db.query(
        "SELECT id FROM users WHERE email = $1 AND deleted_at IS NULL",
        [body.email],
      );
      if (existing.rows && existing.rows.length > 0) {
        // Clear 409 for demo prototype (Demo Debt: enumeration hardening in Phase 1)
        return reply.status(409).send({
          error: {
            code: "CONFLICT",
            message: "Email already registered",
            requestId: request.id,
          },
        });
      }

      const passwordHash = await hashPassword(body.password);
      const emailVerifiedAt = config.AUTO_VERIFY_EMAIL ? new Date() : null;

      const userRes = await db.query(
        `INSERT INTO users (email, display_name, password_hash, email_verified_at)
         VALUES ($1, $2, $3, $4)
         RETURNING id, email, display_name, avatar_url, email_verified_at, created_at`,
        [body.email, body.displayName, passwordHash, emailVerifiedAt],
      );
      const user = userRes.rows?.[0] as
        | {
            id: string;
            email: string;
            display_name: string;
            avatar_url: string | null;
            email_verified_at: Date | null;
            created_at: Date;
          }
        | undefined;
      if (!user) {
        return reply.status(500).send({
          error: {
            code: "INTERNAL_SERVER_ERROR",
            message: "Failed to create user",
            requestId: request.id,
          },
        });
      }

      // Create session
      const rawRefreshToken = generateOpaqueToken();
      const tokenHash = hashRefreshToken(rawRefreshToken, config.JWT_REFRESH_SECRET);

      const sessionRes = await db.query(
        `INSERT INTO sessions (user_id, refresh_token_hash, ip_address, user_agent, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '30 days')
         RETURNING id`,
        [user.id, tokenHash, request.ip, request.headers["user-agent"] ?? null],
      );
      const session = sessionRes.rows?.[0] as { id: string } | undefined;
      if (!session) {
        return reply.status(500).send({
          error: {
            code: "INTERNAL_SERVER_ERROR",
            message: "Failed to create session",
            requestId: request.id,
          },
        });
      }

      const accessToken = await signAccessToken(
        { userId: user.id, sessionId: session.id },
        config.JWT_ACCESS_SECRET,
      );

      setRefreshCookie(reply, rawRefreshToken);

      if (!user.email_verified_at) {
        await issueAndEnqueueVerification({
          id: user.id,
          email: user.email,
          displayName: user.display_name,
        });
      }

      await recordAccountAuditLog(db, {
        action: "auth.signup",
        actorId: user.id,
        metadata: {},
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });

      return reply.status(201).send({
        user: {
          id: user.id,
          email: user.email,
          displayName: user.display_name,
          avatarUrl: user.avatar_url,
          emailVerified: Boolean(user.email_verified_at),
          createdAt: user.created_at,
        },
        accessToken,
      });
    },
  );

  // POST /api/v1/auth/login
  fastify.post(
    "/auth/login",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Log in with email and password",
        body: loginSchema,
        response: { 200: authSessionResponseSchema },
      }),
      preHandler: [loginRateLimiter],
    },
    async (request, reply) => {
      const body = loginSchema.parse(request.body);

      const userRes = await db.query(
        `SELECT id, email, display_name, avatar_url, password_hash, email_verified_at, created_at
         FROM users
         WHERE email = $1 AND deleted_at IS NULL`,
        [body.email],
      );

      const user = userRes.rows?.[0] as
        | {
            id: string;
            email: string;
            display_name: string;
            avatar_url: string | null;
            password_hash: string;
            email_verified_at: Date | null;
            created_at: Date;
          }
        | undefined;

      if (!user) {
        // Run dummy Argon2 verify to mitigate timing enumeration attacks
        await dummyVerify(body.password);
        await recordAccountAuditLog(db, {
          action: "auth.login_failure",
          actorId: null,
          metadata: {},
          ipAddress: request.ip,
          userAgent: request.headers["user-agent"],
        });
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Invalid email or password",
            requestId: request.id,
          },
        });
      }

      const isValidPassword = await verifyPassword(user.password_hash, body.password);
      if (!isValidPassword) {
        await recordAccountAuditLog(db, {
          action: "auth.login_failure",
          actorId: user.id,
          metadata: {},
          ipAddress: request.ip,
          userAgent: request.headers["user-agent"],
        });
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Invalid email or password",
            requestId: request.id,
          },
        });
      }

      // Create session (unverified accounts are permitted to log in and see the verification banner)
      const rawRefreshToken = generateOpaqueToken();
      const tokenHash = hashRefreshToken(rawRefreshToken, config.JWT_REFRESH_SECRET);

      const sessionRes = await db.query(
        `INSERT INTO sessions (user_id, refresh_token_hash, ip_address, user_agent, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '30 days')
         RETURNING id`,
        [user.id, tokenHash, request.ip, request.headers["user-agent"] ?? null],
      );
      const session = sessionRes.rows?.[0] as { id: string } | undefined;
      if (!session) {
        return reply.status(500).send({
          error: {
            code: "INTERNAL_SERVER_ERROR",
            message: "Failed to create session",
            requestId: request.id,
          },
        });
      }

      const accessToken = await signAccessToken(
        { userId: user.id, sessionId: session.id },
        config.JWT_ACCESS_SECRET,
      );

      setRefreshCookie(reply, rawRefreshToken);

      await recordAccountAuditLog(db, {
        action: "auth.login_success",
        actorId: user.id,
        metadata: {},
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });

      return reply.status(200).send({
        user: {
          id: user.id,
          email: user.email,
          displayName: user.display_name,
          avatarUrl: user.avatar_url,
          emailVerified: Boolean(user.email_verified_at),
          createdAt: user.created_at,
        },
        accessToken,
      });
    },
  );

  // POST /api/v1/auth/refresh
  fastify.post(
    "/auth/refresh",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Rotate refresh cookie and mint new access token",
        response: { 200: authSessionResponseSchema },
      }),
      preHandler: [refreshRateLimiter],
    },
    async (request, reply) => {
      const rawToken = request.cookies.refresh_token;
      if (!rawToken) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Missing refresh token cookie",
            requestId: request.id,
          },
        });
      }

      const tokenHash = hashRefreshToken(rawToken, config.JWT_REFRESH_SECRET);

      // Find session matching either current or previous hash
      const sessionRes = await db.query(
        `SELECT id, user_id, refresh_token_hash, prev_refresh_token_hash, revoked_at, expires_at
         FROM sessions
         WHERE refresh_token_hash = $1 OR prev_refresh_token_hash = $1`,
        [tokenHash],
      );

      const session = sessionRes.rows?.[0] as
        | {
            id: string;
            user_id: string;
            refresh_token_hash: string;
            prev_refresh_token_hash: string | null;
            revoked_at: Date | null;
            expires_at: Date;
          }
        | undefined;

      if (!session) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Invalid refresh token",
            requestId: request.id,
          },
        });
      }

      if (session.revoked_at || session.expires_at <= new Date()) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Session is revoked or expired",
            requestId: request.id,
          },
        });
      }

      // REUSE DETECTION: If presented token matches prev_refresh_token_hash, revoke session immediately
      if (session.prev_refresh_token_hash === tokenHash) {
        await db.query("UPDATE sessions SET revoked_at = now() WHERE id = $1", [session.id]);
        clearRefreshCookie(reply);

        await recordAccountAuditLog(db, {
          action: "auth.refresh_reuse_detected",
          actorId: session.user_id,
          metadata: { sessionId: session.id },
          ipAddress: request.ip,
          userAgent: request.headers["user-agent"],
        });

        await publishControlEvent(
          valkey,
          CTRL_SESSION_CHANNEL,
          { type: "session.revoked", sessionId: session.id, userId: session.user_id },
          request.log,
        );

        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "Refresh token reuse detected; session revoked",
            requestId: request.id,
          },
        });
      }

      // Token rotation: generate new opaque refresh token
      const newRawToken = generateOpaqueToken();
      const newHash = hashRefreshToken(newRawToken, config.JWT_REFRESH_SECRET);

      await db.query(
        `UPDATE sessions
         SET prev_refresh_token_hash = refresh_token_hash,
             refresh_token_hash = $1,
             last_seen_at = now(),
             ip_address = $2,
             user_agent = $3
         WHERE id = $4`,
        [newHash, request.ip, request.headers["user-agent"] ?? null, session.id],
      );

      const newAccessToken = await signAccessToken(
        { userId: session.user_id, sessionId: session.id },
        config.JWT_ACCESS_SECRET,
      );

      setRefreshCookie(reply, newRawToken);

      return reply.status(200).send({
        accessToken: newAccessToken,
      });
    },
  );

  // POST /api/v1/auth/logout
  fastify.post(
    "/auth/logout",
    openApiDoc({
      tags: ["Auth"],
      summary: "Log out and revoke current session",
      response: { 200: genericOkSchema },
    }),
    async (request, reply) => {
      let actorId: string | null = null;
      const revokedSessions = new Map<string, string>();

      // 1. Try resolving session from Bearer token
      const authHeader = request.headers.authorization;
      if (authHeader && authHeader.startsWith("Bearer ")) {
        try {
          const principal = await requireAuth(request, reply).then(() => request.principal);
          if (principal?.sessionId) {
            actorId = principal.userId;
            await db.query("UPDATE sessions SET revoked_at = now() WHERE id = $1", [
              principal.sessionId,
            ]);
            revokedSessions.set(principal.sessionId, principal.userId);
          }
        } catch {
          // Ignore token verification errors during logout
        }
      }

      // 2. Try resolving session from refresh cookie
      const rawCookie = request.cookies.refresh_token;
      if (rawCookie) {
        const tokenHash = hashRefreshToken(rawCookie, config.JWT_REFRESH_SECRET);
        const sessionRes = await db.query(
          "UPDATE sessions SET revoked_at = now() WHERE refresh_token_hash = $1 RETURNING id, user_id",
          [tokenHash],
        );
        const revokedSession = sessionRes.rows?.[0] as
          { id?: string; user_id?: string } | undefined;
        if (revokedSession?.id && revokedSession.user_id) {
          revokedSessions.set(revokedSession.id, revokedSession.user_id);
        }
        if (!actorId && revokedSession?.user_id) {
          actorId = revokedSession.user_id;
        }
      }

      clearRefreshCookie(reply);

      await recordAccountAuditLog(db, {
        action: "auth.logout",
        actorId: actorId ?? null,
        metadata: {},
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });

      for (const [sessionId, userId] of revokedSessions.entries()) {
        await publishControlEvent(
          valkey,
          CTRL_SESSION_CHANNEL,
          { type: "session.revoked", sessionId, userId },
          request.log,
        );
      }

      return reply.status(200).send({ status: "ok" });
    },
  );

  // POST /api/v1/auth/ws-ticket
  fastify.post(
    "/auth/ws-ticket",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Issue single-use 30s WebSocket authentication ticket",
        bearerAuth: true,
        response: { 200: z.object({ ticket: z.string() }) },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const ticket = await createWsTicket(valkey as unknown as ValkeyTicketClient, {
        userId: principal.userId,
        sessionId: principal.sessionId,
      });

      return reply.status(200).send({
        ticket,
        expiresIn: 30,
      });
    },
  );

  // GET /api/v1/me
  fastify.get(
    "/me",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Get current authenticated user profile",
        bearerAuth: true,
        response: { 200: z.object({ user: userSummarySchema }) },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const userRes = await db.query(
        `SELECT id, email, display_name, avatar_url, email_verified_at, created_at
         FROM users
         WHERE id = $1 AND deleted_at IS NULL`,
        [principal.userId],
      );

      const user = userRes.rows?.[0] as
        | {
            id: string;
            email: string;
            display_name: string;
            avatar_url: string | null;
            email_verified_at: Date | null;
            created_at: Date;
          }
        | undefined;

      if (!user) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "User not found",
            requestId: request.id,
          },
        });
      }

      return reply.status(200).send({
        user: {
          id: user.id,
          email: user.email,
          displayName: user.display_name,
          avatarUrl: user.avatar_url,
          emailVerified: Boolean(user.email_verified_at),
          createdAt: user.created_at,
        },
      });
    },
  );

  // PATCH /api/v1/me
  fastify.patch(
    "/me",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Update current user display name",
        bearerAuth: true,
        body: updateMeSchema,
        response: { 200: z.object({ user: userSummarySchema }) },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const body = updateMeSchema.parse(request.body);

      const sets: string[] = [];
      const values: unknown[] = [];
      let paramIndex = 1;

      if (body.displayName !== undefined) {
        sets.push(`display_name = $${paramIndex++}`);
        values.push(body.displayName);
      }
      if (body.avatarUrl !== undefined) {
        sets.push(`avatar_url = $${paramIndex++}`);
        values.push(body.avatarUrl);
      }

      values.push(principal.userId);
      const userRes = await db.query(
        `UPDATE users
         SET ${sets.join(", ")}
         WHERE id = $${paramIndex} AND deleted_at IS NULL
         RETURNING id, email, display_name, avatar_url, email_verified_at, created_at`,
        values,
      );

      const user = userRes.rows?.[0] as
        | {
            id: string;
            email: string;
            display_name: string;
            avatar_url: string | null;
            email_verified_at: Date | null;
            created_at: Date;
          }
        | undefined;

      if (!user) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "User not found",
            requestId: request.id,
          },
        });
      }

      return reply.status(200).send({
        user: {
          id: user.id,
          email: user.email,
          displayName: user.display_name,
          avatarUrl: user.avatar_url,
          emailVerified: Boolean(user.email_verified_at),
          createdAt: user.created_at,
        },
      });
    },
  );

  // POST /api/v1/auth/verify-email/request
  fastify.post(
    "/auth/verify-email/request",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Request a verification email link (enumeration-safe, rate limited)",
        body: verifyEmailRequestSchema,
        response: { 200: okMessageResponseSchema },
      }),
      preHandler: [tryAttachOptionalPrincipal, verifyEmailRequestRateLimiter],
    },
    async (request, reply) => {
      const body = verifyEmailRequestSchema.parse(request.body ?? {});

      let targetUser:
        | {
            id: string;
            email: string;
            display_name: string;
            email_verified_at: Date | null;
          }
        | undefined;

      if (request.principal?.userId) {
        const res = await db.query(
          `SELECT id, email, display_name, email_verified_at
           FROM users
           WHERE id = $1 AND deleted_at IS NULL`,
          [request.principal.userId],
        );
        targetUser = res.rows?.[0] as typeof targetUser;
      } else if (body.email) {
        const res = await db.query(
          `SELECT id, email, display_name, email_verified_at
           FROM users
           WHERE email = $1 AND deleted_at IS NULL`,
          [body.email],
        );
        targetUser = res.rows?.[0] as typeof targetUser;
      }

      if (targetUser && !targetUser.email_verified_at) {
        await issueAndEnqueueVerification({
          id: targetUser.id,
          email: targetUser.email,
          displayName: targetUser.display_name,
        });
        await recordAccountAuditLog(db, {
          action: "auth.verify_email_requested",
          actorId: targetUser.id,
          metadata: {},
          ipAddress: request.ip,
          userAgent: request.headers["user-agent"],
        });
      } else {
        // Perform equivalent SHA-256 dummy digest for consistent timing
        hashVerificationToken(generateOpaqueToken());
      }

      return reply.status(200).send({
        ok: true,
        message: "If the account exists, a verification link has been sent.",
      });
    },
  );

  // POST /api/v1/auth/verify-email/confirm
  fastify.post(
    "/auth/verify-email/confirm",
    openApiDoc({
      tags: ["Auth"],
      summary: "Confirm email verification using a single-use token",
      body: verifyEmailConfirmSchema,
      response: { 200: okMessageResponseSchema },
    }),
    async (request, reply) => {
      const body = verifyEmailConfirmSchema.parse(request.body);
      const tokenHash = hashVerificationToken(body.token);

      const tokenRes = await db.query(
        `SELECT id, user_id, expires_at
         FROM email_verification_tokens
         WHERE token_hash = $1`,
        [tokenHash],
      );
      const tokenRow = tokenRes.rows?.[0] as
        { id: string; user_id: string; expires_at: Date } | undefined;

      if (!tokenRow || new Date(tokenRow.expires_at) <= new Date()) {
        if (tokenRow) {
          await db.query("DELETE FROM email_verification_tokens WHERE id = $1", [tokenRow.id]);
        }
        return reply.status(400).send({
          error: {
            code: "INVALID_OR_EXPIRED_TOKEN",
            message: "Verification link is invalid or has expired",
            requestId: request.id,
          },
        });
      }

      await db.query(
        `UPDATE users
         SET email_verified_at = COALESCE(email_verified_at, now())
         WHERE id = $1 AND deleted_at IS NULL`,
        [tokenRow.user_id],
      );

      await db.query("DELETE FROM email_verification_tokens WHERE user_id = $1", [
        tokenRow.user_id,
      ]);

      await recordAccountAuditLog(db, {
        action: "auth.email_verified",
        actorId: tokenRow.user_id,
        metadata: {},
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });

      return reply.status(200).send({
        ok: true,
        message: "Email verified successfully",
      });
    },
  );

  // POST /api/v1/auth/forgot-password
  fastify.post(
    "/auth/forgot-password",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Request password reset instructions (enumeration-safe, rate limited)",
        body: forgotPasswordRequestSchema,
        response: { 200: okMessageResponseSchema },
      }),
      preHandler: [forgotPasswordRateLimiter],
    },
    async (request, reply) => {
      const body = forgotPasswordRequestSchema.parse(request.body);

      const userRes = await db.query(
        `SELECT id, email, display_name
         FROM users
         WHERE email = $1 AND deleted_at IS NULL`,
        [body.email],
      );
      const user = userRes.rows?.[0] as
        { id: string; email: string; display_name: string } | undefined;

      if (user) {
        const rawToken = generateOpaqueToken();
        const tokenHash = hashVerificationToken(rawToken);

        await db.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [user.id]);
        await db.query(
          `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
           VALUES ($1, $2, now() + interval '1 hour')`,
          [user.id, tokenHash],
        );

        const resetUrl = `${config.WEB_ORIGIN}/reset-password?token=${rawToken}`;
        await deps.emailDispatcher?.enqueue({
          type: "reset_password",
          email: user.email,
          displayName: user.display_name,
          token: rawToken,
          resetUrl,
        });

        await recordAccountAuditLog(db, {
          action: "auth.password_reset_requested",
          actorId: user.id,
          metadata: {},
          ipAddress: request.ip,
          userAgent: request.headers["user-agent"],
        });
      } else {
        // Symmetric CPU work + dummy Argon2 digest when email does not exist
        hashVerificationToken(generateOpaqueToken());
      }

      return reply.status(200).send({
        ok: true,
        message: "If an account exists with that email, a password reset link has been sent.",
      });
    },
  );

  // POST /api/v1/auth/reset-password
  fastify.post(
    "/auth/reset-password",
    openApiDoc({
      tags: ["Auth"],
      summary: "Confirm password reset token, update password, and revoke active sessions",
      body: resetPasswordConfirmSchema,
      response: { 200: okMessageResponseSchema },
    }),
    async (request, reply) => {
      const body = resetPasswordConfirmSchema.parse(request.body);
      const tokenHash = hashVerificationToken(body.token);

      const tokenRes = await db.query(
        `SELECT id, user_id, expires_at
         FROM password_reset_tokens
         WHERE token_hash = $1`,
        [tokenHash],
      );
      const tokenRow = tokenRes.rows?.[0] as
        { id: string; user_id: string; expires_at: Date } | undefined;

      if (!tokenRow || new Date(tokenRow.expires_at) <= new Date()) {
        if (tokenRow) {
          await db.query("DELETE FROM password_reset_tokens WHERE id = $1", [tokenRow.id]);
        }
        return reply.status(400).send({
          error: {
            code: "INVALID_OR_EXPIRED_TOKEN",
            message: "Password reset link is invalid or has expired",
            requestId: request.id,
          },
        });
      }

      const newPasswordHash = await hashPassword(body.newPassword);

      await db.query(
        `UPDATE users
         SET password_hash = $1
         WHERE id = $2 AND deleted_at IS NULL`,
        [newPasswordHash, tokenRow.user_id],
      );

      await db.query("DELETE FROM password_reset_tokens WHERE user_id = $1", [tokenRow.user_id]);

      const revokedRes = await db.query(
        `UPDATE sessions
         SET revoked_at = now()
         WHERE user_id = $1 AND revoked_at IS NULL
         RETURNING id`,
        [tokenRow.user_id],
      );
      const revokedRows = (revokedRes.rows ?? []) as Array<{ id: string }>;

      clearRefreshCookie(reply);

      for (const sessionRow of revokedRows) {
        await publishControlEvent(
          valkey,
          CTRL_SESSION_CHANNEL,
          { type: "session.revoked", sessionId: sessionRow.id, userId: tokenRow.user_id },
          request.log,
        );
      }

      await recordAccountAuditLog(db, {
        action: "auth.password_reset_completed",
        actorId: tokenRow.user_id,
        metadata: {},
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });

      return reply.status(200).send({
        ok: true,
        message: "Password reset successfully. Please log in with your new password.",
      });
    },
  );

  // GET /api/v1/auth/sessions
  fastify.get(
    "/auth/sessions",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "List active sessions for the current authenticated user",
        bearerAuth: true,
        response: { 200: activeSessionsResponseSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const res = await db.query(
        `SELECT id, user_agent, ip_address, created_at, last_seen_at
         FROM sessions
         WHERE user_id = $1
           AND revoked_at IS NULL
           AND expires_at > now()
         ORDER BY last_seen_at DESC, created_at DESC`,
        [principal.userId],
      );

      const rows = (res.rows ?? []) as Array<{
        id: string;
        user_agent: string | null;
        ip_address: string | null;
        created_at: Date | string;
        last_seen_at: Date | string;
      }>;

      return reply.status(200).send({
        sessions: rows.map((row) => ({
          id: row.id,
          userAgent: row.user_agent ?? null,
          ipAddress: row.ip_address ?? null,
          createdAt:
            row.created_at instanceof Date
              ? row.created_at.toISOString()
              : new Date(row.created_at).toISOString(),
          lastActiveAt:
            row.last_seen_at instanceof Date
              ? row.last_seen_at.toISOString()
              : new Date(row.last_seen_at).toISOString(),
          isCurrent: row.id === principal.sessionId,
        })),
      });
    },
  );

  // DELETE /api/v1/auth/sessions/other
  fastify.delete(
    "/auth/sessions/other",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Revoke all active sessions except the caller's current session",
        bearerAuth: true,
        response: { 200: revokeOtherSessionsResponseSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const revokedRes = await db.query(
        `UPDATE sessions
         SET revoked_at = now()
         WHERE user_id = $1
           AND id <> $2
           AND revoked_at IS NULL
         RETURNING id`,
        [principal.userId, principal.sessionId],
      );

      const revokedRows = (revokedRes.rows ?? []) as Array<{ id: string }>;
      for (const sessionRow of revokedRows) {
        await publishControlEvent(
          valkey,
          CTRL_SESSION_CHANNEL,
          { type: "session.revoked", sessionId: sessionRow.id, userId: principal.userId },
          request.log,
        );
      }

      await recordAccountAuditLog(db, {
        action: "auth.sessions_other_revoked",
        actorId: principal.userId,
        metadata: { revokedCount: revokedRows.length },
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });

      return reply.status(200).send({
        ok: true,
        revokedCount: revokedRows.length,
        message: "All other sessions revoked",
      });
    },
  );

  // DELETE /api/v1/auth/sessions/:sessionId
  fastify.delete(
    "/auth/sessions/:sessionId",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Revoke a specific active session belonging to the current user",
        bearerAuth: true,
        params: sessionIdParamSchema,
        response: { 200: okMessageResponseSchema, 404: apiErrorSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const { sessionId } = sessionIdParamSchema.parse(request.params);

      if (sessionId === principal.sessionId) {
        return reply.status(400).send({
          error: {
            code: "CANNOT_REVOKE_CURRENT_SESSION",
            message: "Cannot revoke your current session. Use logout instead.",
            requestId: request.id,
          },
        });
      }

      const revokedRes = await db.query(
        `UPDATE sessions
         SET revoked_at = now()
         WHERE id = $1
           AND user_id = $2
           AND revoked_at IS NULL
           AND expires_at > now()
         RETURNING id`,
        [sessionId, principal.userId],
      );

      const revokedRow = (revokedRes.rows ?? [])[0] as { id: string } | undefined;
      if (!revokedRow) {
        return reply.status(404).send({
          error: {
            code: "SESSION_NOT_FOUND",
            message: "Session not found",
            requestId: request.id,
          },
        });
      }

      await publishControlEvent(
        valkey,
        CTRL_SESSION_CHANNEL,
        { type: "session.revoked", sessionId: revokedRow.id, userId: principal.userId },
        request.log,
      );

      await recordAccountAuditLog(db, {
        action: "auth.session_revoked",
        actorId: principal.userId,
        metadata: { sessionId: revokedRow.id },
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });

      return reply.status(200).send({
        ok: true,
        message: "Session revoked successfully",
      });
    },
  );

  // POST /api/v1/auth/change-password
  fastify.post(
    "/auth/change-password",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Change authenticated user's password and optionally revoke other sessions",
        bearerAuth: true,
        body: changePasswordSchema,
        response: { 200: okMessageResponseSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const body = changePasswordSchema.parse(request.body);

      const userRes = await db.query(
        `SELECT id, password_hash
         FROM users
         WHERE id = $1 AND deleted_at IS NULL`,
        [principal.userId],
      );
      const user = (userRes.rows ?? [])[0] as { id: string; password_hash: string } | undefined;

      if (!user) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "User account not found",
            requestId: request.id,
          },
        });
      }

      const validCurrent = await verifyPassword(user.password_hash, body.currentPassword);
      if (!validCurrent) {
        return reply.status(400).send({
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Current password is incorrect",
            requestId: request.id,
          },
        });
      }

      const newPasswordHash = await hashPassword(body.newPassword);
      await db.query(
        `UPDATE users
         SET password_hash = $1
         WHERE id = $2 AND deleted_at IS NULL`,
        [newPasswordHash, principal.userId],
      );

      let revokedOtherCount = 0;
      if (body.revokeOtherSessions) {
        const revokedRes = await db.query(
          `UPDATE sessions
           SET revoked_at = now()
           WHERE user_id = $1
             AND id <> $2
             AND revoked_at IS NULL
           RETURNING id`,
          [principal.userId, principal.sessionId],
        );
        const revokedRows = (revokedRes.rows ?? []) as Array<{ id: string }>;
        revokedOtherCount = revokedRows.length;

        for (const sessionRow of revokedRows) {
          await publishControlEvent(
            valkey,
            CTRL_SESSION_CHANNEL,
            { type: "session.revoked", sessionId: sessionRow.id, userId: principal.userId },
            request.log,
          );
        }
      }

      await recordAccountAuditLog(db, {
        action: "auth.password_changed",
        actorId: principal.userId,
        metadata: {
          revokedOtherSessions: body.revokeOtherSessions,
          revokedOtherCount,
        },
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });

      return reply.status(200).send({
        ok: true,
        message: "Password updated successfully",
      });
    },
  );

  interface DataExportJobRow {
    id: string;
    status: "pending" | "processing" | "completed" | "failed";
    download_url: string | null;
    expires_at: Date | null;
    created_at: Date;
  }

  function serializeExportJob(row: DataExportJobRow) {
    return {
      id: row.id,
      status: row.status,
      downloadUrl: row.download_url,
      expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }

  // POST /api/v1/auth/export-data
  fastify.post(
    "/auth/export-data",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Request an asynchronous GDPR archive export of the user's account data",
        bearerAuth: true,
        response: { 202: dataExportStatusResponseSchema },
      }),
      preHandler: [requireAuth, exportDataRateLimiter],
    },
    async (request, reply) => {
      const principal = request.principal!;

      const jobRes = await db.query(
        `INSERT INTO data_export_jobs (user_id, status)
         VALUES ($1, 'pending')
         RETURNING id, status, download_url, expires_at, created_at`,
        [principal.userId],
      );
      const job = (jobRes.rows ?? [])[0] as DataExportJobRow;

      try {
        await deps.dataExportDispatcher?.enqueue({
          jobId: job.id,
          userId: principal.userId,
        });
      } catch (err) {
        await db
          .query(`UPDATE data_export_jobs SET status = 'failed' WHERE id = $1`, [job.id])
          .catch(() => undefined);
        throw err;
      }

      await recordAccountAuditLog(db, {
        action: "auth.data_export_requested",
        actorId: principal.userId,
        metadata: { jobId: job.id },
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });

      return reply.status(202).send({
        job: serializeExportJob(job),
      });
    },
  );

  // GET /api/v1/auth/export-data/status
  fastify.get(
    "/auth/export-data/status",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Retrieve the latest GDPR data export job status and download URL",
        bearerAuth: true,
        response: { 200: dataExportStatusResponseSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const jobRes = await db.query(
        `SELECT id, status, download_url, expires_at, created_at
         FROM data_export_jobs
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 1`,
        [principal.userId],
      );
      const job = (jobRes.rows ?? [])[0] as DataExportJobRow | undefined;

      return reply.status(200).send({
        job: job ? serializeExportJob(job) : null,
      });
    },
  );

  // POST /api/v1/auth/delete-account
  fastify.post(
    "/auth/delete-account",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary:
          "Permanently delete and anonymize authenticated account, remove memberships, and revoke all sessions",
        bearerAuth: true,
        body: deleteAccountSchema,
        response: { 200: okMessageResponseSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const principal = request.principal!;
      const body = deleteAccountSchema.parse(request.body);

      const userRes = await db.query(
        `SELECT id, password_hash
         FROM users
         WHERE id = $1 AND deleted_at IS NULL`,
        [principal.userId],
      );
      const user = (userRes.rows ?? [])[0] as
        { id: string; password_hash: string | null } | undefined;

      if (!user) {
        return reply.status(401).send({
          error: {
            code: "UNAUTHORIZED",
            message: "User account not found",
            requestId: request.id,
          },
        });
      }

      if (!user.password_hash) {
        return reply.status(400).send({
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Account password verification failed",
            requestId: request.id,
          },
        });
      }

      const validPassword = await verifyPassword(user.password_hash, body.currentPassword);
      if (!validPassword) {
        return reply.status(400).send({
          error: {
            code: "INVALID_CREDENTIALS",
            message: "Current password is incorrect",
            requestId: request.id,
          },
        });
      }

      const pool = db as unknown as Pool;
      const membershipRes = await withTenantContext(
        pool,
        { userId: principal.userId },
        async (_tx, client) =>
          client.query<{ workspace_id: string }>(
            `SELECT workspace_id FROM workspace_members WHERE user_id = $1`,
            [principal.userId],
          ),
      );
      const workspaceIds = membershipRes.rows.map((r) => r.workspace_id);

      for (const workspaceId of workspaceIds) {
        await withTenantContext(
          pool,
          { workspaceId, userId: principal.userId },
          async (_tx, client) => {
            await client.query(
              `DELETE FROM channel_members WHERE workspace_id = $1 AND user_id = $2`,
              [workspaceId, principal.userId],
            );
            await client.query(
              `DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2`,
              [workspaceId, principal.userId],
            );
          },
        );
      }

      const anonymizedEmail = `deleted-${principal.userId}@anonymized.local`;
      await db.query(
        `UPDATE users
         SET display_name = 'Deleted User',
             email = $1,
             avatar_url = NULL,
             password_hash = NULL,
             deleted_at = now()
         WHERE id = $2 AND deleted_at IS NULL`,
        [anonymizedEmail, principal.userId],
      );

      const revokedRes = await db.query(
        `UPDATE sessions
         SET revoked_at = now()
         WHERE user_id = $1 AND revoked_at IS NULL
         RETURNING id`,
        [principal.userId],
      );
      const revokedRows = (revokedRes.rows ?? []) as Array<{ id: string }>;

      for (const sessionRow of revokedRows) {
        await publishControlEvent(
          valkey,
          CTRL_SESSION_CHANNEL,
          { type: "session.revoked", sessionId: sessionRow.id, userId: principal.userId },
          request.log,
        );
      }

      clearRefreshCookie(reply);

      await recordAccountAuditLog(db, {
        action: "auth.account_deleted",
        actorId: principal.userId,
        metadata: {
          deletedWorkspaceMemberships: workspaceIds.length,
          revokedSessionsCount: revokedRows.length,
        },
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });

      return reply.status(200).send({
        ok: true,
        message: "Your account has been permanently deleted and anonymized.",
      });
    },
  );
};
