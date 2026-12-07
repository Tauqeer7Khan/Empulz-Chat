import React, { useMemo, useRef, useState } from "react";

interface EmojiEntry {
  emoji: string;
  name: string;
  category: "smileys" | "gestures" | "symbols";
}

export const CURATED_EMOJIS: readonly EmojiEntry[] = [
  { emoji: "😀", name: "grinning", category: "smileys" },
  { emoji: "😂", name: "joy", category: "smileys" },
  { emoji: "🥹", name: "holding back tears", category: "smileys" },
  { emoji: "😊", name: "blush", category: "smileys" },
  { emoji: "😉", name: "wink", category: "smileys" },
  { emoji: "😍", name: "heart eyes", category: "smileys" },
  { emoji: "🤔", name: "thinking", category: "smileys" },
  { emoji: "😮", name: "open mouth", category: "smileys" },
  { emoji: "😢", name: "cry", category: "smileys" },
  { emoji: "😭", name: "sob", category: "smileys" },
  { emoji: "😎", name: "sunglasses", category: "smileys" },
  { emoji: "🤩", name: "star struck", category: "smileys" },
  { emoji: "🥳", name: "partying", category: "smileys" },
  { emoji: "🤯", name: "mind blown", category: "smileys" },
  { emoji: "😴", name: "sleeping", category: "smileys" },
  { emoji: "😅", name: "sweat smile", category: "smileys" },
  { emoji: "🙃", name: "upside down", category: "smileys" },
  { emoji: "😇", name: "halo", category: "smileys" },
  { emoji: "🤝", name: "handshake", category: "smileys" },
  { emoji: "🙏", name: "pray thanks", category: "smileys" },
  { emoji: "👍", name: "thumbsup like", category: "gestures" },
  { emoji: "👎", name: "thumbsdown", category: "gestures" },
  { emoji: "👏", name: "clap", category: "gestures" },
  { emoji: "🙌", name: "raised hands", category: "gestures" },
  { emoji: "👋", name: "wave hello", category: "gestures" },
  { emoji: "💪", name: "muscle strong", category: "gestures" },
  { emoji: "✌️", name: "peace victory", category: "gestures" },
  { emoji: "🤞", name: "crossed fingers", category: "gestures" },
  { emoji: "🫶", name: "heart hands", category: "gestures" },
  { emoji: "👌", name: "ok hand", category: "gestures" },
  { emoji: "🫡", name: "salute", category: "gestures" },
  { emoji: "👀", name: "eyes looking", category: "gestures" },
  { emoji: "❤️", name: "red heart love", category: "symbols" },
  { emoji: "🧡", name: "orange heart", category: "symbols" },
  { emoji: "💛", name: "yellow heart", category: "symbols" },
  { emoji: "💚", name: "green heart", category: "symbols" },
  { emoji: "💙", name: "blue heart", category: "symbols" },
  { emoji: "💜", name: "purple heart", category: "symbols" },
  { emoji: "🔥", name: "fire hot", category: "symbols" },
  { emoji: "✨", name: "sparkles", category: "symbols" },
  { emoji: "🎉", name: "tada party celebrate", category: "symbols" },
  { emoji: "🚀", name: "rocket ship launch", category: "symbols" },
  { emoji: "💯", name: "100", category: "symbols" },
  { emoji: "✅", name: "check mark done", category: "symbols" },
  { emoji: "❌", name: "cross mark cancel", category: "symbols" },
  { emoji: "⚠️", name: "warning", category: "symbols" },
  { emoji: "💡", name: "bulb idea", category: "symbols" },
  { emoji: "📌", name: "pin", category: "symbols" },
  { emoji: "🎯", name: "target bullseye", category: "symbols" },
  { emoji: "🏆", name: "trophy win", category: "symbols" },
  { emoji: "☕", name: "coffee", category: "symbols" },
  { emoji: "🍕", name: "pizza", category: "symbols" },
  { emoji: "🐛", name: "bug", category: "symbols" },
  { emoji: "🛠️", name: "tools fix", category: "symbols" },
  { emoji: "📝", name: "memo note", category: "symbols" },
  { emoji: "📣", name: "megaphone announce", category: "symbols" },
  { emoji: "🔒", name: "lock security", category: "symbols" },
  { emoji: "⚡", name: "zap lightning fast", category: "symbols" },
  { emoji: "🌟", name: "star", category: "symbols" },
  { emoji: "📅", name: "calendar", category: "symbols" },
];

