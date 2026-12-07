import { useEffect, useMemo, useState } from "react";
import { Forward, Hash, Loader2, Lock, MessageSquare, Search } from "lucide-react";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { forwardMessage } from "../../lib/messages-api";
import type { MessageDto } from "../../lib/message-cache";
import { listChannels, type ChannelDto } from "../../lib/workspace-api";
import { useUiStore } from "../../stores/ui";

interface ForwardMessageModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  message: MessageDto | null;
}

export function ForwardMessageModal({
  open,
  onOpenChange,
  workspaceId,
  message,
}: ForwardMessageModalProps) {
  const showToast = useUiStore((s) => s.showToast);
  const [channels, setChannels] = useState<ChannelDto[]>([]);
  const [loadingChannels, setLoadingChannels] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedChannelId, setSelectedChannelId] = useState<string>("");
  const [comment, setComment] = useState("");
  const [isForwarding, setIsForwarding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !workspaceId) return;
    let cancelled = false;

    (async () => {
      setLoadingChannels(true);
      setError(null);
      setSelectedChannelId("");
      setComment("");
      setSearch("");
      try {
        const list = await listChannels(workspaceId);
        if (cancelled) return;
        const eligible = list.filter((c) => c.isMember && !c.archivedAt);
        setChannels(eligible);
        if (eligible[0]) {
          setSelectedChannelId(eligible[0].id);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load channels");
        }
      } finally {
        if (!cancelled) setLoadingChannels(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, workspaceId]);

  const filteredChannels = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter((c) => {
      const label =
        c.type === "dm" ? (c.otherUser?.displayName ?? c.name ?? "Direct Message") : c.name;
      return label.toLowerCase().includes(q);
    });
  }, [channels, search]);

  const handleForward = async () => {
    if (!message || !selectedChannelId || isForwarding) return;
    setError(null);
    setIsForwarding(true);
    try {
      await forwardMessage(workspaceId, message.id, {
        targetChannelId: selectedChannelId,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
      });
      showToast("Message forwarded.", "info");
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to forward message");
    } finally {
      setIsForwarding(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Forward className="h-4 w-4 text-indigo-500" />
            <span>Forward Message</span>
          </DialogTitle>
          <DialogDescription>
            Choose a destination channel or DM and optionally add a comment.
          </DialogDescription>
        </DialogHeader>

        {message && (
          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 space-y-1 text-xs">
            <div className="font-semibold text-[var(--text-primary)]">
              {message.author.displayName}
            </div>
            <p className="text-[var(--text-secondary)] line-clamp-3 whitespace-pre-wrap">
              {message.body}
            </p>
          </div>
        )}

        <div className="space-y-3">
          <div className="space-y-1.5">
            <label
              htmlFor="forward-channel-search"
              className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
            >
              Destination Channel or DM
            </label>
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-2.5 top-2.5" />
              <input
                id="forward-channel-search"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search channels or DMs..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="max-h-40 overflow-y-auto rounded-lg border border-[var(--border-hairline)] divide-y divide-[var(--border-hairline)]">
              {loadingChannels ? (
                <div className="flex items-center gap-2 p-3 text-xs text-[var(--text-muted)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Loading channels...</span>
                </div>
              ) : filteredChannels.length === 0 ? (
                <div className="p-3 text-xs text-[var(--text-muted)]">
                  No accessible channels found.
                </div>
              ) : (
                filteredChannels.map((ch) => {
                  const label =
                    ch.type === "dm"
                      ? (ch.otherUser?.displayName ?? ch.name ?? "Direct Message")
                      : ch.name;
                  const isSelected = ch.id === selectedChannelId;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => setSelectedChannelId(ch.id)}
                      className={`w-full flex items-center gap-2 px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                        isSelected
                          ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-200 font-semibold"
                          : "hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                      }`}
                    >
                      {ch.type === "dm" ? (
                        <MessageSquare className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                      ) : ch.type === "private" ? (
                        <Lock className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                      ) : (
                        <Hash className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                      )}
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="forward-comment"
              className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
            >
              Add a Comment (Optional)
            </label>
            <textarea
              id="forward-comment"
              rows={2}
              maxLength={4000}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Take a look at this..."
              className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 text-xs"
            >
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!selectedChannelId || isForwarding}
              onClick={() => void handleForward()}
              className="gap-1.5"
            >
              {isForwarding ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Forwarding...</span>
                </>
              ) : (
                <>
                  <Forward className="h-3.5 w-3.5" />
                  <span>Forward Message</span>
                </>
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
