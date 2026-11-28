import React, { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Loader2, ScrollText } from "lucide-react";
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
 * Paginated, filterable Workspace Audit Log viewer (Admin/Owner only).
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
    <section aria-label="Audit Logs" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ScrollText className="h-4 w-4 text-primary" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-text">Workspace Audit Logs</h2>
        </div>

        <label className="flex items-center gap-2 text-xs text-muted">
          <span>Filter action</span>
          <select
            aria-label="Filter audit logs by action"
            data-testid="audit-action-filter"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg bg-surface border border-border text-xs text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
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
          className="py-8 flex items-center justify-center gap-2 text-sm text-muted"
        >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading audit logs...</span>
        </div>
      ) : auditQuery.isError ? (
        <div role="alert" className="space-y-2 p-4 rounded-xl border border-danger/30 bg-danger/5">
          <p className="text-sm text-danger">Failed to load workspace audit logs.</p>
          <Button size="sm" variant="outline" onClick={() => auditQuery.refetch()}>
            Retry
          </Button>
        </div>
      ) : logs.length === 0 ? (
        <div className="bg-surface border border-border rounded-xl p-6 text-center text-xs text-muted">
          No audit log entries match the current filter.
        </div>
      ) : (
        <div className="bg-surface border border-border rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table
              className="w-full text-left border-collapse text-xs"
              data-testid="audit-logs-table"
            >
              <thead>
                <tr className="border-b border-border bg-background/60 text-muted uppercase tracking-wider text-[11px]">
                  <th className="py-2.5 px-3 font-semibold">Timestamp</th>
                  <th className="py-2.5 px-3 font-semibold">Actor</th>
                  <th className="py-2.5 px-3 font-semibold">Action</th>
                  <th className="py-2.5 px-3 font-semibold">Resource</th>
                  <th className="py-2.5 px-3 font-semibold">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {logs.map((entry) => {
                  const resourceLabel = entry.resourceType
                    ? entry.resourceId
                      ? `${entry.resourceType}:${entry.resourceId}`
                      : entry.resourceType
                    : "Workspace";
                  const metadataText =
                    entry.metadata && Object.keys(entry.metadata).length > 0
                      ? JSON.stringify(entry.metadata)
                      : "—";

                  return (
                    <tr key={entry.id} data-testid={`audit-row-${entry.id}`} className="align-top">
                      <td className="py-2.5 px-3 whitespace-nowrap text-muted font-mono">
                        {new Date(entry.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-text">{entry.actorName || "System"}</div>
                        {entry.actorEmail && (
                          <div className="text-[11px] text-muted font-mono">{entry.actorEmail}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <span className="inline-flex px-2 py-0.5 rounded bg-background border border-border font-mono text-[11px] text-text">
                          {entry.action}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-muted">
                        {resourceLabel}
                      </td>
                      <td className="py-2.5 px-3 text-[11px] text-muted space-y-0.5">
                        <div className="font-mono break-all">{metadataText}</div>
                        {entry.ipAddress && (
                          <div className="font-mono text-[10px]">IP: {entry.ipAddress}</div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {auditQuery.hasNextPage && (
            <div className="p-3 border-t border-border flex justify-center">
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
