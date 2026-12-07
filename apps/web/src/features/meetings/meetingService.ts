import type { CalendarEventDto } from "@empulz/shared";
import { getCalendarStatus, getUpcomingEvents } from "../../lib/calendar-api";
import { MEETING_CHANNEL } from "./meetingConfig";
import type { MeetingReminder, MeetingStatus, MeetingUser } from "./meetingTypes";

export const MEETING_MOCK_USERS: MeetingUser[] = [
  { id: "alex", name: "Alex Mercer", initials: "AM" },
  { id: "priya", name: "Priya Nair", initials: "PN" },
  { id: "elena", name: "Elena Rostova", initials: "ER" },
  { id: "jordan", name: "Jordan Blake", initials: "JB" },
];

export const MEETING_SWITCHABLE_USERS: MeetingUser[] = MEETING_MOCK_USERS.filter(
  (user) => user.id !== "jordan",
);

export const MEETING_INVITE_MESSAGE = {
  id: "meeting-invite-1",
  authorId: "jordan",
  authorName: "Jordan Blake",
  body: "@Alex Mercer @Priya Nair you're invited to Client Architecture Presentation at 11:00 AM IST. Please be available then.",
} as const;

function nextElevenInIst() {
  const now = Date.now();
  const istNow = new Date(now + 330 * 60_000);
  let startAt = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate(), 5, 30);

  if (startAt <= now) startAt += 24 * 60 * 60_000;
  return new Date(startAt);
}

const meetingStart = nextElevenInIst();
const invitedUsers = MEETING_MOCK_USERS.filter((user) => user.id === "alex" || user.id === "priya");

const mockMeeting: MeetingReminder = {
  id: "client-architecture-presentation",
  title: "Client Architecture Presentation",
  startsAt: meetingStart,
  endsAt: new Date(meetingStart.getTime() + 60 * 60_000),
  timezone: "IST",
  attendees: invitedUsers,
  invitedUserIds: ["alex", "priya"],
  description: "Reviewing Supabase schema & WebSocket scale test.",
  meetUrl: "https://meet.google.com/abc-defg-hij",
  channelId: MEETING_CHANNEL.id,
  channelSlug: MEETING_CHANNEL.slug,
  status: "upcoming",
  isMuted: false,
  snoozedUntil: null,
  remindBeforeMinutes: null,
};

export function getMockMeetingSource(): MeetingReminder {
  return mockMeeting;
}

export function getMeetingUser(userId: string): MeetingUser {
  return MEETING_MOCK_USERS.find((user) => user.id === userId) ?? MEETING_MOCK_USERS[0]!;
}

/**
 * Maps an authenticated Empulz user to a mock meeting participant ID when no dev override is active.
 */
export function resolveMeetingUserId(
  authUser: { id?: string; displayName?: string; email?: string } | null | undefined,
  previewUserId: string | null,
): string {
  if (previewUserId) return previewUserId;
  if (!authUser) return "guest";

  const normalizedName = authUser.displayName?.trim().toLowerCase() ?? "";
  const matched = MEETING_MOCK_USERS.find(
    (user) => user.name.toLowerCase() === normalizedName || user.id === authUser.id,
  );
  if (matched) return matched.id;

  return authUser.id ?? "guest";
}

export type MeetingAccess =
  | { isInvited: true; meeting: MeetingReminder; meetUrl: string }
  | { isInvited: false; meeting: null; meetUrl: undefined };

export function getMeetingAccess(userId: string): MeetingAccess {
  const source = getMockMeetingSource();

  if (!source.invitedUserIds.includes(userId)) {
    return { isInvited: false, meeting: null, meetUrl: undefined };
  }

  // TODO: Replace this mock schedule with calendar data and invitation records.
  // TODO: Enforce invite checks server-side; this client gate is prototype-only.
  return {
    isInvited: true,
    meeting: {
      ...source,
      attendees: [...source.attendees],
      invitedUserIds: [...source.invitedUserIds],
    },
    meetUrl: source.meetUrl,
  };
}

