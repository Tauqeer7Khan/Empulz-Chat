import crypto from "node:crypto";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import {
  updateCalendarPreferencesSchema,
  z,
  type UserCalendarConnectionStatusDto,
} from "@empulz/shared";
import type { AppDependencies } from "../../app.js";
import { createRequireAuth } from "../../auth/middleware.js";
import { createBlockLoginDemoUserPreHandler } from "../../login-demo/guard.js"; // LOGIN-DEMO (removable)
import { genericOkSchema, openApiDoc } from "../../openapi.js";
import { withTenantContext } from "../../security/rls-context.js";
import { exchangeCodeForTokens, getGoogleAuthUrl } from "./client.js";
import { decryptOAuthToken, encryptOAuthToken } from "./crypto.js";
import { syncUserCalendar } from "./sync-service.js";

const GCAL_STATE_PREFIX = "gcal:";

const authUrlQuerySchema = z.object({
  workspaceId: z.string().uuid().optional(),
});

interface CalendarConnectionRow {
  id: string;
  user_id: string;
  workspace_id: string | null;
  google_email: string;
  last_synced_at: Date | null;
  reminders_enabled: boolean;
  reminder_lead_minutes: number;
  reminder_sound_enabled: boolean;
  daily_digest_enabled: boolean;
  daily_digest_time: string;
  daily_digest_timezone: string;
}

function toStatusDto(row: CalendarConnectionRow | null): UserCalendarConnectionStatusDto {
  if (!row) {
    return {
      connected: false,
      id: null,
      googleEmail: null,
      workspaceId: null,
      lastSyncedAt: null,
      remindersEnabled: true,
      reminderLeadMinutes: 60,
      reminderSoundEnabled: true,
      dailyDigestEnabled: true,
      dailyDigestTime: "08:00",
      dailyDigestTimezone: "UTC",
    };
  }
  return {
    connected: true,
    id: row.id,
    googleEmail: row.google_email,
    workspaceId: row.workspace_id,
    lastSyncedAt: row.last_synced_at ? row.last_synced_at.toISOString() : null,
    remindersEnabled: Boolean(row.reminders_enabled),
    reminderLeadMinutes: Number(row.reminder_lead_minutes ?? 60),
    reminderSoundEnabled: Boolean(row.reminder_sound_enabled),
    dailyDigestEnabled: Boolean(row.daily_digest_enabled),
    dailyDigestTime: row.daily_digest_time ?? "08:00",
    dailyDigestTimezone: row.daily_digest_timezone ?? "UTC",
  };
}

