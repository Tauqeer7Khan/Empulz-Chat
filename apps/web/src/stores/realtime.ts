import { create } from "zustand";
import type { PollDto } from "@empulz/shared";
import { apiClient, handleRefreshFailure, requestTokenRefresh } from "../lib/api-client";
import {
  applyServerEvent,
  applyThreadServerEvent,
  clearAllMessageCaches,
  clearWorkspaceMessageCaches,
  messageKeys,
  pinKeys,
  threadKeys,
  type ChannelMessageCache,
  type MessageDto,
  type ThreadCache,
} from "../lib/message-cache";
import { markChannelRead } from "../lib/messages-api";
import { onNetworkOnline, pingNetworkHealth, syncRealtimeStatusToNetwork } from "../lib/network";
import { clearOutbox, drainOutbox } from "../lib/outbox";
import { queryClient } from "../lib/query-client";
import { RealtimeClient, type RealtimeIncomingFrame, type RealtimeStatus } from "../lib/realtime";
import {
  clearWorkspaceCache,
  workspaceKeys,
  type ChannelDto,
  type ChannelMemberDto,
  type WorkspaceMemberDto,
} from "../lib/workspace-api";
import { useAuthStore } from "./auth";
import { useUiStore } from "./ui";

export const TYPING_EXPIRE_MS = 4_500;
const READ_DEBOUNCE_MS = 250;

export interface CanvasRealtimeEvent {
  version: number;
  lastEditedByUserId: string;
  updatedAt: string;
}

export interface RealtimeStoreState {
  status: RealtimeStatus;
  reconnectSeq: number;
  typingByChannel: Record<string, string[]>;
  presenceByWorkspace: Record<string, Record<string, boolean>>;
  canvasEventsByChannel: Record<string, CanvasRealtimeEvent>;
}

export const useRealtimeStore = create<RealtimeStoreState>(() => ({
  status: "idle",
  reconnectSeq: 0,
  typingByChannel: {},
  presenceByWorkspace: {},
  canvasEventsByChannel: {},
}));

type NavigatorFn = (to: string, options?: { replace?: boolean }) => void;

let appNavigator: NavigatorFn | null = null;
let activeChannelContext: { workspaceId: string; channelId: string } | null = null;
let activeChannelPinnedAtBottom = true;

const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingReadState = new Map<
  string,
  {
    workspaceId: string;
    channelId: string;
    messageId: string;
    timer: ReturnType<typeof setTimeout>;
  }
>();

export function channelTypingKey(workspaceId: string, channelId: string): string {
  return `${workspaceId}:${channelId}`;
}

export function setRealtimeNavigator(fn: NavigatorFn | null): void {
  appNavigator = fn;
}

export function setActiveChannelContext(workspaceId: string, channelId: string): void {
  activeChannelContext = { workspaceId, channelId };
}

export function clearActiveChannelContext(channelId: string): void {
  if (activeChannelContext?.channelId === channelId) {
    activeChannelContext = null;
  }
}

export function setActiveChannelPinnedAtBottom(pinned: boolean): void {
  activeChannelPinnedAtBottom = pinned;
}

export function setWorkspacePresenceSnapshot(workspaceId: string, onlineUserIds: string[]): void {
  const nextMap: Record<string, boolean> = {};
  for (const uid of onlineUserIds) {
    nextMap[uid] = true;
  }
  useRealtimeStore.setState((s) => ({
    presenceByWorkspace: {
      ...s.presenceByWorkspace,
      [workspaceId]: nextMap,
    },
  }));
}

export function clearTypingUser(workspaceId: string, channelId: string, userId: string): void {
  const key = channelTypingKey(workspaceId, channelId);
  const timerKey = `${key}:${userId}`;
  const existingTimer = typingTimers.get(timerKey);
  if (existingTimer !== undefined) {
    clearTimeout(existingTimer);
    typingTimers.delete(timerKey);
  }

  useRealtimeStore.setState((s) => {
    const current = s.typingByChannel[key];
    if (!current || !current.includes(userId)) return s;
    const filtered = current.filter((id) => id !== userId);
    const nextMap = { ...s.typingByChannel };
    if (filtered.length === 0) {
      delete nextMap[key];
    } else {
      nextMap[key] = filtered;
    }
    return { typingByChannel: nextMap };
  });
}

