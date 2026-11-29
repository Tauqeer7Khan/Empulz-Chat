import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Hash, Loader2, Lock, Search } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import {
  createOrGetDm,
  joinChannel,
  listChannels,
  workspaceKeys,
  type ChannelDto,
  type DmChannelDto,
  type PublicOrPrivateChannelDto,
  type WorkspaceMemberDto,
} from "../../lib/workspace-api";
import { useRealtimeStore } from "../../stores/realtime";
import { useUiStore } from "../../stores/ui";
import { PresenceDot } from "./presence-dot";

interface QuickSwitcherModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  currentUserId: string;
  joinedChannels: ChannelDto[];
  browseableChannels?: PublicOrPrivateChannelDto[];
  members: WorkspaceMemberDto[];
  onSelectChannel: (channelId: string) => void;
}

type QuickSwitcherItem =
  | {
      key: string;
      section: "channels";
      channel: PublicOrPrivateChannelDto;
    }
  | {
      key: string;
      section: "browse";
      channel: PublicOrPrivateChannelDto;
    }
  | {
      key: string;
      section: "dm_member";
      userId: string;
      displayName: string;
      role?: string;
      customStatusEmoji?: string | null;
      customStatusText?: string | null;
      existingDmChannel?: DmChannelDto;
      unreadMentionCount?: number;
      hasUnread?: boolean;
    };

function matchesSearch(target: string, query: string): boolean {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return true;

  const lowerTarget = target.toLowerCase();
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  if (tokens.every((token) => lowerTarget.includes(token))) {
    return true;
  }

  // Fuzzy subsequence fallback for compact abbreviations (e.g., "gcal" or "ac")
  if (!normalizedQuery.includes(" ") && normalizedQuery.length >= 2) {
    let qi = 0;
    for (let ti = 0; ti < lowerTarget.length && qi < normalizedQuery.length; ti++) {
      if (lowerTarget[ti] === normalizedQuery[qi]) {
        qi += 1;
      }
    }
    return qi === normalizedQuery.length;
  }

  return false;
}

