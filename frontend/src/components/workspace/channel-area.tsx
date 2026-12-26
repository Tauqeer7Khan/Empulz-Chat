import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  Bookmark,
  Check,
  Clock,
  Loader2,
  Lock,
  LogOut,
  Menu,
  MessageSquare,
  MoreHorizontal,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  Search,
  Shield,
  Sparkles,
  UserPlus,
  Users,
  Volume2,
  X,
} from "lucide-react";
import { hasRole, type WorkspaceRole } from "@empulz/shared";
import { ChannelNotificationPopover } from "./channel-notification-popover";
import { ChannelPermissionsModal } from "./channel-permissions-modal";
import { CatchMeUpModal } from "../ai/catch-me-up-modal";
import { TodaySummaryCard } from "./today-summary-card";
import { useHiddenMessagesStore } from "../../stores/hidden-messages";
import { signOut } from "../../lib/sign-out";
import { getAvatarTone } from "../../lib/avatar-colors";
// import { PinnedMeetingDrawer } from "./pinned-meeting-drawer";
import { MeetingBanner } from "../../features/meetings/MeetingBanner";
import { MeetingChannelHeader } from "../../features/meetings/MeetingChannelHeader";
import { MEETING_CHANNEL } from "../../features/meetings/meetingConfig";
import {
  getMeetingUser,
  MEETING_INVITE_MESSAGE,
  MEETING_MOCK_USERS,
} from "../../features/meetings/meetingService";
import { useUpcomingMeeting } from "../../features/meetings/useUpcomingMeeting";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import {
  applyServerEvent,
  EMPTY_MESSAGE_CACHE,
  mergePage,
  messageKeys,
  pinKeys,
  reconcileFetchedCache,
  toggleOptimisticReaction,
  type CachedMessage,
  type ChannelMessageCache,
  type MessageDto,
} from "../../lib/message-cache";
import { discardOutboxItem, enqueueOutboxMessage, retryOutboxItem } from "../../lib/outbox";
import { flushAllHeldMessages, undoHeldMessage, useUndoSendStore } from "../../lib/undo-send";
import {
  addReaction,
  cancelScheduledMessage,
  catchUpChannelMessages,
  createPoll,
  createScheduledMessage,
  deleteMessage,
  editMessage,
  listChannelEvents,
  listMessages,
  listPinnedMessages,
  listScheduledMessages,
  markMessageUnread,
  pinMessage,
  removeReaction,
  unpinMessage,
} from "../../lib/messages-api";
import {
  archiveChannel,
  createOrGetDm,
  joinChannel,
  leaveChannel,
  listSavedMessages,
  listWorkspaceMembers,
  saveMessage,
  scheduleReminder,
  unarchiveChannel,
  unsaveMessage,
  updateChannel,
  workspaceKeys,
  type ChannelDto,
} from "../../lib/workspace-api";
import { useAuthStore } from "../../stores/auth";
import {
  applyChannelReadState,
  channelTypingKey,
  clearActiveChannelContext,
  manualReconnectRealtime,
  scheduleMarkChannelRead,
  sendRealtimeTyping,
  setActiveChannelContext,
  setActiveChannelPinnedAtBottom,
  useRealtimeStore,
} from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { MessageList } from "../messages/message-list";
import { AvatarContent } from "../ui/avatar-content";
import { MessageComposer } from "../messages/message-composer";

interface ChannelAreaProps {
  workspaceId: string;
  myRole: WorkspaceRole;
  currentUserId: string;
  channel: ChannelDto;
  mobileSidebarOpen?: boolean;
  onToggleMobileSidebar?: () => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "U";
}

const MAX_QUOTE_LENGTH = 300;

/** The message as a markdown quote with an empty line under it for the answer. */
function quoteForReply(body: string): string {
  const text = body.trim();
  if (!text) return "";
  const short = text.length > MAX_QUOTE_LENGTH ? `${text.slice(0, MAX_QUOTE_LENGTH)}…` : text;
  return `${short
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")}\n`;
}

