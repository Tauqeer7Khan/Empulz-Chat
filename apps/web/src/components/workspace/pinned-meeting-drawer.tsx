import React, { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BellOff, ChevronDown, ChevronUp, Clock, Video } from "lucide-react";
import type { CalendarEventDto } from "@empulz/shared";
import { getCalendarStatus, getUpcomingEvents } from "../../lib/calendar-api";

export const MEETING_DRAWER_EXPANDED_KEY = "empulz_meeting_drawer_expanded";
export const MEETING_MUTED_IDS_KEY = "empulz_meeting_muted_ids";

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const TEN_MINUTES_MS = 10 * 60 * 1000;
const FIVE_MINUTES_MS = 5 * 60 * 1000;

export interface PinnedMeetingDrawerProps {
  events?: CalendarEventDto[];
  nowMs?: number;
  soundEnabled?: boolean;
}

/**
 * Plays a gentle two-note meeting chime (587Hz -> 880Hz) using Web Audio API.
 */
export function playMeetingChime(): void {
  if (typeof window === "undefined") return;
  const AudioCtx =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes: Array<{ freq: number; start: number; duration: number }> = [
      { freq: 587, start: now, duration: 0.22 },
      { freq: 880, start: now + 0.16, duration: 0.35 },
    ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(note.freq, note.start);
      gain.gain.setValueAtTime(0.0001, note.start);
      gain.gain.exponentialRampToValueAtTime(0.08, note.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, note.start + note.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(note.start);
      osc.stop(note.start + note.duration + 0.02);
    }
  } catch {
    // Ignore Web Audio autoplay or unsupported environment errors
  }
}

function readStoredBoolean(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === "true";
  } catch {
    return fallback;
  }
}

