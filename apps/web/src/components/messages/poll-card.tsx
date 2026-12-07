import React, { useState } from "react";
import { BarChart3, Check, Lock } from "lucide-react";
import { hasRole, type PollDto, type WorkspaceRole } from "@empulz/shared";
import { closePoll, votePoll } from "../../lib/messages-api";
import { useUiStore } from "../../stores/ui";

export interface PollCardProps {
  poll: PollDto;
  workspaceId: string;
  currentUserId: string;
  myRole?: WorkspaceRole;
  onPollUpdated?: (updated: PollDto) => void;
}

export function PollCard({
  poll: initialPoll,
  workspaceId,
  currentUserId,
  myRole,
  onPollUpdated,
}: PollCardProps) {
  const showToast = useUiStore((s) => s.showToast);
  const [overridePoll, setOverridePoll] = useState<{ base: PollDto; value: PollDto } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const poll = overridePoll && overridePoll.base === initialPoll ? overridePoll.value : initialPoll;

  const isClosed = Boolean(poll.closedAt);
  const canClose = !isClosed && (poll.creatorId === currentUserId || hasRole(myRole, "admin"));

  const handleVote = async (optionId: string) => {
    if (isClosed || isSubmitting) return;

    let nextOptionIds: string[];
    if (poll.isMultipleChoice) {
      const exists = poll.userVotes.includes(optionId);
      nextOptionIds = exists
        ? poll.userVotes.filter((id) => id !== optionId)
        : [...poll.userVotes, optionId];
      if (nextOptionIds.length === 0) {
        return;
      }
    } else {
      nextOptionIds = [optionId];
    }

    setIsSubmitting(true);
    try {
      const updated = await votePoll(workspaceId, poll.id, nextOptionIds);
      setOverridePoll({ base: initialPoll, value: updated });
      onPollUpdated?.(updated);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to submit vote", "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleClosePoll = async () => {
    if (!canClose || isSubmitting) return;
    setIsSubmitting(true);
    try {
      const updated = await closePoll(workspaceId, poll.id);
      setOverridePoll({ base: initialPoll, value: updated });
      onPollUpdated?.(updated);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to end poll", "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      data-testid="poll-card"
      className="mt-1.5 max-w-lg rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-4 shadow-sm space-y-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <BarChart3 className="h-4 w-4 text-primary shrink-0" />
          <h4 className="text-sm font-semibold text-[var(--text-primary)]">{poll.question}</h4>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {poll.isAnonymous && (
            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-hover)] text-[10px] font-medium text-[var(--text-secondary)]">
              Anonymous
            </span>
          )}
          {poll.isMultipleChoice && (
            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-hover)] text-[10px] font-medium text-[var(--text-secondary)]">
              Multi-choice
            </span>
          )}
          {isClosed && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--status-danger-soft)] text-[10px] font-semibold text-danger">
              <Lock className="h-2.5 w-2.5" />
              Closed
            </span>
          )}
        </div>
      </div>

      <div className="space-y-2">
        {poll.options.map((opt) => {
          const selected = poll.userVotes.includes(opt.id);
          const pct = poll.totalVotes > 0 ? Math.round((opt.voteCount / poll.totalVotes) * 100) : 0;

          return (
            <button
              key={opt.id}
              type="button"
              disabled={isClosed || isSubmitting}
              onClick={() => void handleVote(opt.id)}
              aria-pressed={selected}
              className={`relative w-full overflow-hidden rounded-lg border px-3 py-2 text-left text-xs transition-all cursor-pointer disabled:cursor-default ${
                selected
                  ? "border-primary bg-[var(--accent-primary-soft)]"
                  : "border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-primary/40"
              }`}
            >
              <div
                className="absolute inset-y-0 left-0 bg-[var(--accent-primary-soft)] transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
              <div className="relative flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                  {selected && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                  <span>{opt.text}</span>
                </span>
                <span className="font-mono text-[11px] text-[var(--text-secondary)] shrink-0">
                  {opt.voteCount} ({pct}%)
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between pt-1 text-[11px] text-[var(--text-muted)]">
        <span>
          {poll.totalVotes} {poll.totalVotes === 1 ? "vote" : "votes"}
        </span>
        {canClose && (
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => void handleClosePoll()}
            className="text-danger hover:opacity-80 font-medium cursor-pointer disabled:opacity-50"
          >
            End Poll
          </button>
        )}
      </div>
    </div>
  );
}
