import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  FileText,
  Hash,
  Image as ImageIcon,
  Link2,
  Loader2,
  Lock,
  MessageSquare,
  Search,
  Sparkles,
  User,
  X,
} from "lucide-react";
import { parseSearchQuery, type SearchMessageItemDto } from "@empulz/shared";
import { synthesizeSearch, type SearchSynthesisDto } from "../../lib/ai-api";
import { searchMessages } from "../../lib/messages-api";
import type { ChannelDto, WorkspaceMemberDto } from "../../lib/workspace-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";

interface MessageSearchModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  joinedChannels: ChannelDto[];
  members: WorkspaceMemberDto[];
  onSelectChannel: (channelId: string, messageId?: string) => void;
}

type OperatorChipPrefix = "in" | "from" | "has" | "before" | "after";

interface OperatorChip {
  label: string;
  insertText: string;
  complete: boolean;
}

const QUICK_OPERATOR_CHIPS: readonly OperatorChip[] = [
  { label: "in:#", insertText: "in:#", complete: false },
  { label: "from:@", insertText: "from:@", complete: false },
  { label: "has:file", insertText: "has:file ", complete: true },
  { label: "has:link", insertText: "has:link ", complete: true },
  { label: "before:", insertText: "before:", complete: false },
];

const HAS_SUGGESTIONS = [
  { value: "file", label: "has:file", description: "Messages with file attachments" },
  { value: "image", label: "has:image", description: "Messages with image uploads" },
  { value: "link", label: "has:link", description: "Messages containing URLs or link cards" },
] as const;

interface ActiveOperatorDraft {
  prefix: "in" | "from" | "has";
  term: string;
  startIndex: number;
}

