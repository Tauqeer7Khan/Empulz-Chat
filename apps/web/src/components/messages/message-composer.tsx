import React, { useEffect, useMemo, useRef, useState } from "react";
import { useUiStore } from "../../stores/ui";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Mention from "@tiptap/extension-mention";
import {
  ALLOWED_ATTACHMENT_MIME_TYPES,
  MAX_ATTACHMENT_SIZE_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_MESSAGE_BODY_LENGTH,
  MAX_MESSAGE_MENTIONS,
  type AllowedAttachmentMimeType,
  type AttachmentDto,
  type CreatePollInput,
} from "@empulz/shared";
import {
  AlertCircle,
  Archive,
  ArrowUp,
  AtSign,
  BarChart3,
  Bold,
  Check,
  ChevronDown,
  Clock,
  Code,
  FileText,
  Italic,
  List,
  Loader2,
  Lock,
  Paperclip,
  Smile,
  Strikethrough,
  X,
} from "lucide-react";
import { Button } from "../ui/button";
import { completeAttachment, presignAttachment, uploadFileDirect } from "../../lib/messages-api";
import {
  executeSlashCommand,
  listWorkspaceCommands,
  type SlashCommandItemDto,
} from "../../lib/commands-api";
import type { WorkspaceMemberDto } from "../../lib/workspace-api";
import { useRealtimeStore } from "../../stores/realtime";
import { PresenceDot } from "../workspace/presence-dot";
import { EmojiPicker } from "./emoji-picker";
import { GifPickerPopover } from "./gif-picker-popover";
import { getInitials } from "./message-list";
import { parseMarkdownToTipTapContent, serializeTipTapToMarkdown } from "../../lib/tiptap-markdown";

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
  channelId?: string;
  channelName: string;
  placeholder?: string;
  ariaLabel?: string;
  isArchived: boolean;
  canUnarchive?: boolean;
  onUnarchive?: () => void;
  isAnnouncement?: boolean;
  canPostInAnnouncement?: boolean;
  isFrozen?: boolean;
  canPostInFrozen?: boolean;
  timeoutUntil?: string | null;
  slowModeSeconds?: number;
  isSlowModeExempt?: boolean;
  slowModeCooldownUntil?: number | null;
  isMember: boolean;
  isJoining: boolean;
  members: WorkspaceMemberDto[];
  typingNames: string[];
  onTypingActivity?: () => void;
  onJoinChannel: () => Promise<void>;
  restoredDraft?: { id: number; body: string; attachments?: AttachmentDto[] } | null;
  onSendMessage: (
    body: string,
    mentions: string[],
    attachmentIds?: string[],
    attachments?: AttachmentDto[],
    options?: {
      ephemeralTtlSeconds?: 60 | 3600 | 86400 | 604800;
      isOneTimeView?: boolean;
    },
  ) => void;
  onCreatePoll?: (input: CreatePollInput) => Promise<void>;
  onScheduleMessage?: (body: string, scheduledFor: string) => Promise<void>;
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

const EMOJI_SHORTCODES: Array<{ name: string; emoji: string }> = [
  { name: "rocket", emoji: "🚀" },
  { name: "thumbsup", emoji: "👍" },
  { name: "+1", emoji: "👍" },
  { name: "heart", emoji: "❤️" },
  { name: "fire", emoji: "🔥" },
  { name: "smile", emoji: "😄" },
  { name: "eyes", emoji: "👀" },
  { name: "tada", emoji: "🎉" },
  { name: "check", emoji: "✅" },
  { name: "warning", emoji: "⚠️" },
  { name: "bug", emoji: "🐛" },
  { name: "sparkles", emoji: "✨" },
  { name: "100", emoji: "💯" },
];

interface ActiveEmojiQuery {
  query: string;
  startIndex: number;
  endIndex: number;
}

function findActiveEmojiQuery(value: string, cursor: number): ActiveEmojiQuery | null {
  const beforeCursor = value.slice(0, cursor);
  const match = /(?:^|\s):([a-zA-Z0-9_+-]*)$/.exec(beforeCursor);
  if (!match) return null;
  const full = match[0];
  const colonOffset = full.indexOf(":");
  const startIndex = beforeCursor.length - full.length + colonOffset;
  return {
    query: match[1] ?? "",
    startIndex,
    endIndex: cursor,
  };
}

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

function getEditorTextBeforeCursor(ed: {
  state: {
    selection: { from: number };
    doc: {
      textBetween: (
        from: number,
        to: number,
        blockSeparator?: string,
        leafText?:
          | string
          | ((leafNode: { type: { name: string }; attrs: Record<string, unknown> }) => string),
      ) => string;
    };
  };
}): string {
  return ed.state.doc.textBetween(0, ed.state.selection.from, "\n", (node) => {
    if (node.type.name === "mention") {
      return `@${String(node.attrs.label ?? node.attrs.id ?? "")}`;
    }
    if (node.type.name === "hardBreak") {
      return "\n";
    }
    return " ";
  });
}

