import React, { useEffect, useState } from "react";
import { Search, X } from "lucide-react";
import { getTrendingGifs, searchGifs, type GifItemDto } from "../../lib/gif-api";

export interface GifPickerPopoverProps {
  workspaceId: string;
  onSelect: (gif: GifItemDto) => void;
  onClose: () => void;
}

const CATEGORY_TAGS = [
  { label: "👏 Clap", query: "applause" },
  { label: "🎉 Celebrate", query: "celebrate" },
  { label: "🤔 Thinking", query: "thinking" },
  { label: "🚀 Launch", query: "rocket" },
  { label: "😂 Lol", query: "party" },
  { label: "❤️ Love", query: "thumbsup" },
] as const;

export function GifPickerPopover({ workspaceId, onSelect, onClose }: GifPickerPopoverProps) {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [gifs, setGifs] = useState<GifItemDto[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  const activeKey = `${workspaceId}:${debouncedQuery}`;
  const loading = loadedKey !== activeKey;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    let cancelled = false;
    const load = debouncedQuery
      ? searchGifs(workspaceId, debouncedQuery, 20)
      : getTrendingGifs(workspaceId, 20);

    load
      .then((items) => {
        if (!cancelled) setGifs(items);
      })
      .catch(() => {
        if (!cancelled) setGifs([]);
      })
      .finally(() => {
        if (!cancelled) setLoadedKey(activeKey);
      });

    return () => {
      cancelled = true;
    };
  }, [workspaceId, debouncedQuery, activeKey]);

  return (
    <div
      data-testid="gif-picker-popover"
      role="dialog"
      aria-label="GIF Picker"
      className="w-80 sm:w-96 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-surface shadow-lg overflow-hidden"
    >
      {/* Header + Search */}
      <div className="p-2.5 border-b border-[var(--border-hairline)] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[var(--text-primary)]">GIFs</span>
          <button
            type="button"
            aria-label="Close GIF picker"
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="relative">
          <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search GIFs..."
            autoFocus
            className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pl-8 pr-3 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-primary"
          />
        </div>

        {/* Trending Category Tags */}
        <div className="flex flex-wrap gap-1">
          {CATEGORY_TAGS.map((tag) => {
            const active = debouncedQuery.toLowerCase() === tag.query;
            return (
              <button
                key={tag.query}
                type="button"
                onClick={() => setSearchInput(active ? "" : tag.query)}
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-primary text-primary-foreground"
                    : "bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {tag.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 2-Column GIF Grid */}
      <div className="h-64 overflow-y-auto p-2.5">
        {loading ? (
          <div className="grid grid-cols-2 gap-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-24 rounded-lg bg-[var(--bg-canvas)] animate-pulse" />
            ))}
          </div>
        ) : gifs.length === 0 ? (
          <div className="h-full flex items-center justify-center text-xs text-[var(--text-muted)]">
            No GIFs found
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {gifs.map((gif) => (
              <button
                key={gif.id}
                type="button"
                onClick={() => onSelect(gif)}
                title={gif.title}
                className="group relative overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
              >
                <img
                  src={gif.previewUrl}
                  alt={gif.title}
                  loading="lazy"
                  className="h-24 w-full object-cover transition-transform duration-200 group-hover:scale-105"
                />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
