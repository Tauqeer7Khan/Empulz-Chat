import type { Pool } from "pg";
import type { Redis } from "ioredis";
import {
  CTRL_USER_CHANNEL,
  publishControlEvent,
  type WsCalendarDigestControlEvent,
  type WsCalendarReminderControlEvent,
} from "../../realtime/events.js";
import { withTenantContext } from "../../security/rls-context.js";

export interface AgendaEventInput {
  id: string;
  summary: string;
  startTime: Date;
  endTime: Date;
  isAllDay: boolean;
  meetingLink: string | null;
}

export interface AgendaSlot {
  startMinutes: number;
  endMinutes: number;
  kind: "busy" | "free" | "lunch";
  label: string;
  meetingLink?: string | null;
}

function formatTime12h(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60, totalMinutes));
  const h24 = Math.floor(clamped / 60) % 24;
  const mins = clamped % 60;
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, "0")}:${String(mins).padStart(2, "0")} ${period}`;
}

function getLocalDateAndMinutes(
  nowMs: number,
  timeZone: string,
): { date: string; minutesOfDay: number } {
  const date = new Date(nowMs);
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  const yyyy = get("year");
  const mm = get("month");
  const dd = get("day");
  const hh = Number(get("hour")) % 24;
  const min = Number(get("minute"));

  return {
    date: `${yyyy}-${mm}-${dd}`,
    minutesOfDay: hh * 60 + min,
  };
}

function getMinutesInTimezone(date: Date, timeZone: string): number {
  let tz = timeZone;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hh = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
  const mm = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return hh * 60 + mm;
}

export function buildDailyAgendaSummary(
  events: AgendaEventInput[],
  options: { date: string; timezone: string },
): {
  date: string;
  timezone: string;
  totalEvents: number;
  slots: AgendaSlot[];
  summaryText: string;
} {
  const sorted = [...events]
    .filter((e) => !e.isAllDay)
    .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());

  const workStart = 9 * 60; // 09:00 AM
  const workEnd = 17 * 60; // 05:00 PM
  const slots: AgendaSlot[] = [];
  let cursor = workStart;
  let lunchAssigned = false;

  const pushGap = (gapStart: number, gapEnd: number) => {
    if (gapEnd - gapStart < 30) return;
    const overlapsLunch = gapStart >= 11 * 60 + 30 && gapStart <= 15 * 60;
    if (!lunchAssigned && overlapsLunch) {
      lunchAssigned = true;
      slots.push({
        startMinutes: gapStart,
        endMinutes: gapEnd,
        kind: "lunch",
        label: "Lunch Break",
      });
    } else {
      slots.push({
        startMinutes: gapStart,
        endMinutes: gapEnd,
        kind: "free",
        label: "Free Time (Focus Block)",
      });
    }
  };

  for (const ev of sorted) {
    const startMin = getMinutesInTimezone(ev.startTime, options.timezone);
    const endMin = Math.max(startMin + 15, getMinutesInTimezone(ev.endTime, options.timezone));

    if (startMin > cursor && startMin <= workEnd) {
      pushGap(cursor, Math.min(startMin, workEnd));
    }

    slots.push({
      startMinutes: startMin,
      endMinutes: endMin,
      kind: "busy",
      label: ev.summary,
      meetingLink: ev.meetingLink,
    });

    if (endMin > cursor) {
      cursor = endMin;
    }
  }

  if (cursor < workEnd && sorted.length > 0) {
    pushGap(cursor, workEnd);
  }

  if (slots.length === 0) {
    return {
      date: options.date,
      timezone: options.timezone,
      totalEvents: events.length,
      slots: [],
      summaryText: `📅 **Your Schedule for Today**:\n- 🟢 *No meetings scheduled — full focus day!*`,
    };
  }

  const lines = slots.map((slot) => {
    const range = `**${formatTime12h(slot.startMinutes)} – ${formatTime12h(slot.endMinutes)}**`;
    if (slot.kind === "busy") {
      return `- ${range}: 🔴 **${slot.label}**`;
    }
    if (slot.kind === "lunch") {
      return `- ${range}: 🍽️ *${slot.label}*`;
    }
    return `- ${range}: 🟢 *${slot.label}*`;
  });

  return {
    date: options.date,
    timezone: options.timezone,
    totalEvents: events.length,
    slots,
    summaryText: `📅 **Your Schedule for Today**:\n${lines.join("\n")}`,
  };
}

export async function processCalendarEarlyReminders(
  pool: Pool,
  valkey: Pick<Redis, "publish">,
  options: {
    now?: () => number;
    onNotification?: (event: WsCalendarReminderControlEvent) => void;
  } = {},
): Promise<{ sentCount: number }> {
  const nowMs = options.now ? options.now() : Date.now();
  const nowDate = new Date(nowMs);

  const usersRes = await pool.query<{ id: string }>(
    `SELECT id FROM users WHERE deleted_at IS NULL`,
  );

  let sentCount = 0;

  for (const userRow of usersRes.rows) {
    const userId = userRow.id;
    const dueEvents = await withTenantContext(pool, { userId }, async (_tx, client) => {
      const res = await client.query<{
        id: string;
        summary: string;
        start_time: Date;
        end_time: Date;
        meeting_link: string | null;
        reminder_lead_minutes: number;
        reminder_sound_enabled: boolean;
        daily_digest_timezone: string;
      }>(
        `SELECT e.id, e.summary, e.start_time, e.end_time, e.meeting_link,
                c.reminder_lead_minutes, c.reminder_sound_enabled, c.daily_digest_timezone
         FROM calendar_events_cache e
         JOIN user_calendar_connections c ON c.id = e.connection_id
         WHERE e.user_id = $1
           AND c.reminders_enabled = true
           AND e.reminder_sent_at IS NULL
           AND e.status != 'cancelled'
           AND e.start_time > $2
           AND e.start_time <= ($2::timestamptz + (c.reminder_lead_minutes || ' minutes')::interval)
         ORDER BY e.start_time ASC`,
        [userId, nowDate],
      );

      for (const row of res.rows) {
        await client.query(
          `UPDATE calendar_events_cache
           SET reminder_sent_at = $1,
               updated_at = now()
           WHERE id = $2 AND user_id = $3`,
          [nowDate, row.id, userId],
        );
      }

      return res.rows;
    });

    for (const row of dueEvents) {
      const durationMinutes = Math.max(
        1,
        Math.round((row.end_time.getTime() - row.start_time.getTime()) / 60_000),
      );
      const formattedTime = new Intl.DateTimeFormat("en-US", {
        timeZone: row.daily_digest_timezone || "UTC",
        hour: "2-digit",
        minute: "2-digit",
      }).format(row.start_time);

      const linkLine = row.meeting_link
        ? `🔗 [Join Meeting](${row.meeting_link})`
        : "🔗 No meeting link provided";

      const message = [
        `⏰ **Upcoming Meeting in ${row.reminder_lead_minutes}m**: **${row.summary}**`,
        `🕒 **Time**: ${formattedTime} (${durationMinutes}m)`,
        linkLine,
      ].join("\n");

      const payload: WsCalendarReminderControlEvent = {
        type: "calendar.reminder",
        userId,
        eventId: row.id,
        summary: row.summary,
        startTime: row.start_time.toISOString(),
        durationMinutes,
        meetingLink: row.meeting_link,
        message,
        silent: !row.reminder_sound_enabled,
      };

      await publishControlEvent(valkey, CTRL_USER_CHANNEL, payload);
      options.onNotification?.(payload);
      sentCount += 1;
    }
  }

  return { sentCount };
}

export async function processCalendarDailyDigests(
  pool: Pool,
  valkey: Pick<Redis, "publish">,
  options: {
    now?: () => number;
    force?: boolean;
    onDigest?: (event: WsCalendarDigestControlEvent) => void;
  } = {},
): Promise<{ sentCount: number }> {
  const nowMs = options.now ? options.now() : Date.now();
  const usersRes = await pool.query<{ id: string }>(
    `SELECT id FROM users WHERE deleted_at IS NULL`,
  );

  let sentCount = 0;

  for (const userRow of usersRes.rows) {
    const userId = userRow.id;
    const digestPayload = await withTenantContext(pool, { userId }, async (_tx, client) => {
      const connRes = await client.query<{
        id: string;
        daily_digest_time: string;
        daily_digest_timezone: string;
      }>(
        `SELECT id, daily_digest_time, daily_digest_timezone
         FROM user_calendar_connections
         WHERE user_id = $1 AND daily_digest_enabled = true
         ORDER BY created_at DESC
         LIMIT 1`,
        [userId],
      );
      const conn = connRes.rows[0];
      if (!conn) return null;

      const tz = conn.daily_digest_timezone || "UTC";
      const { date: localDate, minutesOfDay } = getLocalDateAndMinutes(nowMs, tz);
      const [targetH, targetM] = conn.daily_digest_time.split(":").map(Number);
      const targetMinutes = (targetH ?? 8) * 60 + (targetM ?? 0);

      if (!options.force && (minutesOfDay < targetMinutes || minutesOfDay >= targetMinutes + 15)) {
        return null;
      }

      const dayStart = new Date(nowMs - 12 * 60 * 60 * 1000);
      const dayEnd = new Date(nowMs + 36 * 60 * 60 * 1000);

      const eventsRes = await client.query<{
        id: string;
        summary: string;
        start_time: Date;
        end_time: Date;
        is_all_day: boolean;
        meeting_link: string | null;
        last_digest_date: string | null;
      }>(
        `SELECT id, summary, start_time, end_time, is_all_day, meeting_link, last_digest_date
         FROM calendar_events_cache
         WHERE user_id = $1
           AND connection_id = $2
           AND status != 'cancelled'
           AND start_time >= $3
           AND start_time <= $4
         ORDER BY start_time ASC`,
        [userId, conn.id, dayStart, dayEnd],
      );

      const dayEvents = eventsRes.rows.filter((ev) => {
        const evLocal = getLocalDateAndMinutes(ev.start_time.getTime(), tz);
        return evLocal.date === localDate;
      });

      if (dayEvents.length === 0) return null;
      if (dayEvents.every((ev) => ev.last_digest_date === localDate)) return null;

      const summary = buildDailyAgendaSummary(
        dayEvents.map((ev) => ({
          id: ev.id,
          summary: ev.summary,
          startTime: ev.start_time,
          endTime: ev.end_time,
          isAllDay: ev.is_all_day,
          meetingLink: ev.meeting_link,
        })),
        { date: localDate, timezone: tz },
      );

      await client.query(
        `UPDATE calendar_events_cache
         SET last_digest_date = $1,
             updated_at = now()
         WHERE id = ANY($2::uuid[]) AND user_id = $3`,
        [localDate, dayEvents.map((e) => e.id), userId],
      );

      const payload: WsCalendarDigestControlEvent = {
        type: "calendar.daily_digest",
        userId,
        date: localDate,
        timezone: tz,
        summaryText: summary.summaryText,
        totalEvents: summary.totalEvents,
      };
      return payload;
    });

    if (digestPayload) {
      await publishControlEvent(valkey, CTRL_USER_CHANNEL, digestPayload);
      options.onDigest?.(digestPayload);
      sentCount += 1;
    }
  }

  return { sentCount };
}