const CONFERENCE_URL_REGEX =
  /https:\/\/(?:meet\.google\.com\/[a-z0-9-]+|[a-z0-9.-]*zoom\.us\/j\/[^\s"<>]+|teams\.microsoft\.com\/l\/meetup-join\/[^\s"<>]+)/i;

export interface ConferenceEventLike {
  meetingLink?: string | null;
  hangoutLink?: string | null;
  conferenceData?: { entryPoints?: Array<{ uri?: string }> } | null;
  location?: string | null;
  description?: string | null;
}

/**
 * Extracts a Google Meet, Zoom, or Microsoft Teams URL from calendar event fields.
 */
export function extractConferenceUrl(event: ConferenceEventLike): string | null {
  if (event.meetingLink && CONFERENCE_URL_REGEX.test(event.meetingLink)) {
    return event.meetingLink.match(CONFERENCE_URL_REGEX)?.[0] ?? event.meetingLink;
  }
  if (event.hangoutLink && CONFERENCE_URL_REGEX.test(event.hangoutLink)) {
    return event.hangoutLink.match(CONFERENCE_URL_REGEX)?.[0] ?? event.hangoutLink;
  }
  const entryUri = event.conferenceData?.entryPoints?.find((e) =>
    Boolean(e.uri && CONFERENCE_URL_REGEX.test(e.uri)),
  )?.uri;
  if (entryUri) return entryUri;

  for (const field of [event.location, event.description]) {
    if (!field) continue;
    const match = field.match(CONFERENCE_URL_REGEX);
    if (match?.[0]) return match[0];
  }
  return event.meetingLink ?? null;
}

export interface LiveCalendarState {
  connected: boolean;
  events: CalendarEventDto[];
}

/**
 * Fetches Google Calendar connection status and synced events, gracefully handling
 * disconnected (`404` or `connected: false`) or unavailable states.
 */
export async function fetchLiveCalendarState(): Promise<LiveCalendarState> {
  try {
    const status = await getCalendarStatus();
    if (!status?.connected) {
      return { connected: false, events: [] };
    }
    const events = await getUpcomingEvents();
    return { connected: true, events: Array.isArray(events) ? events : [] };
  } catch {
    return { connected: false, events: [] };
  }
}

function initialsFromName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]}${parts[parts.length - 1]![0]}`.toUpperCase();
}

/**
 * Maps a Migration 0037 `CalendarEventDto` to the `MeetingReminder` view model.
 */
export function mapCalendarEventToMeeting(
  event: CalendarEventDto,
  nowMs: number = Date.now(),
): MeetingReminder {
  const startsAt = new Date(event.startTime);
  const endsAt = new Date(event.endTime);
  const status: MeetingStatus =
    nowMs >= endsAt.getTime() ? "ended" : nowMs >= startsAt.getTime() ? "in_progress" : "upcoming";

  const attendees: MeetingUser[] = (event.attendees ?? []).map((att, idx) => {
    const name = att.displayName?.trim() || att.email?.trim() || `Guest ${idx + 1}`;
    return {
      id: att.email ?? `att-${idx}`,
      name,
      initials: initialsFromName(name),
    };
  });

  return {
    id: event.id,
    title: event.summary || "Untitled Meeting",
    startsAt,
    endsAt,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    attendees,
    invitedUserIds: attendees.map((a) => a.id),
    description: event.description ?? "",
    meetUrl: extractConferenceUrl(event) ?? "",
    channelId: MEETING_CHANNEL.id,
    channelSlug: MEETING_CHANNEL.slug,
    status,
    isMuted: false,
    snoozedUntil: null,
    remindBeforeMinutes: null,
  };
}

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

/**
 * Selects the next non-cancelled event starting within the next 24 hours that has not yet ended.
 */
export function selectNextUpcomingMeeting(
  events: CalendarEventDto[],
  nowMs: number = Date.now(),
): MeetingReminder | null {
  const horizon = nowMs + TWENTY_FOUR_HOURS_MS;
  const candidates = events
    .filter((ev) => ev.status !== "cancelled")
    .map((ev) => mapCalendarEventToMeeting(ev, nowMs))
    .filter((m) => m.endsAt.getTime() > nowMs && m.startsAt.getTime() <= horizon)
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());

  return candidates[0] ?? null;
}
