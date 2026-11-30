import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { recordAccountAuditLog } from "../auth/audit.js";
import { signAccessToken } from "../auth/jwt.js";
import {
  createRateLimiter,
  extractClientIp,
  type ValkeyRateLimitClient,
} from "../auth/rate-limiter.js";
import { generateOpaqueToken, hashRefreshToken } from "../auth/tokens.js";
import { apiErrorSchema, authSessionResponseSchema, openApiDoc } from "../openapi.js";
import {
  getLoginDemoPersona,
  LOGIN_DEMO_EMAIL_DOMAIN,
  LOGIN_DEMO_ROLE_SUMMARIES,
  loginDemoRoleSchema,
} from "./personas.js";

const loginDemoRequestSchema = z
  .object({
    role: loginDemoRoleSchema,
  })
  .strict();

const loginDemoStatusResponseSchema = z.object({
  enabled: z.literal(true),
  roles: z.array(
    z.object({
      key: loginDemoRoleSchema,
      label: z.string(),
      description: z.string(),
    }),
  ),
});

interface DemoUserRow {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  email_verified_at: Date | null;
  created_at: Date;
}

export const loginDemoRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  opts,
) => {
  const { deps } = opts;
  const { db, valkey, config } = deps;

  if (!config.LOGIN_DEMO_ENABLED) {
    return;
  }

  const rateLimitClient = valkey as unknown as ValkeyRateLimitClient;
  const trustProxy = config.TRUST_PROXY ?? false;

  const loginDemoRateLimiter = createRateLimiter(rateLimitClient, {
    prefix: "login_demo",
    limit: 20,
    windowSeconds: 60, // 20 per min per IP
    keyExtractor: (req) => `ip:${extractClientIp(req, trustProxy)}`,
  });

  function refreshCookieOptions() {
    return {
      httpOnly: true,
      sameSite: "strict" as const,
      secure: config.NODE_ENV === "production",
      path: "/api/v1/auth",
    };
  }

  function setRefreshCookie(reply: FastifyReply, token: string) {
    reply.setCookie("refresh_token", token, {
      ...refreshCookieOptions(),
      maxAge: 30 * 24 * 60 * 60, // 30 days
    });
  }

  // GET /api/v1/login-demo/status
  fastify.get(
    "/login-demo/status",
    openApiDoc({
      tags: ["Auth"],
      summary: "Get Login Demo availability and role personas",
      response: { 200: loginDemoStatusResponseSchema },
    }),
    async (_request, reply) => {
      return reply.status(200).send({
        enabled: true,
        roles: [...LOGIN_DEMO_ROLE_SUMMARIES],
      });
    },
  );

  // POST /api/v1/login-demo/login
  fastify.post(
    "/login-demo/login",
    {
      ...openApiDoc({
        tags: ["Auth"],
        summary: "Sign in as a seeded Login Demo persona",
        body: loginDemoRequestSchema,
        response: {
          200: authSessionResponseSchema,
          400: apiErrorSchema,
          403: apiErrorSchema,
          404: apiErrorSchema,
          429: apiErrorSchema,
        },
      }),
      preHandler: [loginDemoRateLimiter],
    },
    async (request, reply) => {
      const body = loginDemoRequestSchema.parse(request.body);
      const persona = getLoginDemoPersona(body.role);

      if (!persona.email.toLowerCase().endsWith(LOGIN_DEMO_EMAIL_DOMAIN)) {
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Login Demo persona domain check failed",
            requestId: request.id,
          },
        });
      }

      const userRes = await db.query(
        `SELECT id, email, display_name, avatar_url, email_verified_at, created_at
         FROM users
         WHERE email = $1 AND deleted_at IS NULL`,
        [persona.email],
      );

      const user = userRes.rows?.[0] as DemoUserRow | undefined;
      if (!user) {
        return reply.status(404).send({
          error: {
            code: "LOGIN_DEMO_NOT_SEEDED",
            message: "Login Demo account is not seeded",
            requestId: request.id,
          },
        });
      }

      if (!user.email.toLowerCase().endsWith(LOGIN_DEMO_EMAIL_DOMAIN)) {
        return reply.status(403).send({
          error: {
            code: "FORBIDDEN",
            message: "Login Demo refuses non-demo user accounts",
            requestId: request.id,
          },
        });
      }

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
        action: "auth.login_demo",
        actorId: user.id,
        metadata: { role: body.role },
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
};
