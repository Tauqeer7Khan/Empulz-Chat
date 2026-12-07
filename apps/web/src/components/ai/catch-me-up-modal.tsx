import React, { useEffect, useState } from "react";
import { Check, CheckSquare, Copy, Sparkles, Square, ArrowUpRight } from "lucide-react";
import {
  getChannelSummary,
  type ChannelSummaryDto,
  type SummarySinceRange,
} from "../../lib/ai-api";
import { useUiStore } from "../../stores/ui";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";

export interface CatchMeUpModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  channelId: string;
  channelName: string;
  onJumpToMessage?: (messageId: string) => void;
}

interface FilterOption {
  id: string;
  label: string;
  since: SummarySinceRange;
  limit: number;
}

const FILTER_OPTIONS: readonly FilterOption[] = [
  { id: "24h", label: "Last 24 Hours", since: "24h", limit: 100 },
  { id: "unread", label: "Since Last Read", since: "unread", limit: 100 },
  { id: "last50", label: "Last 50 Messages", since: "all", limit: 50 },
];

export function CatchMeUpModal({
  open,
  onOpenChange,
  workspaceId,
  channelId,
  channelName,
  onJumpToMessage,
}: CatchMeUpModalProps) {
  const showToast = useUiStore((s) => s.showToast);
  const [selectedFilter, setSelectedFilter] = useState<FilterOption>(FILTER_OPTIONS[0]!);
  const [summary, setSummary] = useState<ChannelSummaryDto | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [checkedTasks, setCheckedTasks] = useState<Record<number, boolean>>({});
  const [copied, setCopied] = useState(false);

  const requestKey = open ? `${workspaceId}:${channelId}:${selectedFilter.id}` : null;
  const loading = Boolean(requestKey && loadedKey !== requestKey);

  useEffect(() => {
    if (!open || !requestKey) return;
    let cancelled = false;

    getChannelSummary(workspaceId, channelId, selectedFilter.since, selectedFilter.limit)
      .then((data) => {
        if (!cancelled) {
          setSummary(data);
          setErrorMsg(null);
          setCheckedTasks({});
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : "Failed to generate summary");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadedKey(requestKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [open, requestKey, workspaceId, channelId, selectedFilter]);

  const handleCopy = async () => {
    if (!summary) return;
    try {
      await navigator.clipboard.writeText(summary.summaryMarkdown);
      setCopied(true);
      showToast("Summary copied to clipboard");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast("Failed to copy summary");
    }
  };

  const highlightLines = summary
    ? summary.summaryMarkdown
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith("### "))
    : [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center justify-between gap-3 pr-6">
            <DialogTitle className="flex items-center gap-2 text-base">
              <Sparkles className="h-4 w-4 text-primary" />
              <span>Channel Digest: #{channelName}</span>
            </DialogTitle>
            {summary && !loading && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleCopy}
                className="gap-1.5 text-xs shrink-0"
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-forest" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </>
                )}
              </Button>
            )}
          </div>
          <DialogDescription>
            AI-powered highlights, agreed decisions, and follow-up action items.
          </DialogDescription>
        </DialogHeader>

        {/* Time Filter Chips */}
        <div className="flex flex-wrap gap-1.5 pt-1">
          {FILTER_OPTIONS.map((opt) => {
            const active = selectedFilter.id === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSelectedFilter(opt)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-primary text-primary-foreground"
                    : "bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Loading Shimmer */}
        {loading ? (
          <div
            data-testid="catch-me-up-loading"
            className="space-y-3 py-4"
            role="status"
            aria-label="Generating channel summary"
          >
            <div className="flex items-center gap-2 text-xs text-primary font-medium">
              <Sparkles className="h-4 w-4 animate-pulse" />
              <span>Analyzing channel conversations...</span>
            </div>
            <div className="h-4 w-3/4 rounded bg-[var(--bg-canvas)] animate-pulse" />
            <div className="h-4 w-full rounded bg-[var(--bg-canvas)] animate-pulse" />
            <div className="h-4 w-5/6 rounded bg-[var(--bg-canvas)] animate-pulse" />
            <div className="h-16 w-full rounded-lg bg-[var(--bg-canvas)] animate-pulse" />
          </div>
        ) : errorMsg ? (
          <div className="rounded-lg border border-danger/30 bg-[var(--status-danger-soft)] p-4 text-xs text-danger">
            {errorMsg}
          </div>
        ) : summary ? (
          <div data-testid="catch-me-up-content" className="space-y-5 pt-2">
            {/* Highlights Section */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Highlights ({summary.messageCount} messages)
                </h3>
                <span className="rounded-full bg-[var(--bg-canvas)] border border-[var(--border-hairline)] px-2 py-0.5 text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                  {summary.provider}
                </span>
              </div>
              <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-1.5 text-xs text-[var(--text-secondary)] leading-relaxed">
                {highlightLines.map((line, i) => (
                  <p key={i} className="whitespace-pre-wrap">
                    {line}
                  </p>
                ))}
              </div>
            </section>

            {/* Decisions Made Section */}
            {summary.keyDecisions.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Decisions Made
                </h3>
                <div className="space-y-2">
                  {summary.keyDecisions.map((decision, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-forest/25 bg-forest-soft px-3 py-2 text-xs text-[var(--text-primary)] flex items-start gap-2"
                    >
                      <span className="rounded bg-forest-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase text-forest shrink-0">
                        Decision
                      </span>
                      <span>{decision}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Action Items Section */}
            {summary.actionItems.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Action Items
                </h3>
                <div className="space-y-2">
                  {summary.actionItems.map((item, idx) => {
                    const done = Boolean(checkedTasks[idx]);
                    return (
                      <div
                        key={idx}
                        className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 flex items-start justify-between gap-2 text-xs"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setCheckedTasks((prev) => ({ ...prev, [idx]: !prev[idx] }))
                          }
                          className="flex items-start gap-2 text-left cursor-pointer flex-1"
                        >
                          {done ? (
                            <CheckSquare className="h-4 w-4 text-forest shrink-0 mt-0.5" />
                          ) : (
                            <Square className="h-4 w-4 text-[var(--text-muted)] shrink-0 mt-0.5" />
                          )}
                          <span
                            className={
                              done
                                ? "line-through text-[var(--text-muted)]"
                                : "text-[var(--text-primary)]"
                            }
                          >
                            {item.task}
                          </span>
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {item.assignee && (
                            <span className="rounded-full bg-[var(--accent-primary-soft)] px-2 py-0.5 text-[10px] font-medium text-primary">
                              @{item.assignee}
                            </span>
                          )}
                          {item.messageId && onJumpToMessage && (
                            <button
                              type="button"
                              onClick={() => {
                                onJumpToMessage(item.messageId!);
                                onOpenChange(false);
                              }}
                              className="inline-flex items-center gap-0.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              Jump
                              <ArrowUpRight className="h-2.5 w-2.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