interface SuggestionOption {
  id: string;
  label: string;
  sublabel?: string;
  replacement: string;
  kind: "in" | "from" | "has";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractHighlightTokens(textQuery: string): string[] {
  const cleaned = textQuery.replace(/["()]/g, " ");
  const rawTokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && t !== "OR" && t !== "AND" && !t.startsWith("-"));

  const unique = Array.from(new Set(rawTokens));
  unique.sort((a, b) => b.length - a.length);
  return unique;
}

function renderHighlightedBody(body: string, textQuery: string): React.ReactNode {
  const tokens = extractHighlightTokens(textQuery);
  if (tokens.length === 0) {
    return body;
  }

  const pattern = tokens.map(escapeRegExp).join("|");
  const splitRegex = new RegExp(`(${pattern})`, "gi");
  const testRegex = new RegExp(`^(?:${pattern})$`, "i");

  const parts = body.split(splitRegex);
  return parts.map((part, idx) =>
    part && testRegex.test(part) ? (
      <mark key={idx} className="rounded bg-amber-500/30 px-0.5 text-inherit">
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    ),
  );
}

function formatResultTime(isoOrDate: Date | string): string {
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDateHeading(isoOrDate: Date | string): string {
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = Math.round((todayStart - dayStart) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}

function getDateKey(isoOrDate: Date | string): string {
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
}

function countLinksInBody(body: string): number {
  const matches = body.match(/https?:\/\/[^\s]+/gi);
  return matches ? matches.length : 0;
}

function detectActiveOperatorDraft(query: string): ActiveOperatorDraft | null {
  if (!query || query.endsWith(" ") || query.endsWith("\t")) {
    return null;
  }
  const match = /(?:^|\s)(in|from|has):([^\s]*)$/i.exec(query);
  if (!match) return null;
  const fullToken = `${match[1]}:${match[2]}`;
  const startIndex = query.length - fullToken.length;
  return {
    prefix: match[1]!.toLowerCase() as "in" | "from" | "has",
    term: match[2] ?? "",
    startIndex,
  };
}

function removeOperatorFromQuery(raw: string, prefix: OperatorChipPrefix): string {
  const quotedPattern = new RegExp(`(?:^|\\s)${prefix}:@"[^"]*"|(?:^|\\s)${prefix}:"[^"]*"`, "gi");
  const simplePattern = new RegExp(`(?:^|\\s)${prefix}:[^\\s]+`, "gi");
  return raw.replace(quotedPattern, " ").replace(simplePattern, " ").replace(/\s+/g, " ").trim();
}

export function MessageSearchModal({
  open,
  onOpenChange,
  workspaceId,
  joinedChannels,
  members,
  onSelectChannel,
}: MessageSearchModalProps) {
  const [query, setQuery] = useState("");
  const [channelId, setChannelId] = useState("");
  const [authorId, setAuthorId] = useState("");
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(0);

  const [items, setItems] = useState<SearchMessageItemDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [activeQuery, setActiveQuery] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [aiSynthesis, setAiSynthesis] = useState<SearchSynthesisDto | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeqRef = useRef(0);

  const parsedCurrent = useMemo(() => parseSearchQuery(query), [query]);
  const parsedActive = useMemo(() => parseSearchQuery(activeQuery), [activeQuery]);

  const channelLookup = useMemo(() => {
    const map = new Map<string, ChannelDto>();
    for (const ch of joinedChannels) {
      map.set(ch.id, ch);
    }
    return map;
  }, [joinedChannels]);

  const activeDraft = useMemo(() => detectActiveOperatorDraft(query), [query]);

  const suggestions = useMemo<SuggestionOption[]>(() => {
    if (!activeDraft || suggestionsDismissed) return [];

    if (activeDraft.prefix === "in") {
      const needle = activeDraft.term.replace(/^#+/, "").toLowerCase();
      return joinedChannels
        .filter((ch) => ch.type !== "dm" && ch.name)
        .filter((ch) => !needle || ch.name!.toLowerCase().includes(needle))
        .slice(0, 6)
        .map((ch) => ({
          id: ch.id,
          kind: "in",
          label: `#${ch.name}`,
          sublabel: ch.type === "private" ? "Private channel" : "Public channel",
          replacement: `in:#${ch.name} `,
        }));
    }

    if (activeDraft.prefix === "from") {
      const needle = activeDraft.term.replace(/^@+/, "").toLowerCase();
      return members
        .filter(
          (m) =>
            !needle ||
            m.displayName.toLowerCase().includes(needle) ||
            (m.email ? m.email.toLowerCase().includes(needle) : false),
        )
        .slice(0, 6)
        .map((m) => ({
          id: m.id,
          kind: "from",
          label: `@${m.displayName}`,
          sublabel: m.email ?? m.role,
          replacement: m.displayName.includes(" ")
            ? `from:@"${m.displayName}" `
            : `from:@${m.displayName} `,
        }));
    }

    const needle = activeDraft.term.toLowerCase();
    return HAS_SUGGESTIONS.filter((opt) => !needle || opt.value.includes(needle)).map((opt) => ({
      id: opt.value,
      kind: "has",
      label: opt.label,
      sublabel: opt.description,
      replacement: `${opt.label} `,
    }));
  }, [activeDraft, suggestionsDismissed, joinedChannels, members]);

  const activeFilterTags = useMemo(() => {
    const tags: Array<{ prefix: OperatorChipPrefix; label: string }> = [];
    if (parsedCurrent.channelFilter) {
      tags.push({ prefix: "in", label: `in: #${parsedCurrent.channelFilter}` });
    }
    if (parsedCurrent.authorFilter) {
      tags.push({ prefix: "from", label: `from: @${parsedCurrent.authorFilter}` });
    }
    if (parsedCurrent.hasFilter) {
      tags.push({ prefix: "has", label: `has: ${parsedCurrent.hasFilter}` });
    }
    if (parsedCurrent.afterDate) {
      tags.push({ prefix: "after", label: `after: ${parsedCurrent.afterDate}` });
    }
    if (parsedCurrent.beforeDate) {
      tags.push({ prefix: "before", label: `before: ${parsedCurrent.beforeDate}` });
    }
    return tags;
  }, [parsedCurrent]);

  const executeSearch = useCallback(
    async (
      qText: string,
      opts: { channelFilter: string; authorFilter: string; before?: string; append?: boolean },
    ) => {
      const trimmed = qText.trim();
      if (!trimmed) {
        requestSeqRef.current += 1;
        setItems([]);
        setNextCursor(null);
        setActiveQuery("");
        setHasSearched(false);
        setErrorMessage(null);
        setAiSynthesis(null);
        setAiLoading(false);
        setIsLoading(false);
        setIsLoadingMore(false);
        return;
      }

      const seq = ++requestSeqRef.current;
      if (opts.append) {
        setIsLoadingMore(true);
      } else {
        setIsLoading(true);
        setAiLoading(true);
        setAiSynthesis(null);
      }
      setErrorMessage(null);

      try {
        const searchPromise = searchMessages(workspaceId, {
          q: trimmed,
          channelId: opts.channelFilter || undefined,
          authorId: opts.authorFilter || undefined,
          before: opts.before,
        });

        if (!opts.append) {
          void synthesizeSearch(
            workspaceId,
            trimmed,
            opts.channelFilter ? [opts.channelFilter] : undefined,
          )
            .then((syn) => {
              if (requestSeqRef.current === seq) setAiSynthesis(syn);
            })
            .catch(() => {
              // Non-fatal: search results still render
            })
            .finally(() => {
              if (requestSeqRef.current === seq) setAiLoading(false);
            });
        }

        const res = await searchPromise;

        if (requestSeqRef.current !== seq) return;

        setItems((prev) => (opts.append ? [...prev, ...res.items] : res.items));
        setNextCursor(res.nextCursor);
        setActiveQuery(trimmed);
        setHasSearched(true);
      } catch (err) {
        if (requestSeqRef.current !== seq) return;
        setErrorMessage(err instanceof Error ? err.message : "Failed to search messages");
        setHasSearched(true);
      } finally {
        if (requestSeqRef.current === seq) {
          setIsLoading(false);
          setIsLoadingMore(false);
        }
      }
    },
    [workspaceId],
  );

  const scheduleDebouncedSearch = useCallback(
    (nextQuery: string, nextChannelId: string, nextAuthorId: string) => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }

      const trimmed = nextQuery.trim();
      if (!trimmed) {
        void executeSearch("", { channelFilter: nextChannelId, authorFilter: nextAuthorId });
        return;
      }

      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        void executeSearch(trimmed, {
          channelFilter: nextChannelId,
          authorFilter: nextAuthorId,
        });
      }, 250);
    },
    [executeSearch],
  );

  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      requestSeqRef.current += 1;
      setQuery("");
      setChannelId("");
      setAuthorId("");
      setSuggestionsDismissed(false);
      setSelectedSuggestionIndex(0);
      setItems([]);
      setNextCursor(null);
      setActiveQuery("");
      setErrorMessage(null);
      setHasSearched(false);
      setIsLoading(false);
      setIsLoadingMore(false);
    }
    onOpenChange(nextOpen);
  };

  const handleQueryChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setQuery(val);
    setSuggestionsDismissed(false);
    setSelectedSuggestionIndex(0);
    scheduleDebouncedSearch(val, channelId, authorId);
  };

  const applySuggestion = (option: SuggestionOption) => {
    if (!activeDraft) return;
    const prefix = query.slice(0, activeDraft.startIndex);
    const nextQuery = `${prefix}${option.replacement}`;
    setQuery(nextQuery);
    setSuggestionsDismissed(false);
    setSelectedSuggestionIndex(0);
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    void executeSearch(nextQuery, { channelFilter: channelId, authorFilter: authorId });
    inputRef.current?.focus();
  };

  const handleChipClick = (chip: OperatorChip) => {
    const needsLeadingSpace = query.length > 0 && !/\s$/.test(query);
    const nextQuery = `${query}${needsLeadingSpace ? " " : ""}${chip.insertText}`;
    setQuery(nextQuery);
    setSuggestionsDismissed(false);
    setSelectedSuggestionIndex(0);
    if (chip.complete) {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      void executeSearch(nextQuery, { channelFilter: channelId, authorFilter: authorId });
    }
    inputRef.current?.focus();
  };

  const handleRemoveFilterTag = (prefix: OperatorChipPrefix) => {
    const nextQuery = removeOperatorFromQuery(query, prefix);
    setQuery(nextQuery);
    setSuggestionsDismissed(false);
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    void executeSearch(nextQuery, { channelFilter: channelId, authorFilter: authorId });
    inputRef.current?.focus();
  };

  const handleChannelFilterChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextChannel = e.target.value;
    setChannelId(nextChannel);
    if (query.trim()) {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      void executeSearch(query, { channelFilter: nextChannel, authorFilter: authorId });
    }
  };

  const handleAuthorFilterChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextAuthor = e.target.value;
    setAuthorId(nextAuthor);
    if (query.trim()) {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      void executeSearch(query, { channelFilter: channelId, authorFilter: nextAuthor });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (suggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedSuggestionIndex((prev) => (prev + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedSuggestionIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const chosen = suggestions[selectedSuggestionIndex] ?? suggestions[0];
        if (chosen) applySuggestion(chosen);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setSuggestionsDismissed(true);
        return;
      }
    }

    if (e.key === "Enter") {
      e.preventDefault();
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      void executeSearch(query, { channelFilter: channelId, authorFilter: authorId });
    }
  };

  const handleLoadMore = () => {
    if (!nextCursor || isLoadingMore || !activeQuery) return;
    void executeSearch(activeQuery, {
      channelFilter: channelId,
      authorFilter: authorId,
      before: nextCursor,
      append: true,
    });
  };

  const handleSelectResult = (targetChannelId: string, messageId: string) => {
    onSelectChannel(targetChannelId, messageId);
    handleOpenChange(false);
  };

  const highlightTextQuery = parsedActive.textQuery || activeQuery;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-3xl p-0 overflow-hidden gap-0">
        <DialogHeader className="px-4 pt-4 pb-2 mb-0 border-b border-[var(--border-hairline)]">
          <DialogTitle className="text-sm font-semibold">Search messages</DialogTitle>
          <DialogDescription className="sr-only">
            Search across messages in your joined channels and direct messages with search
            operators.
          </DialogDescription>
        </DialogHeader>

        {/* Search Input Bar + Autocomplete Popover */}
        <div className="relative border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60">
          <div className="flex items-center gap-2.5 px-4 py-3">
            <Search className="h-4 w-4 text-indigo-400 shrink-0" aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              data-testid="message-search-input"
              value={query}
              onChange={handleQueryChange}
              onKeyDown={handleKeyDown}
              placeholder='Search messages (try in:#general from:@alice has:file "deploy")...'
              aria-label="Search messages"
              className="flex-1 bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search query"
                onClick={() => {
                  setQuery("");
                  setSuggestionsDismissed(false);
                  scheduleDebouncedSearch("", channelId, authorId);
                  inputRef.current?.focus();
                }}
                className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Operator Quick Chips + Active Parsed Filter Tags */}
          <div className="px-4 pb-2.5 flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10.5px] text-[var(--text-muted)] mr-0.5">
              Operators:
            </span>
            {QUICK_OPERATOR_CHIPS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                data-testid={`operator-chip-${chip.label}`}
                onClick={() => handleChipClick(chip)}
                className="px-2 py-0.5 rounded-md bg-[var(--bg-elevated)] hover:bg-indigo-500/15 border border-[var(--border-hairline)] hover:border-indigo-500/40 font-mono text-[11px] text-[var(--text-secondary)] hover:text-indigo-500 dark:hover:text-indigo-300 transition-colors cursor-pointer"
              >
                {chip.label}
              </button>
            ))}

            {activeFilterTags.map((tag) => (
              <span
                key={tag.prefix}
                data-testid={`active-filter-tag-${tag.prefix}`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/35 font-mono text-[11px] text-indigo-600 dark:text-indigo-300"
              >
                <span>{tag.label}</span>
                <button
                  type="button"
                  aria-label={`Remove ${tag.prefix} filter`}
                  onClick={() => handleRemoveFilterTag(tag.prefix)}
                  className="hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>

          {/* Dynamic Autocomplete Dropdown */}
          {suggestions.length > 0 && (
            <div
              role="listbox"
              aria-label="Search operator suggestions"
              data-testid="search-operator-suggestions"
              className="mx-4 mb-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] shadow-lg overflow-hidden divide-y divide-[var(--border-hairline)]"
            >
              {suggestions.map((option, idx) => {
                const isSelected = idx === selectedSuggestionIndex;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => applySuggestion(option)}
                    className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-xs transition-colors cursor-pointer ${
                      isSelected
                        ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                        : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 font-mono font-medium text-[var(--text-primary)]">
                      {option.kind === "in" ? (
                        <Hash className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
                      ) : option.kind === "from" ? (
                        <User className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
                      ) : option.id === "image" ? (
                        <ImageIcon className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
                      ) : option.id === "link" ? (
                        <Link2 className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
                      ) : (
                        <FileText className="h-3.5 w-3.5 text-indigo-400" aria-hidden="true" />
                      )}
                      <span>{option.label}</span>
                    </span>
                    {option.sublabel && (
                      <span className="text-[11px] font-mono text-[var(--text-muted)] truncate">
                        {option.sublabel}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-hairline)] px-4 py-2 bg-[var(--bg-sidebar)] text-xs">
          <span className="font-mono text-[11px] text-[var(--text-muted)]">Filters:</span>
          <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
            <span>In:</span>
            <select
              data-testid="search-channel-filter"
              aria-label="Filter by channel"
              value={channelId}
              onChange={handleChannelFilterChange}
              className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 font-mono text-xs text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <option value="">All joined channels</option>
              {joinedChannels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  {ch.type === "dm"
                    ? `DM: ${ch.otherUser?.displayName ?? "Direct Message"}`
                    : `#${ch.name}`}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
            <span>From:</span>
            <select
              data-testid="search-author-filter"
              aria-label="Filter by author"
              value={authorId}
              onChange={handleAuthorFilterChange}
              className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 font-mono text-xs text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <option value="">All members</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Results Container */}
        <div className="max-h-96 overflow-y-auto p-3 space-y-2.5">
          {!hasSearched && !isLoading && (
            <p className="py-10 text-center text-xs text-[var(--text-muted)]">
              Type keywords, quoted phrases, or use operators like{" "}
              <code className="font-mono text-indigo-400">in:#general</code>,{" "}
              <code className="font-mono text-indigo-400">from:@alice</code>,{" "}
              <code className="font-mono text-indigo-400">has:file</code>.
            </p>
          )}

          {isLoading && (
            <div
              role="status"
              aria-label="Searching messages"
              className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]"
            >
              <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
              <span>Searching messages...</span>
            </div>
          )}

          {!isLoading && errorMessage && (
            <div role="alert" className="py-6 text-center text-xs text-rose-500">
              {errorMessage}
            </div>
          )}

          {!isLoading && !errorMessage && (aiLoading || aiSynthesis) && (
            <div
              data-testid="search-ai-answer"
              className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3.5 space-y-2"
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-400">
                <Sparkles className="h-3.5 w-3.5" />
                <span>AI Answer</span>
              </div>
              {aiLoading ? (
                <div className="space-y-1.5">
                  <div className="h-3 w-4/5 rounded bg-indigo-500/20 animate-pulse" />
                  <div className="h-3 w-2/3 rounded bg-indigo-500/20 animate-pulse" />
                </div>
              ) : aiSynthesis ? (
                <>
                  <p className="text-xs text-[var(--text-primary)] leading-relaxed">
                    {aiSynthesis.answer}
                  </p>
                  {aiSynthesis.citations.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {aiSynthesis.citations.map((c) => (
                        <button
                          key={c.messageId}
                          type="button"
                          onClick={() => handleSelectResult(c.channelId, c.messageId)}
                          className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-[var(--bg-elevated)] px-2 py-0.5 text-[10.5px] text-indigo-400 hover:bg-indigo-500/20 cursor-pointer"
                        >
                          <span>[{c.index}]</span>
                          <span>#{c.channelName}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              ) : null}
            </div>
          )}

          {!isLoading && !errorMessage && hasSearched && items.length === 0 && (
            <p className="py-10 text-center text-xs text-[var(--text-muted)]">
              No messages found matching &ldquo;{activeQuery}&rdquo;.
            </p>
          )}

          {!isLoading &&
            items.map((item, idx) => {
              const prev = idx > 0 ? items[idx - 1] : undefined;
              const showDateDivider =
                !prev || getDateKey(prev.createdAt) !== getDateKey(item.createdAt);
              const matchedChannel = channelLookup.get(item.channelId);
              const dmLabel =
                matchedChannel?.type === "dm"
                  ? `DM: ${matchedChannel.otherUser?.displayName ?? "Direct Message"}`
                  : "Direct Message";
              const fileCount = item.attachments?.length ?? 0;
              const linkCount = countLinksInBody(item.body);

              return (
                <React.Fragment key={item.id}>
                  {showDateDivider && (
                    <div className="flex items-center gap-2 pt-1 pb-0.5 select-none">
                      <div className="flex-1 h-px bg-[var(--border-hairline)]" />
                      <span className="font-mono text-[10.5px] text-[var(--text-muted)] px-2">
                        {formatDateHeading(item.createdAt)}
                      </span>
                      <div className="flex-1 h-px bg-[var(--border-hairline)]" />
                    </div>
                  )}

                  <button
                    type="button"
                    data-testid={`search-result-${item.id}`}
                    onClick={() => handleSelectResult(item.channelId, item.id)}
                    className="group w-full text-left rounded-xl border border-[var(--border-hairline)] hover:border-indigo-500/40 bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] p-3.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-6 h-6 rounded-md bg-indigo-600 text-white text-[10px] font-semibold flex items-center justify-center shrink-0">
                          {getInitials(item.author.displayName)}
                        </div>
                        <span className="font-semibold text-[var(--text-primary)] truncate">
                          {item.author.displayName}
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] font-mono text-[11px] font-medium text-indigo-500 dark:text-indigo-400 shrink-0">
                          {item.channelType === "dm" ? (
                            <>
                              <MessageSquare className="h-3 w-3" aria-hidden="true" />
                              <span>{dmLabel}</span>
                            </>
                          ) : item.channelType === "private" ? (
                            <>
                              <Lock className="h-3 w-3 text-amber-400" aria-hidden="true" />
                              <span>#{item.channelName ?? "private"}</span>
                            </>
                          ) : (
                            <>
                              <Hash className="h-3 w-3" aria-hidden="true" />
                              <span>#{item.channelName ?? "channel"}</span>
                            </>
                          )}
                        </span>
                      </div>
                      <time
                        dateTime={String(item.createdAt)}
                        className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums shrink-0"
                      >
                        {formatResultTime(item.createdAt)}
                      </time>
                    </div>

                    <p className="text-[13.5px] text-[var(--text-primary)] whitespace-pre-wrap break-words">
                      {renderHighlightedBody(item.body, highlightTextQuery)}
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {fileCount > 0 && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] font-mono text-[10.5px] text-[var(--text-secondary)]">
                            📎 {fileCount} {fileCount === 1 ? "file" : "files"}
                          </span>
                        )}
                        {linkCount > 0 && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-hairline)] font-mono text-[10.5px] text-[var(--text-secondary)]">
                            🔗 {linkCount} {linkCount === 1 ? "link" : "links"}
                          </span>
                        )}
                      </div>
                      <span className="inline-flex items-center gap-1 font-mono text-[11px] text-indigo-500 dark:text-indigo-400 opacity-85 group-hover:opacity-100">
                        <span>Jump to message</span>
                        <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                      </span>
                    </div>
                  </button>
                </React.Fragment>
              );
            })}

          {!isLoading && nextCursor && (
            <div className="pt-2 flex justify-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleLoadMore}
                disabled={isLoadingMore}
                className="gap-1.5 text-xs"
              >
                {isLoadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Load more results
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