function recordTypingStarted(workspaceId: string, channelId: string, userId: string): void {
  const currentUserId = useAuthStore.getState().user?.id ?? "";
  if (!userId || userId === currentUserId) return;

  const key = channelTypingKey(workspaceId, channelId);
  const timerKey = `${key}:${userId}`;
  const existingTimer = typingTimers.get(timerKey);
  if (existingTimer !== undefined) {
    clearTimeout(existingTimer);
  }

  typingTimers.set(
    timerKey,
    setTimeout(() => {
      typingTimers.delete(timerKey);
      clearTypingUser(workspaceId, channelId, userId);
    }, TYPING_EXPIRE_MS),
  );

  useRealtimeStore.setState((s) => {
    const current = s.typingByChannel[key] ?? [];
    if (current.includes(userId)) return s;
    return {
      typingByChannel: {
        ...s.typingByChannel,
        [key]: [...current, userId],
      },
    };
  });
}

export function applyChannelUnreadUpdate(
  workspaceId: string,
  channelId: string,
  msg: MessageDto,
  currentUserId: string,
): void {
  const isDirectMention = Array.isArray(msg.mentions) && msg.mentions.includes(currentUserId);
  const specials = Array.isArray(msg.specialMentions) ? msg.specialMentions : [];
  const isBroadcastAll = specials.includes("channel") || specials.includes("everyone");
  const isCurrentUserOnline =
    useRealtimeStore.getState().presenceByWorkspace[workspaceId]?.[currentUserId] ?? true;
  const isHereBroadcast = specials.includes("here") && isCurrentUserOnline;
  const hasMention = isDirectMention || isBroadcastAll || isHereBroadcast;
  queryClient.setQueryData<ChannelDto[]>(workspaceKeys.channels(workspaceId), (prev) => {
    if (!prev) return prev;
    return prev.map((ch) => {
      if (ch.id !== channelId) return ch;
      const nextLastMessageId =
        !ch.lastMessageId || msg.id > ch.lastMessageId ? msg.id : ch.lastMessageId;
      const nextMentionCount = hasMention
        ? Math.min(100, (ch.mentionCount ?? 0) + 1)
        : (ch.mentionCount ?? 0);
      return {
        ...ch,
        lastMessageId: nextLastMessageId,
        lastMessageAt: msg.createdAt,
        hasUnread: true,
        mentionCount: nextMentionCount,
      };
    });
  });
}

export function applyChannelReadState(
  workspaceId: string,
  channelId: string,
  patch: {
    lastReadMessageId?: string | null;
    hasUnread?: boolean;
    mentionCount?: number;
    allowRewind?: boolean;
  },
): void {
  queryClient.setQueryData<ChannelDto[]>(workspaceKeys.channels(workspaceId), (prev) => {
    if (!prev) return prev;
    return prev.map((ch) => {
      if (ch.id !== channelId) return ch;
      const nextLastReadId = patch.allowRewind
        ? (patch.lastReadMessageId ?? null)
        : patch.lastReadMessageId &&
            (!ch.lastReadMessageId || patch.lastReadMessageId > ch.lastReadMessageId)
          ? patch.lastReadMessageId
          : ch.lastReadMessageId;
      const nextHasUnread =
        typeof patch.hasUnread === "boolean"
          ? patch.hasUnread
          : Boolean(ch.lastMessageId && (!nextLastReadId || ch.lastMessageId > nextLastReadId));
      const nextMentionCount =
        typeof patch.mentionCount === "number" ? patch.mentionCount : (ch.mentionCount ?? 0);
      return {
        ...ch,
        lastReadMessageId: nextLastReadId,
        hasUnread: nextHasUnread,
        mentionCount: nextMentionCount,
      };
    });
  });
}

