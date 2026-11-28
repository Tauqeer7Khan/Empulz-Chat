import React, { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Smile } from "lucide-react";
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
  const [pickerOpen, setPickerOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const applyCachedStatus = (nextEmoji: string | null, nextText: string | null) => {
    queryClient.setQueryData<WorkspaceMemberDto[]>(workspaceKeys.members(workspaceId), (prev) => {
      if (!prev) return prev;
      return prev.map((m) =>
        m.id === currentUserId
          ? {
              ...m,
              customStatusEmoji: nextEmoji,
              customStatusText: nextText,
              customStatusExpiresAt: null,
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
      const saved = await updateCustomStatus(workspaceId, {
        customStatusText: nextText,
        customStatusEmoji: nextEmoji,
        customStatusExpiresAt: null,
      });
      applyCachedStatus(saved.customStatusEmoji, saved.customStatusText);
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
      applyCachedStatus(saved.customStatusEmoji, saved.customStatusText);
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
              className="h-10 w-11 shrink-0 rounded-lg border border-border bg-background flex items-center justify-center text-lg hover:bg-surface cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              {emoji ? <span>{emoji}</span> : <Smile className="h-4 w-4 text-muted" />}
            </button>
            <input
              type="text"
              aria-label="Status text"
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={100}
              placeholder="What's your status?"
              className="flex-1 h-10 px-3 rounded-lg bg-background border border-border text-sm text-text placeholder-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            />
            {pickerOpen && (
              <div className="absolute left-0 top-full mt-1 z-40">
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
            <p className="text-xs font-medium text-muted">Quick presets</p>
            <div className="flex flex-wrap gap-1.5">
              {STATUS_PRESETS.map((preset) => (
                <button
                  key={preset.text}
                  type="button"
                  onClick={() => {
                    setEmoji(preset.emoji);
                    setText(preset.text);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-border bg-background hover:bg-surface text-xs text-text cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  <span>{preset.emoji}</span>
                  <span>{preset.text}</span>
                </button>
              ))}
            </div>
          </div>

          {errorMsg && (
            <p role="alert" className="text-xs text-danger">
              {errorMsg}
            </p>
          )}

          <div className="flex items-center justify-between gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isSaving}
              onClick={() => void handleClear()}
            >
              Clear status
            </Button>
            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isSaving} className="gap-1.5">
                {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                Save status
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
