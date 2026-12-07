import type { FastifyPluginAsync } from "fastify";
import type { Pool } from "pg";
import { z } from "@empulz/shared";
import type { AppDependencies } from "../app.js";
import { recordAccountAuditLog } from "../auth/audit.js";
import { createRequireAuth } from "../auth/middleware.js";
import { createRequireWorkspaceMember } from "../authz/index.js";
import { genericOkSchema, openApiDoc, workspaceIdParamSchema } from "../openapi.js";
import { syncOooMemberStatus } from "../messages/ooo-auto-reply.js";
import { CTRL_SESSION_CHANNEL, publishControlEvent } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";

const MAX_KEYWORD_ALERTS_PER_USER_WORKSPACE = 20;

const createKeywordAlertBodySchema = z
  .object({
    keyword: z.string().trim().min(1, "Keyword is required").max(50, "Max 50 characters"),
    isCaseSensitive: z.boolean().optional().default(false),
  })
  .strict();

const keywordAlertDeleteParamsSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID"),
  id: z.string().uuid("Invalid alert ID"),
});

const timeStringSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be in HH:MM format");

const dayScheduleSchema = z
  .object({
    active: z.boolean().optional().default(true),
    start: timeStringSchema,
    end: timeStringSchema,
  })
  .strict();

const notificationScheduleMapSchema = z
  .object({
    mon: dayScheduleSchema.optional(),
    tue: dayScheduleSchema.optional(),
    wed: dayScheduleSchema.optional(),
    thu: dayScheduleSchema.optional(),
    fri: dayScheduleSchema.optional(),
    sat: dayScheduleSchema.optional(),
    sun: dayScheduleSchema.optional(),
  })
  .strict();

const updateNotificationScheduleBodySchema = z
  .object({
    enabled: z.boolean(),
    timezone: z
      .string()
      .trim()
      .min(1, "Timezone is required")
      .max(100)
      .refine((tz) => {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: tz });
          return true;
        } catch {
          return false;
        }
      }, "Invalid IANA timezone"),
    schedule: notificationScheduleMapSchema,
  })
  .strict();

const DEFAULT_WORK_SCHEDULE = {
  mon: { active: true, start: "09:00", end: "18:00" },
  tue: { active: true, start: "09:00", end: "18:00" },
  wed: { active: true, start: "09:00", end: "18:00" },
  thu: { active: true, start: "09:00", end: "18:00" },
  fri: { active: true, start: "09:00", end: "18:00" },
  sat: { active: false, start: "09:00", end: "18:00" },
  sun: { active: false, start: "09:00", end: "18:00" },
};

const notificationScheduleResponseSchema = z.object({
  enabled: z.boolean(),
  timezone: z.string(),
  schedule: notificationScheduleMapSchema,
  updatedAt: z.string().nullable(),
});

const DEFAULT_OOO_MESSAGE = "I am currently out of office with limited access to messages.";

const updateOutOfOfficeBodySchema = z
  .object({
    enabled: z.boolean(),
    message: z.string().trim().min(1, "Message is required").max(500).optional(),
    startTime: z.string().datetime({ offset: true }).nullable().optional(),
    endTime: z.string().datetime({ offset: true }).nullable().optional(),
    statusEmoji: z.string().trim().min(1).max(16).optional(),
    autoSyncGcal: z.boolean().optional(),
  })
  .strict();

const outOfOfficeResponseSchema = z.object({
  enabled: z.boolean(),
  message: z.string(),
  startTime: z.string().nullable(),
  endTime: z.string().nullable(),
  statusEmoji: z.string(),
  autoSyncGcal: z.boolean(),
  updatedAt: z.string().nullable(),
});

function summarizeUserAgent(ua: string | null | undefined): string {
  if (!ua || !ua.trim()) return "Unknown device";
  const browser = /Edg\//i.test(ua)
    ? "Edge"
    : /Chrome\//i.test(ua) && !/Chromium/i.test(ua)
      ? "Chrome"
      : /Firefox\//i.test(ua)
        ? "Firefox"
        : /Safari\//i.test(ua) && !/Chrome/i.test(ua)
          ? "Safari"
          : /curl\//i.test(ua)
            ? "curl"
            : "Browser";
  const os = /Windows/i.test(ua)
    ? "Windows"
    : /Macintosh|Mac OS X/i.test(ua)
      ? "macOS"
      : /iPhone|iPad|iOS/i.test(ua)
        ? "iOS"
        : /Android/i.test(ua)
          ? "Android"
          : /Linux/i.test(ua)
            ? "Linux"
            : "Unknown OS";
  return `${browser} on ${os}`;
}

