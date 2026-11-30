import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { hasRole, MAX_MESSAGE_BODY_LENGTH, type WorkspaceRole } from "@empulz/shared";
import {
  AlertCircle,
  ArrowDown,
  Bookmark,
  Clock,
  Download,
  FileArchive,
  FileText,
  Loader2,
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
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import type { AttachmentDto, CachedMessage } from "../../lib/message-cache";
import type { MentionTarget } from "../../lib/markdown-lite";
import type { WorkspaceMemberDto } from "../../lib/workspace-api";
import { useRealtimeStore } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { PresenceDot } from "../workspace/presence-dot";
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
  onStartDirectMessage,
  savedMessageIds,
  onToggleSave,
  onScheduleReminder,
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const prevTailIdRef = useRef<string | null>(null);
  const prependAnchorRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);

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
  const presenceMap = useRealtimeStore((s) =>
    workspaceId ? s.presenceByWorkspace[workspaceId] : undefined,
  );
  const [entrySnapshot] = useState(() => ({
    lastReadId: initialLastReadId,
    hasUnread: hasInitialUnread,
  }));

  const memberById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const mentionProfileMember = mentionProfileUserId
    ? (memberById.get(mentionProfileUserId) ?? null)
    : null;

  const mentionTargets = useMemo<MentionTarget[]>(
    () => members.map((m) => ({ userId: m.id, displayName: m.displayName })),
    [members],
  );

  // Identify the first unread message id relative to initialLastReadId when channel loaded with unread state
  const firstUnreadMessageId = useMemo(() => {
    if (!entrySnapshot.hasUnread) return null;
    for (const msg of messages) {
      if (msg.optimisticStatus) continue;
      if (!entrySnapshot.lastReadId || msg.id > entrySnapshot.lastReadId) {
        return msg.id;
      }
    }
    return null;
  }, [entrySnapshot.hasUnread, entrySnapshot.lastReadId, messages]);

  const latestConfirmedId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i]!;
      if (!m.optimisticStatus) return m.id;
    }
    return null;
  }, [messages]);

  useEffect(() => {
    if (!highlightedMessageId) {
      lastScrolledJumpIdRef.current = null;
      return;
    }
    if (lastScrolledJumpIdRef.current === highlightedMessageId) return;
    const container = scrollRef.current;
    if (!container) return;
    const safeId = highlightedMessageId.replace(/[^a-zA-Z0-9_-]/g, "");
    const target = container.querySelector(`[data-message-id="${safeId}"]`);
    if (target && typeof target.scrollIntoView === "function") {
      lastScrolledJumpIdRef.current = highlightedMessageId;
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [highlightedMessageId, messages]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNear = distanceFromBottom < 80;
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
      const { scrollHeight, scrollTop } = prependAnchorRef.current;
      prependAnchorRef.current = null;
      el.scrollTop = el.scrollHeight - scrollHeight + scrollTop;
      return;
    }

    const tail = messages.length > 0 ? messages[messages.length - 1]! : null;
    const tailId = tail?.id ?? null;
    const prevTailId = prevTailIdRef.current;
    prevTailIdRef.current = tailId;

    if (!tailId) return;

    const isInitialLoad = prevTailId === null;
    const tailChanged = prevTailId !== tailId;

    if (
      isInitialLoad ||
      (tailChanged && (nearBottomRef.current || Boolean(tail?.optimisticStatus)))
    ) {
      el.scrollTop = el.scrollHeight;
      nearBottomRef.current = true;
      onPinnedChange?.(true);
      setShowNewMessagesPill(false);
    } else if (tailChanged && !nearBottomRef.current) {
      setShowNewMessagesPill(true);
    }
  }, [messages, onPinnedChange]);

  const handleLoadOlderClick = async () => {
    const el = scrollRef.current;
    if (el) {
      prependAnchorRef.current = {
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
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
        <Loader2 className="h-4 w-4 animate-spin mr-2 text-indigo-400" />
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
        className="flex-1 overflow-y-auto px-4 py-3 space-y-1"
      >
        {hasMore && (
          <div className="flex justify-center py-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={handleLoadOlderClick}
              disabled={isLoadingOlder}
              className="rounded-full px-3.5 py-1 h-7 font-mono text-[11px] gap-1.5"
            >
              {isLoadingOlder && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Load older messages
            </Button>
          </div>
        )}

        {messages.length === 0 ? (
          <div className="h-full min-h-[160px] flex items-center justify-center text-sm text-[var(--text-muted)]">
            No messages yet. Start the conversation below.
          </div>
        ) : (
          messages.map((msg, idx) => {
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
            const showHoverToolbar =
              !isEditing && (canReact || canReplyInThread || canPinOrUnpin || canEdit || canDelete);

            return (
              <React.Fragment key={msg.id}>
                {showDateDivider && dateLabel && (
                  <div
                    role="separator"
                    aria-label={`Date ${dateLabel}`}
                    className="flex items-center gap-3 my-3 select-none"
                  >
                    <div className="flex-1 h-px bg-[var(--border-hairline)]" />
                    <span className="px-3 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-hairline)] font-mono text-[11px] font-medium text-[var(--text-secondary)]">
                      {dateLabel}
                    </span>
                    <div className="flex-1 h-px bg-[var(--border-hairline)]" />
                  </div>
                )}

                {showUnreadDivider && (
                  <div
                    role="separator"
                    aria-label="New messages"
                    className="flex items-center gap-2 my-2 select-none"
                  >
                    <div className="flex-1 h-px bg-rose-500/70" />
                    <span className="font-mono text-[10.5px] font-bold text-rose-400 uppercase tracking-wider px-2 py-0.5 rounded-full bg-rose-500/10 border border-rose-500/30">
                      New
                    </span>
                    <div className="flex-1 h-px bg-rose-500/70" />
                  </div>
                )}

                {msg.kind === "system" ? (
                  <div className="py-1.5 px-3 my-1 rounded-md bg-white/[0.02] border border-dashed border-[var(--border-hairline)] flex items-center justify-center gap-2 text-xs text-[var(--text-muted)] font-mono">
                    <Terminal className="h-3.5 w-3.5 text-indigo-400 shrink-0" />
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
                        ? "flash-jump-highlight ring-1 ring-indigo-500/50"
                        : "hover:bg-[var(--bg-hover)]"
                    } ${isPending ? "opacity-60" : ""}`}
                  >
                    {/* Floating Hover Action Toolbar */}
                    {showHoverToolbar && (
                      <div className="opacity-0 group-hover:opacity-100 focus-within:opacity-100 pointer-events-none group-hover:pointer-events-auto focus-within:pointer-events-auto absolute -top-3 right-3 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-md rounded-lg flex items-center p-0.5 gap-0.5 z-10 transition-opacity">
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
                                  className="w-6 h-6 rounded hover:bg-[var(--bg-hover)] flex items-center justify-center text-xs cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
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
                              className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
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
                            className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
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
                            className={`p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                              isPinned
                                ? "text-amber-400"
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
                        {onToggleSave && (
                          <button
                            type="button"
                            onClick={() => onToggleSave(msg, Boolean(savedMessageIds?.has(msg.id)))}
                            aria-label={
                              savedMessageIds?.has(msg.id) ? "Remove from saved items" : "Save item"
                            }
                            title={
                              savedMessageIds?.has(msg.id) ? "Remove from saved items" : "Save item"
                            }
                            className={`p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                              savedMessageIds?.has(msg.id)
                                ? "text-indigo-400"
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
                              className={`p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                                reminderTargetId === msg.id
                                  ? "text-indigo-400"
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
                            className="p-1 rounded text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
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
                            className="p-1 rounded text-[var(--text-secondary)] hover:text-rose-400 hover:bg-rose-500/15 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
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
                        <div className="w-9 shrink-0 pt-0.5 select-none text-right pr-1">
                          <span className="opacity-0 group-hover:opacity-100 font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                            {formatMessageTime(msg.createdAt)}
                          </span>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setMentionProfileUserId(msg.authorId)}
                          className="w-9 h-9 rounded-lg bg-indigo-600/20 border border-indigo-500/30 text-indigo-400 flex items-center justify-center text-xs font-bold shrink-0 mt-0.5 cursor-pointer hover:border-indigo-400 transition-colors"
                          title={`View ${msg.author.displayName}`}
                        >
                          {getInitials(msg.author.displayName)}
                        </button>
                      )}

                      <div className="flex-1 min-w-0">
                        {!isDeleted && !isOptimistic && msg.pinnedAt && (
                          <div
                            data-testid={`pinned-badge-${msg.id}`}
                            className="inline-flex items-center gap-1 text-[11px] font-mono font-medium text-amber-400 mb-0.5"
                          >
                            <Pin className="h-3 w-3" />
                            <span>Pinned by {msg.pinnedByName ?? "Member"}</span>
                          </div>
                        )}
                        {!grouped &&
                          (() => {
                            const authorMeta = memberById.get(msg.authorId);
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
                                {(statusEmoji || statusText) && (
                                  <span
                                    title={statusText ?? undefined}
                                    aria-label={statusText ?? "Custom status"}
                                    className="text-xs leading-none"
                                  >
                                    {statusEmoji ?? "💬"}
                                  </span>
                                )}
                                <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                                  {formatMessageTime(msg.createdAt)}
                                </span>
                                {isPending && (
                                  <span className="inline-flex items-center gap-1 font-mono text-[11px] text-indigo-400">
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                    <span>sending...</span>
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
                              className="w-full rounded-lg border border-indigo-500 bg-[var(--bg-elevated)] px-3 py-2 text-[13.5px] text-[var(--text-primary)] focus:outline-none"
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
                        ) : (
                          <div>
                            <FormattedBody
                              body={msg.body ?? ""}
                              mentionTargets={mentionTargets}
                              currentUserId={currentUserId}
                              onMentionClick={(uid) => setMentionProfileUserId(uid)}
                            />
                            {msg.editedAt && (
                              <span
                                className="inline-block font-mono text-[11px] text-[var(--text-muted)]"
                                title={`Edited ${formatMessageTime(msg.editedAt)}`}
                              >
                                (edited)
                              </span>
                            )}
                          </div>
                        )}

                        {grouped && isPending && (
                          <div className="mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] text-indigo-400">
                            <Loader2 className="h-3 w-3 animate-spin" />
                            <span>sending...</span>
                          </div>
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
                                        const safeUrl = sanitizeAttachmentUrl(att.url);
                                        if (!safeUrl) return null;
                                        return (
                                          <button
                                            key={att.id}
                                            type="button"
                                            aria-label={`Preview ${att.fileName}`}
                                            onClick={() => {
                                              setLightboxZoom(100);
                                              setLightboxAttachment(att);
                                            }}
                                            className="group/img relative overflow-hidden rounded-lg border border-[var(--border-hairline)] hover:border-indigo-500/50 bg-[var(--bg-elevated)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 transition-colors"
                                          >
                                            <img
                                              src={safeUrl}
                                              alt={att.fileName}
                                              loading="lazy"
                                              data-testid="attachment-image"
                                              className="max-h-52 max-w-xs object-cover transition-transform duration-200 group-hover/img:scale-[1.03]"
                                            />
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                  {fileAttachments.length > 0 && (
                                    <div className="flex flex-wrap gap-2.5">
                                      {fileAttachments.map((att) => {
                                        const safeUrl = sanitizeAttachmentUrl(att.url);
                                        const FileIcon =
                                          att.mimeType === "application/zip"
                                            ? FileArchive
                                            : FileText;
                                        return (
                                          <div
                                            key={att.id}
                                            data-testid="attachment-file-card"
                                            className="flex items-center gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs max-w-sm"
                                          >
                                            <div className="p-2 rounded-lg bg-indigo-500/10 border border-indigo-500/25 text-indigo-400 shrink-0">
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
                              unfurl.provider === "gdrive" || unfurl.kind.startsWith("gdrive_") ? (
                                <GoogleDriveUnfurlCard
                                  key={unfurl.id || unfurl.url}
                                  unfurl={unfurl}
                                />
                              ) : (
                                <GitHubUnfurlCard key={unfurl.id || unfurl.url} unfurl={unfurl} />
                              ),
                            )}
                          </div>
                        )}

                        {/* Failed optimistic send controls */}
                        {isFailed && msg.clientMsgId && (
                          <div className="mt-1.5 inline-flex flex-wrap items-center gap-2 px-2.5 py-1 rounded-lg bg-rose-500/10 border border-rose-500/35 text-xs font-mono text-rose-400">
                            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                            <span>{msg.errorMessage || "Failed to send"}</span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => onRetrySend(msg)}
                              className="h-6 px-2 text-xs border-rose-500/40 text-rose-300 hover:bg-rose-500/20"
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
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs border transition-colors ${
                                  reaction.reactedByMe
                                    ? "bg-indigo-500/20 border-indigo-500/45 text-indigo-300 font-medium"
                                    : "bg-[var(--bg-elevated)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:border-[var(--border-subtle)]"
                                } ${canReact ? "cursor-pointer" : "cursor-default opacity-80"}`}
                              >
                                <span>{reaction.emoji}</span>
                                <span className="font-mono text-[11px] tabular-nums">
                                  {reaction.count}
                                </span>
                              </button>
                            ))}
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
                                className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-indigo-500/[0.08] hover:bg-indigo-500/15 border border-indigo-500/25 text-xs text-indigo-400 font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                              >
                                <span aria-hidden="true">💬</span>
                                <span>
                                  {msg.replyCount} {msg.replyCount === 1 ? "reply" : "replies"}
                                </span>
                                {msg.lastReplyAt && (
                                  <span className="font-mono text-[11px] font-normal text-[var(--text-muted)]">
                                    • Last reply {formatRelativeReplyTime(msg.lastReplyAt)}
                                  </span>
                                )}
                              </button>
                            </div>
                          )}
                      </div>
                    </div>
                  </div>
                )}
              </React.Fragment>
            );
          })
        )}
      </div>

      {showNewMessagesPill && (
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10">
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
              <div className="h-16 bg-gradient-to-r from-indigo-600/30 via-slate-800/40 to-emerald-600/20" />
              <div className="px-5 pb-5 -mt-7 relative space-y-4">
                <DialogHeader className="mb-0 pr-0">
                  <div className="flex items-end justify-between gap-2">
                    <div className="relative shrink-0">
                      <div className="h-14 w-14 rounded-2xl bg-indigo-600 text-white flex items-center justify-center text-base font-bold ring-4 ring-[var(--bg-elevated)]">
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
    </div>
  );
}
