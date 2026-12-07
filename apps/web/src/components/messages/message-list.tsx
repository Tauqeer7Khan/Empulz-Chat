import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { observeElementRect, useVirtualizer } from "@tanstack/react-virtual";
import { hasRole, MAX_MESSAGE_BODY_LENGTH, type WorkspaceRole } from "@empulz/shared";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Bookmark,
  Clock,
  Download,
  FileArchive,
  FileText,
  Forward,
  Loader2,
  Lock,
  Mail,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  RotateCcw,
  SmilePlus,
  Terminal,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "../ui/button";
import { HEALTH_BASE_URL } from "../../lib/env";
import { PollCard } from "./poll-card";
import { BlockKitRenderer } from "./blocks/block-kit-renderer";
import { ForwardMessageModal } from "./forward-message-modal";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import {
  messageKeys,
  type AttachmentDto,
  type CachedMessage,
  type ChannelMessageCache,
} from "../../lib/message-cache";
import { listMessageEdits, type MessageEditDto } from "../../lib/messages-api";
import { queryClient } from "../../lib/query-client";
import {
  keywordAlertKeys,
  listKeywordAlerts,
  type KeywordAlertDto,
} from "../../lib/keyword-alerts-api";
import { getAvatarTone } from "../../lib/avatar-colors";
import type { MentionTarget } from "../../lib/markdown-lite";
import type { WorkspaceMemberDto } from "../../lib/workspace-api";
import { useRealtimeStore } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { PresenceDot } from "../workspace/presence-dot";
import { RolePill } from "../workspace/role-pill";
import { EmojiPicker } from "./emoji-picker";
import { FormattedBody } from "./formatted-body";
import { GitHubUnfurlCard } from "./github-unfurl-card";
import { GoogleDriveUnfurlCard } from "./google-drive-unfurl-card";

export const QUICK_REACTION_EMOJIS = ["👍", "❤️", "🚀"] as const;
const GROUP_WINDOW_MS = 5 * 60 * 1000;

interface MessageListProps {
  workspaceId?: string;
  messages: CachedMessage[];
  hasMore: boolean;
  isLoading: boolean;
  isError: boolean;
  isLoadingOlder: boolean;
  currentUserId: string;
  myRole: WorkspaceRole;
  isArchived: boolean;
  members: WorkspaceMemberDto[];
  initialLastReadId: string | null;
  hasInitialUnread: boolean;
  heldClientMsgIds?: Set<string>;
  onUndoSend?: (clientMsgId: string) => void;
  onPinnedChange?: (pinned: boolean) => void;
  onReachedBottom?: (latestConfirmedId: string) => void;
  onRetryLoad: () => void;
  onLoadOlder: () => Promise<void>;
  onRetrySend: (message: CachedMessage) => void;
  onDiscardPending: (clientMsgId: string) => void;
  onSaveEdit: (messageId: string, newBody: string) => Promise<void>;
  onDeleteMessage: (messageId: string) => Promise<void>;
  onToggleReaction: (messageId: string, emoji: string, currentlyReacted: boolean) => void;
  onOpenThread?: (messageId: string) => void;
  onTogglePin?: (message: CachedMessage) => void;
  onMarkUnread?: (message: CachedMessage) => void;
  onStartDirectMessage?: (userId: string) => Promise<void> | void;
  savedMessageIds?: Set<string>;
  onToggleSave?: (message: CachedMessage, currentlySaved: boolean) => void;
  onScheduleReminder?: (
    message: CachedMessage,
    input: { delaySeconds?: number; dueAt?: string },
    label: string,
  ) => void;
}

function formatRelativeReplyTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function toCalendarDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function sanitizeAttachmentUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    if (trimmed.startsWith("/api/v1/") && HEALTH_BASE_URL !== "/api") {
      return `${HEALTH_BASE_URL}${trimmed}`;
    }
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDateDivider(iso: string, nowDate = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const msgKey = toCalendarDayKey(date);
  const todayKey = toCalendarDayKey(nowDate);
  if (msgKey === todayKey) return "Today";

  const yesterday = new Date(nowDate);
  yesterday.setDate(yesterday.getDate() - 1);
  if (msgKey === toCalendarDayKey(yesterday)) return "Yesterday";

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "U";
}

function isGroupedWithPrevious(
  prev: CachedMessage | undefined,
  curr: CachedMessage,
  hasDateDividerBetween: boolean,
  hasUnreadDividerBeforeCurr: boolean,
): boolean {
  if (!prev || hasDateDividerBetween || hasUnreadDividerBeforeCurr) return false;
  if (prev.kind !== "user" || curr.kind !== "user") return false;
  if (prev.authorId !== curr.authorId) return false;
  const prevMs = new Date(prev.createdAt).getTime();
  const currMs = new Date(curr.createdAt).getTime();
  if (Number.isNaN(prevMs) || Number.isNaN(currMs)) return false;
  return currMs - prevMs <= GROUP_WINDOW_MS;
}