interface KeywordAlertRow {
  id: string;
  user_id: string;
  workspace_id: string;
  keyword: string;
  is_case_sensitive: boolean;
  created_at: Date;
}

function serializeKeywordAlert(row: KeywordAlertRow) {
  return {
    id: row.id,
    userId: row.user_id,
    workspaceId: row.workspace_id,
    keyword: row.keyword,
    isCaseSensitive: Boolean(row.is_case_sensitive),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export const userKeywordAlertRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  options,
) => {
  const { db, config, valkey } = options.deps;
  const pool = db as unknown as Pool;
  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const requireWorkspaceMember = createRequireWorkspaceMember(pool);

  // GET /workspaces/:workspaceId/keyword-alerts
  fastify.get(
    "/workspaces/:workspaceId/keyword-alerts",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "List current user's keyword alerts for a workspace",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const userId = request.principal!.userId;

      const items = await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
        const res = await client.query<KeywordAlertRow>(
          `SELECT id, user_id, workspace_id, keyword, is_case_sensitive, created_at
           FROM user_keyword_alerts
           WHERE user_id = $1 AND workspace_id = $2
           ORDER BY created_at DESC`,
          [userId, workspaceId],
        );
        return res.rows.map(serializeKeywordAlert);
      });

      return reply.status(200).send({ items });
    },
  );

  // POST /workspaces/:workspaceId/keyword-alerts
  fastify.post(
    "/workspaces/:workspaceId/keyword-alerts",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Create a keyword alert for the current user in a workspace",
        bearerAuth: true,
        params: workspaceIdParamSchema,
        body: createKeywordAlertBodySchema,
        response: { 201: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const userId = request.principal!.userId;
      const body = createKeywordAlertBodySchema.parse(request.body);
      const normalizedKeyword = body.isCaseSensitive
        ? body.keyword.trim()
        : body.keyword.trim().toLowerCase();

      const result = await withTenantContext(pool, { workspaceId, userId }, async (_tx, client) => {
        const countRes = await client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count
           FROM user_keyword_alerts
           WHERE user_id = $1 AND workspace_id = $2`,
          [userId, workspaceId],
        );
        if (Number(countRes.rows[0]?.count ?? "0") >= MAX_KEYWORD_ALERTS_PER_USER_WORKSPACE) {
          return { kind: "limit_exceeded" as const };
        }

        const insRes = await client.query<KeywordAlertRow>(
          `INSERT INTO user_keyword_alerts (user_id, workspace_id, keyword, is_case_sensitive)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (user_id, workspace_id, keyword) DO UPDATE
             SET is_case_sensitive = EXCLUDED.is_case_sensitive
           RETURNING id, user_id, workspace_id, keyword, is_case_sensitive, created_at`,
          [userId, workspaceId, normalizedKeyword, body.isCaseSensitive],
        );
        return { kind: "ok" as const, alert: serializeKeywordAlert(insRes.rows[0]!) };
      });

      if (result.kind === "limit_exceeded") {
        return reply.status(400).send({
          error: {
            code: "KEYWORD_ALERT_LIMIT_EXCEEDED",
            message: `Maximum of ${MAX_KEYWORD_ALERTS_PER_USER_WORKSPACE} keyword alerts per workspace reached`,
            requestId: request.id,
          },
        });
      }

      return reply.status(201).send({ alert: result.alert });
    },
  );

  // DELETE /workspaces/:workspaceId/keyword-alerts/:id
  fastify.delete(
    "/workspaces/:workspaceId/keyword-alerts/:id",
    {
      ...openApiDoc({
        tags: ["Workspaces"],
        summary: "Delete a keyword alert",
        bearerAuth: true,
        params: keywordAlertDeleteParamsSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, requireWorkspaceMember],
    },
    async (request, reply) => {
      const { workspaceId } = request.membership!;
      const userId = request.principal!.userId;
      const { id } = keywordAlertDeleteParamsSchema.parse(request.params);

      const deleted = await withTenantContext(
        pool,
        { workspaceId, userId },
        async (_tx, client) => {
          const res = await client.query<{ id: string }>(
            `DELETE FROM user_keyword_alerts
           WHERE id = $1 AND user_id = $2 AND workspace_id = $3
           RETURNING id`,
            [id, userId, workspaceId],
          );
          return (res.rowCount ?? 0) > 0;
        },
      );

      if (!deleted) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Keyword alert not found",
            requestId: request.id,
          },
        });
      }

      return reply.status(200).send({ ok: true });
    },
  );

  fastify.get(
    "/users/me/notification-schedule",
    {
      ...openApiDoc({
        summary: "Get work-hour notification schedule",
        tags: ["Auth"],
        bearerAuth: true,
        response: {
          200: notificationScheduleResponseSchema,
        },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const userId = request.principal!.userId;
      const row = await withTenantContext(pool, { userId }, async (_tx, client) => {
        const res = await client.query<{
          enabled: boolean;
          timezone: string;
          schedule: Record<string, { active?: boolean; start: string; end: string }>;
          updated_at: Date;
        }>(
          `SELECT enabled, timezone, schedule, updated_at
           FROM notification_schedules
           WHERE user_id = $1
           LIMIT 1`,
          [userId],
        );
        return res.rows[0] ?? null;
      });

      if (!row) {
        return reply.status(200).send({
          enabled: false,
          timezone: "UTC",
          schedule: DEFAULT_WORK_SCHEDULE,
          updatedAt: null,
        });
      }

      return reply.status(200).send({
        enabled: Boolean(row.enabled),
        timezone: row.timezone || "UTC",
        schedule: row.schedule ?? DEFAULT_WORK_SCHEDULE,
        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      });
    },
  );

  fastify.put(
    "/users/me/notification-schedule",
    {
      ...openApiDoc({
        summary: "Update work-hour notification schedule",
        tags: ["Auth"],
        bearerAuth: true,
        body: updateNotificationScheduleBodySchema,
        response: {
          200: notificationScheduleResponseSchema,
        },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const userId = request.principal!.userId;
      const parsed = updateNotificationScheduleBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: {
            code: "VALIDATION_ERROR",
            message: parsed.error.issues[0]?.message ?? "Invalid notification schedule",
            requestId: request.id,
          },
        });
      }

      const { enabled, timezone, schedule } = parsed.data;
      const saved = await withTenantContext(pool, { userId }, async (_tx, client) => {
        const res = await client.query<{
          enabled: boolean;
          timezone: string;
          schedule: Record<string, { active?: boolean; start: string; end: string }>;
          updated_at: Date;
        }>(
          `INSERT INTO notification_schedules (user_id, enabled, timezone, schedule, updated_at)
           VALUES ($1, $2, $3, $4::jsonb, now())
           ON CONFLICT (user_id) DO UPDATE
             SET enabled = EXCLUDED.enabled,
                 timezone = EXCLUDED.timezone,
                 schedule = EXCLUDED.schedule,
                 updated_at = now()
           RETURNING enabled, timezone, schedule, updated_at`,
          [userId, enabled, timezone, JSON.stringify(schedule)],
        );
        return res.rows[0]!;
      });

      return reply.status(200).send({
        enabled: Boolean(saved.enabled),
        timezone: saved.timezone,
        schedule: saved.schedule,
        updatedAt: new Date(saved.updated_at).toISOString(),
      });
    },
  );

  fastify.get(
    "/users/me/out-of-office",
    {
      ...openApiDoc({
        summary: "Get current user's Out-of-Office configuration",
        tags: ["Auth"],
        bearerAuth: true,
        response: {
          200: outOfOfficeResponseSchema,
        },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const userId = request.principal!.userId;
      const row = await withTenantContext(pool, { userId }, async (_tx, client) => {
        const res = await client.query<{
          enabled: boolean;
          message: string;
          start_time: Date | null;
          end_time: Date | null;
          status_emoji: string;
          auto_sync_gcal: boolean;
          updated_at: Date;
        }>(
          `SELECT enabled, message, start_time, end_time, status_emoji, auto_sync_gcal, updated_at
           FROM user_out_of_office
           WHERE user_id = $1
           LIMIT 1`,
          [userId],
        );
        return res.rows[0] ?? null;
      });

      if (!row) {
        return reply.status(200).send({
          enabled: false,
          message: DEFAULT_OOO_MESSAGE,
          startTime: null,
          endTime: null,
          statusEmoji: "🌴",
          autoSyncGcal: true,
          updatedAt: null,
        });
      }

      return reply.status(200).send({
        enabled: Boolean(row.enabled),
        message: row.message || DEFAULT_OOO_MESSAGE,
        startTime: row.start_time ? new Date(row.start_time).toISOString() : null,
        endTime: row.end_time ? new Date(row.end_time).toISOString() : null,
        statusEmoji: row.status_emoji || "🌴",
        autoSyncGcal: Boolean(row.auto_sync_gcal),
        updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      });
    },
  );

  fastify.put(
    "/users/me/out-of-office",
    {
      ...openApiDoc({
        summary: "Update current user's Out-of-Office configuration",
        tags: ["Auth"],
        bearerAuth: true,
        body: updateOutOfOfficeBodySchema,
        response: {
          200: outOfOfficeResponseSchema,
        },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const userId = request.principal!.userId;
      const parsed = updateOutOfOfficeBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: {
            code: "VALIDATION_ERROR",
            message: parsed.error.issues[0]?.message ?? "Invalid out-of-office payload",
            requestId: request.id,
          },
        });
      }

      const {
        enabled,
        message = DEFAULT_OOO_MESSAGE,
        startTime = null,
        endTime = null,
        statusEmoji = "🌴",
        autoSyncGcal = true,
      } = parsed.data;

      const startDate = startTime ? new Date(startTime) : null;
      const endDate = endTime ? new Date(endTime) : null;

      const saved = await withTenantContext(pool, { userId }, async (_tx, client) => {
        const res = await client.query<{
          enabled: boolean;
          message: string;
          start_time: Date | null;
          end_time: Date | null;
          status_emoji: string;
          auto_sync_gcal: boolean;
          updated_at: Date;
        }>(
          `INSERT INTO user_out_of_office (
             user_id, enabled, message, start_time, end_time, status_emoji, auto_sync_gcal, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, now())
           ON CONFLICT (user_id) DO UPDATE
             SET enabled = EXCLUDED.enabled,
                 message = EXCLUDED.message,
                 start_time = EXCLUDED.start_time,
                 end_time = EXCLUDED.end_time,
                 status_emoji = EXCLUDED.status_emoji,
                 auto_sync_gcal = EXCLUDED.auto_sync_gcal,
                 updated_at = now()
           RETURNING enabled, message, start_time, end_time, status_emoji, auto_sync_gcal, updated_at`,
          [userId, enabled, message, startDate, endDate, statusEmoji, autoSyncGcal],
        );
        return res.rows[0]!;
      });

      await syncOooMemberStatus(pool, userId, {
        enabled: Boolean(saved.enabled),
        statusEmoji: saved.status_emoji,
        endTime: saved.end_time,
      });

      return reply.status(200).send({
        enabled: Boolean(saved.enabled),
        message: saved.message,
        startTime: saved.start_time ? new Date(saved.start_time).toISOString() : null,
        endTime: saved.end_time ? new Date(saved.end_time).toISOString() : null,
        statusEmoji: saved.status_emoji,
        autoSyncGcal: Boolean(saved.auto_sync_gcal),
        updatedAt: new Date(saved.updated_at).toISOString(),
      });
    },
  );

  const accessLogsQuerySchema = z.object({
    cursor: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  });

  fastify.get(
    "/users/me/access-logs",
    {
      ...openApiDoc({
        summary: "Get current user's authentication access logs",
        tags: ["Auth"],
        bearerAuth: true,
        querystring: accessLogsQuerySchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const userId = request.principal!.userId;
      const query = accessLogsQuerySchema.parse(request.query);
      const limitPlusOne = query.limit + 1;

      const rows = await withTenantContext(pool, { userId }, async (_tx, client) => {
        const res = await client.query<{
          id: string;
          action: string;
          ip_address: string | null;
          user_agent: string | null;
          metadata: Record<string, unknown>;
          created_at: Date;
        }>(
          `SELECT id, action, ip_address, user_agent, metadata, created_at
           FROM audit_logs
           WHERE actor_id = $1
             AND workspace_id IS NULL
             AND action LIKE 'auth.%'
             AND ($2::uuid IS NULL OR id < $2::uuid)
           ORDER BY id DESC
           LIMIT $3`,
          [userId, query.cursor ?? null, limitPlusOne],
        );
        return res.rows;
      });

      const hasMore = rows.length > query.limit;
      const sliced = rows.slice(0, query.limit);
      const items = sliced.map((r) => ({
        id: r.id,
        action: r.action,
        ipAddress: r.ip_address ?? null,
        userAgent: r.user_agent ?? null,
        deviceSummary: summarizeUserAgent(r.user_agent),
        metadata: r.metadata ?? {},
        createdAt: new Date(r.created_at).toISOString(),
      }));
      const nextCursor = hasMore && items.length > 0 ? items[items.length - 1]!.id : null;

      return reply.status(200).send({ items, nextCursor, hasMore });
    },
  );

  fastify.get(
    "/users/me/sessions",
    {
      ...openApiDoc({
        summary: "List active sessions for current user",
        tags: ["Auth"],
        bearerAuth: true,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const { userId, sessionId } = request.principal!;
      const res = await pool.query<{
        id: string;
        ip_address: string | null;
        user_agent: string | null;
        last_seen_at: Date;
        created_at: Date;
      }>(
        `SELECT id, ip_address, user_agent, last_seen_at, created_at
         FROM sessions
         WHERE user_id = $1
           AND revoked_at IS NULL
           AND expires_at > now()
         ORDER BY last_seen_at DESC, created_at DESC`,
        [userId],
      );

      const sessions = res.rows.map((r) => ({
        id: r.id,
        createdAt: new Date(r.created_at).toISOString(),
        lastActiveAt: new Date(r.last_seen_at).toISOString(),
        isCurrentSession: r.id === sessionId,
        userAgent: r.user_agent ?? null,
        deviceSummary: summarizeUserAgent(r.user_agent),
        ipAddress: r.ip_address ?? null,
      }));

      return reply.status(200).send({ sessions });
    },
  );

  const sessionIdParamSchema = z.object({
    sessionId: z.string().uuid("Invalid session ID"),
  });

  fastify.delete(
    "/users/me/sessions/:sessionId",
    {
      ...openApiDoc({
        summary: "Revoke a specific active session",
        tags: ["Auth"],
        bearerAuth: true,
        params: sessionIdParamSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const userId = request.principal!.userId;
      const { sessionId } = sessionIdParamSchema.parse(request.params);

      const res = await pool.query<{ id: string }>(
        `UPDATE sessions
         SET revoked_at = now()
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
         RETURNING id`,
        [sessionId, userId],
      );

      if ((res.rowCount ?? 0) === 0) {
        return reply.status(404).send({
          error: { code: "NOT_FOUND", message: "Session not found", requestId: request.id },
        });
      }

      await publishControlEvent(
        valkey,
        CTRL_SESSION_CHANNEL,
        { type: "session.revoked", sessionId, userId },
        request.log,
      );

      await recordAccountAuditLog(pool, {
        action: "auth.session_revoked",
        actorId: userId,
        metadata: { sessionId },
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });

      return reply.status(200).send({ ok: true });
    },
  );

  fastify.post(
    "/users/me/sessions/revoke-others",
    {
      ...openApiDoc({
        summary: "Revoke all active sessions except the current one",
        tags: ["Auth"],
        bearerAuth: true,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const { userId, sessionId } = request.principal!;
      const res = await pool.query<{ id: string }>(
        `UPDATE sessions
         SET revoked_at = now()
         WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL
         RETURNING id`,
        [userId, sessionId],
      );

      for (const row of res.rows) {
        await publishControlEvent(
          valkey,
          CTRL_SESSION_CHANNEL,
          { type: "session.revoked", sessionId: row.id, userId },
          request.log,
        );
      }

      await recordAccountAuditLog(pool, {
        action: "auth.sessions_other_revoked",
        actorId: userId,
        metadata: { revokedCount: res.rows.length },
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });

      return reply.status(200).send({ ok: true, revokedCount: res.rows.length });
    },
  );
};
