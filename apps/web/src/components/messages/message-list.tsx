import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { hasRole, MAX_MESSAGE_BODY_LENGTH, type WorkspaceRole } from "@empulz/shared";
import {
  ArrowDown,
  Download,
  FileArchive,
  FileText,
  Loader2,
  MessageSquare,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  SmilePlus,
  Trash2,
  X,
} from "lucide-react";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import type { AttachmentDto, CachedMessage } from "../../lib/message-cache";
import type { MentionTarget } from "../../lib/markdown-lite";
import type { WorkspaceMemberDto } from "../../lib/workspace-api";
import { useRealtimeStore } from "../../stores/realtime";
import { PresenceDot } from "../workspace/presence-dot";
import { EmojiPicker } from "./emoji-picker";
import { FormattedBody } from "./formatted-body";
import { GitHubUnfurlCard } from "./github-unfurl-card";

export const QUICK_REACTION_EMOJIS = ["👍", "❤️", "😂", "🎉", "👀"] as const;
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
}: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const nearBottomRef = useRef(true);
  const prevTailIdRef = useRef<string | null>(null);
  const prependAnchorRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);

  const [showNewMessagesPill, setShowNewMessagesPill] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [reactionPickerMsgId, setReactionPickerMsgId] = useState<string | null>(null);
  const [lightboxAttachment, setLightboxAttachment] = useState<AttachmentDto | null>(null);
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
        className="flex-1 flex items-center justify-center p-6 text-sm text-muted"
      >
        <Loader2 className="h-4 w-4 animate-spin mr-2" />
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
          <div className="flex justify-center py-2">
            <Button
              size="sm"
              variant="outline"
              onClick={handleLoadOlderClick}
              disabled={isLoadingOlder}
              className="text-xs gap-1.5"
            >
              {isLoadingOlder && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Load older messages
            </Button>
          </div>
        )}

        {messages.length === 0 ? (
          <div className="h-full min-h-[160px] flex items-center justify-center text-sm text-muted">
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

            return (
              <React.Fragment key={msg.id}>
                {showDateDivider && dateLabel && (
                  <div
                    role="separator"
                    aria-label={`Date ${dateLabel}`}
                    className="flex items-center gap-3 my-3"
                  >
                    <div className="flex-1 h-px bg-border" />
                    <span className="text-[11px] font-medium text-muted px-2 py-0.5 rounded-full border border-border bg-surface">
                      {dateLabel}
                    </span>
                    <div className="flex-1 h-px bg-border" />
                  </div>
                )}

                {showUnreadDivider && (
                  <div
                    role="separator"
                    aria-label="New messages"
                    className="flex items-center gap-2 my-2"
                  >
                    <div className="flex-1 h-px bg-danger/70" />
                    <span className="text-[11px] font-semibold text-danger uppercase tracking-wide">
                      New
                    </span>
                    <div className="flex-1 h-px bg-danger/70" />
                  </div>
                )}

                {msg.kind === "system" ? (
                  <div className="py-1.5 text-center text-xs text-muted">
                    {msg.author.displayName} {msg.body ?? "updated the channel"}
                  </div>
                ) : (
                  <div
                    data-message-id={msg.id}
                    className={`group relative rounded-md px-2 py-1 hover:bg-surface/40 transition-colors ${
                      grouped ? "pt-0.5" : "mt-2 pt-1.5"
                    } ${isPending ? "opacity-70" : ""}`}
                  >
                    <div className="flex items-start gap-2.5">
                      {grouped ? (
                        <div className="w-8 shrink-0 text-[10px] text-muted opacity-0 group-hover:opacity-100 pt-0.5 select-none text-right">
                          {formatMessageTime(msg.createdAt)}
                        </div>
                      ) : (
                        <div className="h-8 w-8 rounded-full bg-primary/10 border border-primary/20 text-primary flex items-center justify-center text-xs font-bold shrink-0 mt-0.5">
                          {getInitials(msg.author.displayName)}
                        </div>
                      )}

                      <div className="flex-1 min-w-0">
                        {!isDeleted && !isOptimistic && msg.pinnedAt && (
                          <div
                            data-testid={`pinned-badge-${msg.id}`}
                            className="flex items-center gap-1 text-[11px] font-medium text-primary mb-0.5"
                          >
                            <span aria-hidden="true">📌</span>
                            <span>Pinned by {msg.pinnedByName ?? "Member"}</span>
                          </div>
                        )}
                        {!grouped &&
                          (() => {
                            const authorMeta = memberById.get(msg.authorId);
                            const statusEmoji = authorMeta?.customStatusEmoji ?? null;
                            const statusText = authorMeta?.customStatusText ?? null;
                            return (
                              <div className="flex items-baseline gap-2 mb-0.5">
                                <span className="text-sm font-semibold text-text">
                                  {msg.author.displayName}
                                </span>
                                {(statusEmoji || statusText) && (
                                  <span
                                    title={statusText ?? undefined}
                                    aria-label={statusText ?? "Custom status"}
                                    className="text-xs leading-none"
                                  >
                                    {statusEmoji ?? "💬"}
                                  </span>
                                )}
                                <span className="text-[11px] text-muted">
                                  {formatMessageTime(msg.createdAt)}
                                </span>
                                {isPending && (
                                  <span className="text-[11px] text-muted">Sending...</span>
                                )}
                              </div>
                            );
                          })()}

                        {isDeleted ? (
                          <p className="text-sm italic text-muted">This message was deleted</p>
                        ) : isEditing ? (
                          <div className="space-y-1.5 py-1">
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
                              className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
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
                              <span className="text-[11px] text-muted">(edited)</span>
                            )}
                          </div>
                        )}

                        {!isDeleted && msg.attachments && msg.attachments.length > 0 && (
                          <div className="mt-1.5 space-y-2" aria-label="Message attachments">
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
                                    <div className="flex flex-wrap gap-2">
                                      {imageAttachments.map((att) => {
                                        const safeUrl = sanitizeAttachmentUrl(att.url);
                                        if (!safeUrl) return null;
                                        return (
                                          <button
                                            key={att.id}
                                            type="button"
                                            aria-label={`Preview ${att.fileName}`}
                                            onClick={() => setLightboxAttachment(att)}
                                            className="group relative overflow-hidden rounded-md border border-border bg-surface/40 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                                          >
                                            <img
                                              src={safeUrl}
                                              alt={att.fileName}
                                              loading="lazy"
                                              data-testid="attachment-image"
                                              className="max-h-48 max-w-xs object-cover transition-transform group-hover:scale-[1.02]"
                                            />
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                  {fileAttachments.length > 0 && (
                                    <div className="flex flex-wrap gap-2">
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
                                            className="flex items-center gap-2.5 rounded-md border border-border bg-surface/40 px-3 py-2 text-xs max-w-xs"
                                          >
                                            <FileIcon className="h-4 w-4 text-primary shrink-0" />
                                            <div className="min-w-0 flex-1">
                                              <div className="font-medium text-text truncate">
                                                {att.fileName}
                                              </div>
                                              <div className="text-[11px] text-muted">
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
                                                className="inline-flex h-7 w-7 items-center justify-center rounded border border-border bg-background text-muted hover:text-text hover:bg-surface"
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
                          <div className="space-y-1.5" aria-label="GitHub link previews">
                            {msg.unfurls.map((unfurl) => (
                              <GitHubUnfurlCard key={unfurl.id || unfurl.url} unfurl={unfurl} />
                            ))}
                          </div>
                        )}

                        {/* Failed optimistic send controls */}
                        {isFailed && msg.clientMsgId && (
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-danger">
                            <span>{msg.errorMessage || "Failed to send"}</span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => onRetrySend(msg)}
                              className="h-6 px-2 text-xs"
                            >
                              Retry
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => onDiscardPending(msg.clientMsgId!)}
                              className="h-6 px-2 text-xs text-muted"
                            >
                              Discard
                            </Button>
                          </div>
                        )}

                        {/* Reaction pills + quick reaction row */}
                        {!isDeleted && !isOptimistic && (msg.reactions.length > 0 || canReact) && (
                          <div className="relative mt-1 flex flex-wrap items-center gap-1">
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
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-xs border transition-colors ${
                                  reaction.reactedByMe
                                    ? "bg-primary/15 border-primary/40 text-primary font-medium"
                                    : "bg-surface border-border text-text hover:bg-surface/80"
                                } ${canReact ? "cursor-pointer" : "cursor-default opacity-80"}`}
                              >
                                <span>{reaction.emoji}</span>
                                <span>{reaction.count}</span>
                              </button>
                            ))}

                            {canReact && (
                              <div className="inline-flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity ml-1">
                                {QUICK_REACTION_EMOJIS.map((emoji) => {
                                  const already = msg.reactions.find((r) => r.emoji === emoji);
                                  return (
                                    <button
                                      key={emoji}
                                      type="button"
                                      onClick={() =>
                                        onToggleReaction(
                                          msg.id,
                                          emoji,
                                          Boolean(already?.reactedByMe),
                                        )
                                      }
                                      aria-label={`React with ${emoji}`}
                                      title={`React with ${emoji}`}
                                      className="px-1 py-0.5 rounded text-xs hover:bg-surface cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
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
                                    setReactionPickerMsgId((cur) =>
                                      cur === msg.id ? null : msg.id,
                                    )
                                  }
                                  className="p-1 rounded text-muted hover:text-text hover:bg-surface cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                                >
                                  <SmilePlus className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            )}

                            {reactionPickerMsgId === msg.id && canReact && (
                              <div className="absolute left-0 top-full mt-1 z-30">
                                <EmojiPicker
                                  align="left"
                                  onClose={() => setReactionPickerMsgId(null)}
                                  onSelect={(emoji) => {
                                    const already = msg.reactions.find((r) => r.emoji === emoji);
                                    setReactionPickerMsgId(null);
                                    onToggleReaction(msg.id, emoji, Boolean(already?.reactedByMe));
                                  }}
                                />
                              </div>
                            )}
                          </div>
                        )}

                        {/* Thread reply count pill */}
                        {!isDeleted &&
                          !isOptimistic &&
                          !msg.parentId &&
                          (msg.replyCount ?? 0) > 0 && (
                            <div className="mt-1.5">
                              <button
                                type="button"
                                data-testid={`thread-reply-pill-${msg.id}`}
                                onClick={() => onOpenThread?.(msg.id)}
                                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-border/70 bg-surface/60 hover:bg-surface text-xs text-primary font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                              >
                                <span aria-hidden="true">💬</span>
                                <span>
                                  {msg.replyCount} {msg.replyCount === 1 ? "reply" : "replies"}
                                </span>
                                {msg.lastReplyAt && (
                                  <span className="text-[11px] font-normal text-muted">
                                    · {formatRelativeReplyTime(msg.lastReplyAt)}
                                  </span>
                                )}
                              </button>
                            </div>
                          )}
                      </div>

                      {/* Message action toolbar */}
                      {(() => {
                        const isPinned = Boolean(msg.pinnedAt);
                        const canPinOrUnpin =
                          Boolean(onTogglePin) &&
                          !isDeleted &&
                          !isArchived &&
                          !isOptimistic &&
                          (!isPinned || msg.pinnedBy === currentUserId || hasRole(myRole, "admin"));
                        const canReplyInThread =
                          Boolean(onOpenThread) && !isDeleted && !isOptimistic && !msg.parentId;
                        if (
                          !(canEdit || canDelete || canReplyInThread || canPinOrUnpin) ||
                          isEditing
                        ) {
                          return null;
                        }
                        return (
                          <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity shrink-0">
                            {canReplyInThread && (
                              <button
                                type="button"
                                onClick={() => onOpenThread!(msg.id)}
                                aria-label="Reply in thread"
                                title="Reply in thread"
                                className="p-1 rounded text-muted hover:text-text hover:bg-surface cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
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
                                className={`p-1 rounded hover:bg-surface cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                                  isPinned ? "text-primary" : "text-muted hover:text-text"
                                }`}
                              >
                                {isPinned ? (
                                  <PinOff className="h-3.5 w-3.5" />
                                ) : (
                                  <Pin className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => startEdit(msg)}
                                aria-label="Edit message"
                                title="Edit message"
                                className="p-1 rounded text-muted hover:text-text hover:bg-surface cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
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
                                className="p-1 rounded text-muted hover:text-danger hover:bg-surface cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        );
                      })()}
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
            className="rounded-full shadow-md gap-1 text-xs"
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
            <DialogTitle className="truncate">{lightboxAttachment?.fileName}</DialogTitle>
            <DialogDescription>
              {lightboxAttachment ? formatAttachmentSize(lightboxAttachment.fileSize) : ""}
            </DialogDescription>
          </DialogHeader>
          {lightboxAttachment && sanitizeAttachmentUrl(lightboxAttachment.url) && (
            <div className="space-y-3">
              <div className="flex justify-center rounded-md border border-border bg-surface/20 p-2">
                <img
                  src={sanitizeAttachmentUrl(lightboxAttachment.url)!}
                  alt={lightboxAttachment.fileName}
                  className="max-h-[70vh] max-w-full object-contain rounded"
                />
              </div>
              <div className="flex justify-end">
                <a
                  href={sanitizeAttachmentUrl(lightboxAttachment.url)!}
                  download={lightboxAttachment.fileName}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-text hover:bg-surface/80"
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
        <DialogContent className="max-w-sm">
          {mentionProfileMember && (
            <>
              <DialogHeader>
                <div className="flex items-center gap-3">
                  <div className="h-11 w-11 rounded-lg bg-primary/15 text-primary flex items-center justify-center text-sm font-semibold shrink-0">
                    {getInitials(mentionProfileMember.displayName)}
                  </div>
                  <div className="min-w-0">
                    <DialogTitle className="flex items-center gap-2 truncate">
                      <span className="truncate">{mentionProfileMember.displayName}</span>
                      <PresenceDot online={Boolean(presenceMap?.[mentionProfileMember.id])} />
                    </DialogTitle>
                    <DialogDescription className="flex items-center gap-2 mt-0.5">
                      <span>{presenceMap?.[mentionProfileMember.id] ? "Online" : "Offline"}</span>
                      <span className="rounded bg-surface border border-border px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-text">
                        {mentionProfileMember.role}
                      </span>
                    </DialogDescription>
                  </div>
                </div>
              </DialogHeader>
              {(mentionProfileMember.customStatusEmoji ||
                mentionProfileMember.customStatusText) && (
                <div className="rounded-md border border-border bg-surface/40 px-3 py-2 text-xs text-text flex items-center gap-1.5">
                  {mentionProfileMember.customStatusEmoji && (
                    <span>{mentionProfileMember.customStatusEmoji}</span>
                  )}
                  {mentionProfileMember.customStatusText && (
                    <span>{mentionProfileMember.customStatusText}</span>
                  )}
                </div>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
