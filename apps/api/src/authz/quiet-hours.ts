import type pg from "pg";
import { withTenantContext } from "../security/rls-context.js";

export type DayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export interface DaySchedule {
  active?: boolean;
  start: string;
  end: string;
}

export type NotificationScheduleMap = Partial<Record<DayKey, DaySchedule>>;

export interface NotificationScheduleConfig {
  enabled: boolean;
  timezone: string;
  schedule: NotificationScheduleMap;
}

type Queryable = {
  query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;
};

const WEEKDAY_MAP: Record<string, DayKey> = {
  mon: "mon",
  tue: "tue",
  wed: "wed",
  thu: "thu",
  fri: "fri",
  sat: "sat",
  sun: "sun",
};

function getLocalWeekdayAndTime(timezone: string, now: Date): { weekday: DayKey; time: string } {
  const formatWithTz = (tz: string) =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = formatWithTz(timezone || "UTC");
  } catch {
    parts = formatWithTz("UTC");
  }

  const weekdayRaw =
    parts
      .find((p) => p.type === "weekday")
      ?.value.toLowerCase()
      .slice(0, 3) ?? "mon";
  const weekday = WEEKDAY_MAP[weekdayRaw] ?? "mon";

  let hour = parts.find((p) => p.type === "hour")?.value ?? "00";
  if (hour === "24") hour = "00";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";

  return { weekday, time: `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}` };
}

/**
 * Evaluates whether `now` falls OUTSIDE the user's configured active working hours.
 * Returns `false` when the schedule is disabled or missing.
 */
export function evaluateQuietHours(
  config: NotificationScheduleConfig | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!config || !config.enabled) {
    return false;
  }

  const { weekday, time } = getLocalWeekdayAndTime(config.timezone, now);
  const dayConfig = config.schedule?.[weekday];

  if (!dayConfig || dayConfig.active === false || !dayConfig.start || !dayConfig.end) {
    return true;
  }

  const { start, end } = dayConfig;
  if (start <= end) {
    // Normal daytime window: active when start <= time < end
    return !(time >= start && time < end);
  }

  // Overnight window (e.g. 22:00 -> 06:00): active when time >= start || time < end
  return !(time >= start || time < end);
}

/**
 * Fetches the user's `notification_schedules` row (under tenant RLS when given a pg.Pool)
 * and returns `true` if the user is currently in quiet hours.
 */
export async function isUserInQuietHours(
  dbOrPool: pg.Pool | Queryable,
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const selectSql = `
    SELECT enabled, timezone, schedule
    FROM notification_schedules
    WHERE user_id = $1
    LIMIT 1
  `;

  let row:
    | {
        enabled: boolean;
        timezone: string;
        schedule: NotificationScheduleMap;
      }
    | undefined;

  if ("connect" in dbOrPool && typeof dbOrPool.connect === "function") {
    row = await withTenantContext(dbOrPool as pg.Pool, { userId }, async (_tx, client) => {
      const res = await client.query(selectSql, [userId]);
      return res.rows[0] as typeof row;
    });
  } else {
    const res = await dbOrPool.query(selectSql, [userId]);
    row = res.rows[0] as typeof row;
  }

  if (!row) {
    return false;
  }

  return evaluateQuietHours(
    {
      enabled: Boolean(row.enabled),
      timezone: row.timezone ?? "UTC",
      schedule: row.schedule ?? {},
    },
    now,
  );
}
