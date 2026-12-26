import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Loader2, Pin, PinOff, RefreshCw } from "lucide-react";
import { hasRole, type WorkspaceRole } from "@empulz/shared";
import { Button } from "../ui/button";
import { DrawerShell } from "../ui/drawer-shell";
import type { MentionTarget } from "../../lib/markdown-lite";
import {
  messageKeys,
  pinKeys,
  type ChannelMessageCache,
  type MessageDto,
} from "../../lib/message-cache";
import { listPinnedMessages, unpinMessage } from "../../lib/messages-api";
import { getAvatarTone } from "../../lib/avatar-colors";
import type { ChannelDto, WorkspaceMemberDto } from "../../lib/workspace-api";
import { useUiStore } from "../../stores/ui";
import { AvatarContent } from "../ui/avatar-content";
import { FormattedBody } from "../messages/formatted-body";

interface PinnedMessagesDrawerProps {
  workspaceId: string;
  channel: ChannelDto;
  myRole: WorkspaceRole;
  currentUserId: string;
  members: WorkspaceMemberDto[];
  onClose: () => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "U";
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function PinnedMessagesDrawer({
  workspaceId,
  channel,
  myRole,
  currentUserId,
  members,
  onClose,
}: PinnedMessagesDrawerProps) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);
  const triggerJumpHighlight = useUiStore((s) => s.triggerJumpHighlight);
  const [unpinningId, setUnpinningId] = useState<string | null>(null);

  const isDm = channel.type === "dm";
  const isArchived = !isDm && Boolean(channel.archivedAt);
  const cacheKey = pinKeys.channel(workspaceId, channel.id);

  const mentionTargets = useMemo<MentionTarget[]>(
    () => members.map((m) => ({ userId: m.id, displayName: m.displayName })),
    [members],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const pinsQuery = useQuery<MessageDto[]>({
    queryKey: cacheKey,
    queryFn: () => listPinnedMessages(workspaceId, channel.id),
    retry: false,
  });

  const handleJumpToMessage = (messageId: string) => {
    const el = document.querySelector(`[data-message-id="${messageId}"]`);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      triggerJumpHighlight(messageId);
      window.setTimeout(() => {
        if (useUiStore.getState().highlightedMessageId === messageId) {
          triggerJumpHighlight(null);
        }
      }, 2400);
      return;
    }
    showToast("Message is outside the currently loaded message window");
  };

  const handleUnpin = async (messageId: string) => {
    if (unpinningId) return;
    setUnpinningId(messageId);
    try {
      await unpinMessage(workspaceId, channel.id, messageId);
      queryClient.setQueryData<MessageDto[]>(cacheKey, (prev) =>
        Array.isArray(prev) ? prev.filter((m) => m.id !== messageId) : prev,
      );
      queryClient.setQueryData<ChannelMessageCache>(
        messageKeys.channel(workspaceId, channel.id),
        (prev) =>
          prev
            ? {
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === messageId
                    ? { ...m, pinnedAt: null, pinnedBy: null, pinnedByName: null }
                    : m,
                ),
              }
            : prev,
      );
      showToast("Message unpinned");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to unpin message", "error");
    } finally {
      setUnpinningId(null);
    }
  };

  const pins = pinsQuery.data ?? [];

  return (
    <DrawerShell
      ariaLabel="Pinned messages drawer"
      testId="pinned-messages-drawer"
      icon={<Pin className="h-4 w-4 text-warning shrink-0" />}
      title={`Pinned Messages${pinsQuery.isSuccess ? ` (${pins.length}/50)` : ""}`}
      subtitle={isDm ? "Direct Message" : `#${channel.name}`}
      closeAriaLabel="Close pinned messages"
      onClose={onClose}
    >
      {pinsQuery.isLoading ? (
        <div role="status" className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
          Loading pinned messages...
        </div>
      ) : pinsQuery.isError ? (
        <div role="alert" className="space-y-2">
          <p className="text-xs text-danger">Failed to load pinned messages.</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void pinsQuery.refetch()}
            className="gap-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Retry
          </Button>
        </div>
      ) : pins.length === 0 ? (
        <div className="text-center py-10 px-4 rounded-xl border border-dashed border-[var(--border-hairline)]">
          <Pin className="h-6 w-6 text-[var(--text-muted)] mx-auto mb-2 opacity-60" />
          <p className="text-[13px] font-medium text-[var(--text-primary)]">
            No pinned messages yet
          </p>
          <p className="text-xs text-[var(--text-muted)] mt-1">
            Pin important messages to find them quickly here.
          </p>
        </div>
      ) : (
        pins.map((msg) => {
          const canUnpin =
            !isArchived &&
            channel.isMember &&
            (msg.pinnedBy === currentUserId || hasRole(myRole, "admin"));
          return (
            <div
              key={msg.id}
              data-testid={`pinned-item-${msg.id}`}
              className="rounded-xl border border-[var(--border-hairline)] hover:border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-3 space-y-2 transition-colors"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div
                    className={`w-6 h-6 rounded-full flex items-center justify-center text-[10.5px] font-semibold shrink-0 ${getAvatarTone(msg.authorId)}`}
                  >
                    <AvatarContent userId={msg.authorId}>
                      {getInitials(msg.author.displayName)}
                    </AvatarContent>
                  </div>
                  <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                    {msg.author.displayName}
                  </span>
                </div>
                <span className=" text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
                  {formatTimestamp(msg.createdAt)}
                </span>
              </div>

              <div className="text-[13px] text-[var(--text-secondary)] break-words">
                <FormattedBody
                  body={msg.body ?? ""}
                  mentionTargets={mentionTargets}
                  currentUserId={currentUserId}
                />
              </div>

              {msg.attachments && msg.attachments.length > 0 && (
                <div className=" text-[11px] text-[var(--text-muted)]">
                  📎 {msg.attachments.map((att) => att.fileName).join(", ")}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-hairline)]">
                <span className=" text-[11px] text-[var(--text-muted)] truncate">
                  Pinned by {msg.pinnedByName ?? "Member"}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => handleJumpToMessage(msg.id)}
                    className="h-6 px-2 text-[11px] gap-1 text-primary"
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span>Jump to message</span>
                  </Button>
                  {canUnpin && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Unpin message from ${msg.author.displayName}`}
                      disabled={unpinningId === msg.id}
                      onClick={() => void handleUnpin(msg.id)}
                      className="h-6 px-2 text-[11px] text-[var(--text-muted)] hover:text-danger gap-1"
                    >
                      <PinOff className="h-3 w-3" />
                      Unpin
                    </Button>
                  )}
                </div>
              </div>
            </div>
          );
        })
      )}
    </DrawerShell>
  );
}