type CategoryFilter = "all" | "smileys" | "gestures" | "symbols";

interface EmojiPickerProps {
  onSelect: (emoji: string) => void;
  onClose: () => void;
  align?: "left" | "right";
}

export function EmojiPicker({ onSelect, onClose, align = "right" }: EmojiPickerProps) {
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [search, setSearch] = useState("");
  const [focusedIndex, setFocusedIndex] = useState(0);
  const gridRef = useRef<HTMLDivElement | null>(null);

  const visibleEmojis = useMemo(() => {
    const q = search.trim().toLowerCase();
    return CURATED_EMOJIS.filter((item) => {
      if (category !== "all" && item.category !== category) return false;
      if (!q) return true;
      return item.name.includes(q) || item.emoji === q;
    });
  }, [category, search]);

  const cols = 8;

  const focusButtonAt = (index: number) => {
    setFocusedIndex(index);
    const buttons = gridRef.current?.querySelectorAll<HTMLButtonElement>("button[data-emoji-idx]");
    buttons?.[index]?.focus();
  };

  const handleGridKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (visibleEmojis.length === 0) return;

    if (e.key === "ArrowRight") {
      e.preventDefault();
      focusButtonAt((focusedIndex + 1) % visibleEmojis.length);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      focusButtonAt((focusedIndex - 1 + visibleEmojis.length) % visibleEmojis.length);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      focusButtonAt(Math.min(visibleEmojis.length - 1, focusedIndex + cols));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusButtonAt(Math.max(0, focusedIndex - cols));
    } else if (e.key === "Enter") {
      const target = visibleEmojis[focusedIndex];
      if (target) {
        e.preventDefault();
        onSelect(target.emoji);
      }
    }
  };

  return (
    <div
      role="dialog"
      aria-label="Emoji picker"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
      className={`w-72 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-surface shadow-lg p-2.5 z-30 ${
        align === "right" ? "right-0" : "left-0"
      }`}
    >
      <div className="flex items-center gap-1 mb-2 border-b border-[var(--border-hairline)] pb-1.5">
        {(
          [
            ["all", "All"],
            ["smileys", "Faces"],
            ["gestures", "Hands"],
            ["symbols", "Objects"],
          ] as const
        ).map(([catKey, label]) => (
          <button
            key={catKey}
            type="button"
            onClick={() => {
              setCategory(catKey);
              setFocusedIndex(0);
            }}
            className={`px-2 py-0.5 rounded-md font-mono text-[11px] font-medium cursor-pointer transition-colors ${
              category === catKey
                ? "bg-[var(--bg-active)] text-primary"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <input
        type="search"
        aria-label="Search emoji"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setFocusedIndex(0);
        }}
        placeholder="Filter Unicode emojis..."
        className="w-full px-2.5 py-1.5 mb-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      />

      <div
        ref={gridRef}
        role="grid"
        aria-label="Emoji options"
        onKeyDown={handleGridKeyDown}
        className="grid grid-cols-8 gap-1 max-h-44 overflow-y-auto"
      >
        {visibleEmojis.length === 0 ? (
          <p className="col-span-8 text-center text-xs text-[var(--text-muted)] py-3">
            No matching emojis
          </p>
        ) : (
          visibleEmojis.map((item, idx) => (
            <button
              key={item.emoji}
              type="button"
              data-emoji-idx={idx}
              aria-label={`Emoji ${item.name} ${item.emoji}`}
              onClick={() => onSelect(item.emoji)}
              className={`h-7 w-7 flex items-center justify-center rounded-md text-base hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                idx === focusedIndex ? "bg-[var(--bg-hover)]" : ""
              }`}
            >
              {item.emoji}
            </button>
          ))
        )}
      </div>
    </div>
  );
}