/**
 * Coalesces rapid read-pointer advancements into a single forward-only POST /read
 * and clears unread badges optimistically in the channels cache.
 */
export function scheduleMarkChannelRead(
  workspaceId: string,
  channelId: string,
  messageId: string,
  immediate = false,
): void {
  const key = `${workspaceId}:${channelId}`;
  const existing = pendingReadState.get(key);
  const nextMessageId = existing && existing.messageId > messageId ? existing.messageId : messageId;

  applyChannelReadState(workspaceId, channelId, {
    lastReadMessageId: nextMessageId,
    hasUnread: false,
    mentionCount: 0,
  });

  if (existing) {
    clearTimeout(existing.timer);
    pendingReadState.delete(key);
  }

  const flush = async (targetMsgId: string) => {
    pendingReadState.delete(key);
    try {
      const res = await markChannelRead(workspaceId, channelId, targetMsgId);
      applyChannelReadState(workspaceId, channelId, {
        lastReadMessageId: res.lastReadMessageId,
        mentionCount: res.mentionCount,
      });
    } catch {
      // Ignore transient mark-read failures; next channel view/message retries cleanly
    }
  };

  if (immediate) {
    void flush(nextMessageId);
    return;
  }

  const timer = setTimeout(() => {
    void flush(nextMessageId);
  }, READ_DEBOUNCE_MS);

  pendingReadState.set(key, {
    workspaceId,
    channelId,
    messageId: nextMessageId,
    timer,
  });
}

const MESSAGE_EVENT_TYPES = new Set([
  "message.created",
  "message.updated",
  "message.deleted",
  "message.unfurl",
  "message.thread_reply",
  "message.pinned",
  "message.unpinned",
  "reaction.added",
  "reaction.removed",
]);

