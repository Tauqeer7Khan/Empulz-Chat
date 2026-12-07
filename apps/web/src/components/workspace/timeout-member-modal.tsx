import React, { useState } from "react";
import { VolumeX } from "lucide-react";
import { timeoutWorkspaceMember } from "../../lib/workspace-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";

export interface TimeoutMemberModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  member: {
    id: string;
    displayName: string;
  } | null;
  onSuccess: () => void | Promise<void>;
}

const DURATION_PRESETS = [
  { label: "5 Minutes", seconds: 300 },
  { label: "10 Minutes", seconds: 600 },
  { label: "1 Hour", seconds: 3600 },
  { label: "24 Hours", seconds: 86_400 },
  { label: "1 Week", seconds: 604_800 },
] as const;

export function TimeoutMemberModal({
  open,
  onOpenChange,
  workspaceId,
  member,
  onSuccess,
}: TimeoutMemberModalProps) {
  const [selectedSeconds, setSelectedSeconds] = useState<number | "custom">(300);
  const [customMinutes, setCustomMinutes] = useState("15");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (!member) return null;

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    const durationSeconds =
      selectedSeconds === "custom"
        ? Math.max(60, Math.round((Number(customMinutes) || 0) * 60))
        : selectedSeconds;

    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      setErrorMessage("Enter a valid positive duration.");
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      await timeoutWorkspaceMember(workspaceId, member.id, {
        durationSeconds,
        reason: reason.trim() || undefined,
      });
      await onSuccess();
      setReason("");
      onOpenChange(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to apply timeout");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <VolumeX className="h-4 w-4 text-amber-500" aria-hidden="true" />
            Timeout {member.displayName}
          </DialogTitle>
          <DialogDescription>
            Timed-out members cannot send messages, add reactions, or upload files until the timeout
            expires.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleApply} className="space-y-4">
          <div className="space-y-2">
            <div className="text-[11px] font-mono uppercase text-[var(--text-muted)]">Duration</div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {DURATION_PRESETS.map((preset) => (
                <button
                  key={preset.seconds}
                  type="button"
                  onClick={() => setSelectedSeconds(preset.seconds)}
                  className={`px-3 py-2 rounded-lg border text-xs font-medium transition-colors ${
                    selectedSeconds === preset.seconds
                      ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                      : "border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setSelectedSeconds("custom")}
                className={`px-3 py-2 rounded-lg border text-xs font-medium transition-colors ${
                  selectedSeconds === "custom"
                    ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                    : "border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                Custom
              </button>
            </div>

            {selectedSeconds === "custom" && (
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="number"
                  min={1}
                  max={40320}
                  aria-label="Custom duration in minutes"
                  value={customMinutes}
                  onChange={(e) => setCustomMinutes(e.target.value)}
                  className="w-28 px-3 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
                />
                <span className="text-xs text-[var(--text-muted)]">minutes</span>
              </div>
            )}
          </div>

          <div className="space-y-1">
            <label
              htmlFor="timeout-reason-input"
              className="block text-[11px] font-mono uppercase text-[var(--text-muted)]"
            >
              Reason (optional)
            </label>
            <input
              id="timeout-reason-input"
              type="text"
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Cooling-off period for off-topic spam"
              className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
            />
          </div>

          {errorMessage && (
            <p role="alert" className="text-xs text-rose-500">
              {errorMessage}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Applying..." : "Apply Timeout"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
