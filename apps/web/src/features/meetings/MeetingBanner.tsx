import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  Bell,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Video,
  VolumeX,
} from "lucide-react";
import { SnoozeMenu } from "./SnoozeMenu";
import type { MeetingReminder, MeetingUser } from "./meetingTypes";

type MeetingBannerProps = {
  meeting: MeetingReminder | null;
  now: number;
  isSnoozed: boolean;
  expanded: boolean;
  calendarConnected?: boolean;
  onExpandedChange: (expanded: boolean) => void;
  onSnooze: (minutes: number | "until-start") => void;
  onMute: () => void;
  onToggleReminder: () => void;
  onJoin: () => void;
  onOpenChannel: () => void;
};

export function formatMeetingTime(date: Date) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function countdownText(meeting: MeetingReminder, now: number) {
  if (meeting.status === "in_progress")
    return `In progress · ends ${formatMeetingTime(meeting.endsAt)}`;
  if (meeting.status === "ended") return "Meeting ended";

  const remaining = meeting.startsAt.getTime() - now;
  if (remaining >= 60 * 60_000) return `Starts at ${formatMeetingTime(meeting.startsAt)} IST`;
  if (remaining > 60_000) return `Starts in ${Math.ceil(remaining / 60_000)} min`;
  return `Starts in ${Math.max(1, Math.ceil(remaining / 1_000))} sec`;
}

function stateName(meeting: MeetingReminder, now: number) {
  if (meeting.status === "in_progress") return "in-progress";
  if (meeting.status === "ended") return "neutral";
  if (meeting.startsAt.getTime() - now <= 15 * 60_000) return "soon";
  return "neutral";
}

export function MeetingAttendeeAvatar({ user }: { user: MeetingUser }) {
  return (
    <span className="meeting-avatar-circle" aria-label={user.name}>
      {user.initials}
    </span>
  );
}

type MeetingDetailsProps = Pick<
  MeetingBannerProps,
  "meeting" | "onSnooze" | "onMute" | "onToggleReminder" | "onJoin" | "onOpenChannel"
> & {
  expanded: boolean;
};