export function handleRealtimeFrame(frame: RealtimeIncomingFrame): void {
  if (frame.type === "error" && frame.code === "removed") {
    if (frame.workspaceId) {
      clearWorkspaceCache(frame.workspaceId);
      clearWorkspaceMessageCaches(queryClient, frame.workspaceId);
    }
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
    useUiStore.getState().showToast("You were removed from this workspace.", "error");
    appNavigator?.("/", { replace: true });
    return;
  }

  if (frame.type === "member.evicted" && frame.workspaceId && !frame.channelId) {
    clearWorkspaceCache(frame.workspaceId);
    clearWorkspaceMessageCaches(queryClient, frame.workspaceId);
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
    useUiStore.getState().showToast("You were removed from this workspace.", "error");
    appNavigator?.("/", { replace: true });
    return;
  }

  if (
    ((frame.type === "channel.access_updated" &&
      (frame as RealtimeIncomingFrame & { allowed?: boolean }).allowed === false) ||
      (frame.type === "member.evicted" && Boolean(frame.channelId))) &&
    frame.workspaceId &&
    frame.channelId
  ) {
    const { workspaceId, channelId } = frame;
    const remainingChannels = queryClient.setQueryData<ChannelDto[]>(
      workspaceKeys.channels(workspaceId),
      (prev) => (Array.isArray(prev) ? prev.filter((ch) => ch.id !== channelId) : prev),
    );
    queryClient.removeQueries({ queryKey: messageKeys.channel(workspaceId, channelId) });

    if (
      activeChannelContext &&
      activeChannelContext.workspaceId === workspaceId &&
      activeChannelContext.channelId === channelId
    ) {
      const fallbackChannel =
        remainingChannels?.find(
          (ch) => ch.type !== "dm" && (ch.isDefault || ch.name === "general"),
        ) ?? remainingChannels?.[0];
      const targetPath = fallbackChannel
        ? `/w/${workspaceId}/c/${fallbackChannel.id}`
        : `/w/${workspaceId}`;
      useUiStore.getState().showToast("Your access to this channel was removed.", "error");
      appNavigator?.(targetPath, { replace: true });
    }
    return;
  }

  if (
    frame.type === "channel.access_updated" &&
    (frame as RealtimeIncomingFrame & { allowed?: boolean }).allowed === true &&
    frame.workspaceId
  ) {
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(frame.workspaceId) });
    return;
  }

  if (frame.type === "read.updated" && frame.workspaceId && frame.channelId) {
    const f = frame as RealtimeIncomingFrame & {
      lastReadMessageId?: string;
      hasUnread?: boolean;
      mentionCount?: number;
    };
    applyChannelReadState(frame.workspaceId, frame.channelId, {
      lastReadMessageId: f.lastReadMessageId,
      hasUnread: f.hasUnread,
      mentionCount: typeof f.mentionCount === "number" ? f.mentionCount : 0,
      allowRewind: typeof f.hasUnread === "boolean" ? f.hasUnread : false,
    });
    return;
  }

  if (frame.type === "typing.started" && frame.workspaceId && frame.channelId) {
    const payload = frame.data as { userId?: string } | undefined;
    if (payload?.userId) {
      recordTypingStarted(frame.workspaceId, frame.channelId, payload.userId);
    }
    return;
  }

  if (frame.type === "presence.changed" && frame.workspaceId) {
    const payload = frame.data as { userId?: string; online?: boolean } | undefined;
    if (payload?.userId && typeof payload.online === "boolean") {
      useRealtimeStore.setState((s) => ({
        presenceByWorkspace: {
          ...s.presenceByWorkspace,
          [frame.workspaceId!]: {
            ...(s.presenceByWorkspace[frame.workspaceId!] ?? {}),
            [payload.userId!]: payload.online!,
          },
        },
      }));
    }
    return;
  }

  if (frame.type === "member.status_updated" && frame.workspaceId) {
    const payload = frame.data as
      | {
          userId?: string;
          customStatusText?: string | null;
          customStatusEmoji?: string | null;
          customStatusExpiresAt?: string | null;
        }
      | undefined;
    if (payload?.userId) {
      queryClient.setQueryData<WorkspaceMemberDto[]>(
        workspaceKeys.members(frame.workspaceId),
        (prev) => {
          if (!prev) return prev;
          return prev.map((m) =>
            m.id === payload.userId
              ? {
                  ...m,
                  customStatusText: payload.customStatusText ?? null,
                  customStatusEmoji: payload.customStatusEmoji ?? null,
                  customStatusExpiresAt: payload.customStatusExpiresAt ?? null,
                }
              : m,
          );
        },
      );

      queryClient.setQueriesData<ChannelMemberDto[]>(
        {
          queryKey: ["workspace", frame.workspaceId, "channel"],
          predicate: (q) => q.queryKey[4] === "members",
        },
        (prev) => {
          if (!Array.isArray(prev)) return prev;
          return prev.map((cm) =>
            cm.userId === payload.userId
              ? {
                  ...cm,
                  customStatusText: payload.customStatusText ?? null,
                  customStatusEmoji: payload.customStatusEmoji ?? null,
                  customStatusExpiresAt: payload.customStatusExpiresAt ?? null,
                }
              : cm,
          );
        },
      );
    }
    return;
  }

  if (frame.type === "workspace.member_added" && frame.workspaceId) {
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.members(frame.workspaceId) });
    return;
  }

  if (
    (frame.type === "category.created" ||
      frame.type === "category.updated" ||
      frame.type === "category.deleted") &&
    frame.workspaceId
  ) {
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.categories(frame.workspaceId) });
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(frame.workspaceId) });
    return;
  }

  if (
    (frame.type === "role_request.created" || frame.type === "role_request.reviewed") &&
    frame.workspaceId
  ) {
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.roleRequests(frame.workspaceId) });
    return;
  }

  if (frame.type === "poll.updated" && frame.workspaceId && frame.channelId) {
    const payload = frame.data as
      | {
          pollId?: string;
          messageId?: string;
          poll?: PollDto;
        }
      | undefined;
    if (payload?.poll) {
      const updatedPoll = payload.poll;
      queryClient.setQueryData<ChannelMessageCache>(
        messageKeys.channel(frame.workspaceId, frame.channelId),
        (prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            messages: prev.messages.map((m) =>
              m.id === updatedPoll.messageId || m.poll?.id === updatedPoll.id
                ? {
                    ...m,
                    poll: {
                      ...updatedPoll,
                      userVotes: m.poll?.userVotes ?? updatedPoll.userVotes,
                    },
                  }
                : m,
            ),
          };
        },
      );
    }
    return;
  }

  if (frame.type === "channel.updated" && frame.workspaceId && frame.channelId) {
    const payload = frame.data as { channel?: Partial<ChannelDto> } | undefined;
    if (payload?.channel) {
      queryClient.setQueryData<ChannelDto[]>(workspaceKeys.channels(frame.workspaceId), (prev) => {
        if (!Array.isArray(prev)) return prev;
        return prev.map((ch) =>
          ch.id === frame.channelId ? ({ ...ch, ...payload.channel } as ChannelDto) : ch,
        );
      });
      queryClient.setQueryData<{ channel: ChannelDto }>(
        workspaceKeys.channelDetail(frame.workspaceId, frame.channelId),
        (prev) =>
          prev?.channel ? { channel: { ...prev.channel, ...payload.channel } as ChannelDto } : prev,
      );
    } else {
      void queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(frame.workspaceId) });
    }
    return;
  }

  if (frame.type === "channel.archived" && frame.workspaceId && frame.channelId) {
    const payload = frame.data as
      { archivedAt?: string | null; archivedBy?: string | null } | undefined;
    const archivedAt = payload?.archivedAt ?? new Date().toISOString();
    const archivedBy = payload?.archivedBy ?? null;
    queryClient.setQueryData<ChannelDto[]>(workspaceKeys.channels(frame.workspaceId), (prev) => {
      if (!Array.isArray(prev)) return prev;
      return prev.map((ch) =>
        ch.id === frame.channelId && ch.type !== "dm" ? { ...ch, archivedAt, archivedBy } : ch,
      );
    });
    queryClient.setQueryData<{ channel: ChannelDto }>(
      workspaceKeys.channelDetail(frame.workspaceId, frame.channelId),
      (prev) =>
        prev?.channel && prev.channel.type !== "dm"
          ? { channel: { ...prev.channel, archivedAt, archivedBy } }
          : prev,
    );
    return;
  }

  if (frame.type === "channel.unarchived" && frame.workspaceId && frame.channelId) {
    const payload = frame.data as { channel?: Partial<ChannelDto> } | undefined;
    queryClient.setQueryData<ChannelDto[]>(workspaceKeys.channels(frame.workspaceId), (prev) => {
      if (!Array.isArray(prev)) return prev;
      return prev.map((ch) =>
        ch.id === frame.channelId && ch.type !== "dm"
          ? ({
              ...ch,
              ...(payload?.channel ?? {}),
              archivedAt: null,
              archivedBy: null,
            } as ChannelDto)
          : ch,
      );
    });
    queryClient.setQueryData<{ channel: ChannelDto }>(
      workspaceKeys.channelDetail(frame.workspaceId, frame.channelId),
      (prev) =>
        prev?.channel && prev.channel.type !== "dm"
          ? {
              channel: {
                ...prev.channel,
                ...(payload?.channel ?? {}),
                archivedAt: null,
                archivedBy: null,
              } as ChannelDto,
            }
          : prev,
    );
    return;
  }

  if (frame.type === "channel.member_removed" && frame.workspaceId && frame.channelId) {
    const payload = frame.data as { userId?: string } | undefined;
    void queryClient.invalidateQueries({
      queryKey: workspaceKeys.channelMembers(frame.workspaceId, frame.channelId),
    });
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(frame.workspaceId) });
    if (payload?.userId && payload.userId === useAuthStore.getState().user?.id) {
      queryClient.setQueryData<ChannelDto[]>(workspaceKeys.channels(frame.workspaceId), (prev) => {
        if (!Array.isArray(prev)) return prev;
        return prev.map((ch) =>
          ch.id === frame.channelId && ch.type !== "dm" ? { ...ch, isMember: false } : ch,
        );
      });
      useUiStore.getState().showToast("You were removed from the channel", "error");
    }
    return;
  }

  if (frame.type === "notification.keyword_alert") {
    const payload = frame.data as { keyword?: string } | undefined;
    if (payload?.keyword) {
      useUiStore.getState().showToast(`Keyword alert: "${payload.keyword}"`);
    }
    return;
  }

  if (frame.type === "canvas.updated" && frame.workspaceId && frame.channelId) {
    const raw = (frame.data ?? frame) as {
      version?: number;
      lastEditedByUserId?: string;
      updatedAt?: string;
    };
    if (typeof raw.version === "number") {
      const key = `${frame.workspaceId}:${frame.channelId}`;
      useRealtimeStore.setState((s) => ({
        canvasEventsByChannel: {
          ...s.canvasEventsByChannel,
          [key]: {
            version: raw.version!,
            lastEditedByUserId: raw.lastEditedByUserId ?? "",
            updatedAt: raw.updatedAt ?? new Date().toISOString(),
          },
        },
      }));
    }
    return;
  }

  if (MESSAGE_EVENT_TYPES.has(frame.type) && frame.workspaceId && frame.channelId) {
    const key = messageKeys.channel(frame.workspaceId, frame.channelId);
    const currentUserId = useAuthStore.getState().user?.id ?? "";
    queryClient.setQueryData<ChannelMessageCache>(key, (prev) => {
      if (!prev) return prev;
      return applyServerEvent(prev, frame, currentUserId);
    });

    // Also update any active/cached thread drawer caches in this channel
    queryClient.setQueriesData<ThreadCache>(
      { queryKey: threadKeys.channel(frame.workspaceId, frame.channelId) },
      (prev) => applyThreadServerEvent(prev, frame, currentUserId),
    );

    if (frame.type === "message.pinned") {
      const payload = frame.data as { message?: MessageDto } | undefined;
      if (payload?.message) {
        const pinnedMsg = payload.message;
        queryClient.setQueryData<MessageDto[]>(
          pinKeys.channel(frame.workspaceId, frame.channelId),
          (prev) => {
            if (!Array.isArray(prev)) return [pinnedMsg];
            return [pinnedMsg, ...prev.filter((m) => m.id !== pinnedMsg.id)];
          },
        );
      } else {
        void queryClient.invalidateQueries({
          queryKey: pinKeys.channel(frame.workspaceId, frame.channelId),
        });
      }
    }

    if (frame.type === "message.unpinned") {
      const payload = frame.data as { messageId?: string } | undefined;
      if (payload?.messageId) {
        queryClient.setQueryData<MessageDto[]>(
          pinKeys.channel(frame.workspaceId, frame.channelId),
          (prev) => (Array.isArray(prev) ? prev.filter((m) => m.id !== payload.messageId) : prev),
        );
      } else {
        void queryClient.invalidateQueries({
          queryKey: pinKeys.channel(frame.workspaceId, frame.channelId),
        });
      }
    }

    if (frame.type === "message.deleted") {
      const deleted = frame.data as { id?: string } | undefined;
      if (deleted?.id) {
        queryClient.setQueryData<MessageDto[]>(
          pinKeys.channel(frame.workspaceId, frame.channelId),
          (prev) => (Array.isArray(prev) ? prev.filter((m) => m.id !== deleted.id) : prev),
        );
      }
    }

    if (frame.type === "message.created") {
      const msg = frame.data as MessageDto | undefined;
      if (msg?.authorId) {
        clearTypingUser(frame.workspaceId, frame.channelId, msg.authorId);
      }

      if (msg && !msg.parentId && msg.kind === "user" && msg.authorId !== currentUserId) {
        const isTabVisible =
          typeof document === "undefined" || document.visibilityState === "visible";
        const isViewingLiveBottom =
          activeChannelContext?.workspaceId === frame.workspaceId &&
          activeChannelContext?.channelId === frame.channelId &&
          isTabVisible &&
          activeChannelPinnedAtBottom;

        if (isViewingLiveBottom) {
          scheduleMarkChannelRead(frame.workspaceId, frame.channelId, msg.id);
        } else {
          applyChannelUnreadUpdate(frame.workspaceId, frame.channelId, msg, currentUserId);
        }
      }
    }
  }
}

