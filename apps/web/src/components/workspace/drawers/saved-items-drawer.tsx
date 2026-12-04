import React, { useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Bookmark, ExternalLink, Loader2, Pencil, Trash2, X } from "lucide-react";
import type { SavedMessageDto } from "@empulz/shared";
import { Button } from "../../ui/button";
import {
  listSavedMessages,
  saveMessage,
  unsaveMessage,
  workspaceKeys,
} from "../../../lib/workspace-api";
import { useUiStore } from "../../../stores/ui";

interface SavedItemsDrawerProps {
  workspaceId: string;
  onJumpToMessage: (channelId: string, messageId: string) => void;
  onClose: () => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "U";
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function SavedItemsDrawer({ workspaceId, onJumpToMessage, onClose }: SavedItemsDrawerProps) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");

  const savedQuery = useInfiniteQuery({
    queryKey: workspaceKeys.savedMessages(workspaceId),
    queryFn: ({ pageParam }) =>
      listSavedMessages(workspaceId, typeof pageParam === "string" ? pageParam : undefined, 20),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });

  const removeMutation = useMutation({
    mutationFn: (messageId: string) => unsaveMessage(workspaceId, messageId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.savedMessages(workspaceId) });
      showToast("Removed from saved items");
    },
    onError: (err) => {
      showToast(err instanceof Error ? err.message : "Failed to remove saved item", "error");
    },
  });

  const updateNoteMutation = useMutation({
    mutationFn: ({ messageId, note }: { messageId: string; note: string | null }) =>
      saveMessage(workspaceId, messageId, note),
    onSuccess: async () => {
      setEditingNoteId(null);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.savedMessages(workspaceId) });
      showToast("Saved note updated");
    },
    onError: (err) => {
      showToast(err instanceof Error ? err.message : "Failed to update note", "error");
    },
  });

  const items: SavedMessageDto[] = savedQuery.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <aside
      aria-label="Saved Items"
      data-testid="saved-items-drawer"
      className="w-full sm:w-[380px] h-full border-l border-[var(--border-hairline)] bg-[var(--bg-sidebar)] flex flex-col shrink-0"
    >
      {/* Sticky 52px Header */}
      <div className="h-[52px] px-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Bookmark className="h-4 w-4 text-amber-400 shrink-0" />
          <h2 className="text-[14px] font-semibold text-[var(--text-primary)] truncate">
            Saved Items
          </h2>
          <span className="px-1.5 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-hairline)] font-mono text-[10.5px] text-[var(--text-secondary)] tabular-nums">
            {items.length}
          </span>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close saved items"
          className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {savedQuery.isLoading ? (
          <div className="flex items-center justify-center py-12 text-xs text-[var(--text-muted)] gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading saved items...</span>
          </div>
        ) : items.length === 0 ? (
          <div
            data-testid="saved-items-empty"
            className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-6 text-center space-y-2.5 my-4"
          >
            <div className="h-10 w-10 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center mx-auto">
              <Bookmark className="h-5 w-5" />
            </div>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              No saved items yet. Bookmark important messages to find them easily later.
            </p>
          </div>
        ) : (
          items.map((item) => {
            const isEditing = editingNoteId === item.id;
            return (
              <div
                key={item.id}
                data-testid={`saved-item-card-${item.messageId}`}
                className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5 space-y-2.5 shadow-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2 py-0.5 rounded bg-indigo-500/10 border border-indigo-500/20 font-mono text-[10.5px] text-indigo-400 truncate">
                    #{item.message.channelName ?? "direct-message"}
                  </span>
                  <span className="text-[10.5px] font-mono text-[var(--text-muted)] shrink-0">
                    {formatTime(item.message.createdAt)}
                  </span>
                </div>

                <div className="flex items-start gap-2.5">
                  <div className="h-7 w-7 rounded-full bg-indigo-500/20 border border-indigo-500/30 text-indigo-300 flex items-center justify-center text-[11px] font-bold shrink-0">
                    {getInitials(item.message.author.displayName)}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      {item.message.author.displayName}
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] whitespace-pre-wrap break-words">
                      {item.message.body ?? "(Message deleted)"}
                    </p>
                  </div>
                </div>

                {isEditing ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      updateNoteMutation.mutate({
                        messageId: item.messageId,
                        note: noteDraft.trim() || null,
                      });
                    }}
                    className="space-y-2 pt-1"
                  >
                    <input
                      type="text"
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      placeholder="Add personal note..."
                      maxLength={500}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setEditingNoteId(null)}
                        className="h-7 text-[11px]"
                      >
                        Cancel
                      </Button>
                      <Button
                        type="submit"
                        size="sm"
                        disabled={updateNoteMutation.isPending}
                        className="h-7 text-[11px]"
                      >
                        Save Note
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div className="rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] px-2.5 py-1.5 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--text-muted)] truncate">
                      {item.note ? `Note: ${item.note}` : "No personal note"}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingNoteId(item.id);
                        setNoteDraft(item.note ?? "");
                      }}
                      aria-label="Edit saved note"
                      className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border-hairline)]">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => onJumpToMessage(item.message.channelId, item.messageId)}
                    className="h-7 px-2 text-xs gap-1.5 text-indigo-400 hover:text-indigo-300"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>Jump to message</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={removeMutation.isPending}
                    onClick={() => removeMutation.mutate(item.messageId)}
                    aria-label="Remove from saved"
                    className="h-7 px-2 text-xs gap-1 text-rose-400 hover:text-rose-300 hover:bg-rose-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Remove</span>
                  </Button>
                </div>
              </div>
            );
          })
        )}

        {savedQuery.hasNextPage && (
          <div className="pt-2 flex justify-center">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={savedQuery.isFetchingNextPage}
              onClick={() => void savedQuery.fetchNextPage()}
              className="text-xs"
            >
              {savedQuery.isFetchingNextPage ? "Loading..." : "Load more"}
            </Button>
          </div>
        )}
      </div>
    </aside>
  );
}
