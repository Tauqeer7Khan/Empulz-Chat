import type { Pool } from "pg";
import { syncOooMemberStatus } from "../../messages/ooo-auto-reply.js";
import { withTenantContext } from "../../security/rls-context.js";
import { decryptOAuthToken, encryptOAuthToken } from "./crypto.js";
import {
  extractMeetingLink,
  fetchCalendarEvents,
  refreshAccessToken,
  type GoogleCalendarEventItem,
} from "./client.js";

export interface SyncUserCalendarOptions {
  clientId?: string;
  clientSecret?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface SyncUserCalendarResult {
  syncedEventsCount: number;
  lastSyncedAt: string;
}

export async function syncUserCalendar(
  pool: Pool,
  userId: string,
  connectionId: string,
  options: SyncUserCalendarOptions = {},
): Promise<SyncUserCalendarResult> {
  const nowMs = options.now ? options.now() : Date.now();

  const conn = await withTenantContext(pool, { userId }, async (_tx, client) => {
    const res = await client.query<{
      id: string;
      encrypted_refresh_token: string;
      encrypted_access_token: string | null;
      token_expires_at: Date | null;
      sync_token: string | null;
    }>(
      `SELECT id, encrypted_refresh_token, encrypted_access_token, token_expires_at, sync_token
       FROM user_calendar_connections
       WHERE id = $1 AND user_id = $2
       LIMIT 1`,
      [connectionId, userId],
    );
    return res.rows[0] ?? null;
  });

  if (!conn) {
    throw new Error("Calendar connection not found");
  }

  let accessToken: string | null = null;
  const expiresAtMs = conn.token_expires_at ? conn.token_expires_at.getTime() : 0;
  if (conn.encrypted_access_token && expiresAtMs > nowMs + 60_000) {
    accessToken = decryptOAuthToken(conn.encrypted_access_token);
  }

  if (!accessToken) {
    const refreshToken = decryptOAuthToken(conn.encrypted_refresh_token);
    const refreshed = await refreshAccessToken(refreshToken, {
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      fetchImpl: options.fetchImpl,
    });
    accessToken = refreshed.accessToken;
    const newExpiresAt = new Date(nowMs + refreshed.expiresIn * 1000);
    const encryptedAccess = encryptOAuthToken(accessToken);

    await withTenantContext(pool, { userId }, async (_tx, client) => {
      await client.query(
        `UPDATE user_calendar_connections
         SET encrypted_access_token = $1,
             token_expires_at = $2,
             updated_at = now()
         WHERE id = $3 AND user_id = $4`,
        [encryptedAccess, newExpiresAt, connectionId, userId],
      );
    });
  }

  const timeMin = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
  const timeMax = new Date(nowMs + 7 * 24 * 60 * 60 * 1000).toISOString();

  let items: GoogleCalendarEventItem[] = [];
  let nextSyncToken: string | undefined;

  if (conn.sync_token) {
    try {
      const delta = await fetchCalendarEvents(accessToken, {
        syncToken: conn.sync_token,
        fetchImpl: options.fetchImpl,
      });
      items = delta.items;
      nextSyncToken = delta.nextSyncToken;
    } catch {
      const full = await fetchCalendarEvents(accessToken, {
        timeMin,
        timeMax,
        fetchImpl: options.fetchImpl,
      });
      items = full.items;
      nextSyncToken = full.nextSyncToken;
    }
  } else {
    const full = await fetchCalendarEvents(accessToken, {
      timeMin,
      timeMax,
      fetchImpl: options.fetchImpl,
    });
    items = full.items;
    nextSyncToken = full.nextSyncToken;
  }

  const syncedAt = new Date(nowMs);
  let syncedCount = 0;

  let oooSyncAction: { enabled: boolean; endTime: Date | null } | null = null;

  await withTenantContext(pool, { userId }, async (_tx, client) => {
    for (const item of items) {
      if (!item.id) continue;

      if (item.status === "cancelled") {
        await client.query(
          `DELETE FROM calendar_events_cache
           WHERE user_id = $1 AND google_event_id = $2`,
          [userId, item.id],
        );
        continue;
      }

      const startRaw = item.start?.dateTime ?? item.start?.date;
      const endRaw = item.end?.dateTime ?? item.end?.date ?? startRaw;
      if (!startRaw || !endRaw) continue;

      const isAllDay = Boolean(item.start?.date && !item.start?.dateTime);
      const startTime = new Date(startRaw);
      const endTime = new Date(endRaw);
      const meetingLink = extractMeetingLink(item);
      const attendees = Array.isArray(item.attendees) ? item.attendees : [];

      await client.query(
        `INSERT INTO calendar_events_cache (
           user_id, connection_id, google_event_id, summary, description,
           location, meeting_link, start_time, end_time, is_all_day, status, attendees, updated_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, now())
         ON CONFLICT (user_id, google_event_id)
         DO UPDATE SET
           connection_id = EXCLUDED.connection_id,
           summary = EXCLUDED.summary,
           description = EXCLUDED.description,
           location = EXCLUDED.location,
           meeting_link = EXCLUDED.meeting_link,
           start_time = EXCLUDED.start_time,
           end_time = EXCLUDED.end_time,
           is_all_day = EXCLUDED.is_all_day,
           status = EXCLUDED.status,
           attendees = EXCLUDED.attendees,
           updated_at = now()`,
        [
          userId,
          connectionId,
          item.id,
          item.summary?.trim() || "(No title)",
          item.description ?? null,
          item.location ?? null,
          meetingLink,
          startTime,
          endTime,
          isAllDay,
          item.status ?? "confirmed",
          JSON.stringify(attendees),
        ],
      );
      syncedCount += 1;
    }

    await client.query(
      `UPDATE user_calendar_connections
       SET last_synced_at = $1,
           sync_token = $2,
           updated_at = now()
       WHERE id = $3 AND user_id = $4`,
      [syncedAt, nextSyncToken ?? null, connectionId, userId],
    );

    // Sync active Google Calendar OOO events when auto_sync_gcal is enabled
    const oooRes = await client.query<{ enabled: boolean; auto_sync_gcal: boolean }>(
      `SELECT enabled, auto_sync_gcal
       FROM user_out_of_office
       WHERE user_id = $1
       LIMIT 1`,
      [userId],
    );
    const oooRow = oooRes.rows[0];
    if (oooRow?.auto_sync_gcal === true) {
      const activeOooEvent = items.find((item) => {
        if (item.status === "cancelled") return false;
        const isOooSummary = /\b(out of office|ooo)\b/i.test(item.summary ?? "");
        const isOooType = item.eventType === "outOfOffice";
        if (!isOooSummary && !isOooType) return false;
        const startRaw = item.start?.dateTime ?? item.start?.date;
        const endRaw = item.end?.dateTime ?? item.end?.date ?? startRaw;
        if (!startRaw || !endRaw) return false;
        const sMs = new Date(startRaw).getTime();
        const eMs = new Date(endRaw).getTime();
        return sMs <= nowMs && eMs > nowMs;
      });

      if (activeOooEvent) {
        const startRaw = activeOooEvent.start?.dateTime ?? activeOooEvent.start?.date;
        const endRaw = activeOooEvent.end?.dateTime ?? activeOooEvent.end?.date ?? startRaw;
        const oooStart = startRaw ? new Date(startRaw) : syncedAt;
        const oooEnd = endRaw ? new Date(endRaw) : null;
        await client.query(
          `UPDATE user_out_of_office
           SET enabled = true,
               status_emoji = '🌴',
               start_time = $2,
               end_time = $3,
               updated_at = now()
           WHERE user_id = $1`,
          [userId, oooStart, oooEnd],
        );
        oooSyncAction = { enabled: true, endTime: oooEnd };
      } else if (oooRow.enabled) {
        await client.query(
          `UPDATE user_out_of_office
           SET enabled = false,
               updated_at = now()
           WHERE user_id = $1`,
          [userId],
        );
        oooSyncAction = { enabled: false, endTime: null };
      }
    }
  });

  if (oooSyncAction !== null) {
    await syncOooMemberStatus(pool, userId, {
      enabled: (oooSyncAction as { enabled: boolean; endTime: Date | null }).enabled,
      statusEmoji: "🌴",
      endTime: (oooSyncAction as { enabled: boolean; endTime: Date | null }).endTime,
      source: "calendar",
    });
  }

  return {
    syncedEventsCount: syncedCount,
    lastSyncedAt: syncedAt.toISOString(),
  };
}
