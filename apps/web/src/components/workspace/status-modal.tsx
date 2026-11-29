import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Clock, Smile } from "lucide-react";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import {
  updateCustomStatus,
  workspaceKeys,
  type WorkspaceMemberDto,
} from "../../lib/workspace-api";
import { useUiStore } from "../../stores/ui";
import { EmojiPicker } from "../messages/emoji-picker";

export const STATUS_PRESETS = [
  { emoji: "💬", text: "Focusing" },
  { emoji: "🥪", text: "Out for lunch" },
  { emoji: "🤒", text: "Sick leave" },
  { emoji: "🌴", text: "Vacation" },
  { emoji: "🏠", text: "Working remotely" },
] as const;

type ExpiryOption = "never" | "30m" | "1h" | "today" | "week";

function computeExpiryIso(option: ExpiryOption): string | null {
  const now = new Date();
  if (option === "30m") {
    return new Date(now.getTime() + 30 * 60 * 1000).toISOString();
  }
  if (option === "1h") {
    return new Date(now.getTime() + 60 * 60 * 1000).toISOString();
  }
  if (option === "today") {
    const endOfDay = new Date(now);
    endOfDay.setHours(23, 59, 59, 999);
    return endOfDay.toISOString();
  }
  if (option === "week") {
    return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
  }
  return null;
}

interface StatusModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  currentUserId: string;
  initialEmoji?: string | null;
  initialText?: string | null;
}

export function StatusModal({
  open,
  onOpenChange,
  workspaceId,
  currentUserId,
  initialEmoji,
  initialText,
}: StatusModalProps) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);

  const [emoji, setEmoji] = useState(initialEmoji ?? "💬");
  const [text, setText] = useState(initialText ?? "");
  const [expiry, setExpiry] = useState<ExpiryOption>("never");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const applyCachedStatus = (
    nextEmoji: string | null,
    nextText: string | null,
    nextExpiresAt: string | null,
  ) => {
    queryClient.setQueryData<WorkspaceMemberDto[]>(workspaceKeys.members(workspaceId), (prev) => {
      if (!prev) return prev;
      return prev.map((m) =>
        m.id === currentUserId
          ? {
              ...m,
              customStatusEmoji: nextEmoji,
              customStatusText: nextText,
              customStatusExpiresAt: nextExpiresAt,
            }
          : m,
      );
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;

    const trimmedText = text.trim();
    const trimmedEmoji = emoji.trim();
    setErrorMsg(null);
    setIsSaving(true);

    try {
      const nextText = trimmedText.length > 0 ? trimmedText : null;
      const nextEmoji = nextText && trimmedEmoji.length > 0 ? trimmedEmoji : nextText ? "💬" : null;
      const expiresAt = nextText ? computeExpiryIso(expiry) : null;
      const saved = await updateCustomStatus(workspaceId, {
        customStatusText: nextText,
        customStatusEmoji: nextEmoji,
        customStatusExpiresAt: expiresAt,
      });
      applyCachedStatus(
        saved.customStatusEmoji,
        saved.customStatusText,
        saved.customStatusExpiresAt,
      );
      showToast(saved.customStatusText ? "Status updated" : "Status cleared");
      onOpenChange(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to update status");
    } finally {
      setIsSaving(false);
    }
  };

  const handleClear = async () => {
    if (isSaving) return;
    setErrorMsg(null);
    setIsSaving(true);
    try {
      const saved = await updateCustomStatus(workspaceId, {
        customStatusText: null,
        customStatusEmoji: null,
        customStatusExpiresAt: null,
      });
      applyCachedStatus(
        saved.customStatusEmoji,
        saved.customStatusText,
        saved.customStatusExpiresAt,
      );
      setText("");
      showToast("Status cleared");
      onOpenChange(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to clear status");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Set custom status</DialogTitle>
          <DialogDescription>
            Share what you&apos;re up to. Manual status pauses automatic calendar status updates.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSave} className="space-y-4">
          <div className="relative flex items-center gap-2">
            <button
              type="button"
              aria-label="Choose status emoji"
              onClick={() => setPickerOpen((cur) => !cur)}
              className="h-10 w-11 shrink-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] flex items-center justify-center text-lg hover:bg-[var(--bg-hover)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              {emoji ? (
                <span>{emoji}</span>
              ) : (
                <Smile className="h-4 w-4 text-[var(--text-muted)]" />
              )}
            </button>
            <input
              type="text"
              aria-label="Status text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={100}
              placeholder="What's your status?"
              className="flex-1 h-10 px-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            />
            {pickerOpen && (
              <div className="absolute left-0 top-full mt-1.5 z-40">
                <EmojiPicker
                  align="left"
                  onClose={() => setPickerOpen(false)}
                  onSelect={(selected) => {
                    setEmoji(selected);
                    setPickerOpen(false);
                  }}
                />
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
              Quick presets
            </p>
            <div className="flex flex-wrap gap-1.5">
              {STATUS_PRESETS.map((preset) => (
                <button
                  key={preset.text}
                  type="button"
                  onClick={() => {
                    setEmoji(preset.emoji);
                    setText(preset.text);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-subtle)] text-xs text-[var(--text-primary)] cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                  <span>{preset.emoji}</span>
                  <span>{preset.text}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-1">
            <label
              htmlFor="status-expiry-select"
              className="text-xs text-[var(--text-secondary)] flex items-center gap-1.5"
            >
              <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span>Clear status after:</span>
            </label>
            <select
              id="status-expiry-select"
              value={expiry}
              onChange={(e) => setExpiry(e.target.value as ExpiryOption)}
              className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-xs text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              <option value="never">Don&apos;t clear</option>
              <option value="30m">30m</option>
              <option value="1h">1h</option>
              <option value="today">Today</option>
              <option value="week">This week</option>
            </select>
          </div>

          {errorMsg && (
            <p role="alert" className="text-xs text-danger">
              {errorMsg}
            </p>
          )}

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--border-hairline)]">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isSaving}
              onClick={() => void handleClear()}
              className="text-rose-400 hover:text-rose-300"
            >
              Clear status
            </Button>
            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isSaving} isLoading={isSaving}>
                Save status
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
