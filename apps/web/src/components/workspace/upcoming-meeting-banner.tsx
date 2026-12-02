import React, { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Calendar, Video } from "lucide-react";
import type { CalendarEventDto } from "@empulz/shared";
import { getUpcomingEvents } from "../../lib/calendar-api";

export interface UpcomingMeetingBannerProps {
  events?: CalendarEventDto[];
  nowMs?: number;
}

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;

export function UpcomingMeetingBanner({
  events: propEvents,
  nowMs: propNowMs,
}: UpcomingMeetingBannerProps) {
  const [tickNowMs, setTickNowMs] = useState(() => propNowMs ?? Date.now());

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

  const events = propEvents ?? eventsQuery.data ?? [];
  const nowMs = propNowMs ?? tickNowMs;

  const nextMeeting = events.find((ev) => {
    if (ev.isAllDay || ev.status === "cancelled") return false;
    const startMs = new Date(ev.startTime).getTime();
    const endMs = new Date(ev.endTime).getTime();
    return endMs > nowMs && startMs <= nowMs + TWO_HOURS_MS;
  });

  if (!nextMeeting) {
    return null;
  }

  const startMs = new Date(nextMeeting.startTime).getTime();
  const diffMins = Math.round((startMs - nowMs) / 60_000);
  const countdownText = diffMins <= 0 ? "In progress" : `Starts in ${diffMins}m`;

  return (
    <div
      data-testid="upcoming-meeting-banner"
      className="px-6 py-1.5 bg-indigo-500/10 border-b border-indigo-500/25 flex items-center justify-between gap-3 text-xs"
    >
      <div className="flex items-center gap-2 min-w-0">
        <Calendar className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
        <span className="font-semibold text-[var(--text-primary)] truncate">
          {nextMeeting.summary}
        </span>
        <span className="text-[var(--text-secondary)] shrink-0">· {countdownText}</span>
      </div>

      {nextMeeting.meetingLink && (
        <a
          href={nextMeeting.meetingLink}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-[11px] shrink-0 transition-colors"
        >
          <Video className="h-3 w-3" />
          <span>Join Google Meet</span>
        </a>
      )}
    </div>
  );
}
