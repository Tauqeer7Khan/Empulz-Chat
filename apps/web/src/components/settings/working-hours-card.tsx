import { useEffect, useMemo, useState } from "react";
import { Bell, CheckCircle2, Clock, Loader2, Moon } from "lucide-react";
import { apiClient } from "../../lib/api-client";

type DayKey = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

interface DaySchedule {
  active: boolean;
  start: string;
  end: string;
}

type ScheduleMap = Record<DayKey, DaySchedule>;

interface NotificationScheduleResponse {
  enabled: boolean;
  timezone: string;
  schedule: Partial<Record<DayKey, { active?: boolean; start: string; end: string }>>;
  updatedAt: string | null;
}

const DAYS: Array<{ key: DayKey; label: string; short: string }> = [
  { key: "mon", label: "Monday", short: "Mon" },
  { key: "tue", label: "Tuesday", short: "Tue" },
  { key: "wed", label: "Wednesday", short: "Wed" },
  { key: "thu", label: "Thursday", short: "Thu" },
  { key: "fri", label: "Friday", short: "Fri" },
  { key: "sat", label: "Saturday", short: "Sat" },
  { key: "sun", label: "Sunday", short: "Sun" },
];

const DEFAULT_SCHEDULE: ScheduleMap = {
  mon: { active: true, start: "09:00", end: "18:00" },
  tue: { active: true, start: "09:00", end: "18:00" },
  wed: { active: true, start: "09:00", end: "18:00" },
  thu: { active: true, start: "09:00", end: "18:00" },
  fri: { active: true, start: "09:00", end: "18:00" },
  sat: { active: false, start: "09:00", end: "18:00" },
  sun: { active: false, start: "09:00", end: "18:00" },
};

const COMMON_TIMEZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "Asia/Kolkata",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Australia/Sydney",
];

function detectLocalTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function normalizeSchedule(
  raw?: Partial<Record<DayKey, { active?: boolean; start: string; end: string }>>,
): ScheduleMap {
  const result = { ...DEFAULT_SCHEDULE };
  for (const { key } of DAYS) {
    const entry = raw?.[key];
    if (entry) {
      result[key] = {
        active: entry.active !== false,
        start: entry.start || "09:00",
        end: entry.end || "18:00",
      };
    }
  }
  return result;
}

