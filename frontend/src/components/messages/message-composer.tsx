import React, { useEffect, useMemo, useRef, useState } from "react";
import { useUiStore } from "../../stores/ui";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import Mention from "@tiptap/extension-mention";
import { liftListItem, splitListItem } from "@tiptap/pm/schema-list";
import { TextSelection } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { AnimatePresence, motion } from "motion/react";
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
  BarChart3,
  Check,
  ChevronDown,
  Clock,
  FileText,
  List,
  Loader2,
  Lock,
  Paperclip,
  Pencil,
  Plus,
  SendHorizontal,
  Smile,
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
import type { GifItemDto } from "../../lib/gif-api";
import { joinTextAndGif } from "../../lib/gif-message";
import { GifPickerPopover } from "./gif-picker-popover";
import { getInitials } from "./message-list";
import { AvatarContent } from "../ui/avatar-content";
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
  mode?: "create" | "edit";
  initialBody?: string;
  initialAttachments?: AttachmentDto[];
  isSavingEdit?: boolean;
  onSaveEdit?: (body: string) => Promise<void> | void;
  onCancelEdit?: () => void;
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
  if (names.length === 1) return `${names[0]} is typing`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing`;
  return "Several people are typing";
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

function toggleBulletListSmart(ed: ReturnType<typeof useEditor>): void {
  if (!ed) return;
  const { state, view } = ed;
  const { selection, schema } = state;

  if (ed.isActive("bulletList")) {
    ed.chain().focus().toggleBulletList().run();
    return;
  }

  const { from, to } = selection;
  const replacements: Array<{
    pos: number;
    end: number;
    paragraphs: ProseMirrorNode[];
  }> = [];

  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === "paragraph" || node.type.name === "heading") {
      let hasHardBreak = false;
      node.forEach((child) => {
        if (child.type.name === "hardBreak") {
          hasHardBreak = true;
        }
      });

      if (hasHardBreak) {
        const segments: ProseMirrorNode[][] = [[]];
        node.forEach((child) => {
          if (child.type.name === "hardBreak") {
            segments.push([]);
          } else {
            segments[segments.length - 1]!.push(child);
          }
        });
        const paragraphType = schema.nodes.paragraph;
        if (paragraphType) {
          const paragraphs = segments.map((seg) => paragraphType.create(null, seg));
          replacements.push({
            pos,
            end: pos + node.nodeSize,
            paragraphs,
          });
        }
      }
      return false;
    }
    return true;
  });

  if (replacements.length > 0) {
    const tr = state.tr;
    let firstReplacedNewStart: number | null = null;
    let lastReplacedNewEnd: number | null = null;

    for (let i = replacements.length - 1; i >= 0; i -= 1) {
      const rep = replacements[i]!;
      const oldSize = rep.end - rep.pos;
      const newSize = rep.paragraphs.reduce((sum, p) => sum + p.nodeSize, 0);
      tr.replaceWith(rep.pos, rep.end, rep.paragraphs);
      if (i === 0) {
        firstReplacedNewStart = rep.pos + 1;
      }
      if (i === replacements.length - 1) {
        lastReplacedNewEnd = rep.pos + newSize - 1;
      } else if (lastReplacedNewEnd !== null) {
        lastReplacedNewEnd += newSize - oldSize;
      }
    }

    const firstRep = replacements[0]!;
    const lastRep = replacements[replacements.length - 1]!;
    const docSize = tr.doc.content.size;
    const rawFrom =
      from >= firstRep.pos && from <= firstRep.end && firstReplacedNewStart !== null
        ? firstReplacedNewStart
        : tr.mapping.map(from, -1);
    const rawTo =
      to >= lastRep.pos && to <= lastRep.end && lastReplacedNewEnd !== null
        ? lastReplacedNewEnd
        : tr.mapping.map(to, 1);
    const safeFrom = Math.max(1, Math.min(rawFrom, docSize));
    const safeTo = Math.max(safeFrom, Math.min(rawTo, docSize));
    tr.setSelection(TextSelection.create(tr.doc, safeFrom, safeTo));
    view.dispatch(tr);
  }

  ed.chain().focus().toggleBulletList().run();
}

export function MessageComposer({
  workspaceId = "",
  channelId,
  channelName,
  placeholder,
  ariaLabel,
  mode = "create",
  initialBody = "",
  initialAttachments,
  isSavingEdit = false,
  onSaveEdit,
  onCancelEdit,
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
  const composerCardRef = useRef<HTMLDivElement | null>(null);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);
  const plusButtonRef = useRef<HTMLButtonElement | null>(null);
  const styleMenuRef = useRef<HTMLDivElement | null>(null);
  const previewUrlsRef = useRef<Set<string>>(new Set());
  const [prevRestoredId, setPrevRestoredId] = useState<number | null>(null);
  const [formattingToolbarOpen, setFormattingToolbarOpen] = useState(false);
  const [textStyleMenuOpen, setTextStyleMenuOpen] = useState(false);
  const [popupStyleMenuOpen, setPopupStyleMenuOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [selectionPopup, setSelectionPopup] = useState<{
    open: boolean;
    top: number;
    left: number;
  }>({ open: false, top: 0, left: 0 });
  const [, setEditorSelectionTick] = useState(0);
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
  const [body, setBody] = useState(initialBody);
  const [cursorPos, setCursorPos] = useState(initialBody.length);
  const [mentionLookupDismissed, setMentionLookupDismissed] = useState(false);
  const [emojiLookupDismissed, setEmojiLookupDismissed] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [emojiSelectedIndex, setEmojiSelectedIndex] = useState(0);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [gifPickerOpen, setGifPickerOpen] = useState(false);
  const [selectedGif, setSelectedGif] = useState<GifItemDto | null>(null);
  const [pickedMentions, setPickedMentions] = useState<
    Array<{ userId: string; displayName: string }>
  >([]);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachmentItem[]>(() =>
    (initialAttachments ?? []).map((att) => ({
      localId: `initial-${att.id}`,
      fileName: att.fileName,
      fileSize: att.fileSize,
      mimeType: att.mimeType,
      status: "ready" as const,
      progress: 100,
      attachment: att,
    })),
  );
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
    content: initialBody ? parseMarkdownToTipTapContent(initialBody) : undefined,
    extensions: [
      StarterKit.configure({
        heading: {
          levels: [1, 2, 3],
          HTMLAttributes: {
            class: "font-bold text-[var(--text-primary)] leading-snug",
          },
        },
        underline: {
          HTMLAttributes: {
            class: "underline underline-offset-2",
          },
        },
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
            class: "list-disc pl-5 my-1 space-y-0.5",
          },
        },
        orderedList: {
          HTMLAttributes: {
            class: "list-decimal pl-5 my-1 space-y-0.5",
          },
        },
      }),
      Placeholder.configure({
        placeholder: placeholder ?? "Write a message...",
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
          "tiptap-composer-editor w-full max-h-48 overflow-y-auto bg-transparent px-1 py-1 text-[13.5px] text-[var(--text-primary)] focus:outline-none min-h-[28px] leading-relaxed",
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
          if (mode === "edit") {
            onCancelEdit?.();
            return true;
          }
          (view.dom as HTMLElement).blur();
          return true;
        }

        // Inside a list, a new line is a new bullet or number. On an empty one it ends the list.
        if (event.key === "Enter" && event.shiftKey) {
          const listItem = view.state.schema.nodes.listItem;
          if (
            listItem &&
            view.state.selection.$from.parent.type.name !== "codeBlock" &&
            (splitListItem(listItem)(view.state, view.dispatch) ||
              liftListItem(listItem)(view.state, view.dispatch))
          ) {
            event.preventDefault();
            return true;
          }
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
      setEditorSelectionTick((t) => t + 1);
      if (md.trim().length > 0 && mode === "create") {
        onTypingActivity?.();
      }
    },
    onSelectionUpdate({ editor: ed }) {
      const beforeCursor = getEditorTextBeforeCursor(ed);
      setCursorPos(beforeCursor.length);
      setEditorSelectionTick((t) => t + 1);

      const { empty, from, to } = ed.state.selection;
      if (empty) {
        setSelectionPopup((prev) => (prev.open ? { ...prev, open: false } : prev));
        setPopupStyleMenuOpen(false);
        return;
      }

      let top = -46;
      let left = 120;
      try {
        const card = composerCardRef.current;
        const startCoords = ed.view.coordsAtPos(from);
        const endCoords = ed.view.coordsAtPos(to);
        if (card && (startCoords.top !== 0 || endCoords.bottom !== 0)) {
          const cardRect = card.getBoundingClientRect();
          const midX = (startCoords.left + endCoords.right) / 2 - cardRect.left;
          const minTop = Math.min(startCoords.top, endCoords.top) - cardRect.top;
          top = Math.max(-48, minTop - 46);
          left = Math.max(12, Math.min(midX, Math.max(160, cardRect.width - 140)));
        }
      } catch {
        // Fallback coordinates for non-layout test environments (e.g., jsdom)
      }
      setSelectionPopup({ open: true, top, left });
    },
    onTransaction() {
      setEditorSelectionTick((t) => t + 1);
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
    const trimmed = joinTextAndGif(currentMd, selectedGif?.originalUrl);
    if (
      !trimmed ||
      trimmed.length > MAX_MESSAGE_BODY_LENGTH ||
      hasUploadingAttachment ||
      cooldownSeconds > 0 ||
      executingCommand ||
      isSavingEdit
    )
      return;

    if (mode === "edit") {
      void onSaveEdit?.(trimmed);
      return;
    }

    if (!selectedGif && trimmed.startsWith("/") && workspaceId && channelId) {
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
    setSelectedGif(null);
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

  useEffect(() => {
    if (!plusMenuOpen && !textStyleMenuOpen) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        plusMenuOpen &&
        !plusMenuRef.current?.contains(target) &&
        !plusButtonRef.current?.contains(target)
      ) {
        setPlusMenuOpen(false);
      }
      if (textStyleMenuOpen && !styleMenuRef.current?.contains(target)) {
        setTextStyleMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPlusMenuOpen(false);
        setTextStyleMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [plusMenuOpen, textStyleMenuOpen]);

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

  const messageText = joinTextAndGif(body, selectedGif?.originalUrl);
  const trimmedLength = messageText.length;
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

  const applyHeadingStyle = (level: 0 | 1 | 2 | 3) => {
    if (!editor) return;
    if (level === 0) {
      editor.chain().focus().setParagraph().run();
    } else {
      editor.chain().focus().setHeading({ level }).run();
    }
    setTextStyleMenuOpen(false);
    setPopupStyleMenuOpen(false);
  };

  const activeHeadingLevel: 0 | 1 | 2 | 3 = editor?.isActive("heading", { level: 1 })
    ? 1
    : editor?.isActive("heading", { level: 2 })
      ? 2
      : editor?.isActive("heading", { level: 3 })
        ? 3
        : 0;

  return (
    <div
      className={
        mode === "edit"
          ? "w-full max-w-2xl py-1"
          : "px-2.5 sm:px-4 pb-2 sm:pb-3 pt-1 shrink-0 safe-area-bottom"
      }
    >
      <div className="relative max-w-[760px] mx-auto w-full">
        <div aria-live="polite">
          {typingSummary && (
            <div className="glass-card mb-2 inline-flex max-w-full items-center gap-2.5 rounded-2xl px-3.5 py-2 text-[13px] font-medium text-text">
              <span className="truncate">{typingSummary}</span>
              <span className="inline-flex shrink-0 items-center gap-1" aria-hidden="true">
                <span className="h-1.5 w-1.5 rounded-full bg-primary typing-dot-1" />
                <span className="h-1.5 w-1.5 rounded-full bg-primary typing-dot-2" />
                <span className="h-1.5 w-1.5 rounded-full bg-primary typing-dot-3" />
              </span>
            </div>
          )}
        </div>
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
                    <AvatarContent userId={m.id}>{getInitials(m.displayName)}</AvatarContent>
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
                setSelectedGif(gif);
                setGifPickerOpen(false);
                editor?.commands.focus();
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
          ref={composerCardRef}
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
          className={`relative glass-card chat-composer @container rounded-[20px] shadow-[var(--shadow-md)] transition px-3.5 py-2.5 ${
            isDragOver
              ? "border-primary ring-2 ring-focus-ring/25"
              : "focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-focus-ring/15"
          }`}
        >
          {/* Animated Glassmorphism Selection Popup */}
          <AnimatePresence>
            {selectionPopup.open && editor && (
              <motion.div
                role="toolbar"
                aria-label="Selection formatting popup"
                data-testid="selection-formatting-popup"
                initial={{ opacity: 0, scale: 0.92, y: 6 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.92, y: 6 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                style={{
                  top: `${selectionPopup.top}px`,
                  left: `${selectionPopup.left}px`,
                }}
                onMouseDown={(e) => e.preventDefault()}
                className="absolute -translate-x-1/2 z-40 flex items-center gap-0.5 rounded-xl border border-[var(--glass-edge)] bg-[var(--glass-card)]/85 backdrop-blur-xl px-1.5 py-1 shadow-[var(--shadow-md)]"
              >
                <button
                  type="button"
                  aria-label="Popup Bold"
                  title="Bold"
                  aria-pressed={editor.isActive("bold")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleBold().run()}
                  className={`h-7 min-w-7 px-1.5 rounded-lg text-[12px] font-bold flex items-center justify-center transition-colors cursor-pointer ${
                    editor.isActive("bold")
                      ? "bg-[var(--accent-primary-soft)] text-primary"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  B
                </button>
                <button
                  type="button"
                  aria-label="Popup Italic"
                  title="Italic"
                  aria-pressed={editor.isActive("italic")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleItalic().run()}
                  className={`h-7 min-w-7 px-1.5 rounded-lg text-[12px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                    editor.isActive("italic")
                      ? "bg-[var(--accent-primary-soft)] text-primary"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="italic">I</span>
                </button>
                <button
                  type="button"
                  aria-label="Popup Underline"
                  title="Underline"
                  aria-pressed={editor.isActive("underline")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.chain().focus().toggleUnderline().run()}
                  className={`h-7 min-w-7 px-1.5 rounded-lg text-[12px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                    editor.isActive("underline")
                      ? "bg-[var(--accent-primary-soft)] text-primary"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="underline">U</span>
                </button>
                <div className="relative">
                  <button
                    type="button"
                    aria-label="Popup Text style"
                    title="Text style / size"
                    aria-pressed={activeHeadingLevel !== 0}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setPopupStyleMenuOpen((o) => !o)}
                    className={`h-7 min-w-7 px-1.5 rounded-lg text-[12px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                      activeHeadingLevel !== 0 || popupStyleMenuOpen
                        ? "bg-[var(--accent-primary-soft)] text-primary"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    Aa
                  </button>
                  {popupStyleMenuOpen && (
                    <div
                      onMouseDown={(e) => e.preventDefault()}
                      className="absolute bottom-full left-0 mb-1.5 w-32 rounded-xl border border-[var(--glass-edge)] bg-[var(--bg-elevated)] shadow-lg p-1 z-50"
                    >
                      {(
                        [
                          { level: 0, label: "Normal" },
                          { level: 1, label: "Large (H1)" },
                          { level: 2, label: "Medium (H2)" },
                          { level: 3, label: "Small (H3)" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.level}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => applyHeadingStyle(opt.level)}
                          className={`w-full text-left px-2 py-1 rounded-lg text-xs cursor-pointer transition-colors ${
                            activeHeadingLevel === opt.level
                              ? "bg-[var(--accent-primary-soft)] text-primary font-semibold"
                              : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="w-px h-4 bg-[var(--border-hairline)] mx-0.5" />
                <button
                  type="button"
                  aria-label="Popup Bulleted list"
                  title="Bulleted list"
                  aria-pressed={editor.isActive("bulletList")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => toggleBulletListSmart(editor)}
                  className={`h-7 min-w-7 px-1.5 rounded-lg text-[12px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                    editor.isActive("bulletList")
                      ? "bg-[var(--accent-primary-soft)] text-primary"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <List className="h-3.5 w-3.5" />
                </button>
              </motion.div>
            )}
          </AnimatePresence>

          {attachmentNotice && (
            <div className="mb-2 text-[11px] text-danger" role="status">
              {attachmentNotice}
            </div>
          )}

          {selectedGif && (
            <div className="mb-2 w-fit relative" data-testid="selected-gif">
              <img
                src={selectedGif.previewUrl}
                alt={selectedGif.title}
                className="h-28 max-w-full rounded-xl border border-[var(--border-subtle)] object-contain bg-[var(--bg-canvas)]"
              />
              <button
                type="button"
                aria-label="Remove GIF"
                title="Remove GIF"
                onClick={() => setSelectedGif(null)}
                className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] shadow-sm hover:text-danger cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <X className="h-3.5 w-3.5" />
              </button>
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

          {/* Collapsible Formatting Toolbar (toggled by Aa) */}
          {formattingToolbarOpen && (
            <div
              role="toolbar"
              aria-label="Formatting toolbar"
              className="flex flex-wrap items-center justify-between gap-2 pt-1.5 mt-1.5 border-t border-[var(--border-hairline)]"
            >
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  aria-label="Bold"
                  title="Bold"
                  aria-pressed={Boolean(editor?.isActive("bold"))}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor?.chain().focus().toggleBold().run()}
                  className={`h-7 min-w-7 px-1.5 rounded-lg text-[12.5px] font-bold flex items-center justify-center transition-colors cursor-pointer ${
                    editor?.isActive("bold")
                      ? "bg-[var(--accent-primary-soft)] text-primary"
                      : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  B
                </button>
                <button
                  type="button"
                  aria-label="Italic"
                  title="Italic"
                  aria-pressed={Boolean(editor?.isActive("italic"))}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor?.chain().focus().toggleItalic().run()}
                  className={`h-7 min-w-7 px-1.5 rounded-lg text-[12.5px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                    editor?.isActive("italic")
                      ? "bg-[var(--accent-primary-soft)] text-primary"
                      : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="italic">I</span>
                </button>
                <button
                  type="button"
                  aria-label="Underline"
                  title="Underline"
                  aria-pressed={Boolean(editor?.isActive("underline"))}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor?.chain().focus().toggleUnderline().run()}
                  className={`h-7 min-w-7 px-1.5 rounded-lg text-[12.5px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                    editor?.isActive("underline")
                      ? "bg-[var(--accent-primary-soft)] text-primary"
                      : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="underline">U</span>
                </button>
                <div className="relative" ref={styleMenuRef}>
                  <button
                    type="button"
                    aria-label="Text style"
                    title="Text style / size"
                    aria-expanded={textStyleMenuOpen}
                    aria-pressed={activeHeadingLevel !== 0}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setTextStyleMenuOpen((o) => !o)}
                    className={`h-7 min-w-7 px-1.5 rounded-lg text-[12.5px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                      activeHeadingLevel !== 0 || textStyleMenuOpen
                        ? "bg-[var(--accent-primary-soft)] text-primary"
                        : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    Aa
                  </button>
                  {textStyleMenuOpen && (
                    <div
                      onMouseDown={(e) => e.preventDefault()}
                      className="absolute bottom-full left-0 mb-1.5 w-36 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-xl p-1 z-40"
                    >
                      {(
                        [
                          { level: 0, label: "Normal text" },
                          { level: 1, label: "Large (H1)" },
                          { level: 2, label: "Medium (H2)" },
                          { level: 3, label: "Small (H3)" },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.level}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => applyHeadingStyle(opt.level)}
                          className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs cursor-pointer transition-colors ${
                            activeHeadingLevel === opt.level
                              ? "bg-[var(--accent-primary-soft)] text-primary font-semibold"
                              : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="w-px h-4 bg-[var(--border-hairline)] mx-1" />
                <button
                  type="button"
                  aria-label="Strikethrough"
                  title="Strikethrough"
                  aria-pressed={Boolean(editor?.isActive("strike"))}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor?.chain().focus().toggleStrike().run()}
                  className={`h-7 min-w-7 px-1.5 rounded-lg text-[12.5px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                    editor?.isActive("strike")
                      ? "bg-[var(--accent-primary-soft)] text-primary"
                      : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span className="line-through">S</span>
                </button>
                <button
                  type="button"
                  aria-label="Inline code"
                  title="Inline code"
                  aria-pressed={Boolean(editor?.isActive("code"))}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor?.chain().focus().toggleCode().run()}
                  className={`h-7 min-w-7 px-1.5 rounded-lg text-[12.5px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                    editor?.isActive("code")
                      ? "bg-[var(--accent-primary-soft)] text-primary"
                      : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  &lt;/&gt;
                </button>
                <button
                  type="button"
                  aria-label="Bulleted list"
                  title="Bulleted list"
                  aria-pressed={Boolean(editor?.isActive("bulletList"))}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => toggleBulletListSmart(editor)}
                  className={`h-7 min-w-7 px-1.5 rounded-lg text-[12.5px] font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer ${
                    editor?.isActive("bulletList")
                      ? "bg-[var(--accent-primary-soft)] text-primary"
                      : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <List className="h-3.5 w-3.5" />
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
          )}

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
            <div className="relative flex items-center gap-1 shrink-0">
              {/* + (Add files etc.) */}
              <button
                ref={plusButtonRef}
                type="button"
                aria-label="Add files and more"
                aria-expanded={plusMenuOpen}
                title="Add files, polls, mentions, or secret options"
                data-testid="attachment-button"
                disabled={!workspaceId && mode !== "edit"}
                onClick={() => {
                  setEmojiPickerOpen(false);
                  setGifPickerOpen(false);
                  setPlusMenuOpen((o) => !o);
                }}
                className={`relative h-8 w-8 rounded-full flex items-center justify-center transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0 ${
                  plusMenuOpen
                    ? "bg-subtle text-text"
                    : "bg-[var(--bg-hover)] hover:bg-[var(--bg-active)] text-[var(--text-secondary)] hover:text-text"
                }`}
              >
                <Plus className="h-4 w-4" />
                {pendingAttachments.length > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-primary text-primary-foreground text-[10px] font-semibold leading-4 text-center tabular-nums">
                    {pendingAttachments.length}
                  </span>
                )}
              </button>

              {plusMenuOpen && (
                <div
                  ref={plusMenuRef}
                  role="menu"
                  aria-label="Add to message"
                  className="absolute bottom-full left-0 mb-2 z-40 w-52 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-1 shadow-xl space-y-0.5 text-xs"
                >
                  <button
                    type="button"
                    role="menuitem"
                    aria-label="Attach files"
                    disabled={
                      !workspaceId || pendingAttachments.length >= MAX_ATTACHMENTS_PER_MESSAGE
                    }
                    onClick={() => {
                      setPlusMenuOpen(false);
                      fileInputRef.current?.click();
                    }}
                    className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45 cursor-pointer"
                  >
                    <Paperclip className="h-3.5 w-3.5 text-primary" />
                    <span>Upload files</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    aria-label="Mention someone"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      triggerMentionAutocomplete();
                    }}
                    className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <span className="w-3.5 text-center font-mono font-bold text-primary">@</span>
                    <span>Mention someone</span>
                  </button>
                  {workspaceId && mode === "create" && (
                    <button
                      type="button"
                      role="menuitem"
                      aria-label="Insert GIF"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        setGifPickerOpen(true);
                      }}
                      className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <span className="w-3.5 text-center font-bold text-[10px] text-primary">
                        GIF
                      </span>
                      <span>Insert GIF</span>
                    </button>
                  )}
                  {onCreatePoll && mode === "create" && (
                    <button
                      type="button"
                      role="menuitem"
                      aria-label="Create Poll"
                      onClick={() => {
                        setPlusMenuOpen(false);
                        setPollOpen((o) => !o);
                      }}
                      className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <BarChart3 className="h-3.5 w-3.5 text-primary" />
                      <span>Create Poll</span>
                    </button>
                  )}
                  {mode === "create" && (
                    <button
                      ref={privacyButtonRef}
                      type="button"
                      role="menuitem"
                      aria-label="Secret and ephemeral message options"
                      aria-expanded={privacyPopoverOpen}
                      onClick={() => {
                        setPlusMenuOpen(false);
                        setPrivacyPopoverOpen((o) => !o);
                      }}
                      className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      <Lock className="h-3.5 w-3.5 text-primary" />
                      <span>Secret &amp; Ephemeral</span>
                    </button>
                  )}
                </div>
              )}

              {/* Smiley (custom stickers and emoji) */}
              <button
                type="button"
                aria-label="Insert emoji"
                data-emoji-toggle
                aria-expanded={emojiPickerOpen}
                title="Stickers and emoji"
                onClick={() => {
                  setPlusMenuOpen(false);
                  setGifPickerOpen(false);
                  setEmojiPickerOpen((o) => !o);
                }}
                className={`h-8 w-8 rounded-full flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0 ${
                  emojiPickerOpen
                    ? "bg-subtle text-text"
                    : "bg-transparent hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] active:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-text"
                }`}
              >
                <Smile className="h-4 w-4" />
              </button>

              {/* Pencil icon */}
              <button
                type="button"
                aria-label="Toggle bullet list"
                title="Bulleted list"
                aria-pressed={Boolean(editor?.isActive("bulletList"))}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggleBulletListSmart(editor)}
                className={`h-8 w-8 rounded-full flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0 ${
                  editor?.isActive("bulletList")
                    ? "bg-[var(--accent-primary-soft)] text-primary"
                    : "bg-transparent hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] active:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-text"
                }`}
              >
                <Pencil className="h-4 w-4" />
              </button>

              {/* Divider */}
              <div className="w-px h-4 bg-[var(--border-hairline)] mx-1 shrink-0" />

              {/* Aa (show/hide formatting toolbar) */}
              <button
                type="button"
                aria-label="Toggle formatting toolbar"
                aria-expanded={formattingToolbarOpen}
                title="Formatting options"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setFormattingToolbarOpen((o) => !o)}
                className={`h-8 px-2 rounded-full text-[12.5px] font-semibold flex items-center justify-center transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0 ${
                  formattingToolbarOpen
                    ? "bg-[var(--accent-primary-soft)] text-primary"
                    : "bg-transparent hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] active:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-text"
                }`}
              >
                Aa
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {cooldownSeconds > 0 && mode === "create" && (
                <span className="text-[11.5px] text-warning font-medium tabular-nums">
                  Slow mode: {cooldownSeconds}s
                </span>
              )}
              {mode === "edit" ? (
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => onCancelEdit?.()}
                    className="h-8 px-3 text-xs"
                  >
                    <X className="h-3.5 w-3.5 mr-1" />
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canSend || isSavingEdit}
                    onClick={handleSubmit}
                    className="h-8 px-3.5 text-xs"
                  >
                    {isSavingEdit ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
                    Save
                  </Button>
                </div>
              ) : (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label="Send message"
                    title="Send message"
                    disabled={!canSend}
                    onClick={handleSubmit}
                    className="h-8 w-8 rounded-full bg-primary text-primary-foreground shadow-sm flex items-center justify-center transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0"
                  >
                    {hasUploadingAttachment ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <SendHorizontal className="h-4 w-4" />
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
                          : "bg-transparent hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] active:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-text"
                      }`}
                    >
                      <ChevronDown className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}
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
                  disabled={scheduleSubmitting || !scheduleDateTime || !messageText}
                  onClick={async () => {
                    if (!scheduleDateTime || !messageText) return;
                    const parsed = new Date(scheduleDateTime);
                    if (Number.isNaN(parsed.getTime())) {
                      useUiStore
                        .getState()
                        .showToast("Please choose a valid date and time", "error");
                      return;
                    }
                    setScheduleSubmitting(true);
                    try {
                      await onScheduleMessage(messageText, parsed.toISOString());
                      setSelectedGif(null);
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

        {/* Below-Card Character Count & Shift+Enter Hint */}
        {mode === "create" && (
          <div className="flex items-center justify-end gap-2 px-1.5 pt-1.5 min-h-[20px] text-[11.5px] text-muted">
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
        )}
      </div>
    </div>
  );
}
