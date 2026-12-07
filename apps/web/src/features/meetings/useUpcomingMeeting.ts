import { useCallback, useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { queryClient } from "../../lib/query-client";
import { useAuthStore } from "../../stores/auth";
import { useUiStore } from "../../stores/ui";
import { MEETING_CHANNEL } from "./meetingConfig";
import {
  fetchLiveCalendarState,
  getMeetingAccess,
  getMockMeetingSource,
  resolveMeetingUserId,
  selectNextUpcomingMeeting,
  type MeetingAccess,
} from "./meetingService";
import type { MeetingPreviewState, MeetingReminder, MeetingStatus } from "./meetingTypes";

function offsetForPreview(state: MeetingPreviewState, meeting: MeetingReminder) {
  const wallNow = Date.now();
  const start = meeting.startsAt.getTime();

  switch (state) {
    case "upcoming-far":
      return start - 60 * 60_000 - wallNow;
    case "upcoming-soon":
      return start - 12 * 60_000 - wallNow;
    case "in-progress":
      return start + 20 * 60_000 - wallNow;
    case "ended":
      return meeting.endsAt.getTime() + 1_000 - wallNow;
    case "live":
    case "snoozed":
    case "muted":
      return 0;
  }
}

function statusForMeeting(meeting: MeetingReminder, now: number): MeetingStatus {
  if (now >= meeting.endsAt.getTime()) return "ended";
  if (now >= meeting.startsAt.getTime()) return "in_progress";
  return "upcoming";
}

interface MeetingStoreState {
  previewUserId: string | null;
  previewState: MeetingPreviewState;
  clock: number;
  previewOffset: number;
  expanded: boolean;
  isMuted: boolean;
  snoozedUntil: Date | null;
  remindBeforeMinutes: number | null;
  unreadUserIds: string[];
  lastAction: string;
  setPreviewUserId: (userId: string | null) => void;
  setExpanded: (expanded: boolean) => void;
  setPreview: (nextState: MeetingPreviewState) => void;
  tickClock: () => void;
  snooze: (minutes: number | "until-start", userId: string) => void;
  mute: () => void;
  undoMute: () => void;
  unmute: () => void;
  toggleReminder: () => void;
  join: (userId: string) => void;
  markMentionsAsRead: (userId: string) => void;
  setLastAction: (action: string) => void;
}

const initialSource = getMockMeetingSource();

export const useMeetingStore = create<MeetingStoreState>((set, get) => ({
  previewUserId: null,
  previewState: "upcoming-soon",
  clock: Date.now(),
  previewOffset: offsetForPreview("upcoming-soon", initialSource),
  expanded: false,
  isMuted: false,
  snoozedUntil: null,
  remindBeforeMinutes: null,
  unreadUserIds: [...initialSource.invitedUserIds],
  lastAction: "",

  setPreviewUserId: (userId) => set({ previewUserId: userId }),

  setExpanded: (expanded) => set({ expanded }),

  setPreview: (nextState) => {
    const source = getMockMeetingSource();
    useUiStore.getState().dismissToast();
    set({
      previewState: nextState,
      previewOffset: offsetForPreview(nextState, source),
      clock: Date.now(),
      isMuted: false,
      snoozedUntil: null,
      remindBeforeMinutes: null,
      ...(nextState === "snoozed" ? { expanded: false } : {}),
    });
  },

  tickClock: () => set({ clock: Date.now() }),

  snooze: (minutes, userId) => {
    const access = getMeetingAccess(userId);
    if (!access.isInvited) return;
    // TODO: Persist the snooze through the meeting service.
    const wallNow = Date.now();
    const actionNow = wallNow + get().previewOffset;
    const target =
      minutes === "until-start" ? access.meeting.startsAt.getTime() : actionNow + minutes * 60_000;
    set({
      clock: wallNow,
      snoozedUntil: new Date(target),
      expanded: false,
      lastAction: "snoozed",
    });
  },

  mute: () => {
    // TODO: Persist the mute preference through the meeting service.
    set({ isMuted: true, lastAction: "muted" });
    useUiStore.getState().showToast("Meeting muted", "info", {
      label: "Undo",
      onAction: () => get().undoMute(),
    });
  },

  undoMute: () => {
    set({ isMuted: false, lastAction: "mute-undone" });
    useUiStore.getState().dismissToast();
  },

  unmute: () => {
    const source = getMockMeetingSource();
    const { previewState } = get();
    set({
      isMuted: false,
      lastAction: "unmuted",
      ...(previewState === "muted"
        ? {
            previewState: "upcoming-soon",
            previewOffset: offsetForPreview("upcoming-soon", source),
            clock: Date.now(),
          }
        : {}),
    });
    useUiStore.getState().showToast("Meeting unmuted", "info");
  },

  toggleReminder: () => {
    // TODO: Schedule this reminder through the meeting service.
    set((state) => ({
      remindBeforeMinutes: state.remindBeforeMinutes === 5 ? null : 5,
      lastAction: "reminder-updated",
    }));
  },

  join: (userId) => {
    const access = getMeetingAccess(userId);
    if (!access.isInvited || !access.meetUrl) return;
    // TODO: Record the join action with the meeting service.
    set({ lastAction: "joined" });
  },

  markMentionsAsRead: (userId) => {
    // TODO: Replace local mention state with the user's unread state from the backend.
    set((state) => {
      if (!state.unreadUserIds.includes(userId)) return state;
      return {
        unreadUserIds: state.unreadUserIds.filter((id) => id !== userId),
        lastAction: "mentions-read",
      };
    });
  },

  setLastAction: (action) => set({ lastAction: action }),
}));

export function useUpcomingMeeting(options?: { enableTicker?: boolean; workspaceId?: string }) {
  const enableTicker = options?.enableTicker ?? false;
  const activeWorkspaceId = options?.workspaceId;
  const authUser = useAuthStore((s) => s.user);

  const previewUserId = useMeetingStore((s) => s.previewUserId);
  const previewState = useMeetingStore((s) => s.previewState);
  const clock = useMeetingStore((s) => s.clock);
  const previewOffset = useMeetingStore((s) => s.previewOffset);
  const expanded = useMeetingStore((s) => s.expanded);
  const isMuted = useMeetingStore((s) => s.isMuted);
  const snoozedUntil = useMeetingStore((s) => s.snoozedUntil);
  const remindBeforeMinutes = useMeetingStore((s) => s.remindBeforeMinutes);
  const unreadUserIds = useMeetingStore((s) => s.unreadUserIds);
  const lastAction = useMeetingStore((s) => s.lastAction);

  const setPreviewUserId = useMeetingStore((s) => s.setPreviewUserId);
  const setExpanded = useMeetingStore((s) => s.setExpanded);
  const setPreview = useMeetingStore((s) => s.setPreview);
  const tickClock = useMeetingStore((s) => s.tickClock);
  const storeSnooze = useMeetingStore((s) => s.snooze);
  const mute = useMeetingStore((s) => s.mute);
  const undoMute = useMeetingStore((s) => s.undoMute);
  const unmute = useMeetingStore((s) => s.unmute);
  const toggleReminder = useMeetingStore((s) => s.toggleReminder);
  const storeJoin = useMeetingStore((s) => s.join);
  const storeMarkMentionsAsRead = useMeetingStore((s) => s.markMentionsAsRead);
  const setLastAction = useMeetingStore((s) => s.setLastAction);

  const userId = useMemo(
    () => resolveMeetingUserId(authUser, previewUserId),
    [authUser, previewUserId],
  );

  const calendarQuery = useQuery(
    {
      queryKey: ["meetings", "google-calendar", activeWorkspaceId ?? "global"],
      queryFn: fetchLiveCalendarState,
      refetchOnWindowFocus: true,
      retry: false,
      staleTime: 60_000,
      enabled: Boolean(authUser),
    },
    queryClient,
  );

  const effectiveNow = clock + previewOffset;

  const liveMeeting = useMemo(() => {
    if (!calendarQuery.data?.connected) return null;
    return selectNextUpcomingMeeting(calendarQuery.data.events, effectiveNow);
  }, [calendarQuery.data, effectiveNow]);

  const access = useMemo(() => getMeetingAccess(userId), [userId]);
  const useLiveSource = previewState === "live" || Boolean(liveMeeting);
  const meetingSource = useLiveSource ? liveMeeting : access.isInvited ? access.meeting : null;

  const status = meetingSource ? statusForMeeting(meetingSource, effectiveNow) : "upcoming";
  const isMutedInPreview = previewState === "muted";
  const isSnoozedInPreview = previewState === "snoozed";
  const isSnoozed =
    isSnoozedInPreview || Boolean(snoozedUntil && snoozedUntil.getTime() > effectiveNow);

  const meeting = useMemo(() => {
    if (!meetingSource || (!useLiveSource && !access.isInvited)) return null;
    return {
      ...meetingSource,
      status,
      isMuted: isMuted || isMutedInPreview,
      snoozedUntil,
      remindBeforeMinutes,
    };
  }, [
    access.isInvited,
    isMuted,
    isMutedInPreview,
    meetingSource,
    remindBeforeMinutes,
    snoozedUntil,
    status,
    useLiveSource,
  ]);

  useEffect(() => {
    if (!enableTicker || !meetingSource || status === "ended") return;
    const edgeTimes = [
      meetingSource.startsAt.getTime(),
      meetingSource.endsAt.getTime(),
      snoozedUntil?.getTime(),
    ].filter((time): time is number => typeof time === "number" && time > effectiveNow);
    const nearestEdge = edgeTimes.length ? Math.min(...edgeTimes) : effectiveNow + 60_000;
    const timeToEdge = nearestEdge - effectiveNow;
    const cadence = timeToEdge <= 60_000 ? 1_000 : 60_000;
    const delay = Math.max(250, Math.min(cadence, timeToEdge));
    const timer = window.setTimeout(() => tickClock(), delay);

    return () => window.clearTimeout(timer);
  }, [effectiveNow, enableTicker, meetingSource, snoozedUntil, status, tickClock]);

  const snooze = useCallback(
    (minutes: number | "until-start") => {
      storeSnooze(minutes, userId);
    },
    [storeSnooze, userId],
  );

  const join = useCallback(() => {
    storeJoin(userId);
  }, [storeJoin, userId]);

  const openChannel = useCallback(
    (workspaceId?: string) => {
      // TODO: Resolve the meeting channel from the backend when routing is server-backed.
      setLastAction("channel-opened");
      return workspaceId
        ? `/w/${workspaceId}/c/${MEETING_CHANNEL.slug}`
        : `/${MEETING_CHANNEL.slug}`;
    },
    [setLastAction],
  );

  const markMentionsAsRead = useCallback(() => {
    storeMarkMentionsAsRead(userId);
  }, [storeMarkMentionsAsRead, userId]);

  const accessWithState: MeetingAccess =
    (useLiveSource || access.isInvited) && meeting
      ? { isInvited: true, meeting, meetUrl: meeting.meetUrl }
      : { isInvited: false, meeting: null, meetUrl: undefined };

  const joinCall = useCallback(() => {
    storeJoin(userId);
    if (meeting?.meetUrl) {
      window.open(meeting.meetUrl, "_blank", "noopener,noreferrer");
    }
  }, [meeting, storeJoin, userId]);

  return {
    userId,
    previewUserId,
    setPreviewUserId,
    access: accessWithState,
    meeting,
    isInvited: useLiveSource ? Boolean(meeting) : access.isInvited,
    calendarConnected: calendarQuery.data?.connected ?? false,
    calendarLoading: calendarQuery.isLoading,
    isMuted: Boolean(meeting?.isMuted),
    isSnoozed,
    expanded,
    setExpanded,
    now: effectiveNow,
    unreadMention: unreadUserIds.includes(userId),
    lastAction,
    previewState,
    setPreview,
    snooze,
    mute,
    undoMute,
    unmute,
    toggleReminder,
    join,
    joinCall,
    openChannel,
    markMentionsAsRead,
  };
}