export const realtimeClient = new RealtimeClient({
  fetchTicket: async () => {
    const res = await apiClient<{ ticket: string }>("/auth/ws-ticket", { method: "POST" });
    return res.ticket;
  },
  refreshAuth: requestTokenRefresh,
  isDev: import.meta.env.DEV,
  onStatusChange: (status) => {
    useRealtimeStore.setState({ status });
    syncRealtimeStatusToNetwork(status);
  },
  onAuthed: ({ isReconnect }) => {
    if (isReconnect) {
      useRealtimeStore.setState((s) => ({ reconnectSeq: s.reconnectSeq + 1 }));
      for (const wsId of realtimeClient.getDesiredWorkspaces()) {
        void queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(wsId) });
        void queryClient.invalidateQueries({ queryKey: workspaceKeys.presence(wsId) });
      }
      void drainOutbox();
    }
  },
  onFrame: handleRealtimeFrame,
  onWorkspaceRevoked: () => {
    clearAllMessageCaches(queryClient);
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
    useUiStore.getState().showToast("Workspace is unavailable or access was removed", "error");
    appNavigator?.("/", { replace: true });
  },
  onLogout: () => {
    disconnectRealtime();
    clearAllMessageCaches(queryClient);
    queryClient.clear();
    handleRefreshFailure();
  },
});

