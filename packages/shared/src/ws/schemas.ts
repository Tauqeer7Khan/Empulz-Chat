import { z } from "zod";
import type { WsMemberStatusUpdatedFrame, WsMessageUnfurlFrame } from "../integrations/schemas.js";

export const WS_PROTOCOL_VERSION = 1 as const;
export const WS_MAX_PAYLOAD_BYTES = 16 * 1024; // 16 KB
export const WS_MAX_WORKSPACES_PER_SOCKET = 5;
export const WS_MAX_SOCKETS_PER_USER = 5;
export const WS_MAX_INVALID_FRAMES = 3;
export const WS_RATE_LIMIT_FRAMES = 30;
export const WS_RATE_LIMIT_WINDOW_MS = 10_000;
export const WS_AUTH_TIMEOUT_MS = 5_000;
export const WS_HEARTBEAT_INTERVAL_MS = 15_000;
export const WS_MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MB
export const WS_TYPING_THROTTLE_MS = 3_000;
export const WS_PRESENCE_TTL_MS = 45_000;
export const WS_PRESENCE_KEY_EXPIRE_SECONDS = 120;
export const WS_PRESENCE_GRACE_MS = 5_000;
export const WS_PRESENCE_SNAPSHOT_LIMIT = 500;

export const WS_CLOSE_CODES = {
  GOING_AWAY: 1001,
  MESSAGE_TOO_BIG: 1009,
  INVALID_FRAMES: 4400,
  AUTH_FAILED: 4401,
  WORKSPACE_REMOVED: 4403,
  BACKPRESSURE: 4408,
  SOCKET_LIMIT: 4409,
  RATE_LIMITED: 4429,
} as const;

export const wsClientAuthFrameSchema = z
  .object({
    v: z.literal(WS_PROTOCOL_VERSION).optional(),
    type: z.literal("auth"),
    ticket: z.string().min(1, "Ticket is required"),
  })
  .strict();

export const wsClientSubscribeFrameSchema = z
  .object({
    v: z.literal(WS_PROTOCOL_VERSION).optional(),
    type: z.literal("subscribe"),
    workspaceId: z.string().uuid("Invalid workspaceId"),
  })
  .strict();

export const wsClientUnsubscribeFrameSchema = z
  .object({
    v: z.literal(WS_PROTOCOL_VERSION).optional(),
    type: z.literal("unsubscribe"),
    workspaceId: z.string().uuid("Invalid workspaceId"),
  })
  .strict();

export const wsClientPingFrameSchema = z
  .object({
    v: z.literal(WS_PROTOCOL_VERSION).optional(),
    type: z.literal("ping"),
  })
  .strict();

export const wsClientTypingFrameSchema = z
  .object({
    v: z.literal(WS_PROTOCOL_VERSION).optional(),
    type: z.literal("typing"),
    workspaceId: z.string().uuid("Invalid workspaceId"),
    channelId: z.string().uuid("Invalid channelId"),
  })
  .strict();

export const wsClientFrameSchema = z.discriminatedUnion("type", [
  wsClientAuthFrameSchema,
  wsClientSubscribeFrameSchema,
  wsClientUnsubscribeFrameSchema,
  wsClientPingFrameSchema,
  wsClientTypingFrameSchema,
]);

export type WsClientFrame = z.infer<typeof wsClientFrameSchema>;

export interface WsAuthedFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "authed";
  userId: string;
  sessionId: string;
}

export interface WsSubscribedFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "subscribed";
  workspaceId: string;
}

export interface WsUnsubscribedFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "unsubscribed";
  workspaceId: string;
}

export interface WsErrorFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "error";
  code: string;
  message: string;
}

export interface WsPongFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "pong";
}

export interface WsReadUpdatedFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "read.updated";
  userId: string;
  workspaceId: string;
  channelId: string;
  lastReadMessageId: string | null;
  hasUnread?: boolean;
  mentionCount: number;
}

export interface WsTypingStartedFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "typing.started";
  workspaceId: string;
  channelId: string;
  ts: string;
  data: { userId: string };
}

export interface WsPresenceChangedFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "presence.changed";
  workspaceId: string;
  ts: string;
  data: { userId: string; online: boolean };
}

export interface WsEventFrame<T = unknown> {
  v: typeof WS_PROTOCOL_VERSION;
  type:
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
    | "workspace.member_added"
    | "channel.created"
    | "channel.updated"
    | "channel.archived"
    | "channel.unarchived"
    | "channel.member_added"
    | "channel.member_joined"
    | "channel.member_left"
    | "channel.member_removed"
    | "category.created"
    | "category.updated"
    | "category.deleted"
    | "role_request.created"
    | "role_request.reviewed"
    | "notification.reminder_due"
    | "notification.keyword_alert"
    | "poll.updated"
    | "canvas.updated"
    | "channel.brief_updated";
  workspaceId: string;
  channelId?: string;
  ts: string;
  data: T;
}

export type WsMemberEvictionReason = "kicked" | "banned" | "permissions_revoked" | "role_removed";

export interface WsMemberEvictedFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "member.evicted";
  workspaceId: string;
  channelId?: string;
  reason: WsMemberEvictionReason;
}

export interface WsChannelAccessUpdatedFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "channel.access_updated";
  workspaceId: string;
  channelId: string;
  allowed: boolean;
}

export interface WsCanvasUpdatedFrame {
  v: typeof WS_PROTOCOL_VERSION;
  type: "canvas.updated";
  workspaceId: string;
  channelId: string;
  version: number;
  lastEditedByUserId: string;
  updatedAt: string;
}

export type WsServerFrame =
  | WsAuthedFrame
  | WsSubscribedFrame
  | WsUnsubscribedFrame
  | WsErrorFrame
  | WsPongFrame
  | WsReadUpdatedFrame
  | WsTypingStartedFrame
  | WsPresenceChangedFrame
  | WsMemberStatusUpdatedFrame
  | WsMessageUnfurlFrame
  | WsMemberEvictedFrame
  | WsChannelAccessUpdatedFrame
  | WsCanvasUpdatedFrame
  | WsEventFrame;
