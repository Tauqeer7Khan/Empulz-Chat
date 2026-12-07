import { useEffect, useState } from "react";
import { ClipboardList, Loader2, Pencil, Trash2, X } from "lucide-react";
import { apiClient } from "../../lib/api-client";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";

export interface ChannelBriefDto {
  channelId: string;
  content: string;
  authorName: string;
  updatedAt: string;
}

interface ChannelBriefCardProps {
  workspaceId: string;
  channelId: string;
  channelName: string;
  canManage: boolean;
}

function getDismissKey(channelId: string): string {
  return `empulz_dismissed_brief_${channelId}`;
}

function isBriefDismissed(channelId: string): boolean {
  try {
    return window.localStorage.getItem(getDismissKey(channelId)) === "1";
  } catch {
    return false;
  }
}

export function ChannelBriefCard({
  workspaceId,
  channelId,
  channelName,
  canManage,
}: ChannelBriefCardProps) {
  const [brief, setBrief] = useState<ChannelBriefDto | null>(null);
  const [dismissed, setDismissed] = useState(() => isBriefDismissed(channelId));
  const [editOpen, setEditOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiClient<{ brief: ChannelBriefDto | null }>(
          `/workspaces/${workspaceId}/channels/${channelId}/brief`,
        );
        if (!cancelled) {
          setBrief(res?.brief ?? null);
        }
      } catch {
        // Silently ignore if brief endpoint fails or is unmocked in unit tests
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceId, channelId]);

  const handleDismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(getDismissKey(channelId), "1");
    } catch {
      // Ignore storage quota errors
    }
  };

  const openEditModal = () => {
    setDraft(brief?.content ?? "");
    setError(null);
    setEditOpen(true);
  };

  const handleSave = async () => {
    const trimmed = draft.trim();
    if (!trimmed || isSaving) return;
    setError(null);
    setIsSaving(true);
    try {
      const res = await apiClient<{ brief: ChannelBriefDto }>(
        `/workspaces/${workspaceId}/channels/${channelId}/brief`,
        {
          method: "PUT",
          body: JSON.stringify({ content: trimmed }),
        },
      );
      setBrief(res.brief);
      setDismissed(false);
      try {
        window.localStorage.removeItem(getDismissKey(channelId));
      } catch {
        // Ignore
      }
      setEditOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save channel brief");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (isSaving) return;
    setError(null);
    setIsSaving(true);
    try {
      await apiClient<{ ok: boolean }>(`/workspaces/${workspaceId}/channels/${channelId}/brief`, {
        method: "DELETE",
      });
      setBrief(null);
      setEditOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete channel brief");
    } finally {
      setIsSaving(false);
    }
  };

  if (!brief && !canManage) {
    return null;
  }

  if (brief && dismissed) {
    return null;
  }

  return (
    <>
      {brief ? (
        <div className="max-w-[760px] mx-auto w-full px-3 sm:px-5">
          <div className="mt-3 mb-1 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-surface px-4 py-3 shadow-[var(--shadow-sm)] space-y-2">
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[var(--border-hairline)]">
              <div className="flex items-center gap-2 font-display text-sm font-medium text-text">
                <ClipboardList className="h-4 w-4 text-primary shrink-0" />
                <span>Channel Brief: Welcome to #{channelName}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {canManage && (
                  <button
                    type="button"
                    onClick={openEditModal}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                  >
                    <Pencil className="h-3 w-3" />
                    <span>Edit Brief</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleDismiss}
                  aria-label="Dismiss channel brief"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                  <span>Dismiss</span>
                </button>
              </div>
            </div>

            <div className="text-xs text-[var(--text-secondary)] whitespace-pre-wrap break-words leading-relaxed">
              {brief.content}
            </div>
          </div>
        </div>
      ) : canManage ? (
        <div className="max-w-[760px] mx-auto w-full px-3 sm:px-5 mt-2 flex justify-end">
          <button
            type="button"
            onClick={openEditModal}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-muted hover:text-primary cursor-pointer"
          >
            <ClipboardList className="h-3 w-3" />
            <span>+ Add Channel Brief</span>
          </button>
        </div>
      ) : null}

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ClipboardList className="h-4 w-4 text-primary" />
              <span>Edit Channel Brief — #{channelName}</span>
            </DialogTitle>
            <DialogDescription>
              Set a markdown orientation card pinned at the top of #{channelName} for members.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <textarea
              rows={6}
              maxLength={5000}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={
                "• Daily standup at 10:00 AM\n• PR reviews must follow the team checklist"
              }
              className="w-full px-3 py-2 rounded-[var(--radius-control)] bg-background border border-[var(--border-hairline)] text-xs text-text font-mono focus:outline-none focus:ring-2 focus:ring-focus-ring"
            />

            {error && (
              <div
                role="alert"
                className="p-2.5 rounded-[var(--radius-control)] bg-[var(--status-danger-soft)] border border-danger/30 text-danger text-xs"
              >
                {error}
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-1">
              {brief ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isSaving}
                  onClick={() => void handleDelete()}
                  className="text-danger hover:text-danger/80 gap-1"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete Brief</span>
                </Button>
              ) : (
                <div />
              )}

              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setEditOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!draft.trim() || isSaving}
                  onClick={() => void handleSave()}
                  className="gap-1.5"
                >
                  {isSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Save Brief</span>
                </Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
