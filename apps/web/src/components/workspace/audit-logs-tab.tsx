import React, { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Loader2, ScrollText, Shield } from "lucide-react";
import { Button } from "../ui/button";
import { listWorkspaceAuditLogs } from "../../lib/workspace-api";

const WORKSPACE_AUDIT_ACTIONS = [
  "workspace.created",
  "invite.created",
  "invite.revoked",
  "invite.redeemed",
  "member.removed",
  "member.left",
  "member.role_changed",
  "channel.created",
  "channel.updated",
  "channel.archived",
  "channel.unarchived",
  "channel.joined",
  "channel.left",
  "channel.member_added",
  "message.deleted",
  "integration.github.connected",
  "integration.github.disconnected",
  "integration.google_calendar.connected",
  "integration.google_calendar.disconnected",
] as const;

interface AuditLogsTabProps {
  workspaceId: string;
}

/**
 * Keyset-paginated, filterable Workspace Audit Log viewer (Admin/Owner only).
 */
export function AuditLogsTab({ workspaceId }: AuditLogsTabProps) {
  const [actionFilter, setActionFilter] = useState("");

  const auditQuery = useInfiniteQuery({
    queryKey: ["workspaces", workspaceId, "audit-logs", actionFilter] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      listWorkspaceAuditLogs(workspaceId, {
        limit: 50,
        before: pageParam,
        action: actionFilter || undefined,
      }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: Boolean(workspaceId),
    retry: false,
  });

  const logs = auditQuery.data?.pages.flatMap((page) => page.auditLogs) ?? [];

  return (
    <section
      aria-label="Audit Logs"
      className="rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-hairline)] overflow-hidden shadow-sm"
    >
      <div className="p-5 border-b border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-[var(--text-primary)] flex items-center gap-2">
            <Shield className="h-4 w-4 text-emerald-500 dark:text-emerald-400" aria-hidden="true" />
            <span>Workspace Audit Logs</span>
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            Keyset-paginated cryptographic event ledger for compliance and incident forensics.
          </p>
        </div>

        <label className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
          <span className="font-mono uppercase text-[11px]">Filter action</span>
          <select
            aria-label="Filter audit logs by action"
            data-testid="audit-action-filter"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-xs text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <option value="">All actions</option>
            {WORKSPACE_AUDIT_ACTIONS.map((action) => (
              <option key={action} value={action}>
                {action}
              </option>
            ))}
          </select>
        </label>
      </div>

      {auditQuery.isLoading ? (
        <div
          role="status"
          className="py-10 flex items-center justify-center gap-2 text-sm text-[var(--text-muted)]"
        >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading audit logs...</span>
        </div>
      ) : auditQuery.isError ? (
        <div
          role="alert"
          className="m-4 space-y-2 p-4 rounded-xl border border-rose-500/30 bg-rose-500/10"
        >
          <p className="text-sm text-rose-600 dark:text-rose-300">
            Failed to load workspace audit logs.
          </p>
          <Button size="sm" variant="outline" onClick={() => auditQuery.refetch()}>
            Retry
          </Button>
        </div>
      ) : logs.length === 0 ? (
        <div className="p-8 text-center text-xs text-[var(--text-muted)] flex flex-col items-center gap-2">
          <ScrollText className="h-5 w-5 text-[var(--text-muted)]" aria-hidden="true" />
          <span>No audit log entries match the current filter.</span>
        </div>
      ) : (
        <div>
          <div className="overflow-x-auto">
            <table
              className="w-full min-w-[680px] text-left border-collapse text-[12.5px]"
              data-testid="audit-logs-table"
            >
              <thead>
                <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] font-mono text-[11px] uppercase text-[var(--text-muted)]">
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-4">Actor</th>
                  <th className="py-3 px-4">Action</th>
                  <th className="py-3 px-4">Resource</th>
                  <th className="py-3 px-4">Metadata &amp; IP</th>
                  <th className="py-3 px-4">Event Hash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)] font-mono">
                {logs.map((entry) => {
                  const resourceLabel = entry.resourceType
                    ? entry.resourceId
                      ? `${entry.resourceType}:${entry.resourceId}`
                      : entry.resourceType
                    : "Workspace";
                  const hasMetadata = entry.metadata && Object.keys(entry.metadata).length > 0;
                  const metadataText = hasMetadata ? JSON.stringify(entry.metadata, null, 2) : "—";
                  const shortDigest = `sha256:${entry.id.replace(/-/g, "").slice(0, 12)}`;

                  return (
                    <tr
                      key={entry.id}
                      data-testid={`audit-row-${entry.id}`}
                      className="align-top hover:bg-[var(--bg-hover)]"
                    >
                      <td className="py-3 px-4 whitespace-nowrap text-[11.5px] text-[var(--text-muted)] tabular-nums">
                        {new Date(entry.createdAt).toLocaleString()}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-sans font-medium text-[var(--text-primary)]">
                          {entry.actorName || "System"}
                        </div>
                        {entry.actorEmail && (
                          <div className="text-[11px] text-[var(--text-muted)]">
                            {entry.actorEmail}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <span className="inline-flex px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-600 dark:text-indigo-300 text-[11px]">
                          {entry.action}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-[11px] text-[var(--text-secondary)]">
                        {resourceLabel}
                      </td>
                      <td className="py-3 px-4 text-[11px] text-[var(--text-muted)] space-y-1 max-w-xs">
                        {hasMetadata ? (
                          <details className="group">
                            <summary className="cursor-pointer text-indigo-500 dark:text-indigo-300 hover:underline list-none">
                              {Object.keys(entry.metadata).join(", ")} JSON
                            </summary>
                            <pre className="mt-1 p-2 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[10.5px] whitespace-pre-wrap break-all">
                              {metadataText}
                            </pre>
                          </details>
                        ) : (
                          <span>—</span>
                        )}
                        {entry.ipAddress && (
                          <div className="text-[10.5px] text-[var(--text-muted)]">
                            IP: {entry.ipAddress}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-[11px] text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                        {shortDigest}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {auditQuery.hasNextPage && (
            <div className="p-3 border-t border-[var(--border-hairline)] flex justify-center">
              <Button
                size="sm"
                variant="outline"
                disabled={auditQuery.isFetchingNextPage}
                onClick={() => auditQuery.fetchNextPage()}
                className="gap-1.5 text-xs"
              >
                {auditQuery.isFetchingNextPage && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                )}
                Load More
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
