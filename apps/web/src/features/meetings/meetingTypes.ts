export type MeetingUser = {
  id: string;
  name: string;
  initials: string;
};

export type MeetingStatus = "upcoming" | "in_progress" | "ended";

export type MeetingReminder = {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  timezone: "IST";
  attendees: MeetingUser[];
  invitedUserIds: string[];
  description: string;
  meetUrl: string;
  channelId: string;
  channelSlug: string;
  status: MeetingStatus;
  isMuted: boolean;
  snoozedUntil: Date | null;
  remindBeforeMinutes: number | null;
};

export type MeetingPreviewState =
  | "live"
  | "upcoming-far"
  | "upcoming-soon"
  | "in-progress"
  | "snoozed"
  | "muted"
  | "ended";
