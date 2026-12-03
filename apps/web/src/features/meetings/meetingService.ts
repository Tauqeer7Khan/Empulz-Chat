import { MEETING_CHANNEL } from "./meetingConfig";
import type { MeetingReminder, MeetingUser } from "./meetingTypes";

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
  let startAt = Date.UTC(
    istNow.getUTCFullYear(),
    istNow.getUTCMonth(),
    istNow.getUTCDate(),
    5,
    30,
  );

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
