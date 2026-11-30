import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  MAX_ATTACHMENT_SIZE_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_MESSAGE_BODY_LENGTH,
  MAX_MESSAGE_MENTIONS,
  type AllowedAttachmentMimeType,
  type AttachmentDto,
} from "@empulz/shared";
import {
  AlertCircle,
  Archive,
  AtSign,
  Check,
  FileText,
  Loader2,
  Paperclip,
  Send,
  Smile,
  X,
} from "lucide-react";
import { Button } from "../ui/button";
import { completeAttachment, presignAttachment, uploadFileDirect } from "../../lib/messages-api";
import type { WorkspaceMemberDto } from "../../lib/workspace-api";
import { useRealtimeStore } from "../../stores/realtime";
import { PresenceDot } from "../workspace/presence-dot";
import { EmojiPicker } from "./emoji-picker";
import { getInitials } from "./message-list";

type MentionOption =
  | { kind: "broadcast"; handle: "channel" | "here"; description: string }
  | { kind: "member"; member: WorkspaceMemberDto };

const BROADCAST_MENTION_OPTIONS: Array<{
  kind: "broadcast";
  handle: "channel" | "here";
  description: string;
}> = [
  { kind: "broadcast", handle: "channel", description: "Notify everyone in this channel" },
  { kind: "broadcast", handle: "here", description: "Notify active members in this channel" },
];

interface MessageComposerProps {
  workspaceId?: string;
  channelName: string;
  placeholder?: string;
  ariaLabel?: string;
  isArchived: boolean;
  canUnarchive?: boolean;
  onUnarchive?: () => void;
  isAnnouncement?: boolean;
  canPostInAnnouncement?: boolean;
  slowModeSeconds?: number;
  isSlowModeExempt?: boolean;
  slowModeCooldownUntil?: number | null;
  isMember: boolean;
  isJoining: boolean;
  members: WorkspaceMemberDto[];
  typingNames: string[];
  onTypingActivity?: () => void;
  onJoinChannel: () => Promise<void>;
  onSendMessage: (
    body: string,
    mentions: string[],
    attachmentIds?: string[],
    attachments?: AttachmentDto[],
  ) => void;
}

interface PendingAttachmentItem {
  localId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  status: "uploading" | "ready" | "error";
  progress: number;
  attachment?: AttachmentDto;
  previewUrl?: string;
  error?: string;
}

const ALLOWED_MIME_SET = new Set<string>(ALLOWED_ATTACHMENT_MIME_TYPES);

const EXT_TO_MIME: Record<string, AllowedAttachmentMimeType> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".zip": "application/zip",
  ".json": "application/json",
};

