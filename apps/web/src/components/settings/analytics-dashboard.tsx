import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, FileUp, Hash, MessageSquare, RefreshCw, Users } from "lucide-react";
import {
  analyticsKeys,
  getAnalyticsOverview,
  refreshAnalytics,
  type AnalyticsRangeDays,
} from "../../lib/analytics-api";
import { Button } from "../ui/button";

export interface AnalyticsDashboardProps {
  workspaceId: string;
}

const RANGE_OPTIONS: Array<{ value: AnalyticsRangeDays; label: string }> = [
  { value: 7, label: "Last 7 days" },
  { value: 14, label: "Last 14 days" },
  { value: 30, label: "Last 30 days" },
];

export function AnalyticsDashboard({ workspaceId }: AnalyticsDashboardProps) {
  const queryClient = useQueryClient();
  const [days, setDays] = useState<AnalyticsRangeDays>(14);

  const overviewQuery = useQuery({
    queryKey: analyticsKeys.overview(workspaceId, days),
    queryFn: () => getAnalyticsOverview(workspaceId, days),
    enabled: Boolean(workspaceId),
  });

  const refreshMutation = useMutation({
    mutationFn: () => refreshAnalytics(workspaceId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["workspace", workspaceId, "analytics"],
      });
    },
  });

  const data = overviewQuery.data;
  const timeSeries = data?.timeSeries ?? [];
  const topChannels = data?.topChannels ?? [];
  const summary = data?.summary ?? {
    totalMessages: 0,
    activeUsersAvg: 0,
    filesShared: 0,
    activeChannelsCount: 0,
  };

  const publicTotal = timeSeries.reduce((acc, p) => acc + p.publicMessages, 0);
  const privateDmTotal = timeSeries.reduce((acc, p) => acc + p.privateMessages + p.dmMessages, 0);
  const maxMessages = Math.max(1, ...timeSeries.map((p) => p.totalMessages));
  const maxActiveUsers = Math.max(1, ...timeSeries.map((p) => p.activeUsers));

  return (
    <section aria-label="Workspace analytics" className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-primary" aria-hidden="true" />
            <h2 className="font-display text-[18px] font-semibold text-[var(--text-primary)]">
              Workspace Analytics
            </h2>
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            Daily engagement, message volume, file sharing, and top channels.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label="Analytics time range"
            value={days}
            onChange={(e) => setDays(Number(e.target.value) as AnalyticsRangeDays)}
            className="px-3 py-1.5 rounded-lg bg-surface border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            {RANGE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <Button
            size="sm"
            variant="secondary"
            disabled={refreshMutation.isPending}
            onClick={() => refreshMutation.mutate()}
            className="gap-1.5"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshMutation.isPending ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh Data
          </Button>
        </div>
      </div>

      {/* Summary Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-surface shadow-sm space-y-1.5">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>Total Messages</span>
            <MessageSquare className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          </div>
          <div className="text-2xl font-bold text-[var(--text-primary)]">
            {summary.totalMessages.toLocaleString()}
          </div>
          <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[10.5px] font-mono text-[var(--text-secondary)]">
            <span>{publicTotal} public</span>
            <span>·</span>
            <span>{privateDmTotal} priv/DM</span>
          </div>
        </div>

        <div className="p-4 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-surface shadow-sm space-y-1.5">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>Daily Active Members</span>
            <Users className="h-3.5 w-3.5 text-forest" aria-hidden="true" />
          </div>
          <div className="text-2xl font-bold text-[var(--text-primary)]">
            {summary.activeUsersAvg}
          </div>
          <p className="text-[11px] text-[var(--text-muted)]">Avg per day over {days}d</p>
        </div>

        <div className="p-4 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-surface shadow-sm space-y-1.5">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>Files Shared</span>
            <FileUp className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
          </div>
          <div className="text-2xl font-bold text-[var(--text-primary)]">
            {summary.filesShared.toLocaleString()}
          </div>
          <p className="text-[11px] text-[var(--text-muted)]">Attachments uploaded</p>
        </div>

        <div className="p-4 rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-surface shadow-sm space-y-1.5">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>Active Channels</span>
            <Hash className="h-3.5 w-3.5 text-info" aria-hidden="true" />
          </div>
          <div className="text-2xl font-bold text-[var(--text-primary)]">
            {summary.activeChannelsCount.toLocaleString()}
          </div>
          <p className="text-[11px] text-[var(--text-muted)]">Non-archived channels</p>
        </div>
      </div>

      {/* Activity Visualizer */}
      <div className="rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-surface shadow-sm p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">Daily Activity Trend</h3>
          <div className="flex items-center gap-4 text-[11px] text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-primary inline-block" />
              Messages
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-forest inline-block" />
              Active Users
            </span>
          </div>
        </div>

        {overviewQuery.isLoading ? (
          <div className="h-44 flex items-center justify-center text-xs text-[var(--text-muted)]">
            Loading analytics...
          </div>
        ) : timeSeries.length === 0 ? (
          <div className="h-44 flex flex-col items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
            <p>No daily rollup snapshots yet for this period.</p>
            <Button
              size="sm"
              variant="secondary"
              disabled={refreshMutation.isPending}
              onClick={() => refreshMutation.mutate()}
            >
              Compute Today&apos;s Rollup
            </Button>
          </div>
        ) : (
          <div className="space-y-2">
            <div
              className="h-44 flex items-end gap-1.5 pt-4 border-b border-[var(--border-hairline)]"
              role="img"
              aria-label="Daily messages and active users bar chart"
            >
              {timeSeries.map((pt) => {
                const msgHeightPct = Math.max(
                  4,
                  Math.round((pt.totalMessages / maxMessages) * 100),
                );
                const userHeightPct = Math.max(
                  6,
                  Math.round((pt.activeUsers / maxActiveUsers) * 100),
                );
                return (
                  <div
                    key={pt.date}
                    title={`${pt.date}: ${pt.totalMessages} messages, ${pt.activeUsers} active users`}
                    className="flex-1 h-full flex flex-col items-center justify-end gap-1 group min-w-[10px]"
                  >
                    <div className="w-full h-full flex items-end justify-center gap-0.5">
                      <div
                        style={{ height: `${msgHeightPct}%` }}
                        className="w-2/3 max-w-[18px] rounded-t bg-primary/85 group-hover:bg-primary transition-all"
                      />
                      <div
                        style={{ height: `${userHeightPct}%` }}
                        className="w-1/3 max-w-[8px] rounded-t bg-forest/85 group-hover:bg-forest transition-all"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex items-center justify-between text-[10.5px] font-mono text-[var(--text-muted)]">
              <span>{timeSeries[0]?.date}</span>
              <span>{timeSeries[timeSeries.length - 1]?.date}</span>
            </div>
          </div>
        )}
      </div>

      {/* Top Channels Table */}
      <div className="rounded-[var(--radius-card)] border border-[var(--border-hairline)] bg-surface shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[var(--border-hairline)]">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">Top Channels</h3>
        </div>
        {topChannels.length === 0 ? (
          <div className="p-5 text-xs text-[var(--text-muted)]">
            No channel activity recorded in this period.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[11px] font-mono uppercase text-[var(--text-muted)]">
                  <th className="py-2.5 px-4">Rank</th>
                  <th className="py-2.5 px-4">Channel</th>
                  <th className="py-2.5 px-4 text-right">Messages</th>
                  <th className="py-2.5 px-4 text-right">Share</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {topChannels.map((ch, idx) => {
                  const sharePct =
                    summary.totalMessages > 0
                      ? Math.round((ch.messageCount / summary.totalMessages) * 1000) / 10
                      : 0;
                  return (
                    <tr key={ch.channelId} className="hover:bg-[var(--bg-hover)]">
                      <td className="py-2.5 px-4 font-mono text-xs text-[var(--text-muted)]">
                        #{idx + 1}
                      </td>
                      <td className="py-2.5 px-4 font-medium text-[var(--text-primary)]">
                        #{ch.name}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs text-[var(--text-primary)]">
                        {ch.messageCount.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs text-[var(--text-secondary)]">
                        {sharePct}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