function formatTypingSummary(names: string[]): string {
  if (names.length === 0) return "";
  if (names.length === 1) return `${names[0]} is typing...`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing...`;
  return "Several people are typing...";
}

const BUILTIN_SLASH_DEFAULTS: SlashCommandItemDto[] = [
  {
    command: "/shrug",
    description: "Appends ¯\\_(ツ)_/¯ to your message",
    usageHint: "[message]",
    isBuiltin: true,
  },
  {
    command: "/tableflip",
    description: "Appends (╯°□°)╯︵ ┻━┻ to your message",
    usageHint: "[message]",
    isBuiltin: true,
  },
  {
    command: "/flip",
    description: "Flips a coin (Heads or Tails)",
    usageHint: null,
    isBuiltin: true,
  },
  {
    command: "/topic",
    description: "Updates the current channel topic",
    usageHint: "[new topic]",
    isBuiltin: true,
  },
  {
    command: "/status",
    description: "Updates your custom workspace status",
    usageHint: "[emoji] [status text]",
    isBuiltin: true,
  },
  {
    command: "/mcp",
    description: "Compiles channel context into Markdown",
    usageHint: null,
    isBuiltin: true,
  },
  {
    command: "/help",
    description: "Lists available built-in and custom commands",
    usageHint: null,
    isBuiltin: true,
  },
];

export function MessageComposer({
  workspaceId = "",
  channelId,
  channelName,
  placeholder,
  ariaLabel,
  isArchived,
  canUnarchive = false,
  onUnarchive,
  isAnnouncement = false,
  canPostInAnnouncement = true,
  isFrozen = false,
  canPostInFrozen = false,
  timeoutUntil = null,
  slowModeSeconds = 0,
  isSlowModeExempt = false,
  slowModeCooldownUntil = null,
  isMember,
  isJoining,
  members,
  typingNames,
  onTypingActivity,
  onJoinChannel,
  restoredDraft,
  onSendMessage,
  onCreatePoll,
  onScheduleMessage,
}: MessageComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewUrlsRef = useRef<Set<string>>(new Set());
  const [prevRestoredId, setPrevRestoredId] = useState<number | null>(null);
  const [pollOpen, setPollOpen] = useState(false);
  const [pollQuestion, setPollQuestion] = useState("");
  const [pollOptions, setPollOptions] = useState(["", ""]);
  const [pollMultiple, setPollMultiple] = useState(false);
  const [pollAnonymous, setPollAnonymous] = useState(false);
  const [pollSubmitting, setPollSubmitting] = useState(false);
  const [scheduleMenuOpen, setScheduleMenuOpen] = useState(false);
  const scheduleButtonRef = useRef<HTMLButtonElement | null>(null);
  const schedulePopoverRef = useRef<HTMLDivElement | null>(null);
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [scheduleDateTime, setScheduleDateTime] = useState("");
  const [scheduleSubmitting, setScheduleSubmitting] = useState(false);
  const [body, setBody] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [mentionLookupDismissed, setMentionLookupDismissed] = useState(false);
  const [emojiLookupDismissed, setEmojiLookupDismissed] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [emojiSelectedIndex, setEmojiSelectedIndex] = useState(0);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [gifPickerOpen, setGifPickerOpen] = useState(false);
  const [pickedMentions, setPickedMentions] = useState<
    Array<{ userId: string; displayName: string }>
  >([]);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachmentItem[]>([]);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!timeoutUntil) return;
    const timer = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [timeoutUntil]);
  const [privacyPopoverOpen, setPrivacyPopoverOpen] = useState(false);
  const privacyButtonRef = useRef<HTMLButtonElement | null>(null);
  const privacyPopoverRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!privacyPopoverOpen) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        privacyPopoverRef.current?.contains(target) ||
        privacyButtonRef.current?.contains(target)
      ) {
        return;
      }
      setPrivacyPopoverOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPrivacyPopoverOpen(false);
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [privacyPopoverOpen]);
  useEffect(() => {
    if (!scheduleMenuOpen) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        schedulePopoverRef.current?.contains(target) ||
        scheduleButtonRef.current?.contains(target)
      ) {
        return;
      }
      setScheduleMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setScheduleMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [scheduleMenuOpen]);
  const [slashCommands, setSlashCommands] = useState<SlashCommandItemDto[]>(BUILTIN_SLASH_DEFAULTS);
  const [slashSelectedIndex, setSlashSelectedIndex] = useState(0);
  const [slashLookupDismissed, setSlashLookupDismissed] = useState(false);
  const [ephemeralResponse, setEphemeralResponse] = useState<string | null>(null);
  const [executingCommand, setExecutingCommand] = useState(false);

  useEffect(() => {
    if (!workspaceId) return;
    let cancelled = false;
    void listWorkspaceCommands(workspaceId)
      .then((res) => {
        if (cancelled || !res) return;
        const builtins = Array.isArray(res.builtins) ? res.builtins : BUILTIN_SLASH_DEFAULTS;
        const custom = Array.isArray(res.custom)
          ? res.custom.filter((c) => c.isActive !== false)
          : [];
        setSlashCommands([...builtins, ...custom]);
      })
      .catch(() => {
        // fallback to built-in defaults if offline/unmocked
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);
  const [isOneTimeView, setIsOneTimeView] = useState(false);
  const [ephemeralTtlSeconds, setEphemeralTtlSeconds] = useState<
    60 | 3600 | 86400 | 604800 | undefined
  >(undefined);

  const keyHandlerStateRef = useRef({
    showMentionsPopup: false,
    mentionOptions: [] as MentionOption[],
    selectedIndex: 0,
    showEmojiPopup: false,
    emojiOptions: [] as Array<{ name: string; emoji: string }>,
    emojiSelectedIndex: 0,
    showSlashPopup: false,
    slashOptions: [] as SlashCommandItemDto[],
    slashSelectedIndex: 0,
    insertMentionOption: (_opt: MentionOption) => {},
    insertEmojiShortcode: (_item: { name: string; emoji: string }) => {},
    insertSlashCommand: (_cmd: SlashCommandItemDto) => {},
    handleSubmit: () => {},
    dismissPopups: () => {},
    getBody: (): string => "",
    applyExternalValue: (_val: string, _sel?: number) => {},
  });

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        horizontalRule: false,
        codeBlock: {
          HTMLAttributes: {
            class:
              "rounded-lg bg-[var(--code-bg)] border border-[var(--border-hairline)] px-3 py-2 font-mono text-[12.5px] my-1 overflow-x-auto",
          },
        },
        code: {
          HTMLAttributes: {
            class:
              "rounded bg-[var(--code-bg)] border border-[var(--border-hairline)] px-1 py-0.5 font-mono text-[12.5px] text-primary",
          },
        },
        blockquote: {
          HTMLAttributes: {
            class: "border-l-2 border-primary/60 pl-3 text-[var(--text-secondary)] italic my-1",
          },
        },
        bulletList: {
          HTMLAttributes: {
            class: "list-disc pl-5 my-1",
          },
        },
        orderedList: {
          HTMLAttributes: {
            class: "list-decimal pl-5 my-1",
          },
        },
      }),
      Placeholder.configure({
        placeholder: placeholder ?? `Message #${channelName}`,
      }),
      Mention.configure({
        HTMLAttributes: {
          class:
            "inline-flex items-center rounded px-1 py-0.2 bg-[var(--accent-primary-soft)] text-primary font-medium",
        },
        renderLabel({ node }) {
          return `@${node.attrs.label ?? node.attrs.id ?? ""}`;
        },
      }),
    ],
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-label": ariaLabel ?? `Message #${channelName}`,
        "aria-multiline": "true",
        class:
          "tiptap-composer-editor w-full max-h-36 overflow-y-auto bg-transparent px-1 py-1 text-[13.5px] text-[var(--text-primary)] focus:outline-none min-h-[24px] leading-relaxed",
      },
      handleKeyDown(view, event) {
        const st = keyHandlerStateRef.current;
        if (st.showMentionsPopup) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setSelectedIndex((idx) => (idx + 1) % st.mentionOptions.length);
            return true;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setSelectedIndex(
              (idx) => (idx - 1 + st.mentionOptions.length) % st.mentionOptions.length,
            );
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            const picked = st.mentionOptions[st.selectedIndex] ?? st.mentionOptions[0];
            if (picked) {
              event.preventDefault();
              st.insertMentionOption(picked);
              return true;
            }
          }
          if (st.showSlashPopup) {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setSlashSelectedIndex((idx) => (idx + 1) % st.slashOptions.length);
              return true;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setSlashSelectedIndex(
                (idx) => (idx - 1 + st.slashOptions.length) % st.slashOptions.length,
              );
              return true;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              const picked = st.slashOptions[st.slashSelectedIndex] ?? st.slashOptions[0];
              if (picked) {
                event.preventDefault();
                st.insertSlashCommand(picked);
                return true;
              }
            }
            if (event.key === "Escape") {
              event.preventDefault();
              setSlashLookupDismissed(true);
              return true;
            }
          }

          if (event.key === "Escape") {
            event.preventDefault();
            setMentionLookupDismissed(true);
            return true;
          }
        }

        if (st.showEmojiPopup) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setEmojiSelectedIndex((idx) => (idx + 1) % st.emojiOptions.length);
            return true;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setEmojiSelectedIndex(
              (idx) => (idx - 1 + st.emojiOptions.length) % st.emojiOptions.length,
            );
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            const picked = st.emojiOptions[st.emojiSelectedIndex] ?? st.emojiOptions[0];
            if (picked) {
              event.preventDefault();
              st.insertEmojiShortcode(picked);
              return true;
            }
          }
          if (st.showSlashPopup) {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setSlashSelectedIndex((idx) => (idx + 1) % st.slashOptions.length);
              return true;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setSlashSelectedIndex(
                (idx) => (idx - 1 + st.slashOptions.length) % st.slashOptions.length,
              );
              return true;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              const picked = st.slashOptions[st.slashSelectedIndex] ?? st.slashOptions[0];
              if (picked) {
                event.preventDefault();
                st.insertSlashCommand(picked);
                return true;
              }
            }
            if (event.key === "Escape") {
              event.preventDefault();
              setSlashLookupDismissed(true);
              return true;
            }
          }

          if (event.key === "Escape") {
            event.preventDefault();
            setEmojiLookupDismissed(true);
            return true;
          }
        }

        if (st.showSlashPopup) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setSlashSelectedIndex((idx) => (idx + 1) % st.slashOptions.length);
            return true;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setSlashSelectedIndex(
              (idx) => (idx - 1 + st.slashOptions.length) % st.slashOptions.length,
            );
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            const picked = st.slashOptions[st.slashSelectedIndex] ?? st.slashOptions[0];
            if (picked) {
              event.preventDefault();
              st.insertSlashCommand(picked);
              return true;
            }
          }
          if (event.key === "Escape") {
            event.preventDefault();
            setSlashLookupDismissed(true);
            return true;
          }
        }

        if (event.key === "Escape") {
          event.preventDefault();
          st.dismissPopups();
          (view.dom as HTMLElement).blur();
          return true;
        }

        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          st.handleSubmit();
          return true;
        }

        return false;
      },
      handleDOMEvents: {
        change(_view, event) {
          const target = event.target as { value?: unknown; selectionStart?: unknown } | null;
          if (typeof target?.value === "string") {
            const sel =
              typeof target.selectionStart === "number" ? target.selectionStart : undefined;
            keyHandlerStateRef.current.applyExternalValue(target.value, sel);
            return true;
          }
          return false;
        },
      },
    },
    onUpdate({ editor: ed }) {
      const md = serializeTipTapToMarkdown(ed.getJSON());
      const beforeCursor = getEditorTextBeforeCursor(ed);
      setBody(md);
      setCursorPos(beforeCursor.length);
      setMentionLookupDismissed(false);
      setEmojiLookupDismissed(false);
      setSelectedIndex(0);
      setEmojiSelectedIndex(0);
      if (md.trim().length > 0) {
        onTypingActivity?.();
      }
    },
    onSelectionUpdate({ editor: ed }) {
      const beforeCursor = getEditorTextBeforeCursor(ed);
      setCursorPos(beforeCursor.length);
    },
  });

  if (restoredDraft && restoredDraft.id !== prevRestoredId) {
    setPrevRestoredId(restoredDraft.id);
    const nextRestoredBody = body.trim() ? `${restoredDraft.body}\n${body}` : restoredDraft.body;
    setBody(nextRestoredBody);
    setCursorPos(nextRestoredBody.length);
    if (restoredDraft.attachments && restoredDraft.attachments.length > 0) {
      setPendingAttachments((prev) => {
        const existingIds = new Set(prev.map((p) => p.attachment?.id).filter(Boolean));
        const restoredItems: PendingAttachmentItem[] = restoredDraft
          .attachments!.filter((att) => !existingIds.has(att.id))
          .map((att) => ({
            localId: `restored-${att.id}`,
            fileName: att.fileName,
            fileSize: att.fileSize,
            mimeType: att.mimeType,
            status: "ready" as const,
            progress: 100,
            attachment: att,
          }));
        return [...prev, ...restoredItems];
      });
    }
  }

  useEffect(() => {
    if (!restoredDraft || !editor) return;
    editor
      .chain()
      .setMeta("addToHistory", false)
      .setContent(parseMarkdownToTipTapContent(body), { emitUpdate: false })
      .run();
    requestAnimationFrame(() => {
      editor.commands.focus("end");
    });
  }, [restoredDraft, editor]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const emojiQuery = useMemo(
    () => (emojiLookupDismissed ? null : findActiveEmojiQuery(body, cursorPos)),
    [body, cursorPos, emojiLookupDismissed],
  );

  const emojiOptions = useMemo(() => {
    if (!emojiQuery) return [];
    const q = emojiQuery.query.toLowerCase();
    return EMOJI_SHORTCODES.filter((item) => !q || item.name.includes(q)).slice(0, 8);
  }, [emojiQuery]);

  const showEmojiPopup = !showMentionsPopup && Boolean(emojiQuery && emojiOptions.length > 0);

  const slashOptions = useMemo(() => {
    if (slashLookupDismissed) return [];
    const trimmedStart = body.trimStart();
    if (
      !trimmedStart.startsWith("/") ||
      trimmedStart.includes(" ") ||
      trimmedStart.includes("\n")
    ) {
      return [];
    }
    const q = trimmedStart.toLowerCase();
    return slashCommands.filter((c) => c.command.startsWith(q)).slice(0, 10);
  }, [body, slashCommands, slashLookupDismissed]);

  const showSlashPopup = !showMentionsPopup && !showEmojiPopup && slashOptions.length > 0;

  const insertSlashCommand = (cmd: SlashCommandItemDto) => {
    const next = `${cmd.command} `;
    setBody(next);
    setCursorPos(next.length);
    setSlashSelectedIndex(0);
    setSlashLookupDismissed(true);
    if (editor) {
      editor
        .chain()
        .focus()
        .setContent(parseMarkdownToTipTapContent(next), { emitUpdate: false })
        .setTextSelection(Number.MAX_SAFE_INTEGER)
        .run();
    }
  };
  const hasUploadingAttachment = pendingAttachments.some((item) => item.status === "uploading");

  const insertEmojiShortcode = (item: { name: string; emoji: string }) => {
    if (!emojiQuery) return;
    if (editor) {
      const from = Math.max(1, editor.state.selection.from - (emojiQuery.query.length + 1));
      const to = editor.state.selection.from;
      editor.chain().focus().insertContentAt({ from, to }, `${item.emoji} `).run();
      setBody(serializeTipTapToMarkdown(editor.getJSON()));
    } else {
      const prefix = body.slice(0, emojiQuery.startIndex);
      const suffix = body.slice(emojiQuery.endIndex);
      const nextBody = `${prefix}${item.emoji} ${suffix}`;
      setBody(nextBody);
      setCursorPos(prefix.length + item.emoji.length + 1);
    }
    setEmojiSelectedIndex(0);
    setEmojiLookupDismissed(false);
  };

  const insertMentionOption = (option: MentionOption) => {
    if (!mentionQuery) return;
    const label = option.kind === "broadcast" ? option.handle : option.member.displayName;
    const mentionId = option.kind === "broadcast" ? option.handle : option.member.id;

    if (editor) {
      const textBefore = getEditorTextBeforeCursor(editor);
      const atIdx = textBefore.lastIndexOf("@");
      const charsToDelete = atIdx >= 0 ? textBefore.length - atIdx : mentionQuery.query.length + 1;
      const to = editor.state.selection.from;
      const from = Math.max(1, to - charsToDelete);
      editor
        .chain()
        .focus()
        .insertContentAt({ from, to }, [
          { type: "mention", attrs: { id: mentionId, label } },
          { type: "text", text: " " },
        ])
        .run();
      setBody(serializeTipTapToMarkdown(editor.getJSON()));
      setCursorPos(getEditorTextBeforeCursor(editor).length);
    } else {
      const prefix = body.slice(0, mentionQuery.startIndex);
      const suffix = body.slice(mentionQuery.endIndex);
      const inserted = `@${label} `;
      const nextBody = `${prefix}${inserted}${suffix}`;
      setBody(nextBody);
      setCursorPos(prefix.length + inserted.length);
    }

    setSelectedIndex(0);
    setMentionLookupDismissed(false);
    if (option.kind === "member") {
      const pickedMember = option.member;
      setPickedMentions((prev) => {
        if (prev.some((p) => p.userId === pickedMember.id)) return prev;
        return [...prev, { userId: pickedMember.id, displayName: pickedMember.displayName }];
      });
    }
  };

  const handleSubmit = () => {
    const currentMd = editor ? serializeTipTapToMarkdown(editor.getJSON()) : body;
    const trimmed = currentMd.trim();
    if (
      !trimmed ||
      trimmed.length > MAX_MESSAGE_BODY_LENGTH ||
      hasUploadingAttachment ||
      cooldownSeconds > 0 ||
      executingCommand
    )
      return;

    if (trimmed.startsWith("/") && workspaceId && channelId) {
      const spaceIdx = trimmed.indexOf(" ");
      const cmdToken = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
      const argText = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx + 1);
      const isKnown = slashCommands.some((c) => c.command === cmdToken);
      if (isKnown) {
        setExecutingCommand(true);
        setEphemeralResponse(null);
        void executeSlashCommand(workspaceId, {
          channelId,
          command: cmdToken,
          text: argText,
        })
          .then((res) => {
            if (res.responseType === "ephemeral") {
              setEphemeralResponse(res.text);
            }
            setBody("");
            setCursorPos(0);
            setSlashLookupDismissed(false);
            if (editor) {
              editor.commands.clearContent(false);
            }
          })
          .catch((err) => {
            setAttachmentNotice(
              err instanceof Error ? err.message : "Failed to execute slash command",
            );
          })
          .finally(() => {
            setExecutingCommand(false);
          });
        return;
      }
    }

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

    if (isOneTimeView || ephemeralTtlSeconds) {
      onSendMessage(
        trimmed,
        validMentions,
        attachmentIds.length > 0 ? attachmentIds : undefined,
        readyAttachments.length > 0 ? readyAttachments : undefined,
        {
          ...(ephemeralTtlSeconds ? { ephemeralTtlSeconds } : {}),
          ...(isOneTimeView ? { isOneTimeView: true } : {}),
        },
      );
    } else {
      onSendMessage(
        trimmed,
        validMentions,
        attachmentIds.length > 0 ? attachmentIds : undefined,
        readyAttachments.length > 0 ? readyAttachments : undefined,
      );
    }

    setIsOneTimeView(false);
    setEphemeralTtlSeconds(undefined);
    setPrivacyPopoverOpen(false);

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
    setEmojiLookupDismissed(false);
    setEmojiPickerOpen(false);
    editor?.commands.clearContent(false);
  };

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    try {
      const dom = editor.view.dom as HTMLElement & { value?: string };
      const existing = Object.getOwnPropertyDescriptor(dom, "value");
      if (!existing) {
        Object.defineProperty(dom, "value", {
          configurable: true,
          get: () => keyHandlerStateRef.current.getBody(),
          set: (next: string) => {
            keyHandlerStateRef.current.applyExternalValue(typeof next === "string" ? next : "");
          },
        });
      }
    } catch {
      // Editor view may not be mounted yet (e.g. non-member/archived early return)
    }
  }, [editor]);

  useEffect(() => {
    keyHandlerStateRef.current = {
      showMentionsPopup,
      mentionOptions,
      selectedIndex,
      showEmojiPopup,
      emojiOptions,
      emojiSelectedIndex,
      showSlashPopup,
      slashOptions,
      slashSelectedIndex,
      insertMentionOption,
      insertEmojiShortcode,
      insertSlashCommand,
      handleSubmit,
      dismissPopups: () => {
        setMentionLookupDismissed(true);
        setEmojiLookupDismissed(true);
        setSlashLookupDismissed(true);
        setEmojiPickerOpen(false);
      },
      getBody: () => (editor ? serializeTipTapToMarkdown(editor.getJSON()) : body),
      applyExternalValue: (val: string, sel?: number) => {
        setBody(val);
        setCursorPos(sel ?? val.length);
        setMentionLookupDismissed(false);
        setEmojiLookupDismissed(false);
        setSelectedIndex(0);
        setEmojiSelectedIndex(0);
        if (editor) {
          editor
            .chain()
            .setContent(parseMarkdownToTipTapContent(val), { emitUpdate: false })
            .setTextSelection(
              Math.min(
                sel !== undefined ? sel + 1 : Number.MAX_SAFE_INTEGER,
                Number.MAX_SAFE_INTEGER,
              ),
            )
            .run();
        }
        if (val.trim().length > 0) {
          onTypingActivity?.();
        }
      },
    };
  });

  if (!isMember) {
    return (
      <div className="px-4 pb-3 pt-1 shrink-0">
        <div className="max-w-[760px] mx-auto w-full p-3.5 rounded-xl bg-[var(--bg-elevated)] border border-primary/35 flex items-center justify-between gap-3">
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
          className="max-w-[760px] mx-auto w-full p-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[13px] text-[var(--text-secondary)] flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <Archive className="h-4 w-4 text-warning shrink-0" />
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
          className="max-w-[760px] mx-auto w-full p-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[13px] text-[var(--text-secondary)] flex items-center gap-2"
        >
          <span>📢 Only administrators and moderators can post in this announcement channel.</span>
        </div>
      </div>
    );
  }

  if (isFrozen && !canPostInFrozen) {
    return (
      <div className="px-4 pb-3 pt-1 shrink-0">
        <div
          role="status"
          data-testid="frozen-channel-banner"
          className="max-w-[760px] mx-auto w-full p-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[13px] text-[var(--text-secondary)] flex items-center gap-2"
        >
          <span>🔒 This channel is currently frozen by a moderator.</span>
        </div>
      </div>
    );
  }

  const parsedTimeout = timeoutUntil ? new Date(timeoutUntil) : null;
  const remainingMs = parsedTimeout ? parsedTimeout.getTime() - nowMs : 0;
  if (parsedTimeout && remainingMs > 0) {
    const remainingMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
    const remainingLabel =
      remainingMinutes >= 60
        ? `${Math.ceil(remainingMinutes / 60)}h remaining`
        : `${remainingMinutes}m remaining`;
    return (
      <div className="px-4 pb-3 pt-1 shrink-0">
        <div
          role="status"
          data-testid="timed-out-composer-banner"
          className="max-w-[760px] mx-auto w-full p-3.5 rounded-xl border border-warning/40 bg-[var(--status-warning-soft)] text-[13px] text-warning flex items-center gap-2"
        >
          <span>
            🔇 You are timed out from sending messages and reactions until{" "}
            {parsedTimeout.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} (
            {remainingLabel}).
          </span>
        </div>
      </div>
    );
  }

  const trimmedLength = body.trim().length;
  const overLimit = trimmedLength > MAX_MESSAGE_BODY_LENGTH;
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
    if (editor) {
      editor.chain().focus().insertContent(emoji).run();
      setBody(serializeTipTapToMarkdown(editor.getJSON()));
      setEmojiPickerOpen(false);
      return;
    }
    const start = cursorPos;
    const nextBody = `${body.slice(0, start)}${emoji}${body.slice(start)}`;
    setBody(nextBody);
    setCursorPos(start + emoji.length);
    setEmojiPickerOpen(false);
  };

  const triggerMentionAutocomplete = () => {
    if (editor) {
      const textBefore = editor.state.doc.textBetween(0, editor.state.selection.from, "\n", " ");
      const needsLeadingSpace = textBefore.length > 0 && !/\s$/.test(textBefore);
      const inserted = needsLeadingSpace ? " @" : "@";
      editor.chain().focus().insertContent(inserted).run();
      setBody(serializeTipTapToMarkdown(editor.getJSON()));
      setCursorPos(textBefore.length + inserted.length);
    } else {
      const start = body.length;
      const needsLeadingSpace = start > 0 && !/\s/.test(body[start - 1] ?? "");
      const inserted = needsLeadingSpace ? " @" : "@";
      const nextBody = `${body}${inserted}`;
      setBody(nextBody);
      setCursorPos(nextBody.length);
    }
    setMentionLookupDismissed(false);
    setSelectedIndex(0);
    setEmojiPickerOpen(false);
  };

  return (
    <div className="px-2.5 sm:px-4 pb-2 sm:pb-3 pt-1 bg-[var(--bg-canvas)] shrink-0 safe-area-bottom">
      <div className="relative max-w-[760px] mx-auto w-full">
        {ephemeralResponse && (
          <div
            role="status"
            data-testid="slash-command-ephemeral"
            className="mb-2 rounded-xl border border-primary/35 bg-[var(--accent-primary-soft)] p-3 text-xs text-[var(--text-primary)] flex items-start justify-between gap-2"
          >
            <div className="whitespace-pre-wrap break-words flex-1">{ephemeralResponse}</div>
            <button
              type="button"
              aria-label="Dismiss command output"
              onClick={() => setEphemeralResponse(null)}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {showSlashPopup && (
          <div
            role="listbox"
            aria-label="Slash commands"
            data-testid="slash-commands-popover"
            className="absolute bottom-full left-2.5 sm:left-4 mb-1.5 w-[calc(100vw-1.25rem)] sm:w-96 max-w-full max-h-60 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-2xl z-30 p-1.5"
          >
            {slashOptions.map((cmd, idx) => {
              const isSelected = idx === slashSelectedIndex;
              return (
                <button
                  key={cmd.command}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => insertSlashCommand(cmd)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    isSelected
                      ? "bg-[var(--bg-active)] text-primary font-medium"
                      : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono font-semibold shrink-0">{cmd.command}</span>
                    {cmd.usageHint && (
                      <span className="font-mono text-[11px] text-[var(--text-muted)] shrink-0">
                        {cmd.usageHint}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-[var(--text-muted)] truncate">
                    {cmd.description}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {showMentionsPopup && (
          <div
            role="listbox"
            aria-label="Mention members"
            className="absolute bottom-full left-2.5 sm:left-4 mb-1.5 w-[calc(100vw-1.25rem)] sm:w-80 max-w-full max-h-60 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-2xl z-30 p-1.5"
          >
            {mentionOptions.map((option, idx) => {
              const isSelected = idx === selectedIndex;
              const rowClass = `w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-2 cursor-pointer transition-colors ${
                isSelected
                  ? "bg-[var(--bg-active)] text-primary font-medium"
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
                    <span className="h-5 w-5 rounded bg-[var(--status-warning-soft)] text-warning flex items-center justify-center text-[11px] font-bold shrink-0">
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
                  <span className="h-5 w-5 rounded bg-[var(--accent-primary-soft)] text-primary flex items-center justify-center text-[10px] font-semibold shrink-0">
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

        {showEmojiPopup && (
          <div
            role="listbox"
            aria-label="Emoji suggestions"
            className="absolute bottom-full left-2.5 sm:left-4 mb-1.5 w-[calc(100vw-1.25rem)] sm:w-64 max-w-full max-h-56 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-2xl z-30 p-1.5"
          >
            {emojiOptions.map((item, idx) => {
              const isSelected = idx === emojiSelectedIndex;
              return (
                <button
                  key={item.name}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => insertEmojiShortcode(item)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-2 cursor-pointer transition-colors ${
                    isSelected
                      ? "bg-[var(--bg-active)] text-primary font-medium"
                      : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="text-sm">{item.emoji}</span>
                  <span className="font-mono">:{item.name}:</span>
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

        {gifPickerOpen && workspaceId && (
          <div className="absolute bottom-full right-4 mb-2 z-30">
            <GifPickerPopover
              workspaceId={workspaceId}
              onSelect={(gif) => {
                onSendMessage(gif.originalUrl, []);
                setGifPickerOpen(false);
              }}
              onClose={() => setGifPickerOpen(false)}
            />
          </div>
        )}

        {privacyPopoverOpen && (
          <div
            ref={privacyPopoverRef}
            role="dialog"
            aria-label="Secret and ephemeral message options"
            className="absolute bottom-full left-2.5 sm:left-4 mb-2 z-30 w-72 max-w-[calc(100vw-1.25rem)] rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-surface p-3 shadow-lg space-y-2.5 text-xs"
          >
            <div className="font-semibold text-[var(--text-primary)]">
              Secret &amp; Ephemeral Send
            </div>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={isOneTimeView}
                onChange={(e) => setIsOneTimeView(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded text-primary"
              />
              <span className="text-[var(--text-secondary)]">
                🔒 Send as One-Time Secret (burns upon viewing)
              </span>
            </label>
            <div className="space-y-1 pt-1 border-t border-[var(--border-hairline)]">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">
                ⏳ Ephemeral Timer
              </div>
              <div className="flex flex-wrap gap-1">
                {(
                  [
                    { label: "Off", val: undefined },
                    { label: "1 hour", val: 3600 },
                    { label: "24 hours", val: 86400 },
                    { label: "7 days", val: 604800 },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => setEphemeralTtlSeconds(opt.val)}
                    className={`px-2 py-1 rounded border text-[11px] cursor-pointer ${
                      ephemeralTtlSeconds === opt.val
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-[var(--bg-canvas)] text-[var(--text-secondary)] border-[var(--border-hairline)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {scheduleMenuOpen && onScheduleMessage && (
          <div
            ref={schedulePopoverRef}
            className="absolute bottom-full right-2 sm:right-4 mb-2 z-30 w-44 rounded-[var(--radius-control)] border border-[var(--border-subtle)] bg-surface p-1 shadow-lg"
          >
            <button
              type="button"
              onClick={() => {
                setScheduleMenuOpen(false);
                const defaultTime = new Date(Date.now() + 15 * 60 * 1000);
                const localIso = new Date(
                  defaultTime.getTime() - defaultTime.getTimezoneOffset() * 60000,
                )
                  .toISOString()
                  .slice(0, 16);
                setScheduleDateTime(localIso);
                setScheduleModalOpen(true);
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <Clock className="h-3.5 w-3.5 text-primary" />
              <span>Schedule message</span>
            </button>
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
          className={`rounded-[var(--radius-modal)] border bg-surface shadow-md transition-colors px-3.5 py-2.5 ${
            isDragOver
              ? "border-primary ring-2 ring-focus-ring/25"
              : "border-[var(--border-hairline)] focus-within:border-primary focus-within:ring-2 focus-within:ring-focus-ring/20"
          }`}
        >
          {/* Formatting Toolbar */}
          <div
            aria-label="Formatting toolbar"
            className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-[var(--border-hairline)]"
          >
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                aria-label="Bold"
                title="Bold"
                aria-pressed={Boolean(editor?.isActive("bold"))}
                onClick={() => editor?.chain().focus().toggleBold().run()}
                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  editor?.isActive("bold")
                    ? "bg-[var(--accent-primary-soft)] text-primary"
                    : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Bold className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="Italic"
                title="Italic"
                aria-pressed={Boolean(editor?.isActive("italic"))}
                onClick={() => editor?.chain().focus().toggleItalic().run()}
                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  editor?.isActive("italic")
                    ? "bg-[var(--accent-primary-soft)] text-primary"
                    : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Italic className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="Strikethrough"
                title="Strikethrough"
                aria-pressed={Boolean(editor?.isActive("strike"))}
                onClick={() => editor?.chain().focus().toggleStrike().run()}
                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  editor?.isActive("strike")
                    ? "bg-[var(--accent-primary-soft)] text-primary"
                    : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Strikethrough className="w-3.5 h-3.5" />
              </button>
              <div className="w-px h-4 bg-[var(--border-subtle)] mx-1" />
              <button
                type="button"
                aria-label="Inline code"
                title="Inline code"
                aria-pressed={Boolean(editor?.isActive("code"))}
                onClick={() => editor?.chain().focus().toggleCode().run()}
                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  editor?.isActive("code")
                    ? "bg-[var(--accent-primary-soft)] text-primary"
                    : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Code className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="Bulleted list"
                title="Bulleted list"
                aria-pressed={Boolean(editor?.isActive("bulletList"))}
                onClick={() => editor?.chain().focus().toggleBulletList().run()}
                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  editor?.isActive("bulletList")
                    ? "bg-[var(--accent-primary-soft)] text-primary"
                    : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                }`}
              >
                <List className="w-3.5 h-3.5" />
              </button>
            </div>
            {(isOneTimeView || ephemeralTtlSeconds) && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--status-warning-soft)] text-warning text-[11px] font-medium">
                <Lock className="w-3 h-3" />
                {isOneTimeView
                  ? "One-Time Secret"
                  : ephemeralTtlSeconds === 3600
                    ? "1h TTL"
                    : ephemeralTtlSeconds === 86400
                      ? "24h TTL"
                      : ephemeralTtlSeconds === 604800
                        ? "7d TTL"
                        : "Ephemeral"}
              </span>
            )}
          </div>
          {attachmentNotice && (
            <div className="mb-2 text-[11px] text-danger" role="status">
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
                    className="flex items-center gap-2 rounded-lg border border-primary/35 bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs max-w-[240px]"
                  >
                    {isImage && thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt={item.fileName}
                        className="h-7 w-7 rounded object-cover shrink-0"
                      />
                    ) : (
                      <FileText className="h-4 w-4 text-primary shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                        {item.fileName}
                      </div>
                      <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                        {item.status === "error"
                          ? (item.error ?? "Upload failed")
                          : formatBytes(item.fileSize)}
                      </div>
                    </div>
                    {item.status === "uploading" && (
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin text-primary shrink-0"
                        aria-label={`Uploading ${item.fileName}`}
                      />
                    )}
                    {item.status === "ready" && (
                      <Check
                        className="h-3.5 w-3.5 text-forest shrink-0"
                        aria-label={`${item.fileName} uploaded`}
                      />
                    )}
                    {item.status === "error" && (
                      <AlertCircle
                        className="h-3.5 w-3.5 text-danger shrink-0"
                        aria-label={`${item.fileName} failed`}
                      />
                    )}
                    <button
                      type="button"
                      aria-label={`Remove ${item.fileName}`}
                      onClick={() => removeAttachment(item.localId)}
                      className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-danger cursor-pointer shrink-0"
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
              className="mb-2 text-[11.5px] text-warning"
            >
              ⏳ Slow mode is active. You can send another message in {cooldownSeconds}s
            </div>
          )}

          <EditorContent editor={editor} />

          {/* Composer Bottom Action Toolbar */}
          {pollOpen && onCreatePoll && (
            <div className="mb-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                  <BarChart3 className="h-3.5 w-3.5 text-primary" />
                  Create Poll
                </span>
                <button
                  type="button"
                  onClick={() => setPollOpen(false)}
                  className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <input
                type="text"
                placeholder="Ask a question..."
                value={pollQuestion}
                onChange={(e) => setPollQuestion(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              />
              <div className="space-y-1.5">
                {pollOptions.map((opt, idx) => (
                  <div key={idx} className="flex items-center gap-1.5">
                    <input
                      type="text"
                      placeholder={`Option ${idx + 1}`}
                      value={opt}
                      onChange={(e) => {
                        const next = [...pollOptions];
                        next[idx] = e.target.value;
                        setPollOptions(next);
                      }}
                      className="flex-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs text-[var(--text-primary)]"
                    />
                    {pollOptions.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setPollOptions(pollOptions.filter((_, i) => i !== idx))}
                        className="text-xs text-[var(--text-muted)] hover:text-danger cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
                {pollOptions.length < 10 && (
                  <button
                    type="button"
                    onClick={() => setPollOptions([...pollOptions, ""])}
                    className="text-[11px] font-medium text-primary hover:underline cursor-pointer"
                  >
                    + Add option
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between pt-1">
                <div className="flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pollMultiple}
                      onChange={(e) => setPollMultiple(e.target.checked)}
                    />
                    Multiple choice
                  </label>
                  <label className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pollAnonymous}
                      onChange={(e) => setPollAnonymous(e.target.checked)}
                    />
                    Anonymous
                  </label>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    pollSubmitting ||
                    !pollQuestion.trim() ||
                    pollOptions.filter((o) => o.trim().length > 0).length < 2
                  }
                  onClick={async () => {
                    const cleanOptions = pollOptions.map((o) => o.trim()).filter(Boolean);
                    if (!pollQuestion.trim() || cleanOptions.length < 2) return;
                    setPollSubmitting(true);
                    try {
                      await onCreatePoll({
                        question: pollQuestion.trim(),
                        options: cleanOptions,
                        isMultipleChoice: pollMultiple,
                        isAnonymous: pollAnonymous,
                      });
                      setPollQuestion("");
                      setPollOptions(["", ""]);
                      setPollMultiple(false);
                      setPollAnonymous(false);
                      setPollOpen(false);
                    } catch (err) {
                      useUiStore
                        .getState()
                        .showToast(
                          err instanceof Error ? err.message : "Failed to create poll",
                          "error",
                        );
                    } finally {
                      setPollSubmitting(false);
                    }
                  }}
                  className="h-7 px-3 text-xs"
                >
                  Create Poll
                </Button>
              </div>
            </div>
          )}
          <div className="flex items-center justify-between gap-2 pt-2 mt-1 flex-nowrap min-w-0">
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                aria-label="Attach files"
                title="Attach files (max 10MB, up to 5 files)"
                data-testid="attachment-button"
                disabled={!workspaceId || pendingAttachments.length >= MAX_ATTACHMENTS_PER_MESSAGE}
                onClick={() => fileInputRef.current?.click()}
                className="relative w-8 h-8 rounded-full bg-transparent hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] active:bg-[var(--bg-hover)] text-muted hover:text-text flex items-center justify-center transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0"
              >
                <Paperclip className="h-4 w-4" />
                {pendingAttachments.length > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-primary text-primary-foreground text-[10px] font-semibold leading-4 text-center tabular-nums">
                    {pendingAttachments.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                aria-label="Insert emoji"
                aria-expanded={emojiPickerOpen}
                title="Insert emoji"
                onClick={() => {
                  setGifPickerOpen(false);
                  setEmojiPickerOpen((o) => !o);
                }}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0 ${
                  emojiPickerOpen
                    ? "bg-subtle text-text"
                    : "bg-transparent hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] active:bg-[var(--bg-hover)] text-muted hover:text-text"
                }`}
              >
                <Smile className="h-4 w-4" />
              </button>
              {workspaceId && (
                <button
                  type="button"
                  aria-label="Insert GIF"
                  aria-expanded={gifPickerOpen}
                  title="Insert GIF"
                  onClick={() => {
                    setEmojiPickerOpen(false);
                    setGifPickerOpen((o) => !o);
                  }}
                  className={`px-2.5 h-8 rounded-full text-[12px] font-semibold flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0 ${
                    gifPickerOpen
                      ? "bg-subtle text-text"
                      : "bg-transparent hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] active:bg-[var(--bg-hover)] text-muted hover:text-text"
                  }`}
                >
                  GIF
                </button>
              )}
              <button
                type="button"
                aria-label="Mention someone"
                title="Mention (@user, @channel, @here)"
                onClick={triggerMentionAutocomplete}
                className="w-8 h-8 rounded-full bg-transparent hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] active:bg-[var(--bg-hover)] text-muted hover:text-text flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0"
              >
                <AtSign className="h-4 w-4" />
              </button>
              {onCreatePoll && (
                <button
                  type="button"
                  aria-label="Create Poll"
                  aria-expanded={pollOpen}
                  title="Create Poll"
                  onClick={() => setPollOpen((o) => !o)}
                  className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0 ${
                    pollOpen
                      ? "bg-subtle text-text"
                      : "bg-transparent hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] active:bg-[var(--bg-hover)] text-muted hover:text-text"
                  }`}
                >
                  <BarChart3 className="h-4 w-4" />
                </button>
              )}
              <button
                ref={privacyButtonRef}
                type="button"
                aria-label="Secret and ephemeral message options"
                aria-expanded={privacyPopoverOpen}
                aria-haspopup="dialog"
                title="Secret & Ephemeral Send"
                onClick={() => setPrivacyPopoverOpen((o) => !o)}
                className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0 ${
                  isOneTimeView || ephemeralTtlSeconds
                    ? "bg-[var(--accent-primary-soft)] text-primary"
                    : privacyPopoverOpen
                      ? "bg-subtle text-text"
                      : "bg-transparent hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] active:bg-[var(--bg-hover)] text-muted hover:text-text"
                }`}
              >
                <Lock className="h-4 w-4" />
              </button>
              <span className="hidden sm:inline-flex items-center gap-1 text-[12px] text-muted pl-1.5">
                Type <kbd className="font-mono px-1 py-0.2 rounded bg-subtle text-[11px]">@</kbd> or{" "}
                <kbd className="font-mono px-1 py-0.2 rounded bg-subtle text-[11px]">/</kbd>
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {cooldownSeconds > 0 ? (
                <span className="text-[11.5px] text-warning font-medium tabular-nums">
                  Slow mode: {cooldownSeconds}s
                </span>
              ) : (
                <span className="hidden md:inline text-[12px] text-muted">
                  <kbd className="font-sans">Enter</kbd> to send
                </span>
              )}
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  aria-label="Send message"
                  title="Send message"
                  disabled={!canSend}
                  onClick={handleSubmit}
                  className="w-9 h-9 rounded-full bg-primary hover:bg-primary-hover text-primary-foreground shadow-sm flex items-center justify-center transition-all cursor-pointer disabled:opacity-50 disabled:hover:bg-primary disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0"
                >
                  {hasUploadingAttachment ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <ArrowUp className="h-4 w-4" />
                  )}
                </button>
                {onScheduleMessage && (
                  <button
                    ref={scheduleButtonRef}
                    type="button"
                    aria-label="Send options"
                    aria-expanded={scheduleMenuOpen}
                    title="Schedule message"
                    disabled={!canSend}
                    onClick={() => setScheduleMenuOpen((o) => !o)}
                    className={`w-7 h-8 rounded-full flex items-center justify-center transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0 ${
                      scheduleMenuOpen
                        ? "bg-subtle text-text"
                        : "bg-transparent hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] active:bg-[var(--bg-hover)] text-muted hover:text-text"
                    }`}
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {scheduleModalOpen && onScheduleMessage && (
            <div className="mt-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-primary" />
                  Schedule message
                </span>
                <button
                  type="button"
                  onClick={() => setScheduleModalOpen(false)}
                  className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <input
                type="datetime-local"
                aria-label="Schedule date and time"
                value={scheduleDateTime}
                onChange={(e) => setScheduleDateTime(e.target.value)}
                className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              />
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setScheduleModalOpen(false)}
                  className="h-7 text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={scheduleSubmitting || !scheduleDateTime || !body.trim()}
                  onClick={async () => {
                    if (!scheduleDateTime || !body.trim()) return;
                    const parsed = new Date(scheduleDateTime);
                    if (Number.isNaN(parsed.getTime())) {
                      useUiStore
                        .getState()
                        .showToast("Please choose a valid date and time", "error");
                      return;
                    }
                    setScheduleSubmitting(true);
                    try {
                      await onScheduleMessage(body.trim(), parsed.toISOString());
                      editor?.commands.clearContent(true);
                      setScheduleModalOpen(false);
                    } catch (err) {
                      useUiStore
                        .getState()
                        .showToast(
                          err instanceof Error ? err.message : "Failed to schedule message",
                          "error",
                        );
                    } finally {
                      setScheduleSubmitting(false);
                    }
                  }}
                  className="h-7 text-xs"
                >
                  Schedule
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Below-Card Typing Indicator, Character Count & Shift+Enter Hint */}
        <div className="flex items-center justify-between gap-2 px-1.5 pt-1.5 min-h-[20px] text-[11.5px] text-muted">
          <div aria-live="polite" className="flex items-center gap-2 min-w-0 truncate">
            {typingSummary && (
              <>
                <span className="inline-flex items-center gap-0.5 shrink-0" aria-hidden="true">
                  <span className="w-1.5 h-1.5 rounded-full bg-primary typing-dot-1" />
                  <span className="w-1.5 h-1.5 rounded-full bg-primary typing-dot-2" />
                  <span className="w-1.5 h-1.5 rounded-full bg-primary typing-dot-3" />
                </span>
                <span className="truncate">{typingSummary}</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {(trimmedLength > 0 || overLimit) && (
              <span
                className={`tabular-nums ${
                  overLimit
                    ? "text-danger font-semibold"
                    : body.length >= NEAR_LIMIT_THRESHOLD
                      ? "text-warning font-medium"
                      : "text-muted"
                }`}
              >
                {trimmedLength.toLocaleString()} / {MAX_MESSAGE_BODY_LENGTH.toLocaleString()}
              </span>
            )}
            <span className="hidden sm:inline">
              <kbd className="font-sans">Shift + Enter</kbd> for new line
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