function resolveMimeType(file: File): AllowedAttachmentMimeType | null {
  if (file.type && ALLOWED_MIME_SET.has(file.type)) {
    return file.type as AllowedAttachmentMimeType;
  }
  const lower = file.name.toLowerCase();
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx >= 0) {
    const ext = lower.slice(dotIdx);
    if (ext in EXT_TO_MIME) {
      return EXT_TO_MIME[ext]!;
    }
  }
  return null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function safeCreatePreviewUrl(file: File): string | undefined {
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    try {
      return URL.createObjectURL(file);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function safeRevokePreviewUrl(url?: string): void {
  if (url && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }
}

const NEAR_LIMIT_THRESHOLD = 3500;
const MAX_COMPOSER_HEIGHT_PX = 144;

interface ActiveMentionQuery {
  query: string;
  startIndex: number;
  endIndex: number;
}

function findActiveMentionQuery(value: string, cursor: number): ActiveMentionQuery | null {
  const beforeCursor = value.slice(0, cursor);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(beforeCursor);
  if (!match) return null;
  const full = match[0];
  const atOffset = full.indexOf("@");
  const startIndex = beforeCursor.length - full.length + atOffset;
  return {
    query: match[1] ?? "",
    startIndex,
    endIndex: cursor,
  };
}

function formatTypingSummary(names: string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return `${names[0]} is typing...`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing...`;
  return "Several people are typing...";
}

export function MessageComposer({
  workspaceId = "",
  channelName,
  placeholder,
  ariaLabel,
  isArchived,
  canUnarchive = false,
  onUnarchive,
  isAnnouncement = false,
  canPostInAnnouncement = true,
  slowModeSeconds = 0,
  isSlowModeExempt = false,
  slowModeCooldownUntil = null,
  isMember,
  isJoining,
  members,
  typingNames,
  onTypingActivity,
  onJoinChannel,
  onSendMessage,
}: MessageComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewUrlsRef = useRef<Set<string>>(new Set());
  const [body, setBody] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [mentionLookupDismissed, setMentionLookupDismissed] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [pickedMentions, setPickedMentions] = useState<
    Array<{ userId: string; displayName: string }>
  >([]);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachmentItem[]>([]);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  useEffect(() => {
    if (!slowModeCooldownUntil) return;
    const syncTimer = window.setTimeout(() => {
      const diff = Math.max(0, Math.ceil((slowModeCooldownUntil - Date.now()) / 1000));
      if (diff > 0) {
        setCooldownSeconds(diff);
      }
    }, 0);
    return () => window.clearTimeout(syncTimer);
  }, [slowModeCooldownUntil]);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  useEffect(() => {
    const urls = previewUrlsRef.current;
    return () => {
      for (const url of urls) {
        safeRevokePreviewUrl(url);
      }
      urls.clear();
    };
  }, []);

  const presenceMap = useRealtimeStore((s) =>
    workspaceId ? s.presenceByWorkspace[workspaceId] : undefined,
  );

  const mentionQuery = useMemo(
    () => (mentionLookupDismissed ? null : findActiveMentionQuery(body, cursorPos)),
    [body, cursorPos, mentionLookupDismissed],
  );

  const mentionOptions = useMemo<MentionOption[]>(() => {
    if (!mentionQuery) return [];
    const q = mentionQuery.query.toLowerCase();
    const broadcasts: MentionOption[] = BROADCAST_MENTION_OPTIONS.filter(
      (b) => !q || b.handle.includes(q),
    );
    const matchingMembers: MentionOption[] = members
      .filter((m) => m.displayName.toLowerCase().includes(q))
      .slice(0, 8)
      .map((member) => ({ kind: "member" as const, member }));
    return [...broadcasts, ...matchingMembers];
  }, [members, mentionQuery]);

  const showMentionsPopup = Boolean(mentionQuery && mentionOptions.length > 0);

  const autoResizeTextarea = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_COMPOSER_HEIGHT_PX)}px`;
  };

  if (!isMember) {
    return (
      <div className="px-4 pb-3 pt-1 shrink-0">
        <div className="p-3.5 rounded-xl bg-[var(--bg-elevated)] border border-indigo-500/35 flex items-center justify-between gap-3">
          <span className="text-[13px] text-[var(--text-secondary)]">
            You are previewing{" "}
            <strong className="text-[var(--text-primary)]">#{channelName}</strong>. Join to post
            messages.
          </span>
          <Button size="sm" onClick={() => void onJoinChannel()} disabled={isJoining}>
            {isJoining && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
            Join channel to post
          </Button>
        </div>
      </div>
    );
  }

  if (isArchived) {
    return (
      <div className="px-4 pb-3 pt-1 shrink-0">
        <div
          role="status"
          data-testid="archived-channel-banner"
          className="p-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[13px] text-[var(--text-secondary)] flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <Archive className="h-4 w-4 text-amber-400 shrink-0" />
            <span>This channel is archived. It is read-only.</span>
          </div>
          {canUnarchive && onUnarchive && (
            <Button size="sm" variant="outline" onClick={onUnarchive} className="h-7 text-xs">
              Unarchive Channel
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (isAnnouncement && !canPostInAnnouncement) {
    return (
      <div className="px-4 pb-3 pt-1 shrink-0">
        <div
          role="status"
          data-testid="announcement-channel-banner"
          className="p-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[13px] text-[var(--text-secondary)] flex items-center gap-2"
        >
          <span>📢 Only administrators and moderators can post in this announcement channel.</span>
        </div>
      </div>
    );
  }

  const trimmedLength = body.trim().length;
  const overLimit = trimmedLength > MAX_MESSAGE_BODY_LENGTH;
  const hasUploadingAttachment = pendingAttachments.some((item) => item.status === "uploading");
  const canSend =
    trimmedLength > 0 && !overLimit && !hasUploadingAttachment && cooldownSeconds === 0;
  const typingSummary = formatTypingSummary(typingNames);

  const removeAttachment = (localId: string) => {
    setPendingAttachments((prev) => {
      const removed = prev.find((item) => item.localId === localId);
      if (removed?.previewUrl) {
        safeRevokePreviewUrl(removed.previewUrl);
        previewUrlsRef.current.delete(removed.previewUrl);
      }
      return prev.filter((item) => item.localId !== localId);
    });
  };

  const uploadSingleFile = async (
    localId: string,
    file: File,
    mimeType: AllowedAttachmentMimeType,
  ) => {
    try {
      const presigned = await presignAttachment(workspaceId, {
        fileName: file.name,
        fileSize: file.size,
        mimeType,
      });

      await uploadFileDirect(presigned.uploadUrl, file, (percent) => {
        setPendingAttachments((prev) =>
          prev.map((item) => (item.localId === localId ? { ...item, progress: percent } : item)),
        );
      });

      const completed = await completeAttachment(workspaceId, presigned.attachmentId);
      setPendingAttachments((prev) =>
        prev.map((item) =>
          item.localId === localId
            ? { ...item, status: "ready", progress: 100, attachment: completed }
            : item,
        ),
      );
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : "Upload failed";
      setPendingAttachments((prev) =>
        prev.map((item) =>
          item.localId === localId ? { ...item, status: "error", error: errorMessage } : item,
        ),
      );
    }
  };

  const handleFilesSelected = (files: File[]) => {
    if (!workspaceId) {
      setAttachmentNotice("Workspace is not ready for uploads yet.");
      return;
    }
    setAttachmentNotice(null);

    const remainingSlots = MAX_ATTACHMENTS_PER_MESSAGE - pendingAttachments.length;
    if (remainingSlots <= 0) {
      setAttachmentNotice(`Up to ${MAX_ATTACHMENTS_PER_MESSAGE} attachments per message.`);
      return;
    }

    const batch = files.slice(0, remainingSlots);
    if (files.length > remainingSlots) {
      setAttachmentNotice(
        `Only the first ${remainingSlots} file(s) were added (max ${MAX_ATTACHMENTS_PER_MESSAGE}).`,
      );
    }

    const queuedUploads: Array<{
      localId: string;
      file: File;
      mimeType: AllowedAttachmentMimeType;
    }> = [];
    const nextItems: PendingAttachmentItem[] = [];

    for (const file of batch) {
      const localId = crypto.randomUUID();
      const resolvedMime = resolveMimeType(file);
      if (!resolvedMime) {
        nextItems.push({
          localId,
          fileName: file.name,
          fileSize: file.size,
          mimeType: file.type || "application/octet-stream",
          status: "error",
          progress: 0,
          error: "Unsupported file type",
        });
        continue;
      }

      if (file.size <= 0 || file.size > MAX_ATTACHMENT_SIZE_BYTES) {
        nextItems.push({
          localId,
          fileName: file.name,
          fileSize: file.size,
          mimeType: resolvedMime,
          status: "error",
          progress: 0,
          error:
            file.size <= 0
              ? "File cannot be empty"
              : `Exceeds ${formatBytes(MAX_ATTACHMENT_SIZE_BYTES)} limit`,
        });
        continue;
      }

      const previewUrl = resolvedMime.startsWith("image/") ? safeCreatePreviewUrl(file) : undefined;
      if (previewUrl) {
        previewUrlsRef.current.add(previewUrl);
      }

      nextItems.push({
        localId,
        fileName: file.name,
        fileSize: file.size,
        mimeType: resolvedMime,
        status: "uploading",
        progress: 0,
        previewUrl,
      });
      queuedUploads.push({ localId, file, mimeType: resolvedMime });
    }

    if (nextItems.length > 0) {
      setPendingAttachments((prev) => [...prev, ...nextItems]);
    }
    for (const item of queuedUploads) {
      void uploadSingleFile(item.localId, item.file, item.mimeType);
    }
  };

  const insertEmojiAtCursor = (emoji: string) => {
    const start = textareaRef.current?.selectionStart ?? cursorPos;
    const nextBody = `${body.slice(0, start)}${emoji}${body.slice(start)}`;
    const nextCursor = start + emoji.length;
    setBody(nextBody);
    setCursorPos(nextCursor);
    setEmojiPickerOpen(false);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
        autoResizeTextarea();
      }
    });
  };

  const insertMentionOption = (option: MentionOption) => {
    if (!mentionQuery) return;
    const prefix = body.slice(0, mentionQuery.startIndex);
    const suffix = body.slice(mentionQuery.endIndex);
    const label = option.kind === "broadcast" ? option.handle : option.member.displayName;
    const inserted = `@${label} `;
    const nextBody = `${prefix}${inserted}${suffix}`;
    const nextCursor = prefix.length + inserted.length;

    setBody(nextBody);
    setCursorPos(nextCursor);
    setSelectedIndex(0);
    setMentionLookupDismissed(false);
    if (option.kind === "member") {
      const pickedMember = option.member;
      setPickedMentions((prev) => {
        if (prev.some((p) => p.userId === pickedMember.id)) return prev;
        return [...prev, { userId: pickedMember.id, displayName: pickedMember.displayName }];
      });
    }

    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
        autoResizeTextarea();
      }
    });
  };

  const handleSubmit = () => {
    const trimmed = body.trim();
    if (!trimmed || trimmed.length > MAX_MESSAGE_BODY_LENGTH || hasUploadingAttachment) return;

    const validMentions: string[] = [];
    const seen = new Set<string>();
    for (const picked of pickedMentions) {
      if (seen.has(picked.userId)) continue;
      if (trimmed.includes(`@${picked.displayName}`)) {
        seen.add(picked.userId);
        validMentions.push(picked.userId);
        if (validMentions.length >= MAX_MESSAGE_MENTIONS) break;
      }
    }

    const readyAttachments = pendingAttachments
      .filter(
        (item): item is PendingAttachmentItem & { attachment: AttachmentDto } =>
          item.status === "ready" && Boolean(item.attachment),
      )
      .map((item) => item.attachment);
    const attachmentIds = readyAttachments.map((a) => a.id);

    onSendMessage(
      trimmed,
      validMentions,
      attachmentIds.length > 0 ? attachmentIds : undefined,
      readyAttachments.length > 0 ? readyAttachments : undefined,
    );

    if (slowModeSeconds > 0 && !isSlowModeExempt) {
      setCooldownSeconds(slowModeSeconds);
    }

    for (const item of pendingAttachments) {
      if (item.previewUrl) {
        safeRevokePreviewUrl(item.previewUrl);
        previewUrlsRef.current.delete(item.previewUrl);
      }
    }
    setPendingAttachments([]);
    setAttachmentNotice(null);
    setBody("");
    setCursorPos(0);
    setPickedMentions([]);
    setMentionLookupDismissed(false);
    setEmojiPickerOpen(false);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextVal = e.target.value;
    setBody(nextVal);
    setCursorPos(e.target.selectionStart ?? nextVal.length);
    setMentionLookupDismissed(false);
    setSelectedIndex(0);
    autoResizeTextarea();
    if (nextVal.trim().length > 0) {
      onTypingActivity?.();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (showMentionsPopup) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((idx) => (idx + 1) % mentionOptions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((idx) => (idx - 1 + mentionOptions.length) % mentionOptions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        const picked = mentionOptions[selectedIndex] ?? mentionOptions[0];
        if (picked) {
          e.preventDefault();
          insertMentionOption(picked);
          return;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMentionLookupDismissed(true);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const triggerMentionAutocomplete = () => {
    const start = textareaRef.current?.selectionStart ?? body.length;
    const needsLeadingSpace = start > 0 && !/\s/.test(body[start - 1] ?? "");
    const inserted = needsLeadingSpace ? " @" : "@";
    const nextBody = `${body.slice(0, start)}${inserted}${body.slice(start)}`;
    const nextCursor = start + inserted.length;
    setBody(nextBody);
    setCursorPos(nextCursor);
    setMentionLookupDismissed(false);
    setSelectedIndex(0);
    setEmojiPickerOpen(false);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
        autoResizeTextarea();
      }
    });
  };

  return (
    <div className="relative px-4 pb-3 pt-1 bg-[var(--bg-canvas)] shrink-0">
      {/* Top Typing Indicator & Character Limit Strip */}
      <div className="flex items-center justify-between gap-2 px-1 pb-1.5 min-h-[20px] font-mono text-[11px] text-[var(--text-muted)]">
        <div aria-live="polite" className="flex items-center gap-2 min-w-0 truncate">
          {typingSummary && (
            <>
              <span className="inline-flex items-center gap-0.5 shrink-0" aria-hidden="true">
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 typing-dot-1" />
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 typing-dot-2" />
                <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 typing-dot-3" />
              </span>
              <span className="truncate">{typingSummary}</span>
            </>
          )}
        </div>
        {(trimmedLength > 0 || overLimit) && (
          <div
            className={`tabular-nums shrink-0 ${
              overLimit
                ? "text-rose-400 font-semibold"
                : body.length >= NEAR_LIMIT_THRESHOLD
                  ? "text-amber-400 font-medium"
                  : "text-[var(--text-muted)]"
            }`}
          >
            {trimmedLength.toLocaleString()} / {MAX_MESSAGE_BODY_LENGTH.toLocaleString()}
          </div>
        )}
      </div>

      {showMentionsPopup && (
        <div
          role="listbox"
          aria-label="Mention members"
          className="absolute bottom-full left-4 mb-1.5 w-80 max-h-60 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-2xl z-30 p-1.5"
        >
          {mentionOptions.map((option, idx) => {
            const isSelected = idx === selectedIndex;
            const rowClass = `w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-2 cursor-pointer transition-colors ${
              isSelected
                ? "bg-[var(--bg-active)] text-indigo-400 font-medium"
                : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`;
            if (option.kind === "broadcast") {
              return (
                <button
                  key={`broadcast-${option.handle}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => insertMentionOption(option)}
                  className={rowClass}
                >
                  <span className="h-5 w-5 rounded bg-amber-500/20 text-amber-500 dark:text-amber-300 flex items-center justify-center text-[11px] font-bold shrink-0">
                    @
                  </span>
                  <span className="font-mono font-semibold shrink-0">@{option.handle}</span>
                  <span className="text-[11px] text-[var(--text-muted)] truncate">
                    {option.description}
                  </span>
                </button>
              );
            }
            const m = option.member;
            const online = Boolean(presenceMap?.[m.id]);
            return (
              <button
                key={m.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => insertMentionOption(option)}
                className={rowClass}
              >
                <span className="h-5 w-5 rounded bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-[10px] font-semibold shrink-0">
                  {getInitials(m.displayName)}
                </span>
                <PresenceDot online={online} />
                <span className="truncate flex-1">{m.displayName}</span>
                <span className="font-mono text-[11px] text-[var(--text-muted)] shrink-0">
                  @{m.displayName}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {emojiPickerOpen && (
        <div className="absolute bottom-full right-4 mb-2 z-30">
          <EmojiPicker onSelect={insertEmojiAtCursor} onClose={() => setEmojiPickerOpen(false)} />
        </div>
      )}

      {/* Composer Container (with Drag & Drop Support) */}
      <div
        onDragOver={(e) => {
          if (!workspaceId) return;
          e.preventDefault();
          setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={(e) => {
          if (!workspaceId) return;
          e.preventDefault();
          setIsDragOver(false);
          const files = Array.from(e.dataTransfer.files ?? []);
          if (files.length > 0) {
            handleFilesSelected(files);
          }
        }}
        className={`rounded-xl border bg-[var(--bg-elevated)] transition-colors p-2.5 ${
          isDragOver
            ? "border-indigo-500 ring-2 ring-indigo-500/25"
            : "border-[var(--border-subtle)] focus-within:border-indigo-500"
        }`}
      >
        {attachmentNotice && (
          <div className="mb-2 text-[11px] font-mono text-rose-400" role="status">
            {attachmentNotice}
          </div>
        )}

        {pendingAttachments.length > 0 && (
          <div
            className="mb-2 pb-2 border-b border-[var(--border-hairline)] flex flex-wrap gap-2"
            aria-label="Pending attachments"
            data-testid="pending-attachments"
          >
            {pendingAttachments.map((item) => {
              const thumbUrl = item.attachment?.url ?? item.previewUrl;
              const isImage = item.mimeType.startsWith("image/");
              return (
                <div
                  key={item.localId}
                  data-testid="pending-attachment-chip"
                  className="flex items-center gap-2 rounded-lg border border-indigo-500/35 bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs max-w-[240px]"
                >
                  {isImage && thumbUrl ? (
                    <img
                      src={thumbUrl}
                      alt={item.fileName}
                      className="h-7 w-7 rounded object-cover shrink-0"
                    />
                  ) : (
                    <FileText className="h-4 w-4 text-indigo-400 shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                      {item.fileName}
                    </div>
                    <div className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                      {item.status === "error"
                        ? (item.error ?? "Upload failed")
                        : formatBytes(item.fileSize)}
                    </div>
                  </div>
                  {item.status === "uploading" && (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin text-indigo-400 shrink-0"
                      aria-label={`Uploading ${item.fileName}`}
                    />
                  )}
                  {item.status === "ready" && (
                    <Check
                      className="h-3.5 w-3.5 text-emerald-400 shrink-0"
                      aria-label={`${item.fileName} uploaded`}
                    />
                  )}
                  {item.status === "error" && (
                    <AlertCircle
                      className="h-3.5 w-3.5 text-rose-400 shrink-0"
                      aria-label={`${item.fileName} failed`}
                    />
                  )}
                  <button
                    type="button"
                    aria-label={`Remove ${item.fileName}`}
                    onClick={() => removeAttachment(item.localId)}
                    className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-rose-400 cursor-pointer shrink-0"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,.pdf,.txt,.zip,.json"
          data-testid="attachment-file-input"
          onChange={(e) => {
            const files = e.target.files;
            if (files && files.length > 0) {
              handleFilesSelected(Array.from(files));
            }
            e.target.value = "";
          }}
          className="sr-only"
        />

        {cooldownSeconds > 0 && (
          <div
            role="status"
            data-testid="slow-mode-banner"
            className="mb-2 text-[11.5px] font-mono text-amber-600 dark:text-amber-300"
          >
            ⏳ Slow mode is active. You can send another message in {cooldownSeconds}s
          </div>
        )}

        <textarea
          ref={textareaRef}
          aria-label={ariaLabel ?? `Message #${channelName}`}
          placeholder={placeholder ?? `Message #${channelName}`}
          value={body}
          onChange={handleChange}
          onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? body.length)}
          onKeyDown={handleKeyDown}
          rows={1}
          className="w-full max-h-36 overflow-y-auto resize-none bg-transparent px-1 py-1 text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
        />

        {/* Composer Bottom Action Toolbar */}
        <div className="flex items-center justify-between pt-2 mt-1 border-t border-[var(--border-hairline)]">
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Attach files"
              title="Attach files (max 10MB, up to 5 files)"
              data-testid="attachment-button"
              disabled={!workspaceId || pendingAttachments.length >= MAX_ATTACHMENTS_PER_MESSAGE}
              onClick={() => fileInputRef.current?.click()}
              className="h-7 px-2 text-xs gap-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <Paperclip className="h-3.5 w-3.5" />
              <span className="hidden sm:inline font-mono text-[11px]">
                Attach ({pendingAttachments.length}/{MAX_ATTACHMENTS_PER_MESSAGE})
              </span>
            </Button>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Mention someone"
              title="Mention (@user, @channel, @here)"
              onClick={triggerMentionAutocomplete}
              className="h-7 w-7"
            >
              <AtSign className="h-4 w-4" />
            </Button>

            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label="Insert emoji"
              title="Insert emoji"
              onClick={() => setEmojiPickerOpen((o) => !o)}
              className="h-7 w-7"
            >
              <Smile className="h-4 w-4" />
            </Button>

            <Button
              type="button"
              size="sm"
              aria-label="Send message"
              disabled={!canSend}
              isLoading={hasUploadingAttachment}
              onClick={handleSubmit}
              className="gap-1.5 h-7 px-3 text-xs"
            >
              {!hasUploadingAttachment && <Send className="h-3.5 w-3.5" />}
              <span>Send</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