export function ChannelArea({
  workspaceId,
  myRole,
  currentUserId,
  channel,
  mobileSidebarOpen = false,
  onToggleMobileSidebar,
}: ChannelAreaProps) {
  const navigate = useNavigate();
  const location = useLocation();
  // Set by "Reply privately": the quoted message to start the direct message with
  const privateReplyDraft =
    (location.state as { privateReply?: { id: number; body: string } } | null)?.privateReply ??
    null;
  const hiddenIds = useHiddenMessagesStore((s) => s.byUser[currentUserId]);
  const loadHiddenMessages = useHiddenMessagesStore((s) => s.ensureLoaded);
  const hideMessage = useHiddenMessagesStore((s) => s.hide);
  const restoreMessage = useHiddenMessagesStore((s) => s.restore);
  useEffect(() => {
    if (currentUserId) loadHiddenMessages(currentUserId);
  }, [currentUserId, loadHiddenMessages]);
  const queryClient = useQueryClient();

  const currentUserDisplayName = useAuthStore((s) => s.user?.displayName ?? "You");
  const realtimeStatus = useRealtimeStore((s) => s.status);
  const reconnectSeq = useRealtimeStore((s) => s.reconnectSeq);
  const typingKey = channelTypingKey(workspaceId, channel.id);
  const typingUserIds = useRealtimeStore((s) => s.typingByChannel[typingKey]);

  const drawerOpen = useUiStore((s) => s.drawerOpen);
  const toggleDrawer = useUiStore((s) => s.toggleDrawer);
  const pinsOpen = useUiStore((s) => s.pinsOpen);
  const togglePins = useUiStore((s) => s.togglePins);
  const toggleSavedItems = useUiStore((s) => s.toggleSavedItems);
  const canvasOpen = useUiStore((s) => s.canvasOpen);
  const toggleCanvas = useUiStore((s) => s.toggleCanvas);
  const openThread = useUiStore((s) => s.openThread);
  const searchOpen = useUiStore((s) => s.searchOpen);
  const setSearchOpen = useUiStore((s) => s.setSearchOpen);
  const triggerJumpHighlight = useUiStore((s) => s.triggerJumpHighlight);
  const [catchMeUpOpen, setCatchMeUpOpen] = useState(false);
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const showToast = useUiStore((s) => s.showToast);

  const [editingTopic, setEditingTopic] = useState(false);
  const [topicDraft, setTopicDraft] = useState("");
  const [isSavingTopic, setIsSavingTopic] = useState(false);

  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [permissionsModalOpen, setPermissionsModalOpen] = useState(false);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [isLeaving, setIsLeaving] = useState(false);
  const [isJoining, setIsJoining] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);

  const [isPinnedAtBottom, setIsPinnedAtBottom] = useState(true);
  const lastHandledReconnectRef = useRef(reconnectSeq);
  const markedEntryChannelRef = useRef<string | null>(null);

  const isVirtualMeetingChannel = channel.id === MEETING_CHANNEL.id;
  const meetingController = useUpcomingMeeting({ enableTicker: true });
  const isRestrictedMeetingRoute = isVirtualMeetingChannel && !meetingController.isInvited;
  const [localMeetingMessages, setLocalMeetingMessages] = useState<CachedMessage[]>([]);

  const isDm = channel.type === "dm";
  const isGeneral = !isDm && channel.name === "general";
  const isArchived = !isDm && Boolean(channel.archivedAt);
  const isAdminOrOwner = hasRole(myRole, "admin");
  const canManage =
    !isDm && !isVirtualMeetingChannel && (isAdminOrOwner || channel.createdBy === currentUserId);
  const canEditTopic = !isDm && !isVirtualMeetingChannel && (channel.isMember || canManage);
  const canArchive = !isDm && !isGeneral && !isVirtualMeetingChannel && isAdminOrOwner;

  const isGroupDm = isDm && Boolean(channel.isGroupDm);
  const groupMembers = isGroupDm ? (channel.members ?? []) : [];
  const displayName = isDm
    ? isGroupDm
      ? channel.name || groupMembers.map((m) => m.displayName).join(", ") || "Group Direct Message"
      : (channel.otherUser?.displayName ?? "Direct Message")
    : channel.name;
  const cacheKey = useMemo(
    () => messageKeys.channel(workspaceId, channel.id),
    [workspaceId, channel.id],
  );

  const messagesQuery = useQuery<ChannelMessageCache>({
    queryKey: cacheKey,
    queryFn: async () => {
      const snapshot = queryClient.getQueryData<ChannelMessageCache>(cacheKey);
      const res = await listMessages(workspaceId, channel.id, { limit: 50 });
      const merged = mergePage(snapshot, res.messages, {
        hasMore: res.hasMore,
        replaceAll: true,
      });
      const latest = queryClient.getQueryData<ChannelMessageCache>(cacheKey);
      return reconcileFetchedCache(snapshot, latest, merged);
    },
    enabled: !isVirtualMeetingChannel,
    retry: false,
  });

  const membersQuery = useQuery({
    queryKey: workspaceKeys.members(workspaceId),
    queryFn: () => listWorkspaceMembers(workspaceId),
    enabled: Boolean(workspaceId) && channel.isMember && !isVirtualMeetingChannel,
    retry: false,
  });

  const pinsQuery = useQuery<MessageDto[]>({
    queryKey: pinKeys.channel(workspaceId, channel.id),
    queryFn: () => listPinnedMessages(workspaceId, channel.id),
    enabled: Boolean(workspaceId && channel.id && !isVirtualMeetingChannel),
    retry: false,
  });
  const pinnedCount = pinsQuery.data?.length ?? 0;

  const [scheduledManagerOpen, setScheduledManagerOpen] = useState(false);
  const scheduledMessagesQuery = useQuery({
    queryKey: ["workspace", workspaceId, "channel", channel.id, "scheduled-messages"],
    queryFn: () => listScheduledMessages(workspaceId, channel.id),
    enabled: Boolean(
      workspaceId && channel.id && channel.isMember && !isDm && !isVirtualMeetingChannel,
    ),
    retry: false,
    // Look again just after the next message is due, so the notice goes away once it is sent.
    refetchInterval: (query) => {
      const dueTimes = (query.state.data ?? []).map((sm) => new Date(sm.scheduledFor).getTime());
      if (dueTimes.length === 0) return false;
      const untilDue = Math.min(...dueTimes) - Date.now() + 2_000;
      return Math.min(Math.max(untilDue, 15_000), 60 * 60 * 1000);
    },
  });
  const scheduledMessages = scheduledMessagesQuery.data ?? [];
  const nextScheduledAt = scheduledMessages
    .map((sm) => sm.scheduledFor)
    .sort((a, b) => new Date(a).getTime() - new Date(b).getTime())[0];
  // Still in the list after its time: it was not sent yet.
  const isScheduledLate = Boolean(
    nextScheduledAt && new Date(nextScheduledAt).getTime() < scheduledMessagesQuery.dataUpdatedAt,
  );

  const savedMessagesQuery = useQuery({
    queryKey: [...workspaceKeys.savedMessages(workspaceId), "ids"],
    queryFn: async () => {
      try {
        return await listSavedMessages(workspaceId, null, 50);
      } catch {
        return { items: [], nextCursor: null };
      }
    },
    enabled: Boolean(workspaceId) && channel.isMember && !isVirtualMeetingChannel,
    retry: false,
  });

  const savedMessageIds = useMemo(
    () => new Set((savedMessagesQuery.data?.items ?? []).map((item) => item.messageId)),
    [savedMessagesQuery.data?.items],
  );

  const handleToggleSave = async (msg: CachedMessage, currentlySaved: boolean) => {
    try {
      if (currentlySaved) {
        await unsaveMessage(workspaceId, msg.id);
        showToast("Removed from saved items");
      } else {
        await saveMessage(workspaceId, msg.id);
        showToast("Saved item");
      }
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.savedMessages(workspaceId) });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to update saved item");
    }
  };

  const handleScheduleReminder = async (
    msg: CachedMessage,
    input: { delaySeconds?: number; dueAt?: string },
    label: string,
  ) => {
    try {
      await scheduleReminder(workspaceId, msg.id, input);
      showToast(`Reminder set for ${label}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to schedule reminder");
    }
  };

  const { isInvited: isMeetingInvited, markMentionsAsRead: markMeetingMentionsAsRead } =
    meetingController;

  useEffect(() => {
    if (isVirtualMeetingChannel && isMeetingInvited) {
      markMeetingMentionsAsRead();
    }
  }, [isVirtualMeetingChannel, isMeetingInvited, markMeetingMentionsAsRead]);

  useEffect(() => {
    if (isVirtualMeetingChannel) return;
    setActiveChannelContext(workspaceId, channel.id);
    setActiveChannelPinnedAtBottom(true);
    return () => {
      clearActiveChannelContext(channel.id);
    };
  }, [workspaceId, channel.id, isVirtualMeetingChannel]);

  // Mark channel read automatically when entering with unread messages and viewing bottom
  useEffect(() => {
    if (isVirtualMeetingChannel || !channel.isMember || !messagesQuery.isSuccess) return;
    const msgs = (messagesQuery.data?.messages ?? []).filter((m) => !m.optimisticStatus);
    if (msgs.length === 0) return;
    const newestId = msgs[msgs.length - 1]!.id;
    const hasUnread = Boolean(channel.hasUnread || (channel.mentionCount ?? 0) > 0);
    const isVisible = typeof document === "undefined" || document.visibilityState === "visible";

    if (
      hasUnread &&
      isPinnedAtBottom &&
      isVisible &&
      markedEntryChannelRef.current !== `${channel.id}:${newestId}`
    ) {
      markedEntryChannelRef.current = `${channel.id}:${newestId}`;
      scheduleMarkChannelRead(workspaceId, channel.id, newestId, true);
    }
  }, [
    channel.id,
    channel.isMember,
    channel.hasUnread,
    channel.mentionCount,
    isPinnedAtBottom,
    messagesQuery.isSuccess,
    messagesQuery.data,
    isVirtualMeetingChannel,
    workspaceId,
  ]);

  const typingNames = useMemo(() => {
    if (!typingUserIds || typingUserIds.length === 0) return [];
    const memberMap = new Map((membersQuery.data ?? []).map((m) => [m.id, m.displayName]));
    return typingUserIds.map((uid) => memberMap.get(uid) ?? "Someone");
  }, [typingUserIds, membersQuery.data]);

  const runCatchUp = useCallback(async () => {
    if (isVirtualMeetingChannel) return;
    try {
      const current = queryClient.getQueryData<ChannelMessageCache>(cacheKey);
      const next = await catchUpChannelMessages(
        current,
        workspaceId,
        channel.id,
        listMessages,
        listChannelEvents,
        currentUserId,
      );
      queryClient.setQueryData<ChannelMessageCache>(cacheKey, (latest) =>
        reconcileFetchedCache(current, latest, next),
      );
    } catch {
      // Transient catch-up failure leaves existing cache intact
    }
  }, [cacheKey, channel.id, currentUserId, isVirtualMeetingChannel, queryClient, workspaceId]);

  // Catch up when switching back to a channel that already has cached lastSeenSeq
  useEffect(() => {
    const cached = queryClient.getQueryData<ChannelMessageCache>(cacheKey);
    if (typeof cached?.lastSeenSeq === "number" && cached.lastSeenSeq > 0) {
      void runCatchUp();
    }
  }, [cacheKey, queryClient, runCatchUp]);

  // Catch up after every WS reconnect
  useEffect(() => {
    if (reconnectSeq > lastHandledReconnectRef.current) {
      lastHandledReconnectRef.current = reconnectSeq;
      void runCatchUp();
    }
  }, [reconnectSeq, runCatchUp]);

  // Catch up when tab returns to visible state
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void runCatchUp();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [runCatchUp]);

  const startEditingTopic = () => {
    if (isDm) return;
    setTopicDraft(channel.topic ?? "");
    setEditingTopic(true);
  };

  const handleSaveTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isDm || isSavingTopic) return;
    setIsSavingTopic(true);
    try {
      await updateChannel(workspaceId, channel.id, {
        topic: topicDraft.trim() === "" ? null : topicDraft.trim(),
      });
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
      await queryClient.invalidateQueries({
        queryKey: workspaceKeys.channelDetail(workspaceId, channel.id),
      });
      setEditingTopic(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to update topic", "error");
    } finally {
      setIsSavingTopic(false);
    }
  };

  const handleLeaveChannel = async () => {
    if (isDm || isGeneral || isLeaving) return;
    setIsLeaving(true);
    try {
      await leaveChannel(workspaceId, channel.id);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
      showToast(`Left #${channel.name}`);
      navigate(`/w/${workspaceId}`, { replace: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to leave channel", "error");
    } finally {
      setIsLeaving(false);
    }
  };

  const handleArchiveToggle = async () => {
    if (isDm || isGeneral || isArchiving) return;
    setIsArchiving(true);
    try {
      if (isArchived) {
        await unarchiveChannel(workspaceId, channel.id);
        showToast(`Unarchived #${channel.name}`);
      } else {
        await archiveChannel(workspaceId, channel.id);
        showToast(`Archived #${channel.name}`);
      }
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
      await queryClient.invalidateQueries({
        queryKey: workspaceKeys.channelDetail(workspaceId, channel.id),
      });
      setArchiveConfirmOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Action failed", "error");
    } finally {
      setIsArchiving(false);
    }
  };

  const heldItems = useUndoSendStore((s) => s.items);
  const heldClientMsgIds = useMemo(
    () =>
      new Set(
        heldItems
          .filter((item) => item.workspaceId === workspaceId && item.channelId === channel.id)
          .map((item) => item.clientMsgId),
      ),
    [heldItems, workspaceId, channel.id],
  );

  useEffect(() => {
    const flushNow = () => {
      void flushAllHeldMessages(undefined, { keepalive: true });
    };
    window.addEventListener("pagehide", flushNow);
    window.addEventListener("beforeunload", flushNow);
    return () => {
      window.removeEventListener("pagehide", flushNow);
      window.removeEventListener("beforeunload", flushNow);
    };
  }, []);

  useEffect(() => {
    return () => {
      void flushAllHeldMessages(workspaceId);
    };
  }, [workspaceId]);

  const handleSendMessage = (
    body: string,
    mentions: string[],
    attachmentIds?: string[],
    attachments?: CachedMessage["attachments"],
    options?: { ephemeralTtlSeconds?: 60 | 3600 | 86400 | 604800; isOneTimeView?: boolean },
  ) => {
    void enqueueOutboxMessage({
      workspaceId,
      channelId: channel.id,
      authorId: currentUserId,
      authorDisplayName: currentUserDisplayName,
      body,
      mentions,
      attachmentIds,
      attachments,
      ...(options?.ephemeralTtlSeconds ? { ephemeralTtlSeconds: options.ephemeralTtlSeconds } : {}),
      ...(options?.isOneTimeView ? { isOneTimeView: true } : {}),
    });
  };

  const handleRetrySend = (message: CachedMessage) => {
    if (!message.clientMsgId || message.body === null) return;
    const mentions = message.optimisticMentions ?? message.mentions ?? [];
    const attachmentIds =
      message.optimisticAttachmentIds ?? message.attachments?.map((att) => att.id);

    void retryOutboxItem(message.clientMsgId, undefined, {
      clientMsgId: message.clientMsgId,
      workspaceId,
      channelId: channel.id,
      authorId: currentUserId,
      authorDisplayName: currentUserDisplayName,
      body: message.body,
      mentions,
      attachmentIds,
      attachments: message.attachments,
      createdAt: message.createdAt,
    });
  };

  const handleDiscardPending = (clientMsgId: string) => {
    discardOutboxItem(clientMsgId, workspaceId, channel.id);
  };

  const handleLoadOlder = async () => {
    if (isLoadingOlder) return;
    const current = queryClient.getQueryData<ChannelMessageCache>(cacheKey) ?? EMPTY_MESSAGE_CACHE;
    const oldestConfirmed = current.messages.find(
      (m) => m.optimisticStatus !== "pending" && m.optimisticStatus !== "failed",
    );
    if (!oldestConfirmed) return;

    setIsLoadingOlder(true);
    try {
      const page = await listMessages(workspaceId, channel.id, {
        before: oldestConfirmed.id,
        limit: 50,
      });
      queryClient.setQueryData<ChannelMessageCache>(cacheKey, (prev) =>
        mergePage(prev, page.messages, { hasMore: page.hasMore }),
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load older messages", "error");
    } finally {
      setIsLoadingOlder(false);
    }
  };

  const handleSaveEdit = async (messageId: string, newBody: string) => {
    try {
      const updated = await editMessage(workspaceId, channel.id, messageId, newBody);
      queryClient.setQueryData<ChannelMessageCache>(cacheKey, (prev) =>
        applyServerEvent(prev, { type: "message.updated", data: updated }, currentUserId),
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to save edit", "error");
      throw err;
    }
  };

  const handleDeleteMessage = async (messageId: string) => {
    try {
      await deleteMessage(workspaceId, channel.id, messageId);
      queryClient.setQueryData<ChannelMessageCache>(cacheKey, (prev) =>
        applyServerEvent(
          prev,
          {
            type: "message.deleted",
            data: { id: messageId, deletedAt: new Date().toISOString() },
          },
          currentUserId,
        ),
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to delete message", "error");
      throw err;
    }
  };

  const handleToggleReaction = async (
    messageId: string,
    emoji: string,
    currentlyReacted: boolean,
  ) => {
    const add = !currentlyReacted;
    const snapshot = queryClient.getQueryData<ChannelMessageCache>(cacheKey);
    queryClient.setQueryData<ChannelMessageCache>(cacheKey, (prev) =>
      toggleOptimisticReaction(prev, messageId, emoji, add),
    );
    try {
      if (add) {
        await addReaction(workspaceId, channel.id, messageId, emoji);
      } else {
        await removeReaction(workspaceId, channel.id, messageId, emoji);
      }
    } catch (err) {
      queryClient.setQueryData<ChannelMessageCache>(cacheKey, snapshot);
      showToast(err instanceof Error ? err.message : "Failed to update reaction", "error");
    }
  };

  const handleTogglePin = async (msg: CachedMessage) => {
    const isPinned = Boolean(msg.pinnedAt);
    const pinsKey = pinKeys.channel(workspaceId, channel.id);
    try {
      if (isPinned) {
        await unpinMessage(workspaceId, channel.id, msg.id);
        queryClient.setQueryData<ChannelMessageCache>(cacheKey, (prev) =>
          prev
            ? {
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === msg.id
                    ? { ...m, pinnedAt: null, pinnedBy: null, pinnedByName: null }
                    : m,
                ),
              }
            : prev,
        );
        queryClient.setQueryData<MessageDto[]>(pinsKey, (prev) =>
          Array.isArray(prev) ? prev.filter((m) => m.id !== msg.id) : prev,
        );
        showToast("Message unpinned");
      } else {
        const res = await pinMessage(workspaceId, channel.id, msg.id);
        const updatedMsg = res.message;
        queryClient.setQueryData<ChannelMessageCache>(cacheKey, (prev) =>
          prev
            ? {
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === msg.id
                    ? {
                        ...m,
                        pinnedAt: updatedMsg.pinnedAt ?? new Date().toISOString(),
                        pinnedBy: updatedMsg.pinnedBy ?? currentUserId,
                        pinnedByName: updatedMsg.pinnedByName ?? currentUserDisplayName,
                      }
                    : m,
                ),
              }
            : prev,
        );
        queryClient.setQueryData<MessageDto[]>(pinsKey, (prev) =>
          Array.isArray(prev)
            ? [updatedMsg, ...prev.filter((m) => m.id !== updatedMsg.id)]
            : [updatedMsg],
        );
        showToast("Message pinned");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to update pin", "error");
    }
  };

  const handleJoinChannel = async () => {
    if (isJoining) return;
    setIsJoining(true);
    try {
      await joinChannel(workspaceId, channel.id);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
      await queryClient.invalidateQueries({
        queryKey: workspaceKeys.channelDetail(workspaceId, channel.id),
      });
      await runCatchUp();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to join channel", "error");
    } finally {
      setIsJoining(false);
    }
  };

  const messageState = messagesQuery.data ?? EMPTY_MESSAGE_CACHE;
  const visibleMessages = useMemo(() => {
    if (!hiddenIds?.length) return messageState.messages;
    const hidden = new Set(hiddenIds);
    return messageState.messages.filter((m) => !hidden.has(m.id));
  }, [hiddenIds, messageState.messages]);

  const openDirectMessage = async (targetUserId: string, quote = "") => {
    try {
      const dm = await createOrGetDm(workspaceId, targetUserId);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
      navigate(`/w/${workspaceId}/c/${dm.id}`, {
        state: quote ? { privateReply: { id: Date.now(), body: quote } } : null,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not open direct message", "error");
    }
  };
  const memberCount = membersQuery.data?.length ?? 0;

  const meetingMembers = useMemo(
    () =>
      MEETING_MOCK_USERS.map((user) => ({
        id: user.id,
        displayName: user.name,
        avatarUrl: null,
        role: "member" as WorkspaceRole,
        joinedAt: new Date(0).toISOString(),
      })),
    [],
  );

  const meetingMessages = useMemo<CachedMessage[]>(() => {
    if (!isVirtualMeetingChannel || !meetingController.isInvited) return [];
    const seededCreatedAt =
      meetingController.meeting?.startsAt.toISOString() ?? new Date(0).toISOString();
    const seeded: CachedMessage = {
      id: MEETING_INVITE_MESSAGE.id,
      channelId: MEETING_CHANNEL.id,
      seq: 1,
      authorId: MEETING_INVITE_MESSAGE.authorId,
      author: { displayName: MEETING_INVITE_MESSAGE.authorName },
      kind: "user",
      body: MEETING_INVITE_MESSAGE.body,
      mentions: meetingController.meeting?.invitedUserIds ?? [],
      editedAt: null,
      deletedAt: null,
      createdAt: seededCreatedAt,
      reactions: [],
    };
    return [seeded, ...localMeetingMessages];
  }, [
    isVirtualMeetingChannel,
    localMeetingMessages,
    meetingController.isInvited,
    meetingController.meeting?.invitedUserIds,
    meetingController.meeting?.startsAt,
  ]);

  const handleSendMeetingMessage = (body: string, mentions: string[]) => {
    const sender = getMeetingUser(meetingController.userId);
    const createdAt = new Date().toISOString();
    const nextMsg: CachedMessage = {
      id: `meeting-local-${Date.now()}`,
      channelId: MEETING_CHANNEL.id,
      seq: meetingMessages.length + 1,
      authorId: sender.id,
      author: { displayName: sender.name },
      kind: "user",
      body,
      mentions,
      editedAt: null,
      deletedAt: null,
      createdAt,
      reactions: [],
    };
    setLocalMeetingMessages((prev) => [...prev, nextMsg]);
  };

  const noopMeetingAsync = async () => {};

  const handleSignOut = async () => {
    await signOut();
    navigate("/login");
  };

  return (
    <main
      id="main-content"
      className="flex-1 min-w-0 lg:min-w-[480px] h-full flex flex-col relative"
    >
      {isRestrictedMeetingRoute ? (
        <div className="flex-1 flex flex-col items-center justify-center p-6">
          <div className="restricted-state">
            <Lock className="h-[18px] w-[18px]" aria-hidden="true" />
            <p>You're not invited to this meeting</p>
          </div>
        </div>
      ) : (
        <>
          {/* Channel Header (56px sticky bar) */}
          <header className="group/header @container min-h-[68px] border-b border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2 px-3 sm:px-5 py-1.5 shrink-0 sticky top-0 z-20">
            <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0 flex-1 @max-[560px]:basis-full">
              {onToggleMobileSidebar && (
                <button
                  type="button"
                  onClick={onToggleMobileSidebar}
                  aria-label={mobileSidebarOpen ? "Close channel menu" : "Open channel menu"}
                  aria-expanded={mobileSidebarOpen}
                  className="lg:hidden inline-flex items-center justify-center min-h-[44px] min-w-[44px] -ml-1 rounded-[var(--radius-row)] text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer shrink-0"
                >
                  <Menu className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={toggleSidebar}
                aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
                title={sidebarOpen ? "Collapse navigation sidebar" : "Expand navigation sidebar"}
                className="absolute left-0.5 opacity-0 group-hover/header:opacity-100 focus-visible:opacity-100 hidden lg:inline-flex p-0.5 rounded-[var(--radius-row)] text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer shrink-0"
              >
                {sidebarOpen ? (
                  <PanelLeftClose className="h-3.5 w-3.5" />
                ) : (
                  <PanelLeftOpen className="h-3.5 w-3.5" />
                )}
              </button>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 min-w-0">
                  {isDm ? (
                    <MessageSquare className="h-4 w-4 text-primary shrink-0" />
                  ) : channel.type === "private" ? (
                    <Lock className="h-4 w-4 text-warning shrink-0" aria-label="Private channel" />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="font-display font-bold text-[20px] leading-none text-text"
                    >
                      #
                    </span>
                  )}

                  <h1 className="font-display font-bold text-[20px] leading-tight text-text truncate">
                    {displayName}
                  </h1>

                  {!isDm && (
                    <span className="hidden sm:inline-flex items-center glass-chip px-2.5 py-0.5 ml-1.5 rounded-full text-[11.5px] font-semibold shrink-0">
                      {channel.type === "private" ? "Private" : "Public"}
                    </span>
                  )}

                  {isDm &&
                    !isGroupDm &&
                    channel.otherUser?.id &&
                    (() => {
                      const peer = membersQuery.data?.find((m) => m.id === channel.otherUser?.id);
                      if (!peer?.customStatusEmoji) return null;
                      return (
                        <span
                          title={peer.customStatusText ?? "Status"}
                          aria-label={peer.customStatusText ?? "Status"}
                          className="text-sm shrink-0"
                        >
                          {peer.customStatusEmoji}
                        </span>
                      );
                    })()}

                  {isGroupDm && (
                    <>
                      <button
                        type="button"
                        onClick={toggleDrawer}
                        data-testid="group-dm-member-count"
                        className="px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                      >
                        {groupMembers.length} members
                      </button>
                      {groupMembers.length < 9 && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={toggleDrawer}
                          className="gap-1 text-xs h-7 px-2 shrink-0"
                        >
                          <UserPlus className="h-3 w-3" />
                          <span>Add People</span>
                        </Button>
                      )}
                    </>
                  )}

                  {isArchived && (
                    <span className="px-2 py-0.5 rounded bg-[var(--status-warning-soft)] border border-warning/30 text-[10.5px] font-medium text-warning shrink-0">
                      Archived
                    </span>
                  )}
                </div>

                {/* Topic on second line */}
                {!isDm && (
                  <div className="mt-0.5 flex items-center gap-1 min-w-0">
                    {editingTopic ? (
                      <form
                        onSubmit={handleSaveTopic}
                        className="flex items-center gap-1.5 flex-1 max-w-lg"
                      >
                        <input
                          type="text"
                          aria-label="Channel topic"
                          autoFocus
                          value={topicDraft}
                          onChange={(e) => setTopicDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.preventDefault();
                              setEditingTopic(false);
                            }
                          }}
                          maxLength={255}
                          placeholder="Add a topic"
                          className="flex-1 px-2.5 py-0.5 rounded-[var(--radius-row)] border border-primary bg-surface text-xs text-text focus:outline-none"
                        />
                        <Button
                          type="submit"
                          size="icon"
                          variant="ghost"
                          aria-label="Save topic"
                          disabled={isSavingTopic}
                          className="h-6 w-6"
                        >
                          <Check className="h-3.5 w-3.5 text-forest" />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label="Cancel topic edit"
                          onClick={() => setEditingTopic(false)}
                          className="h-6 w-6"
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </form>
                    ) : (
                      <span
                        className="text-[12.5px] text-muted truncate block"
                        data-testid="channel-topic-text"
                        title={channel.topic || undefined}
                      >
                        {channel.topic || (canEditTopic ? "Add a topic" : "No topic set")}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Right Quick Action Cluster */}
            {isVirtualMeetingChannel ? (
              <div className="flex items-center gap-1.5 shrink-0">
                {meetingController.isMuted && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={meetingController.unmute}
                    className="gap-1.5 text-xs"
                  >
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Unmute meeting</span>
                  </Button>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 @max-[420px]:gap-1 @max-[420px]:[&_button]:px-2">
                <Button
                  variant={pinsOpen ? "primary" : "outline"}
                  size="sm"
                  data-testid="channel-pins-button"
                  onClick={togglePins}
                  className="gap-1.5 text-xs"
                  aria-label={pinsOpen ? "Close pinned messages" : "Pinned messages"}
                  title="Pinned messages"
                  aria-pressed={pinsOpen}
                >
                  <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                  {pinnedCount > 0 && (
                    <span
                      data-testid="channel-pins-count"
                      className=" text-[11px] tabular-nums font-semibold"
                    >
                      {pinnedCount}
                    </span>
                  )}
                </Button>

                {!isDm && (
                  <Button
                    variant={canvasOpen ? "primary" : "outline"}
                    size="sm"
                    data-testid="channel-canvas-button"
                    onClick={toggleCanvas}
                    className="gap-1.5 text-xs hidden @min-[760px]:inline-flex"
                    aria-label={canvasOpen ? "Close canvas" : "Canvas"}
                    title="Canvas"
                    aria-pressed={canvasOpen}
                  >
                    <NotebookPen className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                )}

                {!isDm && (
                  <Button
                    variant="primary"
                    size="sm"
                    data-testid="channel-catch-me-up-button"
                    onClick={() => setCatchMeUpOpen(true)}
                    className="gap-1.5 text-xs"
                    aria-label="Catch me up"
                    title="Catch me up: summarize channel activity"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                )}

                <ChannelNotificationPopover workspaceId={workspaceId} channelId={channel.id} />

                <Button
                  variant={searchOpen ? "primary" : "outline"}
                  size="sm"
                  data-testid="open-search-button"
                  onClick={() => setSearchOpen(true)}
                  className="gap-1.5 text-xs rounded-full"
                  aria-label="Search messages (Cmd+Shift+F)"
                  title="Search messages (⌘⇧F)"
                >
                  <Search className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>

                <button
                  type="button"
                  onClick={toggleDrawer}
                  aria-label={drawerOpen ? "Close members drawer" : "Open members drawer"}
                  aria-pressed={drawerOpen}
                  title="View Channel Members"
                  className={`inline-flex items-center gap-1.5 h-8 pl-1.5 pr-3 rounded-full border text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                    drawerOpen ? "bg-primary text-primary-foreground border-primary" : "glass-chip"
                  }`}
                >
                  {membersQuery.data && membersQuery.data.length > 0 ? (
                    <span className="flex items-center -space-x-1.5">
                      {membersQuery.data.slice(0, 3).map((m) => (
                        <span
                          key={m.id}
                          className={`w-5 h-5 rounded-full ring-1 ring-surface text-[9.5px] font-semibold flex items-center justify-center ${getAvatarTone(m.id)}`}
                        >
                          <AvatarContent userId={m.id}>{getInitials(m.displayName)}</AvatarContent>
                        </span>
                      ))}
                    </span>
                  ) : (
                    <Users className="h-3.5 w-3.5 text-primary" />
                  )}
                  <span className="text-[12px] tabular-nums">{memberCount}</span>
                </button>

                <div className="relative">
                  <button
                    type="button"
                    data-testid="channel-settings-menu-button"
                    aria-label="Channel settings"
                    aria-expanded={settingsMenuOpen}
                    aria-haspopup="menu"
                    onClick={() => setSettingsMenuOpen((open) => !open)}
                    className="h-8 w-8 rounded-[var(--radius-row)] text-muted hover:text-text hover:bg-[var(--bg-hover)] flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                  {settingsMenuOpen && (
                    <div
                      role="menu"
                      aria-label="Channel settings menu"
                      className="absolute right-0 top-full mt-1.5 w-52 rounded-[var(--radius-card)] border border-[var(--border-subtle)] bg-surface shadow-[var(--shadow-lg)] p-1.5 z-40 text-[12.5px]"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        data-testid="channel-saved-button"
                        onClick={() => {
                          setSettingsMenuOpen(false);
                          toggleSavedItems();
                        }}
                        className="w-full flex items-center justify-between gap-2 text-left px-3 py-1.5 rounded-[var(--radius-row)] hover:bg-[var(--bg-hover)] text-text cursor-pointer"
                      >
                        <span className="flex items-center gap-2">
                          <Bookmark className="h-3.5 w-3.5 text-primary" />
                          <span>Saved items</span>
                        </span>
                        {savedMessageIds.size > 0 && (
                          <span
                            data-testid="channel-saved-count"
                            className=" text-[11px] tabular-nums text-muted"
                          >
                            {savedMessageIds.size}
                          </span>
                        )}
                      </button>
                      {!isDm && canEditTopic && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setSettingsMenuOpen(false);
                            startEditingTopic();
                          }}
                          className="w-full flex items-center gap-2 text-left px-3 py-1.5 rounded-[var(--radius-row)] hover:bg-[var(--bg-hover)] text-text cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5 text-primary" />
                          <span>Edit Topic</span>
                        </button>
                      )}
                      {!isDm && canManage && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setSettingsMenuOpen(false);
                            setPermissionsModalOpen(true);
                          }}
                          className="w-full flex items-center gap-2 text-left px-3 py-1.5 rounded-[var(--radius-row)] hover:bg-[var(--bg-hover)] text-text cursor-pointer"
                        >
                          <Shield className="h-3.5 w-3.5 text-primary" />
                          <span>Permissions</span>
                        </button>
                      )}
                      {!isDm && canArchive && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setSettingsMenuOpen(false);
                            setArchiveConfirmOpen(true);
                          }}
                          className="w-full flex items-center gap-2 text-left px-3 py-1.5 rounded-[var(--radius-row)] hover:bg-[var(--bg-hover)] text-warning cursor-pointer"
                        >
                          {isArchived ? (
                            <>
                              <ArchiveRestore className="h-3.5 w-3.5" />
                              <span>Unarchive Channel</span>
                            </>
                          ) : (
                            <>
                              <Archive className="h-3.5 w-3.5" />
                              <span>Archive Channel</span>
                            </>
                          )}
                        </button>
                      )}
                      {!isDm && !isGeneral && (
                        <button
                          type="button"
                          role="menuitem"
                          disabled={isLeaving}
                          onClick={() => {
                            setSettingsMenuOpen(false);
                            void handleLeaveChannel();
                          }}
                          className="w-full flex items-center gap-2 text-left px-3 py-1.5 rounded-[var(--radius-row)] hover:bg-[var(--status-danger-soft)] text-danger cursor-pointer disabled:opacity-50"
                        >
                          <LogOut className="h-3.5 w-3.5" />
                          <span>Leave Channel</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="header-sign-out"
              onClick={() => void handleSignOut()}
              className="gap-1.5 text-xs shrink-0 @max-[420px]:px-2"
              aria-label="Sign out"
              title="Sign out"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </header>

          {/* Realtime status banners */}
          {realtimeStatus === "closed_elsewhere" && (
            <div
              role="alert"
              className="px-4 py-1.5 text-xs bg-danger/10 border-b border-danger/20 text-text flex items-center justify-between gap-2"
            >
              <span>Connected in another tab/window</span>
              <Button
                size="sm"
                variant="outline"
                onClick={manualReconnectRealtime}
                className="h-6 text-xs"
              >
                Reconnect
              </Button>
            </div>
          )}

          {/* PinnedMeetingDrawer unmounted cleanly in favor of MeetingBanner (kept intact for easy revert) */}
          {/* <PinnedMeetingDrawer /> */}

          {isVirtualMeetingChannel && meetingController.isInvited && (
            <MeetingBanner
              meeting={meetingController.meeting}
              now={meetingController.now}
              isSnoozed={meetingController.isSnoozed}
              expanded={meetingController.expanded}
              onExpandedChange={meetingController.setExpanded}
              onSnooze={meetingController.snooze}
              onMute={meetingController.mute}
              onToggleReminder={meetingController.toggleReminder}
              onJoin={meetingController.join}
              onOpenChannel={() => navigate(meetingController.openChannel(workspaceId))}
            />
          )}

          {isVirtualMeetingChannel && meetingController.meeting && (
            <MeetingChannelHeader
              meeting={meetingController.meeting}
              onUnmute={meetingController.unmute}
              onJoin={meetingController.join}
            />
          )}

          {/* Main Message List */}
          {isVirtualMeetingChannel ? (
            <>
              <MessageList
                key="list-google-meet"
                messages={meetingMessages}
                hasMore={false}
                isLoading={false}
                isError={false}
                isLoadingOlder={false}
                currentUserId={meetingController.userId}
                myRole="member"
                isArchived={false}
                members={meetingMembers}
                initialLastReadId={null}
                hasInitialUnread={false}
                onRetryLoad={() => {}}
                onLoadOlder={noopMeetingAsync}
                onRetrySend={() => {}}
                onDiscardPending={() => {}}
                onSaveEdit={noopMeetingAsync}
                onDeleteMessage={noopMeetingAsync}
                onToggleReaction={() => {}}
              />
              <MessageComposer
                key="composer-google-meet"
                channelName={MEETING_CHANNEL.name}
                isArchived={false}
                isMember={true}
                isJoining={false}
                members={meetingMembers}
                typingNames={[]}
                onJoinChannel={noopMeetingAsync}
                onSendMessage={(body, mentions) => handleSendMeetingMessage(body, mentions)}
              />
            </>
          ) : (
            <>
              <TodaySummaryCard
                workspaceId={workspaceId}
                channelId={channel.id}
                channelName={displayName}
                isDm={isDm}
                meetingController={meetingController}
              />
              <MessageList
                key={`list-${channel.id}`}
                footer={
                  nextScheduledAt ? (
                    <button
                      type="button"
                      data-testid="scheduled-message-notice"
                      onClick={() => setScheduledManagerOpen(true)}
                      className="glass-chip inline-flex max-w-full items-center gap-1.5 rounded-full px-3 py-1 text-[11.5px] cursor-pointer hover:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                    >
                      <Clock className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                      <span className="truncate">
                        {scheduledMessages.length === 1
                          ? "Message scheduled for "
                          : `${scheduledMessages.length} messages scheduled, first `}
                        {new Date(nextScheduledAt).toLocaleString([], {
                          day: "numeric",
                          month: "short",
                          hour: "numeric",
                          minute: "2-digit",
                        })}
                        {isScheduledLate && " (not sent yet)"}
                      </span>
                      <span className="shrink-0 font-semibold text-primary">Tap to view</span>
                    </button>
                  ) : undefined
                }
                workspaceId={workspaceId}
                messages={visibleMessages}
                hasMore={messageState.hasMore}
                isLoading={messagesQuery.isLoading}
                isError={messagesQuery.isError}
                isLoadingOlder={isLoadingOlder}
                currentUserId={currentUserId}
                myRole={myRole}
                isArchived={isArchived}
                members={membersQuery.data ?? []}
                initialLastReadId={channel.lastReadMessageId ?? null}
                hasInitialUnread={Boolean(channel.hasUnread || (channel.mentionCount ?? 0) > 0)}
                heldClientMsgIds={heldClientMsgIds}
                onUndoSend={(id) => {
                  undoHeldMessage(id);
                }}
                onPinnedChange={(pinned) => {
                  setIsPinnedAtBottom(pinned);
                  setActiveChannelPinnedAtBottom(pinned);
                }}
                onReachedBottom={(latestId) => {
                  const isTabVisible =
                    typeof document === "undefined" || document.visibilityState === "visible";
                  if (isTabVisible && (channel.hasUnread || (channel.mentionCount ?? 0) > 0)) {
                    scheduleMarkChannelRead(workspaceId, channel.id, latestId);
                  }
                }}
                onRetryLoad={() => void messagesQuery.refetch()}
                onLoadOlder={handleLoadOlder}
                onRetrySend={handleRetrySend}
                onDiscardPending={handleDiscardPending}
                onSaveEdit={handleSaveEdit}
                onDeleteMessage={handleDeleteMessage}
                onToggleReaction={(id, emoji, currentlyReacted) => {
                  void handleToggleReaction(id, emoji, currentlyReacted);
                }}
                onOpenThread={(messageId) => openThread(messageId)}
                onTogglePin={channel.isMember ? (msg) => void handleTogglePin(msg) : undefined}
                onMarkUnread={
                  channel.isMember
                    ? async (msg) => {
                        try {
                          const msgs = (messagesQuery.data?.messages ?? []).filter(
                            (m) => !m.optimisticStatus,
                          );
                          if (msgs.length > 0) {
                            markedEntryChannelRef.current = `${channel.id}:${msgs[msgs.length - 1]!.id}`;
                          }
                          const res = await markMessageUnread(workspaceId, channel.id, msg.id);
                          applyChannelReadState(workspaceId, channel.id, {
                            lastReadMessageId: res.lastReadMessageId,
                            hasUnread: true,
                            mentionCount: res.mentionCount,
                            allowRewind: true,
                          });
                          await queryClient.invalidateQueries({
                            queryKey: ["workspace", workspaceId, "unreads"],
                          });
                        } catch (err) {
                          showToast(
                            err instanceof Error ? err.message : "Could not mark message as unread",
                            "error",
                          );
                        }
                      }
                    : undefined
                }
                savedMessageIds={savedMessageIds}
                onToggleSave={
                  channel.isMember
                    ? (msg, currentlySaved) => void handleToggleSave(msg, currentlySaved)
                    : undefined
                }
                onScheduleReminder={
                  channel.isMember
                    ? (msg, input, label) => void handleScheduleReminder(msg, input, label)
                    : undefined
                }
                onStartDirectMessage={(targetUserId) => openDirectMessage(targetUserId)}
                onReplyPrivately={(msg) =>
                  openDirectMessage(
                    msg.authorId,
                    msg.isOneTimeView ? "" : quoteForReply(msg.body ?? ""),
                  )
                }
                onHideMessage={(msg) => {
                  hideMessage(currentUserId, msg.id);
                  showToast("Message deleted from your view", "info", {
                    label: "Undo",
                    onAction: () => restoreMessage(currentUserId, msg.id),
                  });
                }}
              />

              {/* Message Composer */}
              <MessageComposer
                key={`composer-${channel.id}`}
                workspaceId={workspaceId}
                channelId={channel.id}
                channelName={displayName}
                isArchived={isArchived}
                canUnarchive={canArchive}
                onUnarchive={() => setArchiveConfirmOpen(true)}
                isAnnouncement={Boolean(!isDm && channel.isAnnouncement)}
                canPostInAnnouncement={isAdminOrOwner}
                isFrozen={Boolean(!isDm && channel.isFrozen)}
                canPostInFrozen={isAdminOrOwner}
                timeoutUntil={
                  membersQuery.data?.find((m) => m.id === currentUserId)?.timeoutUntil ?? null
                }
                slowModeSeconds={!isDm ? (channel.slowModeSeconds ?? 0) : 0}
                isSlowModeExempt={isAdminOrOwner}
                isMember={channel.isMember}
                isJoining={isJoining}
                members={membersQuery.data ?? []}
                typingNames={typingNames}
                onTypingActivity={() => {
                  sendRealtimeTyping(workspaceId, channel.id);
                }}
                onJoinChannel={handleJoinChannel}
                restoredDraft={privateReplyDraft}
                onSendMessage={(...args) => {
                  handleSendMessage(...args);
                  // Sent: a page reload must not bring the quote back
                  if (privateReplyDraft) navigate(".", { replace: true, state: null });
                }}
                onCreatePoll={async (input) => {
                  const res = await createPoll(workspaceId, channel.id, input);
                  queryClient.setQueryData<ChannelMessageCache>(
                    messageKeys.channel(workspaceId, channel.id),
                    (prev) =>
                      applyServerEvent(
                        prev ?? EMPTY_MESSAGE_CACHE,
                        {
                          v: 1,
                          type: "message.created",
                          workspaceId,
                          channelId: channel.id,
                          ts: res.message.createdAt,
                          data: res.message,
                        },
                        currentUserId,
                      ),
                  );
                }}
                onScheduleMessage={
                  !isDm
                    ? async (msgBody, scheduledFor) => {
                        await createScheduledMessage(workspaceId, channel.id, {
                          body: msgBody,
                          scheduledFor,
                        });
                        await scheduledMessagesQuery.refetch();
                        showToast("Message scheduled");
                      }
                    : undefined
                }
              />
            </>
          )}
        </>
      )}

      <Dialog open={scheduledManagerOpen} onOpenChange={setScheduledManagerOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Scheduled Messages</DialogTitle>
            <DialogDescription>
              Pending messages queued to be sent in #{displayName}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 max-h-72 overflow-y-auto py-2">
            {scheduledMessages.map((sm) => (
              <div
                key={sm.id}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 flex items-start justify-between gap-3 text-xs"
              >
                <div className="space-y-1 min-w-0">
                  <p className="text-[var(--text-primary)] break-words">{sm.body}</p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Scheduled for {new Date(sm.scheduledFor).toLocaleString()}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    try {
                      await cancelScheduledMessage(workspaceId, sm.id);
                      await scheduledMessagesQuery.refetch();
                      showToast("Scheduled message cancelled");
                    } catch (err) {
                      showToast(
                        err instanceof Error ? err.message : "Could not cancel scheduled message",
                        "error",
                      );
                    }
                  }}
                  className="text-danger hover:text-danger/80 shrink-0 h-7 text-xs"
                >
                  Cancel
                </Button>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <ChannelPermissionsModal
        open={permissionsModalOpen}
        onOpenChange={setPermissionsModalOpen}
        workspaceId={workspaceId}
        channelId={channel.id}
        channelName={displayName}
      />

      {/* Archive / Unarchive Confirm Dialog */}
      <Dialog open={archiveConfirmOpen} onOpenChange={setArchiveConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {isArchived ? `Unarchive #${displayName}?` : `Archive #${displayName}?`}
            </DialogTitle>
            <DialogDescription>
              {isArchived
                ? "Unarchiving restores this channel to active sidebar lists."
                : "Archiving hides this channel from active lists and blocks new messages."}
            </DialogDescription>
          </DialogHeader>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setArchiveConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              variant={isArchived ? "default" : "danger"}
              onClick={handleArchiveToggle}
              disabled={isArchiving}
              className="gap-1.5"
            >
              {isArchiving && <Loader2 className="h-4 w-4 animate-spin" />}
              {isArchived ? "Confirm unarchive" : "Confirm archive"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <CatchMeUpModal
        open={catchMeUpOpen}
        onOpenChange={setCatchMeUpOpen}
        workspaceId={workspaceId}
        channelId={channel.id}
        channelName={displayName}
        onJumpToMessage={(messageId) => triggerJumpHighlight(messageId)}
      />
    </main>
  );
}