export function MessageList({
  workspaceId,
  messages,
  hasMore,
  isLoading,
  isError,
  isLoadingOlder,
  currentUserId,
  myRole,
  isArchived,
  members,
  initialLastReadId,
  hasInitialUnread,
  heldClientMsgIds,
  onUndoSend,
  onPinnedChange,
  onReachedBottom,
  onRetryLoad,
  onLoadOlder,
  onRetrySend,
  onDiscardPending,
  onSaveEdit,
  onDeleteMessage,
  onToggleReaction,
  onOpenThread,
  onTogglePin,
  onMarkUnread,
  onStartDirectMessage,
  savedMessageIds,
  onToggleSave,
  onScheduleReminder,
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const prevTailIdRef = useRef<string | null>(null);
  const prependAnchorRef = useRef<{
    scrollHeight: number;
    scrollTop: number;
    firstMessageId: string | null;
  } | null>(null);

  const highlightedMessageId = useUiStore((s) => s.highlightedMessageId);
  const lastScrolledJumpIdRef = useRef<string | null>(null);
  const [showNewMessagesPill, setShowNewMessagesPill] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [reactionPickerMsgId, setReactionPickerMsgId] = useState<string | null>(null);
  const [reminderTargetId, setReminderTargetId] = useState<string | null>(null);
  const [customReminderAt, setCustomReminderAt] = useState("");
  const [showCustomReminderInput, setShowCustomReminderInput] = useState(false);
  const [lightboxAttachment, setLightboxAttachment] = useState<AttachmentDto | null>(null);
  const [lightboxZoom, setLightboxZoom] = useState(100);
  const [mentionProfileUserId, setMentionProfileUserId] = useState<string | null>(null);
  const [editHistoryMsg, setEditHistoryMsg] = useState<CachedMessage | null>(null);
  const [editHistoryItems, setEditHistoryItems] = useState<MessageEditDto[]>([]);
  const [editHistoryLoading, setEditHistoryLoading] = useState(false);
  const [editHistoryError, setEditHistoryError] = useState<string | null>(null);
  const [editHistoryCursor, setEditHistoryCursor] = useState<string | null>(null);
  const [editHistoryHasMore, setEditHistoryHasMore] = useState(false);

  const openEditHistory = async (msg: CachedMessage) => {
    if (!workspaceId) return;
    setEditHistoryMsg(msg);
    setEditHistoryItems([]);
    setEditHistoryCursor(null);
    setEditHistoryHasMore(false);
    setEditHistoryError(null);
    setEditHistoryLoading(true);
    try {
      const page = await listMessageEdits(workspaceId, msg.id, { limit: 20 });
      setEditHistoryItems(page.edits);
      setEditHistoryCursor(page.nextCursor);
      setEditHistoryHasMore(page.hasMore);
    } catch (err) {
      setEditHistoryError(err instanceof Error ? err.message : "Failed to load edit history");
    } finally {
      setEditHistoryLoading(false);
    }
  };

  const loadOlderEditHistory = async () => {
    if (!workspaceId || !editHistoryMsg || !editHistoryCursor || editHistoryLoading) return;
    setEditHistoryLoading(true);
    try {
      const page = await listMessageEdits(workspaceId, editHistoryMsg.id, {
        cursor: editHistoryCursor,
        limit: 20,
      });
      setEditHistoryItems((prev) => [...prev, ...page.edits]);
      setEditHistoryCursor(page.nextCursor);
      setEditHistoryHasMore(page.hasMore);
    } catch (err) {
      setEditHistoryError(err instanceof Error ? err.message : "Failed to load edit history");
    } finally {
      setEditHistoryLoading(false);
    }
  };
  const presenceMap = useRealtimeStore((s) =>
    workspaceId ? s.presenceByWorkspace[workspaceId] : undefined,
  );
  const [unreadAnchor, setUnreadAnchor] = useState(() => ({
    lastReadId: initialLastReadId,
    hasUnread: hasInitialUnread,
  }));

  if (
    hasInitialUnread &&
    (!unreadAnchor.hasUnread ||
      (initialLastReadId === null && unreadAnchor.lastReadId !== null) ||
      (initialLastReadId !== null &&
        unreadAnchor.lastReadId !== null &&
        initialLastReadId < unreadAnchor.lastReadId))
  ) {
    setUnreadAnchor({ lastReadId: initialLastReadId, hasUnread: true });
  }

  const memberById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const mentionProfileMember = mentionProfileUserId
    ? (memberById.get(mentionProfileUserId) ?? null)
    : null;

  const [highlightKeywords, setHighlightKeywords] = useState<KeywordAlertDto[]>([]);
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, string>>({});
  const [revealingSecretIds, setRevealingSecretIds] = useState<Record<string, boolean>>({});
  const [forwardTargetMsg, setForwardTargetMsg] = useState<CachedMessage | null>(null);

  const handleRevealSecret = async (messageId: string) => {
    if (!workspaceId || revealingSecretIds[messageId]) return;
    setRevealingSecretIds((prev) => ({ ...prev, [messageId]: true }));
    try {
      const { revealSecretMessage } = await import("../../lib/messages-api");
      const res = await revealSecretMessage(workspaceId, messageId);
      setRevealedSecrets((prev) => ({ ...prev, [messageId]: res.secretContent }));
    } catch {
      setRevealedSecrets((prev) => ({
        ...prev,
        [messageId]: "[This secret message has been viewed and destroyed]",
      }));
    } finally {
      setRevealingSecretIds((prev) => ({ ...prev, [messageId]: false }));
    }
  };

  useEffect(() => {
    if (!workspaceId) {
      setHighlightKeywords([]);
      return;
    }
    const cached = queryClient.getQueryData<KeywordAlertDto[]>(keywordAlertKeys.list(workspaceId));
    if (Array.isArray(cached)) {
      setHighlightKeywords(cached);
    }
    let cancelled = false;
    void listKeywordAlerts(workspaceId)
      .then((items) => {
        if (!cancelled && Array.isArray(items)) {
          setHighlightKeywords(items);
          queryClient.setQueryData(keywordAlertKeys.list(workspaceId), items);
        }
      })
      .catch(() => {
        // Ignore when offline or unmocked in unit tests
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const mentionTargets = useMemo<MentionTarget[]>(
    () => members.map((m) => ({ userId: m.id, displayName: m.displayName })),
    [members],
  );

  // Identify the first unread message id relative to unreadAnchor
  const firstUnreadMessageId = useMemo(() => {
    if (!unreadAnchor.hasUnread) return null;
    for (const msg of messages) {
      if (msg.optimisticStatus) continue;
      if (!unreadAnchor.lastReadId || msg.id > unreadAnchor.lastReadId) {
        return msg.id;
      }
    }
    return null;
  }, [unreadAnchor.hasUnread, unreadAnchor.lastReadId, messages]);

  const latestConfirmedId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i]!;
      if (!m.optimisticStatus) return m.id;
    }
    return null;
  }, [messages]);

  const rowVirtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 88,
    overscan: 8,
    initialRect: { width: 800, height: 600 },
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) => {
        if (rect.width === 0 && rect.height === 0) {
          cb({ width: 800, height: 600 });
        } else {
          cb(rect);
        }
      }),
    getItemKey: (index) => messages[index]?.id ?? index,
  });
  const virtualItems = rowVirtualizer.getVirtualItems();

  useEffect(() => {
    if (!highlightedMessageId) {
      lastScrolledJumpIdRef.current = null;
      return;
    }
    if (lastScrolledJumpIdRef.current === highlightedMessageId) return;
    const container = scrollRef.current;
    if (!container) return;
    const targetIdx = messages.findIndex((m) => m.id === highlightedMessageId);
    if (targetIdx >= 0) {
      lastScrolledJumpIdRef.current = highlightedMessageId;
      rowVirtualizer.scrollToIndex(targetIdx, { align: "center", behavior: "smooth" });
    }
    const safeId = highlightedMessageId.replace(/[^a-zA-Z0-9_-]/g, "");
    const target = container.querySelector(`[data-message-id="${safeId}"]`);
    if (target && typeof target.scrollIntoView === "function") {
      lastScrolledJumpIdRef.current = highlightedMessageId;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [highlightedMessageId, messages, rowVirtualizer]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNear = distanceFromBottom <= 120;
    const wasNear = nearBottomRef.current;
    nearBottomRef.current = isNear;
    onPinnedChange?.(isNear);
    if (isNear && showNewMessagesPill) {
      setShowNewMessagesPill(false);
    }
    if (isNear && !wasNear && latestConfirmedId) {
      onReachedBottom?.(latestConfirmedId);
    }
  };

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (messages.length > 0) {
      rowVirtualizer.scrollToIndex(messages.length - 1, { align: "end", behavior: "smooth" });
    }
    el.scrollTop = el.scrollHeight;
    nearBottomRef.current = true;
    onPinnedChange?.(true);
    setShowNewMessagesPill(false);
    if (latestConfirmedId) {
      onReachedBottom?.(latestConfirmedId);
    }
  };

  // Preserve scroll position on prepend, pin to bottom when near bottom, or surface New Messages pill
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (prependAnchorRef.current) {
      const { scrollHeight, scrollTop, firstMessageId } = prependAnchorRef.current;
      prependAnchorRef.current = null;
      if (el.scrollHeight > scrollHeight) {
        el.scrollTop = el.scrollHeight - scrollHeight + scrollTop;
      } else if (firstMessageId) {
        const anchoredIdx = messages.findIndex((m) => m.id === firstMessageId);
        if (anchoredIdx > 0) {
          rowVirtualizer.scrollToIndex(anchoredIdx, { align: "start" });
        }
      }
      return;
    }

    const tail = messages.length > 0 ? messages[messages.length - 1]! : null;
    const tailId = tail?.id ?? null;
    const prevTailId = prevTailIdRef.current;
    prevTailIdRef.current = tailId;

    if (!tailId) return;

    const isInitialLoad = prevTailId === null;
    const tailChanged = prevTailId !== tailId;

    if (isInitialLoad && firstUnreadMessageId) {
      const unreadIdx = messages.findIndex((m) => m.id === firstUnreadMessageId);
      if (unreadIdx >= 0) {
        rowVirtualizer.scrollToIndex(unreadIdx, { align: "center" });
      }
      const divider = el.querySelector('[data-unread-divider="true"]') as HTMLElement | null;
      if (divider) {
        if (typeof divider.scrollIntoView === "function") {
          divider.scrollIntoView({ block: "center" });
        } else {
          el.scrollTop = Math.max(0, divider.offsetTop - 24);
        }
        const nearBottom = el.scrollHeight - (el.scrollTop + el.clientHeight) <= 120;
        nearBottomRef.current = nearBottom;
        onPinnedChange?.(nearBottom);
        setShowNewMessagesPill(false);
        return;
      }
    }

    if (
      isInitialLoad ||
      (tailChanged && (nearBottomRef.current || Boolean(tail?.optimisticStatus)))
    ) {
      rowVirtualizer.scrollToIndex(messages.length - 1, {
        align: "end",
        behavior: tailChanged && !isInitialLoad ? "smooth" : "auto",
      });
      el.scrollTop = el.scrollHeight;
      nearBottomRef.current = true;
      onPinnedChange?.(true);
      setShowNewMessagesPill(false);
    } else if (tailChanged && !nearBottomRef.current) {
      setShowNewMessagesPill(true);
    }
  }, [firstUnreadMessageId, messages, onPinnedChange, rowVirtualizer]);

  const scrollToFirstUnread = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (firstUnreadMessageId) {
      const unreadIdx = messages.findIndex((m) => m.id === firstUnreadMessageId);
      if (unreadIdx >= 0) {
        rowVirtualizer.scrollToIndex(unreadIdx, { align: "center", behavior: "smooth" });
      }
    }
    const divider = el.querySelector('[data-unread-divider="true"]') as HTMLElement | null;
    if (divider) {
      if (typeof divider.scrollIntoView === "function") {
        divider.scrollIntoView({ block: "center", behavior: "smooth" });
      } else {
        el.scrollTop = Math.max(0, divider.offsetTop - 24);
      }
    }
    nearBottomRef.current = false;
    onPinnedChange?.(false);
  };

  const handleLoadOlderClick = async () => {
    const el = scrollRef.current;
    if (el) {
      prependAnchorRef.current = {
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
        firstMessageId: messages[0]?.id ?? null,
      };
    }
    try {
      await onLoadOlder();
    } catch {
      prependAnchorRef.current = null;
    }
  };

  const startEdit = (msg: CachedMessage) => {
    setEditingId(msg.id);
    setEditDraft(msg.body ?? "");
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft("");
  };

  const submitEdit = async (messageId: string) => {
    const trimmed = editDraft.trim();
    if (!trimmed || trimmed.length > MAX_MESSAGE_BODY_LENGTH || isSavingEdit) return;
    setIsSavingEdit(true);
    try {
      await onSaveEdit(messageId, trimmed);
      setEditingId(null);
      setEditDraft("");
    } finally {
      setIsSavingEdit(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTargetId || isDeleting) return;
    setIsDeleting(true);
    try {
      await onDeleteMessage(deleteTargetId);
      setDeleteTargetId(null);
    } finally {
      setIsDeleting(false);
    }
  };

  if (isLoading) {
    return (
      <div
        role="status"
        aria-label="Loading messages"
        className="flex-1 flex items-center justify-center p-6 text-sm text-[var(--text-muted)]"
      >
        <Loader2 className="h-4 w-4 animate-spin mr-2 text-primary" />
        Loading messages...
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 gap-3 text-center">
        <p className="text-sm text-danger">Failed to load messages.</p>
        <Button size="sm" variant="outline" onClick={onRetryLoad} className="gap-1.5">
          <RefreshCw className="h-3.5 w-3.5" />
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto overflow-x-hidden px-2.5 sm:px-4 py-3 space-y-1"
      >
        {hasMore && (
          <div className="flex justify-center py-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={handleLoadOlderClick}
              disabled={isLoadingOlder}
              className="rounded-full px-3.5 py-1 h-7 text-[11.5px] gap-1.5"
            >
              {isLoadingOlder && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Load older messages
            </Button>
          </div>
        )}

        {messages.length === 0 ? (
          <div className="h-full min-h-[160px] max-w-[760px] mx-auto flex items-center justify-center text-sm text-[var(--text-muted)]">
            No messages yet. Start the conversation below.
          </div>
        ) : (
          <div
            data-testid="virtualized-message-container"
            className="max-w-[760px] mx-auto"
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualItems.map((virtualItem) => {
              const idx = virtualItem.index;
              const msg = messages[idx]!;
              const prev = idx > 0 ? messages[idx - 1] : undefined;
              const prevDayKey = prev ? toCalendarDayKey(new Date(prev.createdAt)) : null;
              const currDayKey = toCalendarDayKey(new Date(msg.createdAt));
              const showDateDivider = !prev || prevDayKey !== currDayKey;
              const dateLabel = showDateDivider ? formatDateDivider(msg.createdAt) : "";
              const showUnreadDivider = firstUnreadMessageId === msg.id;

              const grouped = isGroupedWithPrevious(prev, msg, showDateDivider, showUnreadDivider);
              const isDeleted = msg.deletedAt !== null;
              const isPending = msg.optimisticStatus === "pending";
              const isFailed = msg.optimisticStatus === "failed";
              const isOptimistic = isPending || isFailed;
              const isOwn = msg.authorId === currentUserId;
              const canEdit = isOwn && !isDeleted && !isArchived && !isOptimistic;
              const canDelete =
                (isOwn || hasRole(myRole, "admin")) && !isDeleted && !isArchived && !isOptimistic;
              const canReact = !isDeleted && !isArchived && !isOptimistic;
              const isEditing = editingId === msg.id;
              const isHighlighted = highlightedMessageId === msg.id;
              const isPinned = Boolean(msg.pinnedAt);
              const canPinOrUnpin =
                Boolean(onTogglePin) &&
                !isDeleted &&
                !isArchived &&
                !isOptimistic &&
                (!isPinned || msg.pinnedBy === currentUserId || hasRole(myRole, "admin"));
              const canReplyInThread =
                Boolean(onOpenThread) && !isDeleted && !isOptimistic && !msg.parentId;
              const canMarkUnread = Boolean(onMarkUnread) && !isDeleted && !isOptimistic;
              const showHoverToolbar =
                !isEditing &&
                (canReact ||
                  canReplyInThread ||
                  canPinOrUnpin ||
                  canMarkUnread ||
                  canEdit ||
                  canDelete);

              return (
                <div
                  key={virtualItem.key}
                  data-index={virtualItem.index}
                  ref={rowVirtualizer.measureElement}
                  className="pb-1"
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                >
                  {showDateDivider && dateLabel && (
                    <div
                      role="separator"
                      aria-label={`Date ${dateLabel}`}
                      className="flex items-center gap-4 my-5 select-none"
                    >
                      <div className="flex-1 h-px bg-[var(--border-subtle)]" />
                      <span className="font-display italic text-[14px] text-muted px-1">
                        {dateLabel}
                      </span>
                      <div className="flex-1 h-px bg-[var(--border-subtle)]" />
                    </div>
                  )}

                  {showUnreadDivider && (
                    <div
                      role="separator"
                      aria-label="New messages"
                      data-unread-divider="true"
                      className="flex items-center gap-2 my-2 select-none"
                    >
                      <div className="flex-1 h-px bg-danger/70" />
                      <span className="font-mono text-[10.5px] font-bold text-danger uppercase tracking-wider px-2 py-0.5 rounded-full bg-[var(--status-danger-soft)] border border-danger/30">
                        New messages
                      </span>
                      <div className="flex-1 h-px bg-danger/70" />
                    </div>
                  )}

                  {msg.kind === "system" ? (
                    <div className="py-1.5 px-3 my-1 rounded-md bg-subtle border border-dashed border-[var(--border-hairline)] flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                      <Terminal className="h-3.5 w-3.5 text-primary shrink-0" />
                      <span>
                        {msg.author.displayName} {msg.body ?? "updated the channel"}
                      </span>
                      <span className="text-[11px] tabular-nums opacity-75">
                        {formatMessageTime(msg.createdAt)}
                      </span>
                    </div>
                  ) : (
                    <div
                      data-message-id={msg.id}
                      className={`group relative rounded-lg px-2.5 transition-colors ${
                        grouped ? "py-1" : "py-2 mt-1.5"
                      } ${
                        isHighlighted
                          ? "flash-jump-highlight ring-1 ring-primary/50"
                          : "hover:bg-[var(--bg-hover)]"
                      } ${isPending ? "opacity-60" : ""}`}
                    >
                      {/* Floating Hover Action Toolbar */}
                      {showHoverToolbar && (
                        <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-events-none group-hover:pointer-events-auto focus-within:pointer-events-auto absolute -top-3 right-2 sm:right-3 max-w-[calc(100%-1rem)] overflow-x-auto bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-md rounded-lg flex items-center p-0.5 gap-0.5 z-10 transition-opacity">
                          {canReact && (
                            <>
                              {QUICK_REACTION_EMOJIS.map((emoji) => {
                                const already = msg.reactions.find((r) => r.emoji === emoji);
                                return (
                                  <button
                                    key={emoji}
                                    type="button"
                                    onClick={() =>
                                      onToggleReaction(msg.id, emoji, Boolean(already?.reactedByMe))
                                    }
                                    aria-label={`React with ${emoji}`}
                                    title={`React with ${emoji}`}
                                    className="w-6 h-6 rounded hover:bg-[var(--bg-hover)] flex items-center justify-center text-xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                                  >
                                    {emoji}
                                  </button>
                                );
                              })}
                              <button
                                type="button"
                                aria-label="Add reaction"
                                title="Add reaction"
                                onClick={() =>
                                  setReactionPickerMsgId((cur) => (cur === msg.id ? null : msg.id))
                                }
                                className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                              >
                                <SmilePlus className="h-3.5 w-3.5" />
                              </button>
                              {(canReplyInThread || canPinOrUnpin || canEdit || canDelete) && (
                                <div className="w-px h-4 bg-[var(--border-hairline)] mx-0.5" />
                              )}
                            </>
                          )}

                          {canReplyInThread && (
                            <button
                              type="button"
                              onClick={() => onOpenThread!(msg.id)}
                              aria-label="Reply in thread"
                              title="Reply in thread"
                              className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                            >
                              <MessageSquare className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {canPinOrUnpin && (
                            <button
                              type="button"
                              onClick={() => onTogglePin!(msg)}
                              aria-label={isPinned ? "Unpin from channel" : "Pin to channel"}
                              title={isPinned ? "Unpin from channel" : "Pin to channel"}
                              className={`p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                                isPinned
                                  ? "text-warning"
                                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              {isPinned ? (
                                <PinOff className="h-3.5 w-3.5" />
                              ) : (
                                <Pin className="h-3.5 w-3.5" />
                              )}
                            </button>
                          )}
                          {canMarkUnread && (
                            <button
                              type="button"
                              onClick={() => onMarkUnread!(msg)}
                              aria-label="Mark as unread"
                              title="Mark as unread"
                              className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                            >
                              <Mail className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {onToggleSave && (
                            <button
                              type="button"
                              onClick={() =>
                                onToggleSave(msg, Boolean(savedMessageIds?.has(msg.id)))
                              }
                              aria-label={
                                savedMessageIds?.has(msg.id)
                                  ? "Remove from saved items"
                                  : "Save item"
                              }
                              title={
                                savedMessageIds?.has(msg.id)
                                  ? "Remove from saved items"
                                  : "Save item"
                              }
                              className={`p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                                savedMessageIds?.has(msg.id)
                                  ? "text-primary"
                                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              }`}
                            >
                              <Bookmark
                                className={`h-3.5 w-3.5 ${
                                  savedMessageIds?.has(msg.id) ? "fill-current" : ""
                                }`}
                              />
                            </button>
                          )}
                          {workspaceId && !msg.isOneTimeView && !msg.ephemeralExpiresAt && (
                            <button
                              type="button"
                              onClick={() => setForwardTargetMsg(msg)}
                              aria-label="Forward message"
                              title="Forward message"
                              className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                            >
                              <Forward className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {onScheduleReminder && (
                            <div className="relative">
                              <button
                                type="button"
                                onClick={() => {
                                  setShowCustomReminderInput(false);
                                  setReminderTargetId((prev) => (prev === msg.id ? null : msg.id));
                                }}
                                aria-label="Remind me"
                                title="Remind me"
                                className={`p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                                  reminderTargetId === msg.id
                                    ? "text-primary"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                              >
                                <Clock className="h-3.5 w-3.5" />
                              </button>
                              {reminderTargetId === msg.id && (
                                <div
                                  role="dialog"
                                  aria-label="Schedule reminder"
                                  className="absolute right-0 top-full mt-1 z-30 w-56 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 shadow-xl text-xs"
                                >
                                  <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Remind me
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onScheduleReminder(
                                        msg,
                                        { delaySeconds: 20 * 60 },
                                        "20 minutes",
                                      );
                                      setReminderTargetId(null);
                                    }}
                                    className="w-full text-left px-2 py-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer"
                                  >
                                    In 20 minutes
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onScheduleReminder(msg, { delaySeconds: 60 * 60 }, "1 hour");
                                      setReminderTargetId(null);
                                    }}
                                    className="w-full text-left px-2 py-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer"
                                  >
                                    In 1 hour
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onScheduleReminder(
                                        msg,
                                        { delaySeconds: 3 * 60 * 60 },
                                        "3 hours",
                                      );
                                      setReminderTargetId(null);
                                    }}
                                    className="w-full text-left px-2 py-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer"
                                  >
                                    In 3 hours
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const tomorrow = new Date();
                                      tomorrow.setDate(tomorrow.getDate() + 1);
                                      tomorrow.setHours(9, 0, 0, 0);
                                      onScheduleReminder(
                                        msg,
                                        { dueAt: tomorrow.toISOString() },
                                        "Tomorrow at 9:00 AM",
                                      );
                                      setReminderTargetId(null);
                                    }}
                                    className="w-full text-left px-2 py-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer"
                                  >
                                    Tomorrow at 9:00 AM
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setShowCustomReminderInput((v) => !v)}
                                    className="w-full text-left px-2 py-1.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-primary)] cursor-pointer"
                                  >
                                    Custom...
                                  </button>
                                  {showCustomReminderInput && (
                                    <div className="mt-1 border-t border-[var(--border-subtle)] pt-1.5 px-1 space-y-1.5">
                                      <input
                                        type="datetime-local"
                                        value={customReminderAt}
                                        onChange={(e) => setCustomReminderAt(e.target.value)}
                                        className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
                                      />
                                      <div className="flex justify-end gap-1">
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="ghost"
                                          onClick={() => setReminderTargetId(null)}
                                          className="h-6 px-2 text-[11px]"
                                        >
                                          Cancel
                                        </Button>
                                        <Button
                                          type="button"
                                          size="sm"
                                          disabled={!customReminderAt}
                                          onClick={() => {
                                            const parsed = new Date(customReminderAt);
                                            if (Number.isNaN(parsed.getTime())) return;
                                            onScheduleReminder(
                                              msg,
                                              { dueAt: parsed.toISOString() },
                                              parsed.toLocaleString(),
                                            );
                                            setCustomReminderAt("");
                                            setShowCustomReminderInput(false);
                                            setReminderTargetId(null);
                                          }}
                                          className="h-6 px-2 text-[11px]"
                                        >
                                          Set
                                        </Button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => startEdit(msg)}
                              aria-label="Edit message"
                              title="Edit message"
                              className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => setDeleteTargetId(msg.id)}
                              aria-label="Delete message"
                              title="Delete message"
                              className="p-1 rounded text-[var(--text-secondary)] hover:text-danger hover:bg-[var(--status-danger-soft)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      )}

                      {reactionPickerMsgId === msg.id && canReact && (
                        <div className="absolute right-3 top-6 z-30">
                          <EmojiPicker
                            align="right"
                            onClose={() => setReactionPickerMsgId(null)}
                            onSelect={(emoji) => {
                              const already = msg.reactions.find((r) => r.emoji === emoji);
                              setReactionPickerMsgId(null);
                              onToggleReaction(msg.id, emoji, Boolean(already?.reactedByMe));
                            }}
                          />
                        </div>
                      )}

                      <div className="flex items-start gap-3">
                        {grouped ? (
                          <div className="w-12 shrink-0 pt-0.5 select-none text-right pr-1">
                            <span className="opacity-0 group-hover:opacity-100 text-[11px] text-[var(--text-muted)] tabular-nums whitespace-nowrap">
                              {formatMessageTime(msg.createdAt)}
                            </span>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setMentionProfileUserId(msg.authorId)}
                            className={`w-9 h-9 rounded-full flex items-center justify-center text-xs font-semibold shrink-0 mt-0.5 cursor-pointer shadow-sm transition-opacity hover:opacity-90 ${getAvatarTone(msg.authorId)}`}
                            title={`View ${msg.author.displayName}`}
                          >
                            {getInitials(msg.author.displayName)}
                          </button>
                        )}

                        <div className="flex-1 min-w-0">
                          {!isDeleted && !isOptimistic && msg.pinnedAt && (
                            <div
                              data-testid={`pinned-badge-${msg.id}`}
                              className="inline-flex items-center gap-1 text-[11.5px] font-medium text-warning mb-0.5"
                            >
                              <Pin className="h-3 w-3" />
                              <span>Pinned by {msg.pinnedByName ?? "Member"}</span>
                            </div>
                          )}
                          {!grouped &&
                            (() => {
                              const authorMeta = memberById.get(msg.authorId);
                              const primaryCustomRole = authorMeta?.customRoles?.[0];
                              const statusEmoji = authorMeta?.customStatusEmoji ?? null;
                              const statusText = authorMeta?.customStatusText ?? null;
                              return (
                                <div className="flex items-center gap-2 flex-wrap mb-0.5">
                                  <button
                                    type="button"
                                    onClick={() => setMentionProfileUserId(msg.authorId)}
                                    className="text-[14px] font-semibold text-[var(--text-primary)] hover:underline cursor-pointer"
                                  >
                                    {msg.author.displayName}
                                  </button>
                                  {authorMeta?.role && authorMeta.role !== "member" && (
                                    <RolePill role={authorMeta.role} />
                                  )}
                                  {primaryCustomRole && (
                                    <RolePill
                                      role={primaryCustomRole.name}
                                      color={primaryCustomRole.color}
                                    />
                                  )}
                                  {(statusEmoji || statusText) && (
                                    <span
                                      title={statusText ?? undefined}
                                      aria-label={statusText ?? "Custom status"}
                                      className="text-xs leading-none"
                                    >
                                      {statusEmoji ?? "💬"}
                                    </span>
                                  )}
                                  <span className="text-[11.5px] text-[var(--text-muted)] tabular-nums">
                                    {formatMessageTime(msg.createdAt)}
                                  </span>
                                  {msg.ephemeralExpiresAt && (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--status-warning-soft)] border border-[var(--status-warning)]/25 font-mono text-[10px] text-warning">
                                      ⏳{" "}
                                      {(() => {
                                        const diffMs =
                                          new Date(msg.ephemeralExpiresAt).getTime() - Date.now();
                                        if (diffMs <= 0) return "Expiring";
                                        const mins = Math.ceil(diffMs / 60_000);
                                        if (mins < 60) return `Expires in ${mins}m`;
                                        const hrs = Math.ceil(mins / 60);
                                        if (hrs < 48) return `Expires in ${hrs}h`;
                                        return `Expires in ${Math.ceil(hrs / 24)}d`;
                                      })()}
                                    </span>
                                  )}
                                  {isPending && (
                                    <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-primary">
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                      <span>sending...</span>
                                      {msg.clientMsgId &&
                                        heldClientMsgIds?.has(msg.clientMsgId) &&
                                        onUndoSend && (
                                          <button
                                            type="button"
                                            onClick={() => onUndoSend(msg.clientMsgId!)}
                                            className="rounded px-1.5 py-0.5 text-[11px] font-semibold text-warning hover:bg-[var(--status-warning-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                                          >
                                            Undo
                                          </button>
                                        )}
                                    </span>
                                  )}
                                </div>
                              );
                            })()}

                          {isDeleted ? (
                            <p className="text-[13px] italic text-[var(--text-muted)] py-0.5">
                              This message was deleted
                            </p>
                          ) : isEditing ? (
                            <div className="space-y-2 py-1 max-w-2xl">
                              <textarea
                                aria-label="Edit message"
                                value={editDraft}
                                onChange={(e) => setEditDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Escape") {
                                    e.preventDefault();
                                    cancelEdit();
                                  } else if (e.key === "Enter" && !e.shiftKey) {
                                    e.preventDefault();
                                    void submitEdit(msg.id);
                                  }
                                }}
                                rows={2}
                                className="w-full rounded-lg border border-primary bg-[var(--bg-elevated)] px-3 py-2 text-[13.5px] text-[var(--text-primary)] focus:outline-none"
                              />
                              <div className="flex items-center gap-2 text-xs">
                                <Button
                                  size="sm"
                                  onClick={() => void submitEdit(msg.id)}
                                  disabled={
                                    isSavingEdit ||
                                    editDraft.trim().length === 0 ||
                                    editDraft.trim().length > MAX_MESSAGE_BODY_LENGTH
                                  }
                                >
                                  Save
                                </Button>
                                <Button size="sm" variant="ghost" onClick={cancelEdit}>
                                  <X className="h-3.5 w-3.5 mr-1" />
                                  Cancel
                                </Button>
                              </div>
                            </div>
                          ) : msg.isOneTimeView ? (
                            <div className="my-1">
                              {revealedSecrets[msg.id] ? (
                                <div className="rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] p-3 space-y-1.5 max-w-xl">
                                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-warning">
                                    <Lock className="h-3.5 w-3.5" />
                                    <span>Revealed Secret Message</span>
                                  </div>
                                  <p className="text-[13px] text-[var(--text-primary)] whitespace-pre-wrap break-words">
                                    {revealedSecrets[msg.id]}
                                  </p>
                                  <p className="text-[11px] text-[var(--text-muted)]">
                                    This message has been destroyed from the server.
                                  </p>
                                </div>
                              ) : msg.oneTimeViewedAt ? (
                                <p className="text-[12.5px] italic text-[var(--text-muted)] py-0.5">
                                  🔒 [This secret message has been viewed and destroyed]
                                </p>
                              ) : (
                                <div className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-[var(--accent-primary-soft)] px-3 py-2 shadow-sm">
                                  <span className="text-xs font-medium text-primary">
                                    🔒 One-Time Secret Message
                                  </span>
                                  <span className="text-[var(--text-muted)]">•</span>
                                  <button
                                    type="button"
                                    disabled={Boolean(revealingSecretIds[msg.id])}
                                    onClick={() => void handleRevealSecret(msg.id)}
                                    className="rounded px-2 py-0.5 text-xs font-semibold bg-primary hover:bg-primary-hover text-primary-foreground transition-colors disabled:opacity-50 cursor-pointer"
                                  >
                                    {revealingSecretIds[msg.id]
                                      ? "Revealing..."
                                      : "Click to Reveal & Destroy"}
                                  </button>
                                </div>
                              )}
                            </div>
                          ) : msg.kind === "poll" && msg.poll && workspaceId ? (
                            <PollCard
                              poll={msg.poll}
                              workspaceId={workspaceId}
                              currentUserId={currentUserId}
                              myRole={myRole}
                              onPollUpdated={(updatedPoll) => {
                                queryClient.setQueryData<ChannelMessageCache>(
                                  messageKeys.channel(workspaceId, msg.channelId),
                                  (prev) => {
                                    if (!prev) return prev;
                                    return {
                                      ...prev,
                                      messages: prev.messages.map((m) =>
                                        m.id === msg.id ? { ...m, poll: updatedPoll } : m,
                                      ),
                                    };
                                  },
                                );
                              }}
                            />
                          ) : (
                            <div>
                              <FormattedBody
                                body={msg.body ?? ""}
                                mentionTargets={mentionTargets}
                                currentUserId={currentUserId}
                                onMentionClick={(uid) => setMentionProfileUserId(uid)}
                                highlightKeywords={highlightKeywords}
                              />
                              {msg.editedAt &&
                                (workspaceId &&
                                (msg.authorId === currentUserId || hasRole(myRole, "admin")) ? (
                                  <button
                                    type="button"
                                    onClick={() => void openEditHistory(msg)}
                                    className="inline-block font-mono text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded"
                                    title={`Edited ${formatMessageTime(msg.editedAt)} — view edit history`}
                                  >
                                    (edited)
                                  </button>
                                ) : (
                                  <span
                                    className="inline-block font-mono text-[11px] text-[var(--text-muted)]"
                                    title={`Edited ${formatMessageTime(msg.editedAt)}`}
                                  >
                                    (edited)
                                  </span>
                                ))}
                              {msg.forwardedFrom && (
                                <div className="mt-1.5 rounded-lg border border-[var(--border-hairline)] border-l-2 border-l-primary bg-[var(--bg-elevated)]/70 px-3 py-2 text-xs space-y-1 max-w-xl">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (!workspaceId || !msg.forwardedFrom) return;
                                      window.location.assign(
                                        `/w/${workspaceId}/c/${msg.forwardedFrom.channelId}?jump=${msg.forwardedFrom.messageId}`,
                                      );
                                    }}
                                    className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-primary hover:underline cursor-pointer text-left"
                                  >
                                    <span>
                                      ↪ Forwarded from #{msg.forwardedFrom.channelName} •{" "}
                                      {msg.forwardedFrom.authorName} •{" "}
                                      {formatMessageTime(msg.forwardedFrom.createdAt)}
                                    </span>
                                  </button>
                                  <p className="text-[12.5px] text-[var(--text-secondary)] whitespace-pre-wrap break-words">
                                    {msg.forwardedFrom.originalSnippet}
                                  </p>
                                </div>
                              )}
                            </div>
                          )}

                          {grouped && isPending && (
                            <div className="mt-0.5 inline-flex items-center gap-1.5 font-mono text-[11px] text-primary">
                              <Loader2 className="h-3 w-3 animate-spin" />
                              <span>sending...</span>
                              {msg.clientMsgId &&
                                heldClientMsgIds?.has(msg.clientMsgId) &&
                                onUndoSend && (
                                  <button
                                    type="button"
                                    onClick={() => onUndoSend(msg.clientMsgId!)}
                                    className="rounded px-1.5 py-0.5 text-[11px] font-semibold text-warning hover:bg-[var(--status-warning-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                                  >
                                    Undo
                                  </button>
                                )}
                            </div>
                          )}

                          {!isDeleted &&
                            msg.body &&
                            /^https?:\/\/\S+\.(?:gif|webp)(?:\?\S*)?$/i.test(msg.body.trim()) && (
                              <div className="mt-2">
                                <div className="inline-block overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
                                  <img
                                    src={msg.body.trim()}
                                    alt="GIF preview"
                                    loading="lazy"
                                    className="max-h-64 max-w-xs sm:max-w-sm object-contain"
                                  />
                                </div>
                              </div>
                            )}

                          {!isDeleted && Array.isArray(msg.blocks) && msg.blocks.length > 0 && (
                            <BlockKitRenderer
                              blocks={msg.blocks}
                              workspaceId={workspaceId ?? ""}
                              channelId={msg.channelId}
                              messageId={msg.id}
                            />
                          )}

                          {!isDeleted && msg.attachments && msg.attachments.length > 0 && (
                            <div className="mt-2 space-y-2" aria-label="Message attachments">
                              {(() => {
                                const imageAttachments = msg.attachments.filter((att) =>
                                  att.mimeType.startsWith("image/"),
                                );
                                const fileAttachments = msg.attachments.filter(
                                  (att) => !att.mimeType.startsWith("image/"),
                                );
                                return (
                                  <>
                                    {imageAttachments.length > 0 && (
                                      <div className="flex flex-wrap gap-2.5">
                                        {imageAttachments.map((att) => {
                                          if (att.quarantineStatus === "infected") {
                                            return (
                                              <div
                                                key={att.id}
                                                data-testid="attachment-quarantined"
                                                className="flex items-center gap-2 rounded-lg border border-danger/30 bg-[var(--status-danger-soft)] px-3 py-2 text-xs text-danger"
                                              >
                                                <span className="font-mono font-medium blur-[2px] select-none">
                                                  {att.fileName}
                                                </span>
                                                <span className="font-semibold">
                                                  Quarantined (blocked)
                                                </span>
                                              </div>
                                            );
                                          }
                                          const previewUrl = sanitizeAttachmentUrl(
                                            att.thumbnailUrl || att.url,
                                          );
                                          if (!previewUrl) return null;
                                          return (
                                            <button
                                              key={att.id}
                                              type="button"
                                              aria-label={`Preview ${att.fileName}`}
                                              onClick={() => {
                                                setLightboxZoom(100);
                                                setLightboxAttachment(att);
                                              }}
                                              className="group/img relative overflow-hidden rounded-lg border border-[var(--border-hairline)] hover:border-primary/50 bg-[var(--bg-elevated)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring transition-colors"
                                            >
                                              <img
                                                src={previewUrl}
                                                alt={att.fileName}
                                                loading="lazy"
                                                data-testid="attachment-image"
                                                className="max-h-52 w-full sm:w-auto max-w-full sm:max-w-xs object-cover transition-transform duration-200 group-hover/img:scale-[1.03]"
                                              />
                                            </button>
                                          );
                                        })}
                                      </div>
                                    )}
                                    {fileAttachments.length > 0 && (
                                      <div className="flex flex-wrap gap-2.5">
                                        {fileAttachments.map((att) => {
                                          if (att.quarantineStatus === "infected") {
                                            return (
                                              <div
                                                key={att.id}
                                                data-testid="attachment-quarantined"
                                                className="flex items-center gap-2 rounded-lg border border-danger/30 bg-[var(--status-danger-soft)] px-3.5 py-2.5 text-xs text-danger max-w-full sm:max-w-sm"
                                              >
                                                <span className="font-mono font-medium blur-[2px] select-none truncate">
                                                  {att.fileName}
                                                </span>
                                                <span className="font-semibold shrink-0">
                                                  Quarantined (blocked)
                                                </span>
                                              </div>
                                            );
                                          }
                                          const safeUrl = sanitizeAttachmentUrl(att.url);
                                          const FileIcon =
                                            att.mimeType === "application/zip"
                                              ? FileArchive
                                              : FileText;
                                          return (
                                            <div
                                              key={att.id}
                                              data-testid="attachment-file-card"
                                              className="flex items-center gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs max-w-full sm:max-w-sm"
                                            >
                                              <div className="p-2 rounded-lg bg-[var(--accent-primary-soft)] border border-primary/25 text-primary shrink-0">
                                                <FileIcon className="h-4 w-4" />
                                              </div>
                                              <div className="min-w-0 flex-1">
                                                <div className="font-mono font-medium text-[var(--text-primary)] truncate">
                                                  {att.fileName}
                                                </div>
                                                <div className="font-mono text-[11px] text-[var(--text-muted)]">
                                                  {formatAttachmentSize(att.fileSize)}
                                                </div>
                                              </div>
                                              {safeUrl && (
                                                <a
                                                  href={safeUrl}
                                                  download={att.fileName}
                                                  target="_blank"
                                                  rel="noopener noreferrer"
                                                  aria-label={`Download ${att.fileName}`}
                                                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
                                                >
                                                  <Download className="h-3.5 w-3.5" />
                                                </a>
                                              )}
                                            </div>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </>
                                );
                              })()}
                            </div>
                          )}

                          {!isDeleted && !isOptimistic && msg.unfurls && msg.unfurls.length > 0 && (
                            <div className="space-y-1.5" aria-label="Link previews">
                              {msg.unfurls.map((unfurl) =>
                                unfurl.provider === "gdrive" ||
                                unfurl.kind.startsWith("gdrive_") ? (
                                  <GoogleDriveUnfurlCard
                                    key={unfurl.id || unfurl.url}
                                    unfurl={unfurl}
                                  />
                                ) : unfurl.provider === "generic" ||
                                  unfurl.kind === "generic_link" ? (
                                  <a
                                    key={unfurl.id || unfurl.url}
                                    href={sanitizeAttachmentUrl(unfurl.url) ?? "#"}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    data-testid="generic-unfurl-card"
                                    className="mt-1.5 flex items-start gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 text-xs hover:border-primary/40 transition-colors max-w-full sm:max-w-lg"
                                  >
                                    <div className="min-w-0 flex-1 space-y-1">
                                      {typeof unfurl.metadata?.siteName === "string" && (
                                        <div className="text-[11px] font-medium text-[var(--text-muted)] truncate">
                                          {unfurl.metadata.siteName}
                                        </div>
                                      )}
                                      <div className="font-semibold text-[var(--text-primary)] truncate">
                                        {unfurl.title}
                                      </div>
                                      {unfurl.subtitle && (
                                        <div className="text-[var(--text-secondary)] line-clamp-2">
                                          {unfurl.subtitle}
                                        </div>
                                      )}
                                    </div>
                                    {typeof unfurl.metadata?.image === "string" &&
                                      /^https?:\/\//i.test(unfurl.metadata.image) && (
                                        <img
                                          src={unfurl.metadata.image}
                                          alt={unfurl.title}
                                          loading="lazy"
                                          className="h-14 w-20 rounded object-cover shrink-0 border border-[var(--border-hairline)]"
                                        />
                                      )}
                                  </a>
                                ) : (
                                  <GitHubUnfurlCard key={unfurl.id || unfurl.url} unfurl={unfurl} />
                                ),
                              )}
                            </div>
                          )}

                          {/* Failed optimistic send controls */}
                          {isFailed && msg.clientMsgId && (
                            <div className="mt-1.5 inline-flex flex-wrap items-center gap-2 px-2.5 py-1 rounded-lg bg-[var(--status-danger-soft)] border border-danger/35 text-xs font-mono text-danger">
                              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                              <span>{msg.errorMessage || "Failed to send"}</span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => onRetrySend(msg)}
                                className="h-6 px-2 text-xs border-danger/40 text-danger hover:bg-[var(--status-danger-soft)]"
                              >
                                Retry
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => onDiscardPending(msg.clientMsgId!)}
                                className="h-6 px-2 text-xs text-[var(--text-muted)]"
                              >
                                Discard
                              </Button>
                            </div>
                          )}

                          {/* Reaction pills */}
                          {!isDeleted && !isOptimistic && msg.reactions.length > 0 && (
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                              {msg.reactions.map((reaction) => (
                                <button
                                  key={reaction.emoji}
                                  type="button"
                                  disabled={!canReact}
                                  onClick={() =>
                                    onToggleReaction(msg.id, reaction.emoji, reaction.reactedByMe)
                                  }
                                  aria-pressed={reaction.reactedByMe}
                                  aria-label={`Reaction ${reaction.emoji} count ${reaction.count}`}
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[13px] border transition-colors ${
                                    reaction.reactedByMe
                                      ? "bg-[var(--accent-primary-soft)] border-primary/40 text-text font-medium"
                                      : "bg-surface border-[var(--border-hairline)] text-[var(--text-secondary)] hover:bg-subtle"
                                  } ${canReact ? "cursor-pointer" : "cursor-default opacity-80"}`}
                                >
                                  <span>{reaction.emoji}</span>
                                  <span className="text-[12px] tabular-nums">{reaction.count}</span>
                                </button>
                              ))}
                              {canReact && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReactionPickerMsgId((cur) =>
                                      cur === msg.id ? null : msg.id,
                                    )
                                  }
                                  aria-label="Add reaction"
                                  title="Add reaction"
                                  className="w-7 h-7 rounded-full bg-surface hover:bg-subtle border border-[var(--border-hairline)] text-muted hover:text-text flex items-center justify-center text-[13px] cursor-pointer transition-colors"
                                >
                                  +
                                </button>
                              )}
                            </div>
                          )}

                          {/* Thread reply count pill */}
                          {!isDeleted &&
                            !isOptimistic &&
                            !msg.parentId &&
                            (msg.replyCount ?? 0) > 0 && (
                              <div className="mt-2">
                                <button
                                  type="button"
                                  data-testid={`thread-reply-pill-${msg.id}`}
                                  onClick={() => onOpenThread?.(msg.id)}
                                  className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-surface hover:bg-subtle border border-[var(--border-hairline)] shadow-sm text-[13px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                                >
                                  <span className="font-semibold text-primary">
                                    {msg.replyCount} {msg.replyCount === 1 ? "reply" : "replies"}
                                  </span>
                                  {msg.lastReplyAt && (
                                    <span className="text-[12px] font-normal text-muted">
                                      Last reply {formatRelativeReplyTime(msg.lastReplyAt)}
                                    </span>
                                  )}
                                </button>
                              </div>
                            )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {firstUnreadMessageId && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 max-w-[calc(100%-1.5rem)]">
          <Button
            size="sm"
            variant="outline"
            onClick={scrollToFirstUnread}
            className="rounded-full shadow-lg gap-1.5 text-xs bg-[var(--bg-panel)] border-danger/40 text-danger hover:bg-[var(--status-danger-soft)] whitespace-nowrap"
          >
            <ArrowUp className="h-3.5 w-3.5" />
            Jump to first unread
          </Button>
        </div>
      )}

      {showNewMessagesPill && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 max-w-[calc(100%-1.5rem)]">
          <Button
            size="sm"
            onClick={scrollToBottom}
            className="rounded-full shadow-lg gap-1.5 text-xs"
          >
            New messages
            <ArrowDown className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      <Dialog
        open={Boolean(deleteTargetId)}
        onOpenChange={(open) => {
          if (!open) setDeleteTargetId(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete message?</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete this message? This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setDeleteTargetId(null)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void confirmDelete()} disabled={isDeleting}>
              {isDeleting && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />}
              Confirm delete
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(lightboxAttachment)}
        onOpenChange={(open) => {
          if (!open) setLightboxAttachment(null);
        }}
      >
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle className="truncate font-mono text-sm">
              {lightboxAttachment?.fileName}
            </DialogTitle>
            <DialogDescription className="font-mono text-xs">
              {lightboxAttachment ? formatAttachmentSize(lightboxAttachment.fileSize) : ""}
            </DialogDescription>
          </DialogHeader>
          {lightboxAttachment && sanitizeAttachmentUrl(lightboxAttachment.url) && (
            <div className="space-y-3">
              <div className="flex items-center justify-center rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 overflow-auto max-h-[65vh]">
                <img
                  src={sanitizeAttachmentUrl(lightboxAttachment.url)!}
                  alt={lightboxAttachment.fileName}
                  style={{
                    transform: `scale(${lightboxZoom / 100})`,
                    transition: "transform 150ms ease",
                  }}
                  className="max-h-[60vh] max-w-full object-contain rounded"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label="Zoom out"
                    onClick={() => setLightboxZoom((z) => Math.max(75, z - 25))}
                    className="h-8 w-8"
                  >
                    <ZoomOut className="h-3.5 w-3.5" />
                  </Button>
                  <span className="font-mono text-xs text-[var(--text-secondary)] w-12 text-center tabular-nums">
                    {lightboxZoom}%
                  </span>
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label="Zoom in"
                    onClick={() => setLightboxZoom((z) => Math.min(200, z + 25))}
                    className="h-8 w-8"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="icon"
                    variant="outline"
                    aria-label="Reset zoom"
                    onClick={() => setLightboxZoom(100)}
                    className="h-8 w-8"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <a
                  href={sanitizeAttachmentUrl(lightboxAttachment.url)!}
                  download={lightboxAttachment.fileName}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-hover)] px-3 py-1.5 text-xs font-medium text-white transition-colors"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download
                </a>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(mentionProfileMember)}
        onOpenChange={(open) => {
          if (!open) setMentionProfileUserId(null);
        }}
      >
        <DialogContent className="max-w-sm p-0 overflow-hidden">
          {mentionProfileMember && (
            <div>
              <div className="h-16 bg-gradient-to-r from-[var(--accent-primary-soft)] via-subtle to-forest-soft" />
              <div className="px-5 pb-5 -mt-7 relative space-y-4">
                <DialogHeader className="mb-0 pr-0">
                  <div className="flex items-end justify-between gap-2">
                    <div className="relative shrink-0">
                      <div className="h-14 w-14 rounded-2xl bg-primary text-primary-foreground flex items-center justify-center text-base font-bold ring-4 ring-[var(--bg-elevated)]">
                        {getInitials(mentionProfileMember.displayName)}
                      </div>
                      <span className="absolute -bottom-0.5 -right-0.5">
                        <PresenceDot online={Boolean(presenceMap?.[mentionProfileMember.id])} />
                      </span>
                    </div>
                    <span className="rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono px-2 py-0.5 text-[10.5px] uppercase tracking-wide text-[var(--text-primary)]">
                      {mentionProfileMember.role}
                    </span>
                  </div>
                  <div className="pt-2">
                    <DialogTitle className="truncate">
                      {mentionProfileMember.displayName}
                    </DialogTitle>
                    <DialogDescription className="flex items-center gap-2 mt-0.5 font-mono text-xs">
                      <span>{presenceMap?.[mentionProfileMember.id] ? "Online" : "Offline"}</span>
                    </DialogDescription>
                  </div>
                </DialogHeader>

                {(mentionProfileMember.customStatusEmoji ||
                  mentionProfileMember.customStatusText) && (
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] flex items-center gap-1.5">
                    {mentionProfileMember.customStatusEmoji && (
                      <span>{mentionProfileMember.customStatusEmoji}</span>
                    )}
                    {mentionProfileMember.customStatusText && (
                      <span>{mentionProfileMember.customStatusText}</span>
                    )}
                  </div>
                )}

                <div className="pt-3 border-t border-[var(--border-hairline)] space-y-1.5 text-xs">
                  {mentionProfileMember.email && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--text-muted)]">Email</span>
                      <span className="font-mono text-[var(--text-primary)] truncate">
                        {mentionProfileMember.email}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-muted)]">Local Time</span>
                    <span className="font-mono text-[var(--text-primary)] tabular-nums">
                      {new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </div>
                </div>

                {onStartDirectMessage && mentionProfileMember.id !== currentUserId && (
                  <Button
                    type="button"
                    variant="primary"
                    className="w-full gap-2"
                    onClick={() => {
                      const targetId = mentionProfileMember.id;
                      setMentionProfileUserId(null);
                      void onStartDirectMessage(targetId);
                    }}
                  >
                    <MessageSquare className="h-4 w-4" />
                    <span>Send Message</span>
                  </Button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Edit History Dialog */}
      <Dialog
        open={Boolean(editHistoryMsg)}
        onOpenChange={(open) => {
          if (!open) setEditHistoryMsg(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Edit history</DialogTitle>
            <DialogDescription>Previous versions of this message (newest first).</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {editHistoryLoading && editHistoryItems.length === 0 ? (
              <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] py-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Loading edit history...</span>
              </div>
            ) : editHistoryError ? (
              <p className="text-xs text-danger">{editHistoryError}</p>
            ) : editHistoryItems.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">No previous edits recorded.</p>
            ) : (
              editHistoryItems.map((edit) => (
                <div
                  key={edit.id}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-[var(--text-muted)]">
                    <span className="truncate">{edit.editedByName}</span>
                    <span className="tabular-nums shrink-0">
                      {formatMessageTime(edit.editedAt)}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-primary)] whitespace-pre-wrap break-words">
                    {edit.previousBody}
                  </p>
                </div>
              ))
            )}
            {editHistoryHasMore && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => void loadOlderEditHistory()}
                disabled={editHistoryLoading}
                className="w-full"
              >
                Load older edits
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {workspaceId && (
        <ForwardMessageModal
          open={forwardTargetMsg !== null}
          onOpenChange={(open) => {
            if (!open) setForwardTargetMsg(null);
          }}
          workspaceId={workspaceId}
          message={forwardTargetMsg}
        />
      )}
    </div>
  );
}