export function connectRealtime(): void {
  void realtimeClient.connect();
}

export function disconnectRealtime(): void {
  realtimeClient.disconnect();
  clearOutbox();
  syncRealtimeStatusToNetwork("idle");
  for (const timer of typingTimers.values()) {
    clearTimeout(timer);
  }
  typingTimers.clear();
  for (const pending of pendingReadState.values()) {
    clearTimeout(pending.timer);
  }
  pendingReadState.clear();
  activeChannelContext = null;
  useRealtimeStore.setState({
    status: "idle",
    reconnectSeq: 0,
    typingByChannel: {},
    presenceByWorkspace: {},
  });
}

export function subscribeRealtimeWorkspace(workspaceId: string): void {
  realtimeClient.subscribeWorkspace(workspaceId);
}

export function unsubscribeRealtimeWorkspace(workspaceId: string): void {
  realtimeClient.unsubscribeWorkspace(workspaceId);
  if (realtimeClient.getDesiredWorkspaces().size === 0 && realtimeClient.getStatus() !== "open") {
    realtimeClient.disconnect();
  }
}

export function sendRealtimeTyping(workspaceId: string, channelId: string): boolean {
  return realtimeClient.sendTyping(workspaceId, channelId);
}

export function manualReconnectRealtime(): void {
  realtimeClient.manualReconnect();
}

export function retryConnectionNow(): void {
  void pingNetworkHealth();
  if (realtimeClient.getDesiredWorkspaces().size > 0 && realtimeClient.getStatus() !== "open") {
    realtimeClient.manualReconnect();
  }
  void drainOutbox();
}

syncRealtimeStatusToNetwork(realtimeClient.getStatus());

onNetworkOnline(() => {
  if (realtimeClient.getDesiredWorkspaces().size > 0 && realtimeClient.getStatus() !== "open") {
    realtimeClient.manualReconnect();
  }
  void drainOutbox();
});