function signState(
  payload: { userId: string; workspaceId: string | null; exp: number },
  secret: string,
): string {
  const encoded = Buffer.from(
    JSON.stringify({ ...payload, nonce: crypto.randomBytes(16).toString("hex") }),
    "utf8",
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${GCAL_STATE_PREFIX}${encoded}.${sig}`;
}

export function isUserGoogleCalendarState(state: string): boolean {
  return state.startsWith(GCAL_STATE_PREFIX);
}

function verifyState(
  state: string,
  secret: string,
): { userId: string; workspaceId: string | null } | null {
  if (!state.startsWith(GCAL_STATE_PREFIX)) return null;
  const raw = state.slice(GCAL_STATE_PREFIX.length);
  const [encoded, sig] = raw.split(".");
  if (!encoded || !sig) return null;

  const expected = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as {
      userId?: string;
      workspaceId?: string | null;
      exp?: number;
    };
    if (!parsed.userId || !parsed.exp || parsed.exp < Date.now()) {
      return null;
    }
    return { userId: parsed.userId, workspaceId: parsed.workspaceId ?? null };
  } catch {
    return null;
  }
}

export async function handleUserGoogleCalendarCallback(
  request: FastifyRequest,
  reply: FastifyReply,
  deps: AppDependencies,
) {
  const query = (request.query ?? {}) as { code?: string; state?: string; error?: string };
  const webOrigin = deps.config.WEB_ORIGIN.replace(/\/+$/, "");

  if (query.error || !query.code || !query.state) {
    return reply.redirect(`${webOrigin}/settings?tab=integrations&google=error`);
  }

  const verified = verifyState(query.state, deps.config.JWT_ACCESS_SECRET);
  if (!verified) {
    request.log.warn("Invalid or expired Google Calendar OAuth state");
    return reply.redirect(`${webOrigin}/settings?tab=integrations&google=error`);
  }

  if (!deps.config.GOOGLE_CLIENT_ID || !deps.config.GOOGLE_CLIENT_SECRET) {
    request.log.error("Google Calendar OAuth callback received without Google OAuth credentials");
    return reply.redirect(`${webOrigin}/settings?tab=integrations&google=error`);
  }

  let tokens: Awaited<ReturnType<typeof exchangeCodeForTokens>>;
  try {
    tokens = await exchangeCodeForTokens(query.code, {
      clientId: deps.config.GOOGLE_CLIENT_ID,
      clientSecret: deps.config.GOOGLE_CLIENT_SECRET,
      redirectUri: deps.config.GOOGLE_REDIRECT_URI,
      fetchImpl: deps.fetchImpl,
    });
  } catch (err) {
    request.log.warn(
      { err, userId: verified.userId },
      "Google Calendar OAuth token exchange failed",
    );
    return reply.redirect(`${webOrigin}/settings?tab=integrations&google=error`);
  }

  if (!tokens.refreshToken) {
    return reply.redirect(`${webOrigin}/settings?tab=integrations&google=error`);
  }

  const pool = deps.db as unknown as Pool;
  const encryptedRefresh = encryptOAuthToken(tokens.refreshToken);
  const encryptedAccess = encryptOAuthToken(tokens.accessToken);
  const tokenExpiresAt = new Date(Date.now() + tokens.expiresIn * 1000);
  const googleEmail = tokens.email || "connected@google.com";

  const connectionId = await withTenantContext(
    pool,
    { userId: verified.userId },
    async (_tx, client) => {
      const res = await client.query<{ id: string }>(
        `INSERT INTO user_calendar_connections (
           user_id, workspace_id, google_email, encrypted_refresh_token,
           encrypted_access_token, token_expires_at, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (user_id, google_email)
         DO UPDATE SET
           workspace_id = COALESCE(EXCLUDED.workspace_id, user_calendar_connections.workspace_id),
           encrypted_refresh_token = EXCLUDED.encrypted_refresh_token,
           encrypted_access_token = EXCLUDED.encrypted_access_token,
           token_expires_at = EXCLUDED.token_expires_at,
           updated_at = now()
         RETURNING id`,
        [
          verified.userId,
          verified.workspaceId,
          googleEmail,
          encryptedRefresh,
          encryptedAccess,
          tokenExpiresAt,
        ],
      );
      return res.rows[0]!.id;
    },
  );

  try {
    await syncUserCalendar(pool, verified.userId, connectionId, {
      clientId: deps.config.GOOGLE_CLIENT_ID,
      clientSecret: deps.config.GOOGLE_CLIENT_SECRET,
      fetchImpl: deps.fetchImpl,
    });
  } catch (err) {
    request.log.warn({ err, userId: verified.userId }, "Initial Google Calendar sync failed");
  }

  return reply.redirect(`${webOrigin}/settings?tab=integrations&google=success`);
}

export const userGoogleCalendarRoutes: FastifyPluginAsync<{ deps: AppDependencies }> = async (
  fastify,
  options,
) => {
  const { db, config, fetchImpl } = options.deps;
  const pool = db as unknown as Pool;
  const requireAuth = createRequireAuth(db, config.JWT_ACCESS_SECRET);
  const blockLoginDemoUser = createBlockLoginDemoUserPreHandler(db);

  // GET /integrations/google/auth-url
  fastify.get(
    "/integrations/google/auth-url",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Generate Google Calendar OAuth2 authorization URL",
        bearerAuth: true,
        querystring: authUrlQuerySchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      if (!config.GOOGLE_CLIENT_ID || !config.GOOGLE_CLIENT_SECRET || !config.GOOGLE_REDIRECT_URI) {
        request.log.error(
          {
            hasClientId: Boolean(config.GOOGLE_CLIENT_ID),
            hasClientSecret: Boolean(config.GOOGLE_CLIENT_SECRET),
            hasRedirectUri: Boolean(config.GOOGLE_REDIRECT_URI),
          },
          "Google Calendar OAuth requested but required GOOGLE_* environment variables are missing",
        );
        return reply.status(503).send({
          error: {
            code: "INTEGRATION_NOT_CONFIGURED",
            message: "Google Calendar integration is not configured on this server",
            requestId: request.id,
          },
        });
      }

      const query = authUrlQuerySchema.parse(request.query ?? {});
      const state = signState(
        {
          userId: request.principal!.userId,
          workspaceId: query.workspaceId ?? null,
          exp: Date.now() + 10 * 60 * 1000,
        },
        config.JWT_ACCESS_SECRET,
      );
      const authUrl = getGoogleAuthUrl(state, {
        clientId: config.GOOGLE_CLIENT_ID,
        redirectUri: config.GOOGLE_REDIRECT_URI,
      });
      return reply.status(200).send({ authUrl });
    },
  );

  // GET /integrations/google/status
  fastify.get(
    "/integrations/google/status",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Get current user's Google Calendar connection status and preferences",
        bearerAuth: true,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const userId = request.principal!.userId;
      const row = await withTenantContext(pool, { userId }, async (_tx, client) => {
        const res = await client.query<CalendarConnectionRow>(
          `SELECT id, user_id, workspace_id, google_email, last_synced_at,
                  reminders_enabled, reminder_lead_minutes, reminder_sound_enabled,
                  daily_digest_enabled, daily_digest_time, daily_digest_timezone
           FROM user_calendar_connections
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 1`,
          [userId],
        );
        return res.rows[0] ?? null;
      });
      return reply.status(200).send(toStatusDto(row));
    },
  );

  // PATCH /integrations/google/preferences
  fastify.patch(
    "/integrations/google/preferences",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Update Google Calendar reminder and daily digest preferences",
        bearerAuth: true,
        body: updateCalendarPreferencesSchema,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, blockLoginDemoUser],
    },
    async (request, reply) => {
      const userId = request.principal!.userId;
      const body = updateCalendarPreferencesSchema.parse(request.body);

      const updated = await withTenantContext(pool, { userId }, async (_tx, client) => {
        const currentRes = await client.query<CalendarConnectionRow>(
          `SELECT id, user_id, workspace_id, google_email, last_synced_at,
                  reminders_enabled, reminder_lead_minutes, reminder_sound_enabled,
                  daily_digest_enabled, daily_digest_time, daily_digest_timezone
           FROM user_calendar_connections
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 1`,
          [userId],
        );
        const current = currentRes.rows[0];
        if (!current) return null;

        const res = await client.query<CalendarConnectionRow>(
          `UPDATE user_calendar_connections
           SET reminders_enabled = $1,
               reminder_lead_minutes = $2,
               reminder_sound_enabled = $3,
               daily_digest_enabled = $4,
               daily_digest_time = $5,
               daily_digest_timezone = $6,
               updated_at = now()
           WHERE id = $7 AND user_id = $8
           RETURNING id, user_id, workspace_id, google_email, last_synced_at,
                     reminders_enabled, reminder_lead_minutes, reminder_sound_enabled,
                     daily_digest_enabled, daily_digest_time, daily_digest_timezone`,
          [
            body.remindersEnabled ?? current.reminders_enabled,
            body.reminderLeadMinutes ?? current.reminder_lead_minutes,
            body.reminderSoundEnabled ?? current.reminder_sound_enabled,
            body.dailyDigestEnabled ?? current.daily_digest_enabled,
            body.dailyDigestTime ?? current.daily_digest_time,
            body.dailyDigestTimezone ?? current.daily_digest_timezone,
            current.id,
            userId,
          ],
        );
        return res.rows[0] ?? null;
      });

      if (!updated) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Google Calendar is not connected",
            requestId: request.id,
          },
        });
      }

      return reply.status(200).send(toStatusDto(updated));
    },
  );

  // DELETE /integrations/google/disconnect
  fastify.delete(
    "/integrations/google/disconnect",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Disconnect Google Calendar and delete cached events",
        bearerAuth: true,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, blockLoginDemoUser],
    },
    async (request, reply) => {
      const userId = request.principal!.userId;
      const deleted = await withTenantContext(pool, { userId }, async (_tx, client) => {
        const res = await client.query<{ encrypted_refresh_token: string }>(
          `DELETE FROM user_calendar_connections
           WHERE user_id = $1
           RETURNING encrypted_refresh_token`,
          [userId],
        );
        return res.rows;
      });

      const fetchFn = fetchImpl ?? fetch;
      for (const row of deleted) {
        try {
          const refreshToken = decryptOAuthToken(row.encrypted_refresh_token);
          await fetchFn("https://oauth2.googleapis.com/revoke", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: refreshToken }).toString(),
          });
        } catch {
          // Best-effort token revocation
        }
      }

      return reply.status(200).send({ ok: true });
    },
  );

  // POST /integrations/google/sync
  fastify.post(
    "/integrations/google/sync",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "Manually trigger Google Calendar event sync",
        bearerAuth: true,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth, blockLoginDemoUser],
    },
    async (request, reply) => {
      const userId = request.principal!.userId;
      const connId = await withTenantContext(pool, { userId }, async (_tx, client) => {
        const res = await client.query<{ id: string }>(
          `SELECT id FROM user_calendar_connections WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
          [userId],
        );
        return res.rows[0]?.id ?? null;
      });

      if (!connId) {
        return reply.status(404).send({
          error: {
            code: "NOT_FOUND",
            message: "Google Calendar is not connected",
            requestId: request.id,
          },
        });
      }

      const result = await syncUserCalendar(pool, userId, connId, {
        clientId: config.GOOGLE_CLIENT_ID,
        clientSecret: config.GOOGLE_CLIENT_SECRET,
        fetchImpl,
      });

      return reply.status(200).send({ ok: true, ...result });
    },
  );

  // GET /integrations/google/events
  fastify.get(
    "/integrations/google/events",
    {
      ...openApiDoc({
        tags: ["Integrations"],
        summary: "List upcoming cached Google Calendar events for the authenticated user",
        bearerAuth: true,
        response: { 200: genericOkSchema },
      }),
      preHandler: [requireAuth],
    },
    async (request, reply) => {
      const userId = request.principal!.userId;
      const events = await withTenantContext(pool, { userId }, async (_tx, client) => {
        const res = await client.query<{
          id: string;
          connection_id: string;
          google_event_id: string;
          summary: string;
          description: string | null;
          location: string | null;
          meeting_link: string | null;
          start_time: Date;
          end_time: Date;
          is_all_day: boolean;
          status: string;
          attendees: unknown;
          reminder_sent_at: Date | null;
          last_digest_date: string | null;
        }>(
          `SELECT id, connection_id, google_event_id, summary, description, location,
                  meeting_link, start_time, end_time, is_all_day, status, attendees,
                  reminder_sent_at, last_digest_date
           FROM calendar_events_cache
           WHERE user_id = $1
             AND status != 'cancelled'
             AND end_time >= now()
           ORDER BY start_time ASC
           LIMIT 20`,
          [userId],
        );

        return res.rows.map((row) => ({
          id: row.id,
          connectionId: row.connection_id,
          googleEventId: row.google_event_id,
          summary: row.summary,
          description: row.description,
          location: row.location,
          meetingLink: row.meeting_link,
          startTime: row.start_time.toISOString(),
          endTime: row.end_time.toISOString(),
          isAllDay: Boolean(row.is_all_day),
          status: row.status,
          attendees: Array.isArray(row.attendees) ? row.attendees : [],
          reminderSentAt: row.reminder_sent_at ? row.reminder_sent_at.toISOString() : null,
          lastDigestDate: row.last_digest_date,
        }));
      });

      return reply.status(200).send({ events });
    },
  );
};