export function QuickSwitcherModal({
  open,
  onOpenChange,
  workspaceId,
  currentUserId,
  joinedChannels,
  browseableChannels,
  members,
  onSelectChannel,
}: QuickSwitcherModalProps) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);
  const presenceMap = useRealtimeStore((s) => s.presenceByWorkspace[workspaceId]);

  const [query, setQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [activatingKey, setActivatingKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const channelsRefreshQuery = useQuery({
    queryKey: workspaceKeys.channels(workspaceId),
    queryFn: () => listChannels(workspaceId),
    enabled: Boolean(open && workspaceId && !browseableChannels),
    retry: false,
  });

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const channelItems = useMemo<QuickSwitcherItem[]>(() => {
    return joinedChannels
      .filter(
        (ch): ch is PublicOrPrivateChannelDto =>
          (ch.type === "public" || ch.type === "private") && ch.isMember && !ch.archivedAt,
      )
      .filter((ch) => matchesSearch(`${ch.name} ${ch.topic ?? ""}`, query))
      .map((channel) => ({
        key: `channel:${channel.id}`,
        section: "channels",
        channel,
      }));
  }, [joinedChannels, query]);

  const browseItems = useMemo<QuickSwitcherItem[]>(() => {
    const joinedIds = new Set(joinedChannels.map((c) => c.id));
    const sourceUnjoined =
      browseableChannels ??
      (channelsRefreshQuery.data ?? []).filter(
        (ch): ch is PublicOrPrivateChannelDto =>
          ch.type === "public" && !ch.isMember && !ch.archivedAt,
      );

    return sourceUnjoined
      .filter((ch) => !joinedIds.has(ch.id) && !ch.archivedAt)
      .filter((ch) => matchesSearch(`${ch.name} ${ch.topic ?? ""}`, query))
      .map((channel) => ({
        key: `browse:${channel.id}`,
        section: "browse",
        channel,
      }));
  }, [browseableChannels, channelsRefreshQuery.data, joinedChannels, query]);

  const dmAndMemberItems = useMemo<QuickSwitcherItem[]>(() => {
    const memberById = new Map(members.map((m) => [m.id, m]));
    const items: QuickSwitcherItem[] = [];
    const seenUserIds = new Set<string>();

    // Existing DMs first
    for (const ch of joinedChannels) {
      if (ch.type !== "dm") continue;
      const otherId = ch.otherUser?.id;
      if (!otherId || otherId === currentUserId || seenUserIds.has(otherId)) continue;
      seenUserIds.add(otherId);
      const memberMeta = memberById.get(otherId);
      const displayName = ch.otherUser?.displayName ?? memberMeta?.displayName ?? "Direct Message";
      if (!matchesSearch(`${displayName} ${memberMeta?.role ?? ""}`, query)) continue;

      items.push({
        key: `dm:${otherId}`,
        section: "dm_member",
        userId: otherId,
        displayName,
        role: memberMeta?.role,
        customStatusEmoji: memberMeta?.customStatusEmoji,
        customStatusText: memberMeta?.customStatusText,
        existingDmChannel: ch,
        hasUnread: ch.hasUnread === true,
        unreadMentionCount: ch.mentionCount ?? 0,
      });
    }

    // Remaining workspace members (click opens or creates DM)
    for (const member of members) {
      if (member.id === currentUserId || seenUserIds.has(member.id)) continue;
      seenUserIds.add(member.id);
      if (!matchesSearch(`${member.displayName} ${member.role}`, query)) continue;

      items.push({
        key: `member:${member.id}`,
        section: "dm_member",
        userId: member.id,
        displayName: member.displayName,
        role: member.role,
        customStatusEmoji: member.customStatusEmoji,
        customStatusText: member.customStatusText,
      });
    }

    return items;
  }, [currentUserId, joinedChannels, members, query]);

  const flattenedItems = useMemo(
    () => [...channelItems, ...browseItems, ...dmAndMemberItems],
    [channelItems, browseItems, dmAndMemberItems],
  );

  const safeHighlightIndex =
    flattenedItems.length === 0 ? -1 : highlightedIndex % flattenedItems.length;

  const activateItem = async (item: QuickSwitcherItem) => {
    if (activatingKey) return;

    if (item.section === "channels") {
      onSelectChannel(item.channel.id);
      onOpenChange(false);
      return;
    }

    if (item.section === "browse") {
      setActivatingKey(item.key);
      try {
        await joinChannel(workspaceId, item.channel.id);
        await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
        onSelectChannel(item.channel.id);
        onOpenChange(false);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Failed to join channel", "error");
      } finally {
        setActivatingKey(null);
      }
      return;
    }

    if (item.existingDmChannel) {
      onSelectChannel(item.existingDmChannel.id);
      onOpenChange(false);
      return;
    }

    setActivatingKey(item.key);
    try {
      const dm = await createOrGetDm(workspaceId, item.userId);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
      onSelectChannel(dm.id);
      onOpenChange(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not open direct message", "error");
    } finally {
      setActivatingKey(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (flattenedItems.length > 0) {
        setHighlightedIndex((cur) => (cur + 1) % flattenedItems.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (flattenedItems.length > 0) {
        setHighlightedIndex((cur) => (cur - 1 + flattenedItems.length) % flattenedItems.length);
      }
    } else if (e.key === "Enter") {
      if (safeHighlightIndex >= 0 && flattenedItems[safeHighlightIndex]) {
        e.preventDefault();
        void activateItem(flattenedItems[safeHighlightIndex]!);
      }
    }
  };

  const handleDialogOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setQuery("");
      setHighlightedIndex(0);
    }
    onOpenChange(nextOpen);
  };

  const indexMap = new Map<string, number>();
  flattenedItems.forEach((item, idx) => indexMap.set(item.key, idx));

  return (
    <Dialog open={open} onOpenChange={handleDialogOpenChange}>
      <DialogContent className="max-w-xl p-0 overflow-hidden gap-0">
        <DialogHeader className="px-4 py-3 mb-0 border-b border-[var(--border-hairline)]">
          <DialogTitle className="sr-only">Quick Switcher</DialogTitle>
          <DialogDescription className="sr-only">
            Jump to a joined channel, public channel, direct message, or workspace member.
          </DialogDescription>
          <div className="flex items-center gap-2.5 pr-6">
            <Search
              className="h-4 w-4 text-indigo-400 shrink-0 pointer-events-none"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              type="text"
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setHighlightedIndex(0);
              }}
              onKeyDown={handleKeyDown}
              placeholder="Jump to a channel, DM, or member..."
              aria-label="Jump to a channel, DM, or member..."
              aria-activedescendant={
                safeHighlightIndex >= 0 && flattenedItems[safeHighlightIndex]
                  ? `qs-option-${flattenedItems[safeHighlightIndex]!.key}`
                  : undefined
              }
              className="flex-1 bg-transparent text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
            />
            <kbd className="px-2 py-0.5 rounded bg-white/[0.06] border border-[var(--border-hairline)] font-mono text-[10.5px] text-[var(--text-muted)] shrink-0">
              ESC
            </kbd>
          </div>
        </DialogHeader>

        <div
          role="listbox"
          aria-label="Quick switcher results"
          className="max-h-80 overflow-y-auto p-2 space-y-3"
        >
          {flattenedItems.length === 0 ? (
            <p className="py-8 text-center text-xs text-[var(--text-muted)]">
              No channels, DMs, or members matching &ldquo;{query}&rdquo;.
            </p>
          ) : (
            <>
              {channelItems.length > 0 && (
                <div className="space-y-1">
                  <div className="px-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Channels
                  </div>
                  {channelItems.map((item) => {
                    if (item.section !== "channels") return null;
                    const idx = indexMap.get(item.key) ?? -1;
                    const isHighlighted = idx === safeHighlightIndex;
                    const ch = item.channel;
                    const mentionCount = ch.mentionCount ?? 0;

                    return (
                      <button
                        key={item.key}
                        id={`qs-option-${item.key}`}
                        type="button"
                        role="option"
                        aria-selected={isHighlighted}
                        onMouseEnter={() => setHighlightedIndex(idx)}
                        onClick={() => void activateItem(item)}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13.5px] text-left transition-colors cursor-pointer border ${
                          isHighlighted
                            ? "bg-[var(--bg-active)] border-indigo-500/40 text-[var(--text-primary)]"
                            : "border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          {ch.type === "private" ? (
                            <Lock className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                          ) : (
                            <Hash className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          )}
                          <span
                            className={`truncate ${ch.hasUnread ? "font-semibold" : "font-medium"}`}
                          >
                            {ch.name}
                          </span>
                        </span>
                        <span className="flex items-center gap-1.5 shrink-0">
                          {mentionCount > 0 && (
                            <span className="px-1.5 py-0.2 rounded-full bg-rose-500 text-white font-mono text-[10px] font-bold tabular-nums">
                              {mentionCount >= 100 ? "99+" : mentionCount}
                            </span>
                          )}
                          {ch.hasUnread && mentionCount === 0 && (
                            <span
                              className="h-2 w-2 rounded-full bg-indigo-500"
                              aria-label="Unread"
                            />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {browseItems.length > 0 && (
                <div className="space-y-1">
                  <div className="px-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Browse Public Channels
                  </div>
                  {browseItems.map((item) => {
                    if (item.section !== "browse") return null;
                    const idx = indexMap.get(item.key) ?? -1;
                    const isHighlighted = idx === safeHighlightIndex;
                    const ch = item.channel;
                    const isBusy = activatingKey === item.key;

                    return (
                      <button
                        key={item.key}
                        id={`qs-option-${item.key}`}
                        type="button"
                        role="option"
                        aria-selected={isHighlighted}
                        disabled={Boolean(activatingKey)}
                        onMouseEnter={() => setHighlightedIndex(idx)}
                        onClick={() => void activateItem(item)}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13.5px] text-left transition-colors cursor-pointer border ${
                          isHighlighted
                            ? "bg-[var(--bg-active)] border-indigo-500/40 text-[var(--text-primary)]"
                            : "border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <Hash className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                          <span className="truncate font-medium">{ch.name}</span>
                        </span>
                        <span className="px-2 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-[11px] font-medium text-indigo-400 shrink-0 inline-flex items-center gap-1">
                          {isBusy && <Loader2 className="h-3 w-3 animate-spin" />}
                          Join
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {dmAndMemberItems.length > 0 && (
                <div className="space-y-1">
                  <div className="px-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Direct Messages &amp; Members
                  </div>
                  {dmAndMemberItems.map((item) => {
                    if (item.section !== "dm_member") return null;
                    const idx = indexMap.get(item.key) ?? -1;
                    const isHighlighted = idx === safeHighlightIndex;
                    const isOnline = Boolean(presenceMap?.[item.userId]);
                    const isBusy = activatingKey === item.key;

                    return (
                      <button
                        key={item.key}
                        id={`qs-option-${item.key}`}
                        type="button"
                        role="option"
                        aria-selected={isHighlighted}
                        disabled={Boolean(activatingKey)}
                        onMouseEnter={() => setHighlightedIndex(idx)}
                        onClick={() => void activateItem(item)}
                        className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13.5px] text-left transition-colors cursor-pointer border ${
                          isHighlighted
                            ? "bg-[var(--bg-active)] border-indigo-500/40 text-[var(--text-primary)]"
                            : "border-transparent text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <PresenceDot online={isOnline} />
                          <span
                            className={`truncate ${
                              item.hasUnread ? "font-semibold" : "font-medium"
                            }`}
                          >
                            {item.displayName}
                          </span>
                          {item.customStatusEmoji && (
                            <span title={item.customStatusText ?? undefined}>
                              {item.customStatusEmoji}
                            </span>
                          )}
                        </span>
                        <span className="flex items-center gap-1.5 shrink-0">
                          {isBusy && <Loader2 className="h-3 w-3 animate-spin text-indigo-400" />}
                          {item.unreadMentionCount ? (
                            <span className="px-1.5 py-0.2 rounded-full bg-rose-500 text-white font-mono text-[10px] font-bold tabular-nums">
                              {item.unreadMentionCount >= 100 ? "99+" : item.unreadMentionCount}
                            </span>
                          ) : null}
                          {item.role && (
                            <span className="font-mono text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-muted)]">
                              {item.role}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer Shortcut Hints */}
        <div className="px-4 py-2 border-t border-[var(--border-hairline)] bg-[var(--bg-sidebar)] flex items-center justify-between font-mono text-[11px] text-[var(--text-muted)]">
          <div className="flex items-center gap-3">
            <span>↑↓ Navigate</span>
            <span>↵ Select</span>
            <span>⌘⇧F Full-Text Search</span>
          </div>
          <span>{members.length} members</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