function readMutedMap(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(MEETING_MUTED_IDS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function formatTimeRange(startIso: string, endIso: string): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const timeFmt = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const tz =
    new Intl.DateTimeFormat(undefined, { timeZoneName: "short" })
      .formatToParts(start)
      .find((p) => p.type === "timeZoneName")?.value ?? "";
  return `${timeFmt.format(start)} – ${timeFmt.format(end)}${tz ? ` (${tz})` : ""}`;
}

function formatAttendees(
  attendees: Array<{ email?: string; displayName?: string; responseStatus?: string }>,
): string {
  const names = attendees
    .map((a) => a.displayName?.trim() || a.email?.trim() || "")
    .filter(Boolean);
  if (names.length === 0) return "No attendees listed";
  if (names.length <= 2) return names.join(", ");
  return `${names.slice(0, 2).join(", ")} (+${names.length - 2} others)`;
}

export function PinnedMeetingDrawer({
  events: propEvents,
  nowMs: propNowMs,
  soundEnabled: propSoundEnabled,
}: PinnedMeetingDrawerProps) {
  const [tickNowMs, setTickNowMs] = useState(() => propNowMs ?? Date.now());
  const [isExpanded, setIsExpanded] = useState(() =>
    readStoredBoolean(MEETING_DRAWER_EXPANDED_KEY, false),
  );
  const [mutedIds, setMutedIds] = useState<Record<string, boolean>>(() => readMutedMap());
  const [snoozeUntilById, setSnoozeUntilById] = useState<Record<string, number>>({});
  const chimedEventRef = useRef<string | null>(null);

  useEffect(() => {
    if (propNowMs !== undefined) return;
    const id = setInterval(() => setTickNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [propNowMs]);

  const eventsQuery = useQuery({
    queryKey: ["integrations", "google", "events"],
    queryFn: getUpcomingEvents,
    enabled: propEvents === undefined,
    refetchInterval: 60_000,
    retry: false,
  });

  const statusQuery = useQuery({
    queryKey: ["integrations", "google", "status"],
    queryFn: getCalendarStatus,
    enabled: propEvents === undefined && propSoundEnabled === undefined,
    retry: false,
  });

  const events = propEvents ?? eventsQuery.data ?? [];
  const nowMs = propNowMs ?? tickNowMs;

  const nextMeeting = events.find((ev) => {
    if (ev.isAllDay || ev.status === "cancelled") return false;
    const startMs = new Date(ev.startTime).getTime();
    const endMs = new Date(ev.endTime).getTime();
    // Auto-dismiss once meeting is past 10 minutes after start or past endTime
    if (nowMs > startMs + TEN_MINUTES_MS || nowMs >= endMs) return false;
    return startMs <= nowMs + TWO_HOURS_MS;
  });

  const nextMeetingId = nextMeeting?.id ?? null;
  const isMuted = nextMeetingId ? Boolean(mutedIds[nextMeetingId]) : false;
  const soundOn = propSoundEnabled ?? statusQuery.data?.reminderSoundEnabled ?? true;

  useEffect(() => {
    if (!nextMeetingId || isMuted || !soundOn) return;
    const snoozeUntil = snoozeUntilById[nextMeetingId];
    if (snoozeUntil && nowMs < snoozeUntil) return;
    const chimeKey = `${nextMeetingId}:${snoozeUntil ?? "initial"}`;
    if (chimedEventRef.current !== chimeKey) {
      chimedEventRef.current = chimeKey;
      playMeetingChime();
    }
  }, [nextMeetingId, isMuted, soundOn, snoozeUntilById, nowMs]);

  if (!nextMeeting) {
    return null;
  }

  const startMs = new Date(nextMeeting.startTime).getTime();
  const diffMins = Math.round((startMs - nowMs) / 60_000);
  const countdownText = diffMins <= 0 ? "In progress" : `Starts in ${diffMins}m`;
  const snoozeUntil = snoozeUntilById[nextMeeting.id];
  const isSnoozed = Boolean(snoozeUntil && nowMs < snoozeUntil);

  const toggleExpanded = (next: boolean) => {
    setIsExpanded(next);
    try {
      window.localStorage.setItem(MEETING_DRAWER_EXPANDED_KEY, String(next));
    } catch {
      // Ignore storage errors
    }
  };

  const handleToggleMute = () => {
    setMutedIds((prev) => {
      const updated = { ...prev, [nextMeeting.id]: !prev[nextMeeting.id] };
      try {
        window.localStorage.setItem(MEETING_MUTED_IDS_KEY, JSON.stringify(updated));
      } catch {
        // Ignore storage errors
      }
      return updated;
    });
  };

  const handleRemindFiveMinBefore = () => {
    const targetSnooze =
      startMs - FIVE_MINUTES_MS > nowMs ? startMs - FIVE_MINUTES_MS : nowMs + FIVE_MINUTES_MS;
    setSnoozeUntilById((prev) => ({ ...prev, [nextMeeting.id]: targetSnooze }));
    toggleExpanded(false);
  };

  if (!isExpanded) {
    return (
      <div
        data-testid="pinned-meeting-drawer"
        className="px-6 py-1.5 bg-[var(--accent-primary-soft)] border-b border-primary/25 flex items-center justify-between gap-3 text-xs shrink-0"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span aria-hidden="true">⏰</span>
          <span className="font-semibold text-[var(--text-primary)] truncate">
            {nextMeeting.summary}
          </span>
          <span className="text-[var(--text-secondary)] shrink-0">
            · {countdownText}
            {isSnoozed ? " (Snoozed)" : ""}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {nextMeeting.meetingLink && (
            <a
              href={nextMeeting.meetingLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-primary hover:bg-primary-hover text-primary-foreground font-semibold text-[11px] transition-colors"
            >
              <Video className="h-3 w-3" />
              <span>Join Google Meet</span>
            </a>
          )}
          <button
            type="button"
            onClick={() => toggleExpanded(true)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium text-[11px] cursor-pointer transition-colors"
          >
            <ChevronDown className="h-3 w-3" />
            <span>View Details</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="pinned-meeting-drawer"
      className="px-6 py-3 bg-[var(--accent-primary-soft)] border-b border-primary/25 text-xs shrink-0"
    >
      <div className="rounded-lg border border-primary/30 bg-[var(--bg-elevated)] p-3.5 shadow-xs space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-semibold text-primary">
            <span aria-hidden="true">⏰</span>
            <span>Meeting Reminder: Upcoming Meeting</span>
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              ({countdownText})
            </span>
          </div>
          <button
            type="button"
            onClick={() => toggleExpanded(false)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-secondary)] cursor-pointer transition-colors"
          >
            <ChevronUp className="h-3 w-3" />
            <span>Minimize</span>
          </button>
        </div>

        <div className="grid gap-1.5 text-xs">
          <div className="flex items-start gap-2">
            <span className="text-[var(--text-muted)] shrink-0">📌 Title:</span>
            <span className="font-semibold text-[var(--text-primary)]">{nextMeeting.summary}</span>
          </div>
          <div className="flex items-start gap-2">
            <span className="text-[var(--text-muted)] shrink-0">🕒 Time:</span>
            <span className="text-[var(--text-secondary)]">
              {formatTimeRange(nextMeeting.startTime, nextMeeting.endTime)}
            </span>
          </div>
          <div className="flex items-start gap-2">
            <span className="text-[var(--text-muted)] shrink-0">👥 Attendees:</span>
            <span className="text-[var(--text-secondary)]">
              {formatAttendees(nextMeeting.attendees)}
            </span>
          </div>
          {nextMeeting.description && (
            <div className="flex items-start gap-2">
              <span className="text-[var(--text-muted)] shrink-0">📝 Description:</span>
              <span
                title={nextMeeting.description}
                className="text-[var(--text-secondary)] line-clamp-2"
              >
                {nextMeeting.description}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {nextMeeting.meetingLink && (
            <a
              href={nextMeeting.meetingLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary hover:bg-primary-hover text-primary-foreground font-semibold text-[11px] transition-colors"
            >
              <Video className="h-3.5 w-3.5" />
              <span>Join Google Meet</span>
            </a>
          )}
          <button
            type="button"
            onClick={handleToggleMute}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium text-[11px] cursor-pointer transition-colors"
          >
            <BellOff className="h-3.5 w-3.5" />
            <span>{isMuted ? "Muted" : "Mute This Meeting"}</span>
          </button>
          <button
            type="button"
            onClick={handleRemindFiveMinBefore}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium text-[11px] cursor-pointer transition-colors"
          >
            <Clock className="h-3.5 w-3.5" />
            <span>Remind 5m Before</span>
          </button>
        </div>
      </div>
    </div>
  );
}
