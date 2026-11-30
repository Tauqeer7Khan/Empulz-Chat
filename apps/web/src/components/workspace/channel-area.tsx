import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  Bookmark,
  Check,
  Hash,
  Loader2,
  Lock,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  Search,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { hasRole, type WorkspaceRole } from "@empulz/shared";
import { ChannelNotificationPopover } from "./channel-notification-popover";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import {
  applyServerEvent,
  EMPTY_MESSAGE_CACHE,
  mergePage,
  messageKeys,
  pinKeys,
  toggleOptimisticReaction,
  type CachedMessage,
  type ChannelMessageCache,
  type MessageDto,
} from "../../lib/message-cache";
import { discardOutboxItem, enqueueOutboxMessage, retryOutboxItem } from "../../lib/outbox";
import {
  addReaction,
  catchUpChannelMessages,
  deleteMessage,
  editMessage,
  listMessages,
  listPinnedMessages,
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
import { MessageComposer } from "../messages/message-composer";

interface ChannelAreaProps {
  workspaceId: string;
  myRole: WorkspaceRole;
  currentUserId: string;
  channel: ChannelDto;
}

export function ChannelArea({ workspaceId, myRole, currentUserId, channel }: ChannelAreaProps) {
  const navigate = useNavigate();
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
  const savedItemsOpen = useUiStore((s) => s.savedItemsOpen);
  const toggleSavedItems = useUiStore((s) => s.toggleSavedItems);
  const openThread = useUiStore((s) => s.openThread);
  const searchOpen = useUiStore((s) => s.searchOpen);
  const setSearchOpen = useUiStore((s) => s.setSearchOpen);
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const showToast = useUiStore((s) => s.showToast);

  const [editingTopic, setEditingTopic] = useState(false);
  const [topicDraft, setTopicDraft] = useState("");
  const [isSavingTopic, setIsSavingTopic] = useState(false);

  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const [isArchiving, setIsArchiving] = useState(false);
  const [isLeaving, setIsLeaving] = useState(false);
  const [isJoining, setIsJoining] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);

  const [isPinnedAtBottom, setIsPinnedAtBottom] = useState(true);
  const lastHandledReconnectRef = useRef(reconnectSeq);
  const markedEntryChannelRef = useRef<string | null>(null);

  const isDm = channel.type === "dm";
  const isGeneral = !isDm && channel.name === "general";
  const isArchived = !isDm && Boolean(channel.archivedAt);
  const isAdminOrOwner = hasRole(myRole, "admin");
  const canManage = !isDm && (isAdminOrOwner || channel.createdBy === currentUserId);
  const canEditTopic = !isDm && (channel.isMember || canManage);
  const canArchive = !isDm && !isGeneral && isAdminOrOwner;

  const isGroupDm = isDm && Boolean(channel.isGroupDm);
  const groupMembers = isGroupDm ? (channel.members ?? []) : [];
  const displayName = isDm
    ? isGroupDm
      ? channel.name || groupMembers.map((m) => m.displayName).join(", ") || "Group Direct Message"
      : (channel.otherUser?.displayName ?? "Direct Message")
    : channel.name;
  const cacheKey = messageKeys.channel(workspaceId, channel.id);

  const messagesQuery = useQuery<ChannelMessageCache>({
    queryKey: cacheKey,
    queryFn: async () => {
      const res = await listMessages(workspaceId, channel.id, { limit: 50 });
      const prev = queryClient.getQueryData<ChannelMessageCache>(cacheKey);
      return mergePage(prev, res.messages, { hasMore: res.hasMore, replaceAll: true });
    },
    retry: false,
  });

  const membersQuery = useQuery({
    queryKey: workspaceKeys.members(workspaceId),
    queryFn: () => listWorkspaceMembers(workspaceId),
    enabled: Boolean(workspaceId) && channel.isMember,
    retry: false,
  });

  const pinsQuery = useQuery<MessageDto[]>({
    queryKey: pinKeys.channel(workspaceId, channel.id),
    queryFn: () => listPinnedMessages(workspaceId, channel.id),
    enabled: Boolean(workspaceId && channel.id),
    retry: false,
  });
  const pinnedCount = pinsQuery.data?.length ?? 0;

  const savedMessagesQuery = useQuery({
    queryKey: workspaceKeys.savedMessages(workspaceId),
    queryFn: async () => {
      try {
        return await listSavedMessages(workspaceId, null, 100);
      } catch {
        return { items: [], nextCursor: null };
      }
    },
    enabled: Boolean(workspaceId) && channel.isMember,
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

  useEffect(() => {
    setActiveChannelContext(workspaceId, channel.id);
    setActiveChannelPinnedAtBottom(true);
    return () => {
      clearActiveChannelContext(channel.id);
    };
  }, [workspaceId, channel.id]);

  // Mark channel read automatically when entering with unread messages and viewing bottom
  useEffect(() => {
    if (!channel.isMember || !messagesQuery.isSuccess) return;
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
    workspaceId,
  ]);

  const typingNames = useMemo(() => {
    if (!typingUserIds || typingUserIds.length === 0) return [];
    const memberMap = new Map((membersQuery.data ?? []).map((m) => [m.id, m.displayName]));
    return typingUserIds.map((uid) => memberMap.get(uid) ?? "Someone");
  }, [typingUserIds, membersQuery.data]);

  const runCatchUp = useCallback(async () => {
    try {
      const current = queryClient.getQueryData<ChannelMessageCache>(cacheKey);
      const next = await catchUpChannelMessages(current, workspaceId, channel.id);
      queryClient.setQueryData<ChannelMessageCache>(cacheKey, next);
    } catch {
      // Transient catch-up failure leaves existing cache intact
    }
  }, [cacheKey, channel.id, queryClient, workspaceId]);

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

  const handleSendMessage = (
    body: string,
    mentions: string[],
    attachmentIds?: string[],
    attachments?: CachedMessage["attachments"],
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
  const memberCount = membersQuery.data?.length ?? 0;

  return (
    <main
      id="main-content"
      className="flex-1 min-w-0 md:min-w-[480px] h-full flex flex-col bg-[var(--bg-canvas)] relative"
    >
      {/* Channel Header (52px sticky bar) */}
      <header className="min-h-[52px] border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/95 backdrop-blur-xs flex flex-wrap items-center justify-between gap-2 px-4 py-1.5 shrink-0 sticky top-0 z-20">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            title={sidebarOpen ? "Collapse navigation sidebar" : "Expand navigation sidebar"}
            className="p-1.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer shrink-0"
          >
            {sidebarOpen ? (
              <PanelLeftClose className="h-4 w-4" />
            ) : (
              <PanelLeftOpen className="h-4 w-4" />
            )}
          </button>

          {isDm ? (
            <MessageSquare className="h-4 w-4 text-indigo-400 shrink-0" />
          ) : channel.type === "private" ? (
            <Lock className="h-4 w-4 text-amber-400 shrink-0" aria-label="Private channel" />
          ) : (
            <Hash className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
          )}

          <h1 className="font-bold text-[15px] text-[var(--text-primary)] truncate">
            {displayName}
          </h1>

          {isGroupDm && (
            <>
              <button
                type="button"
                onClick={toggleDrawer}
                data-testid="group-dm-member-count"
                className="px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-hairline)] font-mono text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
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
            <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 font-mono text-[10.5px] font-medium text-amber-400 shrink-0">
              Archived
            </span>
          )}

          {/* Topic (inline editable for channel members/managers on non-DM channels) */}
          {!isDm && (
            <div className="flex items-center gap-2 min-w-0 ml-1 flex-1">
              <div className="h-3.5 w-px bg-[var(--border-hairline)] shrink-0" />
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
                    className="flex-1 px-2.5 py-1 rounded-md border border-indigo-500 bg-[var(--bg-elevated)] text-xs text-[var(--text-primary)] focus:outline-none"
                  />
                  <Button
                    type="submit"
                    size="icon"
                    variant="ghost"
                    aria-label="Save topic"
                    disabled={isSavingTopic}
                    className="h-6 w-6"
                  >
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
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
                <div className="flex items-center gap-1 min-w-0">
                  <span
                    className="text-[12.5px] text-[var(--text-muted)] truncate"
                    data-testid="channel-topic-text"
                  >
                    {channel.topic || (canEditTopic ? "Add a topic" : "No topic set")}
                  </span>
                  {canEditTopic && (
                    <button
                      type="button"
                      onClick={startEditingTopic}
                      aria-label="Edit topic"
                      title="Edit topic"
                      className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer shrink-0"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Quick Action Cluster */}
        <div className="flex items-center gap-1.5 shrink-0">
          {!isDm && !isGeneral && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleLeaveChannel}
              disabled={isLeaving}
              className="gap-1.5 text-xs hidden sm:inline-flex"
            >
              <LogOut className="h-3.5 w-3.5" />
              Leave channel
            </Button>
          )}

          {canArchive && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setArchiveConfirmOpen(true)}
              className="gap-1.5 text-xs hidden sm:inline-flex"
            >
              {isArchived ? (
                <>
                  <ArchiveRestore className="h-3.5 w-3.5" />
                  Unarchive
                </>
              ) : (
                <>
                  <Archive className="h-3.5 w-3.5" />
                  Archive
                </>
              )}
            </Button>
          )}

          <ChannelNotificationPopover workspaceId={workspaceId} channelId={channel.id} />

          <Button
            variant={pinsOpen ? "primary" : "outline"}
            size="sm"
            data-testid="channel-pins-button"
            onClick={togglePins}
            className="gap-1.5 text-xs"
            aria-label={pinsOpen ? "Close pinned messages" : "Pinned messages"}
            aria-pressed={pinsOpen}
          >
            <Pin className="h-3.5 w-3.5 text-amber-400" />
            {pinnedCount > 0 && (
              <span
                data-testid="channel-pins-count"
                className="font-mono text-[11px] tabular-nums font-semibold"
              >
                {pinnedCount}
              </span>
            )}
          </Button>
          <Button
            variant={savedItemsOpen ? "primary" : "outline"}
            size="sm"
            data-testid="channel-saved-button"
            onClick={toggleSavedItems}
            className="gap-1.5 text-xs"
            aria-label={savedItemsOpen ? "Close saved items" : "Saved items"}
            aria-pressed={savedItemsOpen}
          >
            <Bookmark className="h-3.5 w-3.5 text-indigo-400" />
            {savedMessageIds.size > 0 && (
              <span
                data-testid="channel-saved-count"
                className="font-mono text-[11px] tabular-nums font-semibold"
              >
                {savedMessageIds.size}
              </span>
            )}
          </Button>

          <Button
            variant={searchOpen ? "primary" : "outline"}
            size="sm"
            data-testid="open-search-button"
            onClick={() => setSearchOpen(true)}
            className="gap-1.5 text-xs"
            aria-label="Search messages (Cmd+Shift+F)"
            title="Search messages (⌘⇧F)"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">Search</span>
            <kbd className="font-mono text-[10.5px] opacity-75">⌘⇧F</kbd>
          </Button>

          <Button
            variant={drawerOpen ? "primary" : "outline"}
            size="sm"
            onClick={toggleDrawer}
            className="gap-1.5 text-xs"
            aria-label={drawerOpen ? "Close members drawer" : "Open members drawer"}
          >
            <Users className="h-3.5 w-3.5 text-indigo-400" />
            <span>Members</span>
            {memberCount > 0 && (
              <span className="font-mono text-[11px] tabular-nums opacity-80">{memberCount}</span>
            )}
          </Button>

          {!isDm && (
            <div className="relative">
              <Button
                variant="outline"
                size="icon"
                data-testid="channel-settings-menu-button"
                aria-label="Channel settings"
                aria-expanded={settingsMenuOpen}
                aria-haspopup="menu"
                onClick={() => setSettingsMenuOpen((open) => !open)}
                className="h-8 w-8"
              >
                <MoreHorizontal className="h-4 w-4" />
              </Button>
              {settingsMenuOpen && (
                <div
                  role="menu"
                  aria-label="Channel settings menu"
                  className="absolute right-0 top-full mt-1.5 w-48 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-2xl p-1.5 z-40 text-[12.5px]"
                >
                  {canEditTopic && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setSettingsMenuOpen(false);
                        startEditingTopic();
                      }}
                      className="w-full flex items-center gap-2 text-left px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer"
                    >
                      <Pencil className="h-3.5 w-3.5 text-indigo-400" />
                      <span>Edit Topic</span>
                    </button>
                  )}
                  {canArchive && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setSettingsMenuOpen(false);
                        setArchiveConfirmOpen(true);
                      }}
                      className="w-full flex items-center gap-2 text-left px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-amber-400 cursor-pointer"
                    >
                      <Archive className="h-3.5 w-3.5" />
                      <span>{isArchived ? "Unarchive Channel" : "Archive Channel"}</span>
                    </button>
                  )}
                  {!isGeneral && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setSettingsMenuOpen(false);
                        void handleLeaveChannel();
                      }}
                      className="w-full flex items-center gap-2 text-left px-3 py-1.5 rounded-lg hover:bg-rose-500/10 text-rose-400 cursor-pointer"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      <span>Leave Channel</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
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

      {/* Main Message List */}
      <MessageList
        key={`list-${channel.id}`}
        workspaceId={workspaceId}
        messages={messageState.messages}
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
        onPinnedChange={(pinned) => {
          setIsPinnedAtBottom(pinned);
          setActiveChannelPinnedAtBottom(pinned);
        }}
        onReachedBottom={(latestId) => {
          if (channel.hasUnread || (channel.mentionCount ?? 0) > 0) {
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
        onStartDirectMessage={async (targetUserId) => {
          try {
            const dm = await createOrGetDm(workspaceId, targetUserId);
            await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
            navigate(`/w/${workspaceId}/c/${dm.id}`);
          } catch (err) {
            showToast(
              err instanceof Error ? err.message : "Could not open direct message",
              "error",
            );
          }
        }}
      />

      {/* Message Composer */}
      <MessageComposer
        key={`composer-${channel.id}`}
        workspaceId={workspaceId}
        channelName={displayName}
        isArchived={isArchived}
        canUnarchive={canArchive}
        onUnarchive={() => setArchiveConfirmOpen(true)}
        isAnnouncement={Boolean(!isDm && channel.isAnnouncement)}
        canPostInAnnouncement={canArchive}
        slowModeSeconds={!isDm ? (channel.slowModeSeconds ?? 0) : 0}
        isSlowModeExempt={canArchive}
        isMember={channel.isMember}
        isJoining={isJoining}
        members={membersQuery.data ?? []}
        typingNames={typingNames}
        onTypingActivity={() => {
          sendRealtimeTyping(workspaceId, channel.id);
        }}
        onJoinChannel={handleJoinChannel}
        onSendMessage={handleSendMessage}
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
    </main>
  );
}
