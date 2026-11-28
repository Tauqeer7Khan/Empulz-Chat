import React, { useMemo, useRef, useState } from "react";
import { MAX_MESSAGE_BODY_LENGTH, MAX_MESSAGE_MENTIONS } from "@empulz/shared";
import { Loader2, Send, Smile } from "lucide-react";
import { Button } from "../ui/button";
import type { WorkspaceMemberDto } from "../../lib/workspace-api";
import { EmojiPicker } from "./emoji-picker";

interface MessageComposerProps {
  channelName: string;
  isArchived: boolean;
  isMember: boolean;
  isJoining: boolean;
  members: WorkspaceMemberDto[];
  typingNames: string[];
  onTypingActivity?: () => void;
  onJoinChannel: () => Promise<void>;
  onSendMessage: (body: string, mentions: string[]) => void;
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
  channelName,
  isArchived,
  isMember,
  isJoining,
  members,
  typingNames,
  onTypingActivity,
  onJoinChannel,
  onSendMessage,
}: MessageComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [body, setBody] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [mentionLookupDismissed, setMentionLookupDismissed] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [pickedMentions, setPickedMentions] = useState<
    Array<{ userId: string; displayName: string }>
  >([]);

  const mentionQuery = useMemo(
    () => (mentionLookupDismissed ? null : findActiveMentionQuery(body, cursorPos)),
    [body, cursorPos, mentionLookupDismissed],
  );

  const filteredMembers = useMemo(() => {
    if (!mentionQuery) return [];
    const q = mentionQuery.query.toLowerCase();
    return members.filter((m) => m.displayName.toLowerCase().includes(q)).slice(0, 8);
  }, [members, mentionQuery]);

  const showMentionsPopup = Boolean(mentionQuery && filteredMembers.length > 0);

  const autoResizeTextarea = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_COMPOSER_HEIGHT_PX)}px`;
  };

  if (!isMember) {
    return (
      <div className="border-t border-border px-4 py-3 bg-surface/20 flex items-center justify-between gap-3">
        <span className="text-sm text-muted">
          You are previewing #{channelName}. Join to post messages.
        </span>
        <Button size="sm" onClick={() => void onJoinChannel()} disabled={isJoining}>
          {isJoining && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
          Join channel to post
        </Button>
      </div>
    );
  }

  if (isArchived) {
    return (
      <div className="border-t border-border px-4 py-3 bg-surface/20">
        <div className="rounded-md border border-border bg-surface/40 px-3 py-2 text-xs text-muted">
          This channel is archived. New messages cannot be posted.
        </div>
      </div>
    );
  }

  const trimmedLength = body.trim().length;
  const overLimit = trimmedLength > MAX_MESSAGE_BODY_LENGTH;
  const canSend = trimmedLength > 0 && !overLimit;
  const typingSummary = formatTypingSummary(typingNames);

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

  const insertMention = (member: WorkspaceMemberDto) => {
    if (!mentionQuery) return;
    const prefix = body.slice(0, mentionQuery.startIndex);
    const suffix = body.slice(mentionQuery.endIndex);
    const inserted = `@${member.displayName} `;
    const nextBody = `${prefix}${inserted}${suffix}`;
    const nextCursor = prefix.length + inserted.length;

    setBody(nextBody);
    setCursorPos(nextCursor);
    setSelectedIndex(0);
    setMentionLookupDismissed(false);
    setPickedMentions((prev) => {
      if (prev.some((p) => p.userId === member.id)) return prev;
      return [...prev, { userId: member.id, displayName: member.displayName }];
    });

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
    if (!trimmed || trimmed.length > MAX_MESSAGE_BODY_LENGTH) return;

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

    onSendMessage(trimmed, validMentions);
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
        setSelectedIndex((idx) => (idx + 1) % filteredMembers.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((idx) => (idx - 1 + filteredMembers.length) % filteredMembers.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        const picked = filteredMembers[selectedIndex] ?? filteredMembers[0];
        if (picked) {
          e.preventDefault();
          insertMention(picked);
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

  return (
    <div className="relative border-t border-border px-4 pt-3 pb-2 bg-background shrink-0">
      {showMentionsPopup && (
        <div
          role="listbox"
          aria-label="Mention members"
          className="absolute bottom-full left-4 mb-1 w-64 max-h-48 overflow-y-auto rounded-md border border-border bg-surface shadow-lg z-20 p-1"
        >
          {filteredMembers.map((m, idx) => (
            <button
              key={m.id}
              type="button"
              role="option"
              aria-selected={idx === selectedIndex}
              onClick={() => insertMention(m)}
              className={`w-full text-left px-2.5 py-1.5 rounded text-xs flex items-center justify-between cursor-pointer ${
                idx === selectedIndex
                  ? "bg-primary/15 text-primary font-medium"
                  : "text-text hover:bg-surface/80"
              }`}
            >
              <span className="truncate">@{m.displayName}</span>
            </button>
          ))}
        </div>
      )}

      {emojiPickerOpen && (
        <div className="absolute bottom-full right-4 mb-2 z-30">
          <EmojiPicker onSelect={insertEmojiAtCursor} onClose={() => setEmojiPickerOpen(false)} />
        </div>
      )}

      <div className="flex items-end gap-2">
        <div className="flex-1">
          <textarea
            ref={textareaRef}
            aria-label={`Message #${channelName}`}
            placeholder={`Message #${channelName}`}
            value={body}
            onChange={handleChange}
            onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? body.length)}
            onKeyDown={handleKeyDown}
            rows={1}
            className="w-full max-h-36 overflow-y-auto resize-none rounded-md border border-border bg-surface/20 px-3 py-2 text-sm text-text placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          />
          {body.length >= NEAR_LIMIT_THRESHOLD && (
            <div
              className={`mt-1 text-right text-[11px] ${
                overLimit ? "text-danger font-medium" : "text-muted"
              }`}
            >
              {trimmedLength} / {MAX_MESSAGE_BODY_LENGTH}
            </div>
          )}
        </div>

        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label="Insert emoji"
          title="Insert emoji"
          onClick={() => setEmojiPickerOpen((o) => !o)}
          className="h-9 w-9 shrink-0"
        >
          <Smile className="h-4 w-4" />
        </Button>

        <Button
          type="button"
          size="sm"
          aria-label="Send message"
          disabled={!canSend}
          onClick={handleSubmit}
          className="gap-1.5 h-9"
        >
          <Send className="h-3.5 w-3.5" />
          Send
        </Button>
      </div>

      <div aria-live="polite" className="min-h-4 mt-1 text-[11px] text-muted truncate">
        {typingSummary}
      </div>
    </div>
  );
}
