import type { WsMemberEvictionReason, WsReadUpdatedFrame } from "@empulz/shared";
import type { ValkeyDependency } from "../app.js";

export type WorkspaceEventType =
  | "message.created"
  | "message.updated"
  | "message.deleted"
  | "message.unfurl"
  | "message.thread_reply"
  | "message.pinned"
  | "message.unpinned"
  | "reaction.added"
  | "reaction.removed"
  | "typing.started"
  | "presence.changed"
  | "member.status_updated"
  | "member.timeout_updated"
  | "workspace.member_added"
  | "channel.created"
  | "channel.updated"
  | "channel.archived"
  | "channel.unarchived"
  | "channel.member_joined"
  | "channel.member_left"
  | "channel.member_removed"
  | "category.created"
  | "category.updated"
  | "category.deleted"
  | "role_request.created"
  | "role_request.reviewed"
  | "poll.updated"
  | "canvas.updated"
  | "channel.brief_updated";

export interface WorkspaceEvent<T = unknown> {
  v: 1;
  type: WorkspaceEventType;
  workspaceId: string;
  channelId?: string;
  ts: string;
  data: T;
}

export interface EventLogger {
  error: (obj: unknown, msg: string) => void;
}

export function workspaceEventChannel(workspaceId: string): string {
  return `evt:workspace:${workspaceId}`;
}

export const CTRL_MEMBERSHIP_CHANNEL = "ctrl:membership";
export const CTRL_SESSION_CHANNEL = "ctrl:session";
export const CTRL_USER_CHANNEL = "ctrl:user";

export type ControlMembershipEvent =
  | { type: "channel.member_added"; workspaceId: string; channelId: string; userId: string }
  | { type: "channel.member_removed"; workspaceId: string; channelId: string; userId: string }
  | { type: "member.removed"; workspaceId: string; userId: string }
  | {
      type: "member.evicted";
      workspaceId: string;
      userId: string;
      channelId?: string;
      reason: WsMemberEvictionReason;
    }
  | {
      type: "channel.access_updated";
      workspaceId: string;
      userId: string;
      channelId: string;
      allowed: boolean;
    }
  | {
      type: "member.timeout_updated";
      workspaceId: string;
      userId: string;
      timeoutUntil: string | null;
    };

export interface ControlSessionEvent {
  type: "session.revoked";
  sessionId: string;
  userId: string;
}

export interface WsReminderDueControlEvent {
  type: "notification.reminder_due";
  workspaceId: string;
  userId: string;
  channelId: string;
  messageId: string;
  reminderId: string;
}

export interface WsKeywordAlertControlEvent {
  type: "notification.keyword_alert";
  workspaceId: string;
  userId: string;
  channelId: string;
  messageId: string;
  keyword: string;
  silent?: boolean;
}

export interface WsCalendarReminderControlEvent {
  type: "calendar.reminder";
  userId: string;
  eventId: string;
  summary: string;
  startTime: string;
  durationMinutes: number;
  meetingLink: string | null;
  message: string;
  silent: boolean;
}

export interface WsCalendarDigestControlEvent {
  type: "calendar.daily_digest";
  userId: string;
  date: string;
  timezone: string;
  summaryText: string;
  totalEvents: number;
}

export type ControlUserEvent =
  | WsReadUpdatedFrame
  | WsReminderDueControlEvent
  | WsKeywordAlertControlEvent
  | WsCalendarReminderControlEvent
  | WsCalendarDigestControlEvent;

export async function publishControlEvent(
  valkey: Pick<ValkeyDependency, "publish">,
  channel: typeof CTRL_MEMBERSHIP_CHANNEL | typeof CTRL_SESSION_CHANNEL | typeof CTRL_USER_CHANNEL,
  payload: ControlMembershipEvent | ControlSessionEvent | ControlUserEvent,
  logger?: EventLogger,
): Promise<boolean> {
  try {
    await valkey.publish?.(channel, JSON.stringify(payload));
    return true;
  } catch (err) {
    logger?.error({ err, channel, type: payload.type }, "Failed to publish control event");
    return false;
  }
}

/**
 * Publishes a workspace event to Valkey AFTER the DB transaction has committed.
 * Best-effort: logs and continues on publish failure so persisted writes succeed
 * (clients recover via GET /messages?after=).
 */
export async function publishWorkspaceEvent<T = unknown>(
  valkey: Pick<ValkeyDependency, "publish">,
  event: Omit<WorkspaceEvent<T>, "v" | "ts"> & { ts?: string },
  logger?: EventLogger,
): Promise<boolean> {
  const channel = workspaceEventChannel(event.workspaceId);
  const payload: WorkspaceEvent<T> = {
    v: 1,
    type: event.type,
    workspaceId: event.workspaceId,
    ...(event.channelId !== undefined ? { channelId: event.channelId } : {}),
    ts: event.ts ?? new Date().toISOString(),
    data: event.data,
  };

  try {
    await valkey.publish?.(channel, JSON.stringify(payload));
    return true;
  } catch (err) {
    logger?.error({ err, channel, type: event.type }, "Failed to publish workspace event");
    return false;
  }
}