function format12Hour(hhmm: string): string {
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr ?? 0);
  const m = Number(mStr ?? 0);
  const period = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${period}`;
}

function computeStatusPreview(
  enabled: boolean,
  timezone: string,
  schedule: ScheduleMap,
): {
  inQuietHours: boolean;
  label: string;
} {
  if (!enabled) {
    return {
      inQuietHours: false,
      label: "Notifications are always active (work-hour quiet hours disabled).",
    };
  }

  const now = new Date();
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "UTC",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
  }

  const wdRaw = (parts.find((p) => p.type === "weekday")?.value ?? "mon").toLowerCase().slice(0, 3);
  const dayIndex = Math.max(
    0,
    DAYS.findIndex((d) => d.key === wdRaw),
  );
  const today = DAYS[dayIndex]!;
  let hour = parts.find((p) => p.type === "hour")?.value ?? "00";
  if (hour === "24") hour = "00";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  const currentHHMM = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;

  const todayCfg = schedule[today.key];
  const isActiveNow =
    todayCfg.active &&
    (todayCfg.start <= todayCfg.end
      ? currentHHMM >= todayCfg.start && currentHHMM < todayCfg.end
      : currentHHMM >= todayCfg.start || currentHHMM < todayCfg.end);

  if (isActiveNow) {
    return {
      inQuietHours: false,
      label: `🔔 Active hours (${format12Hour(todayCfg.start)} – ${format12Hour(todayCfg.end)})`,
    };
  }

  // Find next active window (either later today or upcoming days)
  if (todayCfg.active && currentHHMM < todayCfg.start) {
    return {
      inQuietHours: true,
      label: `🌙 Quiet hours active (Notifications muted until ${today.short} ${format12Hour(todayCfg.start)})`,
    };
  }

  for (let offset = 1; offset <= 7; offset += 1) {
    const nextDay = DAYS[(dayIndex + offset) % 7]!;
    const nextCfg = schedule[nextDay.key];
    if (nextCfg.active) {
      return {
        inQuietHours: true,
        label: `🌙 Quiet hours active (Notifications muted until ${nextDay.short} ${format12Hour(nextCfg.start)})`,
      };
    }
  }

  return {
    inQuietHours: true,
    label: "🌙 Quiet hours active (No active work days configured)",
  };
}

export function WorkingHoursCard() {
  const localTz = useMemo(() => detectLocalTimezone(), []);
  const timezoneOptions = useMemo(() => {
    const set = new Set([localTz, ...COMMON_TIMEZONES]);
    return Array.from(set);
  }, [localTz]);

  const [enabled, setEnabled] = useState(false);
  const [timezone, setTimezone] = useState(localTz);
  const [schedule, setSchedule] = useState<ScheduleMap>(DEFAULT_SCHEDULE);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiClient<NotificationScheduleResponse>(
          "/users/me/notification-schedule",
        );
        if (cancelled) return;
        setEnabled(Boolean(data.enabled));
        setTimezone(data.updatedAt ? data.timezone || localTz : localTz);
        setSchedule(normalizeSchedule(data.schedule));
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load working hours schedule");
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [localTz]);

  const preview = useMemo(
    () => computeStatusPreview(enabled, timezone, schedule),
    [enabled, timezone, schedule],
  );

  const handleDayChange = (day: DayKey, patch: Partial<DaySchedule>) => {
    setSavedNotice(false);
    setSchedule((prev) => ({
      ...prev,
      [day]: { ...prev[day], ...patch },
    }));
  };

  const handleSave = async () => {
    setError(null);
    setSavedNotice(false);
    setIsSaving(true);
    try {
      const updated = await apiClient<NotificationScheduleResponse>(
        "/users/me/notification-schedule",
        {
          method: "PUT",
          body: JSON.stringify({ enabled, timezone, schedule }),
        },
      );
      setEnabled(Boolean(updated.enabled));
      setTimezone(updated.timezone);
      setSchedule(normalizeSchedule(updated.schedule));
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save working hours schedule");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section className="bg-[var(--bg-elevated)] border border-[var(--border-hairline)] rounded-xl p-4 sm:p-6 space-y-5 shadow-sm">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-[15px] font-semibold text-[var(--text-primary)] flex items-center gap-2">
            <Clock className="h-4 w-4 text-indigo-500" aria-hidden="true" />
            <span>Working Hours &amp; Quiet Hours</span>
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            Automatically mute push notifications and alert sounds outside your working hours.
          </p>
        </div>

        <label className="inline-flex items-center gap-2.5 cursor-pointer select-none shrink-0">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => {
              setSavedNotice(false);
              setEnabled(e.target.checked);
            }}
            disabled={isLoading || isSaving}
            className="h-4 w-4 rounded border-[var(--border-hairline)] text-indigo-600 focus:ring-indigo-500"
          />
          <span className="text-xs font-medium text-[var(--text-primary)]">Enable Quiet Hours</span>
        </label>
      </div>

      {/* Live status preview */}
      <div
        className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
          !enabled
            ? "bg-[var(--bg-canvas)] border-[var(--border-hairline)] text-[var(--text-muted)]"
            : preview.inQuietHours
              ? "bg-indigo-500/10 border-indigo-500/30 text-indigo-700 dark:text-indigo-300"
              : "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
        }`}
      >
        {preview.inQuietHours && enabled ? (
          <Moon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <Bell className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        )}
        <span>{preview.label}</span>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 text-xs"
        >
          {error}
        </div>
      )}

      {savedNotice && (
        <div
          role="status"
          className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs flex items-center gap-2"
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span>Working hours schedule saved.</span>
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] py-4">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Loading working hours...</span>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="space-y-1.5 max-w-xs">
            <label
              htmlFor="working-hours-timezone"
              className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
            >
              Timezone
            </label>
            <select
              id="working-hours-timezone"
              value={timezone}
              onChange={(e) => {
                setSavedNotice(false);
                setTimezone(e.target.value);
              }}
              className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              {timezoneOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>

          <div className="divide-y divide-[var(--border-hairline)] border border-[var(--border-hairline)] rounded-lg overflow-hidden">
            {DAYS.map(({ key, label }) => {
              const day = schedule[key];
              return (
                <div
                  key={key}
                  className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 px-3 py-2.5 bg-[var(--bg-canvas)]/50"
                >
                  <label className="inline-flex items-center gap-2.5 min-w-[120px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={day.active}
                      onChange={(e) => handleDayChange(key, { active: e.target.checked })}
                      className="h-4 w-4 rounded border-[var(--border-hairline)] text-indigo-600 focus:ring-indigo-500"
                    />
                    <span className="text-xs font-medium text-[var(--text-primary)]">{label}</span>
                  </label>

                  <div className="flex items-center gap-2">
                    <input
                      type="time"
                      aria-label={`${label} start time`}
                      disabled={!day.active}
                      value={day.start}
                      onChange={(e) => handleDayChange(key, { start: e.target.value })}
                      className="px-2 py-1 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] disabled:opacity-40"
                    />
                    <span className="text-xs text-[var(--text-muted)]">to</span>
                    <input
                      type="time"
                      aria-label={`${label} end time`}
                      disabled={!day.active}
                      value={day.end}
                      onChange={(e) => handleDayChange(key, { end: e.target.value })}
                      className="px-2 py-1 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] disabled:opacity-40"
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="py-2 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50 flex items-center gap-2 cursor-pointer"
            >
              {isSaving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <span>Save Working Hours</span>
              )}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