function MeetingBannerDetails({
  meeting,
  expanded,
  onSnooze,
  onMute,
  onToggleReminder,
  onJoin,
  onOpenChannel,
}: MeetingDetailsProps) {
  if (!meeting) return null;

  return (
    <div
      className={`meeting-panel-grid ${expanded ? "is-open" : ""}`}
      id="meeting-banner-details"
      aria-hidden={!expanded}
      inert={!expanded}
    >
      <div className="meeting-panel-content">
        <div className="meeting-details-head">
          <div className="meeting-details-title">
            <span className="meeting-eyebrow">UPCOMING MEETING</span>
            <button className="meeting-title-link" type="button" onClick={onOpenChannel}>
              {meeting.title}
            </button>
          </div>
        </div>

        <div className="meeting-detail-grid">
          <span className="meeting-detail-label">TIME</span>
          <span className="meeting-detail-value meeting-time-value">
            {formatMeetingTime(meeting.startsAt)} - {formatMeetingTime(meeting.endsAt)} (
            {meeting.timezone})
          </span>

          <span className="meeting-detail-label">ATTENDEES</span>
          <div className="meeting-detail-value attendee-value">
            <div className="meeting-avatar-stack" aria-hidden="true">
              {meeting.attendees.map((attendee) => (
                <MeetingAttendeeAvatar key={attendee.id} user={attendee} />
              ))}
            </div>
            <span className="attendee-names">
              {meeting.attendees.map((attendee) => attendee.name).join(", ")}
            </span>
          </div>

          <span className="meeting-detail-label">DESCRIPTION</span>
          <p className="meeting-detail-value meeting-description">{meeting.description}</p>
        </div>

        <div className="meeting-actions">
          {meeting.meetUrl && (
            <a
              className="meeting-btn meeting-btn-primary"
              href={meeting.meetUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onJoin}
            >
              <Video size={16} aria-hidden="true" />
              {meeting.meetUrl.includes("meet.google.com") ? "Join Google Meet" : "Join Call"}
            </a>
          )}
          <SnoozeMenu onSnooze={onSnooze} />
          <button className="meeting-btn meeting-btn-secondary" type="button" onClick={onMute}>
            <VolumeX size={15} aria-hidden="true" />
            Mute this meeting
          </button>
          <button
            className={`meeting-btn meeting-btn-secondary ${meeting.remindBeforeMinutes === 5 ? "is-selected" : ""}`}
            type="button"
            aria-pressed={meeting.remindBeforeMinutes === 5}
            onClick={onToggleReminder}
          >
            {meeting.remindBeforeMinutes === 5 ? (
              <Check size={15} aria-hidden="true" />
            ) : (
              <Bell size={15} aria-hidden="true" />
            )}
            {meeting.remindBeforeMinutes === 5 ? "Reminder set" : "Remind me 5m before"}
          </button>
        </div>

        <button className="meeting-channel-link" type="button" onClick={onOpenChannel}>
          Open meeting channel
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export function MeetingBanner(props: MeetingBannerProps) {
  const { meeting, now, isSnoozed, expanded, onExpandedChange, onSnooze } = props;
  const [endedRemovedKey, setEndedRemovedKey] = useState<string | null>(null);
  const summaryButtonRef = useRef<HTMLButtonElement>(null);
  const endedKey =
    meeting?.status === "ended" ? `${meeting.id}:${meeting.startsAt.getTime()}` : null;
  const endedRemoved = Boolean(endedKey && endedRemovedKey === endedKey);

  useEffect(() => {
    if (!endedKey) return;

    const timer = window.setTimeout(() => setEndedRemovedKey(endedKey), 190);
    return () => window.clearTimeout(timer);
  }, [endedKey]);

  useEffect(() => {
    if (isSnoozed && expanded) onExpandedChange(false);
  }, [expanded, isSnoozed, onExpandedChange]);

  if (!meeting && props.calendarConnected === false) {
    return (
      <section
        className="meeting-region"
        role="region"
        aria-label="Google Calendar integration"
        data-testid="upcoming-meeting-banner-disconnected"
      >
        <div className="meeting-region-inner">
          <div className="meeting-banner flex items-center justify-between gap-3 px-4 py-2 text-xs">
            <span className="flex items-center gap-2 text-[var(--text-secondary)]">
              <CalendarClock size={15} aria-hidden="true" />
              <span>Connect Google Calendar in Settings to see upcoming meetings.</span>
            </span>
            <a
              href="/settings/profile"
              className="font-semibold text-indigo-500 hover:underline shrink-0"
            >
              Connect Google Calendar
            </a>
          </div>
        </div>
      </section>
    );
  }

  if (!meeting || meeting.isMuted || isSnoozed || (meeting.status === "ended" && endedRemoved)) {
    return null;
  }

  const state = stateName(meeting, now);
  const countdown = countdownText(meeting, now);
  const ending = meeting.status === "ended";

  function handleBannerKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape" || !expanded) return;
    event.preventDefault();
    onExpandedChange(false);
    window.requestAnimationFrame(() => summaryButtonRef.current?.focus());
  }

  return (
    <section
      className={`meeting-region ${ending ? "is-ending" : ""}`}
      role="region"
      aria-label="Upcoming meeting"
      data-testid="upcoming-meeting-banner"
      data-state={state}
      aria-hidden={ending}
      inert={ending}
      onKeyDown={handleBannerKeyDown}
    >
      <div className="meeting-region-inner">
        <div className="meeting-banner">
          {!expanded ? (
            <button
              ref={summaryButtonRef}
              className="meeting-summary"
              type="button"
              aria-expanded={false}
              aria-controls="meeting-banner-details"
              onClick={() => onExpandedChange(true)}
            >
              <CalendarClock size={16} aria-hidden="true" />
              <span className="meeting-summary-label">Upcoming meeting</span>
              <span className="meeting-summary-title">{meeting.title}</span>
              <span className="meeting-summary-countdown" aria-live="off">
                {meeting.status === "in_progress" && (
                  <span className="presence-pulse" aria-hidden="true" />
                )}
                <span className="meeting-summary-countdown-text">{countdown}</span>
              </span>
              <ChevronDown className="meeting-summary-chevron" size={16} aria-hidden="true" />
            </button>
          ) : (
            <div className="meeting-expanded-topline">
              <span className="meeting-status-line" aria-live="off">
                {meeting.status === "in_progress" && (
                  <span className="presence-pulse" aria-hidden="true" />
                )}
                {countdown}
              </span>
              <span className="meeting-topline-spacer" />
              <button
                className="meeting-collapse-button"
                type="button"
                aria-expanded={true}
                aria-controls="meeting-banner-details"
                onClick={() => onExpandedChange(false)}
              >
                <span>Collapse</span>
                <ChevronUp size={15} aria-hidden="true" />
              </button>
            </div>
          )}
          <MeetingBannerDetails
            {...props}
            meeting={meeting}
            expanded={expanded}
            onSnooze={(minutes) => {
              onSnooze(minutes);
              onExpandedChange(false);
            }}
          />
        </div>
      </div>
    </section>
  );
}
