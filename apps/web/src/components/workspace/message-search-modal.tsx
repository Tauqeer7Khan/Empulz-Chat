import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Hash, Loader2, Lock, MessageSquare, Search, X } from "lucide-react";
import type { SearchMessageItemDto } from "@empulz/shared";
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
  onSelectChannel: (channelId: string) => void;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractHighlightTokens(query: string): string[] {
  const cleaned = query.replace(/["()]/g, " ");
  const rawTokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && t !== "OR" && t !== "AND" && !t.startsWith("-"));

  const unique = Array.from(new Set(rawTokens));
  unique.sort((a, b) => b.length - a.length);
  return unique;
}

function renderHighlightedBody(body: string, query: string): React.ReactNode {
  const tokens = extractHighlightTokens(query);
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
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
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

  const [items, setItems] = useState<SearchMessageItemDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [activeQuery, setActiveQuery] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestSeqRef = useRef(0);

  const channelLookup = useMemo(() => {
    const map = new Map<string, ChannelDto>();
    for (const ch of joinedChannels) {
      map.set(ch.id, ch);
    }
    return map;
  }, [joinedChannels]);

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
        setIsLoading(false);
        setIsLoadingMore(false);
        return;
      }

      const seq = ++requestSeqRef.current;
      if (opts.append) {
        setIsLoadingMore(true);
      } else {
        setIsLoading(true);
      }
      setErrorMessage(null);

      try {
        const res = await searchMessages(workspaceId, {
          q: trimmed,
          channelId: opts.channelFilter || undefined,
          authorId: opts.authorFilter || undefined,
          before: opts.before,
        });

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
    scheduleDebouncedSearch(val, channelId, authorId);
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

  const handleSelectResult = (targetChannelId: string) => {
    onSelectChannel(targetChannelId);
    handleOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-3xl p-0 overflow-hidden gap-0">
        <DialogHeader className="px-4 pt-4 pb-2 mb-0 border-b border-[var(--border-hairline)]">
          <DialogTitle className="text-sm font-semibold">Search messages</DialogTitle>
          <DialogDescription className="sr-only">
            Search across messages in your joined channels and direct messages.
          </DialogDescription>
        </DialogHeader>

        {/* Search Input Bar */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-4 py-3 bg-[var(--bg-canvas)]/50">
          <Search className="h-4 w-4 text-indigo-400 shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            data-testid="message-search-input"
            value={query}
            onChange={handleQueryChange}
            onKeyDown={handleKeyDown}
            placeholder='Search messages (e.g. deploy or "database migration")...'
            aria-label="Search messages"
            className="flex-1 bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search query"
              onClick={() => {
                setQuery("");
                scheduleDebouncedSearch("", channelId, authorId);
                inputRef.current?.focus();
              }}
              className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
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
              Type keywords or quoted phrases to search messages in your joined channels and DMs.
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
            <div role="alert" className="py-6 text-center text-xs text-danger">
              {errorMessage}
            </div>
          )}

          {!isLoading && !errorMessage && hasSearched && items.length === 0 && (
            <p className="py-10 text-center text-xs text-[var(--text-muted)]">
              No messages found matching &ldquo;{activeQuery}&rdquo;.
            </p>
          )}

          {!isLoading &&
            items.map((item) => {
              const matchedChannel = channelLookup.get(item.channelId);
              const dmLabel =
                matchedChannel?.type === "dm"
                  ? `DM: ${matchedChannel.otherUser?.displayName ?? "Direct Message"}`
                  : "Direct Message";

              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`search-result-${item.id}`}
                  onClick={() => handleSelectResult(item.channelId)}
                  className="w-full text-left rounded-xl border border-[var(--border-hairline)] hover:border-indigo-500/40 bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] p-3.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/[0.04] border border-[var(--border-hairline)] font-mono text-[11px] font-medium text-indigo-400 shrink-0">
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
                      <span className="font-semibold text-[var(--text-primary)] truncate">
                        {item.author.displayName}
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
                    {renderHighlightedBody(item.body, activeQuery)}
                  </p>
                </button>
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
