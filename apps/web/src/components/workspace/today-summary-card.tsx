import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import {
  Bell,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Circle,
  ExternalLink,
  Pin,
  Video,
  VolumeX,
  X,
} from "lucide-react";
import { apiClient } from "../../lib/api-client";
import {
  completeOnboardingStep,
  getOnboardingStatus,
  governanceKeys,
  type OnboardingStepDto,
} from "../../lib/governance-api";
import { formatMeetingTime } from "../../features/meetings/MeetingBanner";
import { SnoozeMenu } from "../../features/meetings/SnoozeMenu";
import type { MeetingReminder } from "../../features/meetings/meetingTypes";
import type { ChannelBriefDto } from "./channel-brief-card";

const TODAY_EXPANDED_KEY = "empulz_today_expanded";
const TODAY_PINNED_KEY = "empulz_today_pinned";
const BRIEF_DISMISS_PREFIX = "empulz_dismissed_brief_";
const ONBOARDING_DISMISS_PREFIX = "empulz:onboarding-dismissed:";

function readBoolStorage(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    return JSON.parse(raw) === true;
  } catch {
    return fallback;
  }
}

function writeBoolStorage(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

function readFlagStorage(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeFlagStorage(key: string): void {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    // Ignore storage quota errors
  }
}

function formatMeetingCountdown(meeting: MeetingReminder, now: number): string {
  if (meeting.status === "in_progress") return "In progress";
  if (meeting.status === "ended") return "Meeting ended";
  const remaining = meeting.startsAt.getTime() - now;
  if (remaining >= 60 * 60_000) return formatMeetingTime(meeting.startsAt);
  if (remaining > 60_000) return `in ${Math.ceil(remaining / 60_000)}m`;
  return `in ${Math.max(1, Math.ceil(remaining / 1_000))}s`;
}

function getMeetingStateName(
  meeting: MeetingReminder,
  now: number,
): "in-progress" | "soon" | "neutral" {
  if (meeting.status === "in_progress") return "in-progress";
  if (meeting.status === "ended") return "neutral";
  if (meeting.startsAt.getTime() - now <= 15 * 60_000) return "soon";
  return "neutral";
}

export interface TodayMeetingController {
  isInvited: boolean;
  meeting: MeetingReminder | null;
  meetUrl?: string;
  now: number;
  isSnoozed: boolean;
  expanded: boolean;
  setExpanded: (expanded: boolean) => void;
  snooze: (minutes: number | "until-start") => void;
  mute: () => void;
  toggleReminder: () => void;
  join: () => void;
  openChannel: (workspaceId: string) => string;
}

interface TodaySummaryCardProps {
  workspaceId: string;
  channelId: string;
  channelName: string;
  isDm: boolean;
  meetingController: TodayMeetingController;
}

export function TodaySummaryCard({
  workspaceId,
  channelId,
  channelName,
  isDm,
  meetingController,
}: TodaySummaryCardProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [expanded, setExpanded] = useState(() => readBoolStorage(TODAY_EXPANDED_KEY, true));
  const [pinned, setPinned] = useState(() => readBoolStorage(TODAY_PINNED_KEY, false));
  const [briefDismissedByChannel, setBriefDismissedByChannel] = useState<Record<string, boolean>>(
    {},
  );
  const briefDismissed =
    briefDismissedByChannel[channelId] ?? readFlagStorage(`${BRIEF_DISMISS_PREFIX}${channelId}`);
  const [onboardingDismissed, setOnboardingDismissed] = useState(() =>
    readFlagStorage(`${ONBOARDING_DISMISS_PREFIX}${workspaceId}`),
  );
  const [endedRemovedKey, setEndedRemovedKey] = useState<string | null>(null);

  const endedKey =
    meetingController.meeting?.status === "ended"
      ? `${meetingController.meeting.id}:${meetingController.meeting.startsAt.getTime()}`
      : null;
  const endedRemoved = Boolean(endedKey && endedRemovedKey === endedKey);

  useEffect(() => {
    if (!endedKey) return;
    const timer = window.setTimeout(() => setEndedRemovedKey(endedKey), 190);
    return () => window.clearTimeout(timer);
  }, [endedKey]);

  useEffect(() => {
    if (!meetingController.expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        meetingController.setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [meetingController]);

  const briefQuery = useQuery({
    queryKey: ["workspace", workspaceId, "channel", channelId, "brief"],
    queryFn: async () => {
      try {
        const res = await apiClient<{ brief: ChannelBriefDto | null }>(
          `/workspaces/${workspaceId}/channels/${channelId}/brief`,
        );
        return res?.brief ?? null;
      } catch {
        return null;
      }
    },
    enabled: Boolean(workspaceId && channelId && !isDm),
    retry: false,
  });

  const onboardingQuery = useQuery({
    queryKey: governanceKeys.onboarding(workspaceId),
    queryFn: async () => {
      const res = await getOnboardingStatus(workspaceId);
      return res ?? null;
    },
    enabled: Boolean(workspaceId) && !isDm && !onboardingDismissed,
    retry: false,
  });

  const completeMutation = useMutation({
    mutationFn: (stepKey: string) => completeOnboardingStep(workspaceId, stepKey),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: governanceKeys.onboarding(workspaceId) });
    },
  });

  const showMeeting = Boolean(
    meetingController.isInvited &&
    meetingController.meeting &&
    !meetingController.isSnoozed &&
    !meetingController.meeting.isMuted &&
    !(meetingController.meeting.status === "ended" && endedRemoved),
  );
  const brief = !isDm && !briefDismissed ? (briefQuery.data ?? null) : null;
  const showBrief = Boolean(brief);
  const onboardingData = !isDm && !onboardingDismissed ? onboardingQuery.data : null;
  const showOnboarding = Boolean(
    onboardingData &&
    Array.isArray(onboardingData.steps) &&
    onboardingData.steps.length > 0 &&
    !onboardingData.isComplete,
  );

  const visibleCount = (showMeeting ? 1 : 0) + (showBrief ? 1 : 0) + (showOnboarding ? 1 : 0);
  if (visibleCount === 0) {
    return null;
  }

  const toggleExpanded = (next: boolean) => {
    setExpanded(next);
    writeBoolStorage(TODAY_EXPANDED_KEY, next);
  };

  const togglePinned = () => {
    const next = !pinned;
    setPinned(next);
    writeBoolStorage(TODAY_PINNED_KEY, next);
  };

  const handleDismissBrief = () => {
    setBriefDismissedByChannel((prev) => ({ ...prev, [channelId]: true }));
    writeFlagStorage(`${BRIEF_DISMISS_PREFIX}${channelId}`);
  };

  const handleDismissOnboarding = () => {
    setOnboardingDismissed(true);
    writeFlagStorage(`${ONBOARDING_DISMISS_PREFIX}${workspaceId}`);
  };

  const handleStepAction = async (step: OnboardingStepDto) => {
    if (!step.completed) {
      await completeMutation.mutateAsync(step.stepKey);
    }
    if (step.targetUrl) {
      navigate(step.targetUrl);
    }
  };

  const activeMeeting = meetingController.meeting;
  const meetingState = activeMeeting
    ? getMeetingStateName(activeMeeting, meetingController.now)
    : "neutral";
  const countdown = activeMeeting
    ? formatMeetingCountdown(activeMeeting, meetingController.now)
    : "";
  const onboardingTotal = onboardingData?.totalCount || onboardingData?.steps?.length || 0;
  const onboardingCompleted = onboardingData?.completedCount ?? 0;
  const onboardingPercent =
    onboardingTotal > 0 ? Math.round((onboardingCompleted / onboardingTotal) * 100) : 0;
  const ringRadius = 14;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringDashoffset = ringCircumference - (onboardingPercent / 100) * ringCircumference;

  return (
    <section
      aria-label={`Today in #${channelName}`}
      className="max-w-[760px] mx-auto w-full px-3 sm:px-5 pt-3 shrink-0"
    >
      {!expanded ? (
        <div className="flex items-center justify-between gap-3 px-4 py-2 rounded-full bg-surface border border-[var(--border-hairline)] shadow-[var(--shadow-sm)]">
          <button
            type="button"
            onClick={() => toggleExpanded(true)}
            className="flex items-center gap-2 text-[13px] text-[var(--text-secondary)] hover:text-text truncate text-left cursor-pointer min-w-0 flex-1"
          >
            <span className="font-display italic font-semibold text-primary text-[14px] shrink-0">
              Today
            </span>
            <span className="text-muted">·</span>
            <span className="truncate">
              {visibleCount} {visibleCount === 1 ? "highlight" : "highlights"}
            </span>
            {showMeeting && activeMeeting && (
              <>
                <span className="text-muted hidden sm:inline">·</span>
                <span className="hidden sm:inline truncate">
                  {activeMeeting.title} ({countdown})
                </span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => toggleExpanded(true)}
            aria-label="Expand Today card"
            title="Expand Today digest"
            className="p-1 rounded-full hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-text cursor-pointer shrink-0"
          >
            <ChevronDown className="w-4 h-4" />
          </button>
        </div>
      ) : (
        <div className="bg-surface border border-[var(--border-hairline)] rounded-[var(--radius-card)] shadow-[var(--shadow-md)] p-4">
          <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-[var(--border-hairline)]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-display italic font-semibold text-[16px] text-text truncate">
                Today in #{channelName}
              </span>
              <span className="px-2 py-0.5 rounded-full text-[12px] bg-subtle text-[var(--text-secondary)] shrink-0">
                {visibleCount} {visibleCount === 1 ? "highlight" : "highlights"}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={togglePinned}
                aria-pressed={pinned}
                title="Pin Today card open"
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-row)] text-[12px] transition-colors cursor-pointer ${
                  pinned
                    ? "bg-[var(--accent-primary-soft)] text-primary font-medium"
                    : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Pin className="w-3.5 h-3.5" />
                <span>Pinned</span>
              </button>
              <button
                type="button"
                onClick={() => toggleExpanded(false)}
                title="Collapse to single pill"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[var(--radius-row)] text-[12px] text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" />
                <span>Collapse</span>
              </button>
            </div>
          </div>

          <div
            className={`grid grid-cols-1 gap-3 ${
              visibleCount === 3 ? "md:grid-cols-3" : visibleCount === 2 ? "md:grid-cols-2" : ""
            }`}
          >
            {showMeeting && activeMeeting && (
              <div
                data-testid="upcoming-meeting-banner"
                data-state={meetingState}
                className={`p-3 rounded-[var(--radius-control)] bg-subtle/80 border border-[var(--border-hairline)] flex flex-col justify-between gap-2.5 ${
                  activeMeeting.status === "ended" ? "is-ending" : ""
                }`}
              >
                <div>
                  <button
                    type="button"
                    aria-expanded={meetingController.expanded}
                    aria-label={`Upcoming meeting ${activeMeeting.title} ${countdown}`}
                    onClick={() => meetingController.setExpanded(!meetingController.expanded)}
                    className="w-full text-left cursor-pointer group"
                  >
                    <div className="flex items-center justify-between text-[12px] text-forest font-medium mb-1">
                      <span className="inline-flex items-center gap-1.5">
                        {activeMeeting.status === "in_progress" ? (
                          <span
                            className="presence-pulse w-2 h-2 rounded-full bg-forest animate-pulse"
                            aria-hidden="true"
                          />
                        ) : (
                          <Video className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>Upcoming call</span>
                      </span>
                      <span className="tabular-nums">{countdown}</span>
                    </div>
                    <div className="font-medium text-[14px] text-text group-hover:underline">
                      {activeMeeting.title}
                    </div>
                    <div className="text-[12.5px] text-[var(--text-secondary)] mt-0.5 truncate">
                      Google Meet · {activeMeeting.attendees.map((a) => a.name).join(", ")}
                    </div>
                  </button>

                  {meetingController.expanded && (
                    <div className="mt-2.5 pt-2.5 border-t border-[var(--border-hairline)] space-y-2 text-[12px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">
                          Meeting details
                        </span>
                        <button
                          type="button"
                          aria-expanded={true}
                          aria-label="Collapse upcoming meeting"
                          onClick={() => meetingController.setExpanded(false)}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] text-muted hover:text-text hover:bg-[var(--bg-hover)] cursor-pointer"
                        >
                          <span>Collapse</span>
                          <ChevronUp className="w-3 h-3" aria-hidden="true" />
                        </button>
                      </div>
                      {activeMeeting.description && (
                        <p className="text-[12px] text-[var(--text-secondary)]">
                          {activeMeeting.description}
                        </p>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {activeMeeting.meetUrl && (
                          <a
                            href={activeMeeting.meetUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-forest-soft text-forest font-medium hover:opacity-90"
                          >
                            <ExternalLink className="w-3 h-3" aria-hidden="true" />
                            <span>Join Google Meet</span>
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={meetingController.mute}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-surface border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-text cursor-pointer"
                        >
                          <VolumeX className="w-3 h-3" aria-hidden="true" />
                          <span>Mute this meeting</span>
                        </button>
                        <button
                          type="button"
                          aria-pressed={activeMeeting.remindBeforeMinutes !== null}
                          onClick={meetingController.toggleReminder}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-surface border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-text cursor-pointer"
                        >
                          <Bell className="w-3 h-3" aria-hidden="true" />
                          <span>
                            {activeMeeting.remindBeforeMinutes !== null
                              ? "Reminder set (5m)"
                              : "Remind me 5m before"}
                          </span>
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => navigate(meetingController.openChannel(workspaceId))}
                        className="inline-flex items-center gap-1 text-primary font-medium hover:underline cursor-pointer"
                      >
                        <span>Open meeting channel</span>
                        <ChevronRight className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={meetingController.join}
                    className="flex-1 py-1.5 px-3 rounded-[var(--radius-row)] bg-forest text-primary-foreground text-[12.5px] font-medium hover:opacity-95 transition-opacity cursor-pointer"
                  >
                    Join Call
                  </button>
                  <SnoozeMenu onSnooze={meetingController.snooze} />
                </div>
              </div>
            )}

            {showBrief && brief && (
              <div className="p-3 rounded-[var(--radius-control)] bg-subtle/80 border border-[var(--border-hairline)] flex flex-col justify-between gap-2">
                <div>
                  <div className="flex items-center justify-between text-[12px] text-muted mb-1">
                    <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                      <BookOpen className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                      <span>Channel brief</span>
                    </span>
                    <button
                      type="button"
                      onClick={handleDismissBrief}
                      aria-label="Dismiss channel brief"
                      title="Dismiss brief"
                      className="text-muted hover:text-text p-0.5 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="font-display font-medium text-[15px] text-text">
                    #{channelName}
                  </div>
                  <p className="text-[12.5px] text-[var(--text-secondary)] mt-0.5 leading-snug whitespace-pre-wrap break-words line-clamp-3">
                    {brief.content}
                  </p>
                </div>
                <div className="text-[11.5px] text-muted">Shared by {brief.authorName}</div>
              </div>
            )}

            {showOnboarding && onboardingData && (
              <div
                data-testid="onboarding-checklist-card"
                className="p-3 rounded-[var(--radius-control)] bg-subtle/80 border border-[var(--border-hairline)] flex flex-col justify-between gap-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[12px] font-medium text-[var(--text-secondary)] mb-0.5">
                      Workspace setup
                    </div>
                    <div className="font-medium text-[14px] text-text">
                      {onboardingCompleted} of {onboardingTotal} complete
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <div className="relative w-10 h-10 flex items-center justify-center">
                      <svg className="w-10 h-10 -rotate-90" viewBox="0 0 36 36" aria-hidden="true">
                        <circle
                          cx="18"
                          cy="18"
                          r={ringRadius}
                          fill="none"
                          stroke="var(--border-subtle)"
                          strokeWidth="3.2"
                        />
                        <circle
                          cx="18"
                          cy="18"
                          r={ringRadius}
                          fill="none"
                          stroke="var(--accent-secondary)"
                          strokeWidth="3.2"
                          strokeLinecap="round"
                          strokeDasharray={ringCircumference}
                          strokeDashoffset={ringDashoffset}
                        />
                      </svg>
                      <span className="absolute text-[11px] font-medium text-text tabular-nums">
                        {onboardingPercent}%
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleDismissOnboarding}
                      aria-label="Dismiss onboarding checklist"
                      title="Dismiss checklist"
                      className="p-0.5 text-muted hover:text-text cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="space-y-1 text-[12.5px]">
                  {onboardingData.steps.map((step) => (
                    <button
                      key={step.stepKey}
                      type="button"
                      onClick={() => void handleStepAction(step)}
                      disabled={completeMutation.isPending}
                      className={`w-full flex items-center gap-2 text-left py-0.5 rounded transition-colors cursor-pointer ${
                        step.completed
                          ? "text-muted line-through"
                          : "text-text hover:text-primary font-medium"
                      }`}
                    >
                      {step.completed ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-forest shrink-0" />
                      ) : (
                        <Circle className="w-3.5 h-3.5 text-muted shrink-0" />
                      )}
                      <span className="truncate">{step.title}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
