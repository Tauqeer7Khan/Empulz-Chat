import { useQuery } from "@tanstack/react-query";
import { getAvatarTone } from "../../lib/avatar-colors";
import type { CachedMessage } from "../../lib/message-cache";
import { listMessageReactors } from "../../lib/messages-api";
import { AvatarContent } from "../ui/avatar-content";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../ui/dialog";

interface ReactorsPanelProps {
  workspaceId: string;
  message: CachedMessage;
  /** The reaction that was clicked */
  emoji: string;
  currentUserId: string;
  /** Adds or removes the user's own reaction; left out where they can't react */
  onToggle?: (emoji: string) => void;
  onClose: () => void;
}

/** Who reacted to a message, opened by clicking one of its reactions. */
export function ReactorsPanel({
  workspaceId,
  message,
  emoji,
  currentUserId,
  onToggle,
  onClose,
}: ReactorsPanelProps) {
  const total = message.reactions.reduce((sum, r) => sum + r.count, 0);
  const { data, isError } = useQuery({
    // The counts are part of the key, so the list reloads when someone reacts while it is open
    queryKey: ["message-reactors", message.id, message.reactions],
    queryFn: () => listMessageReactors(workspaceId, message.channelId, message.id),
    staleTime: 0,
    retry: false,
  });
  const isMine = message.reactions.some((r) => r.emoji === emoji && r.reactedByMe);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent aria-describedby={undefined} className="max-w-xs">
        <DialogHeader className="mb-2">
          <DialogTitle>
            {total} {total === 1 ? "reaction" : "reactions"}
          </DialogTitle>
        </DialogHeader>
        {data ? (
          <ul className="max-h-60 overflow-y-auto py-1">
            {data.map((r) => (
              <li key={`${r.userId}-${r.emoji}`} className="flex items-center gap-2.5 py-1.5">
                <span
                  aria-hidden="true"
                  className={`flex h-7 w-7 items-center justify-center rounded-full text-[10px] font-semibold ${getAvatarTone(r.userId)}`}
                >
                  <AvatarContent userId={r.userId}>
                    {r.displayName.slice(0, 2).toUpperCase()}
                  </AvatarContent>
                </span>
                <span className="min-w-0 flex-1 truncate text-[13px]">
                  {r.userId === currentUserId ? "You" : r.displayName}
                </span>
                <span>{r.emoji}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status" className="py-3 text-xs text-[var(--text-muted)]">
            {isError ? "Could not load who reacted." : "Loading..."}
          </p>
        )}
        {onToggle && (
          <button
            type="button"
            onClick={() => onToggle(emoji)}
            className="mt-2 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] py-2 text-[12.5px] font-semibold text-primary hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            {isMine ? `Remove your ${emoji}` : `React with ${emoji}`}
          </button>
        )}
      </DialogContent>
    </Dialog>
  );
}
