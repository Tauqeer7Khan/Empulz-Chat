import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Loader2, Plus, X } from "lucide-react";
import {
  createKeywordAlert,
  deleteKeywordAlert,
  keywordAlertKeys,
  listKeywordAlerts,
} from "../../lib/keyword-alerts-api";
import { getLastWorkspaceId, listWorkspaces, workspaceKeys } from "../../lib/workspace-api";
import { useUiStore } from "../../stores/ui";

interface NotificationSettingsCardProps {
  workspaceId?: string;
}

export function NotificationSettingsCard({
  workspaceId: propWorkspaceId,
}: NotificationSettingsCardProps) {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);

  const [inputValue, setInputValue] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | undefined>(
    propWorkspaceId,
  );

  const workspacesQuery = useQuery({
    queryKey: workspaceKeys.all,
    queryFn: listWorkspaces,
    enabled: !propWorkspaceId,
    retry: false,
  });

  const resolvedWorkspaceId = useMemo(() => {
    if (propWorkspaceId) return propWorkspaceId;
    if (selectedWorkspaceId) return selectedWorkspaceId;
    const list = workspacesQuery.data ?? [];
    const lastId = getLastWorkspaceId();
    if (lastId && list.some((w) => w.id === lastId)) return lastId;
    return list[0]?.id;
  }, [propWorkspaceId, selectedWorkspaceId, workspacesQuery.data]);

  const alertsQuery = useQuery({
    queryKey: keywordAlertKeys.list(resolvedWorkspaceId ?? "none"),
    queryFn: () => listKeywordAlerts(resolvedWorkspaceId!),
    enabled: Boolean(resolvedWorkspaceId),
    retry: false,
  });

  const alerts = alertsQuery.data ?? [];

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputValue.trim();
    if (!trimmed || !resolvedWorkspaceId || isSubmitting) return;

    setIsSubmitting(true);
    try {
      await createKeywordAlert(resolvedWorkspaceId, trimmed);
      setInputValue("");
      await queryClient.invalidateQueries({
        queryKey: keywordAlertKeys.list(resolvedWorkspaceId),
      });
      showToast(`Keyword alert "${trimmed}" added.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to add keyword alert", "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (id: string, keyword: string) => {
    if (!resolvedWorkspaceId || deletingId) return;
    setDeletingId(id);
    try {
      await deleteKeywordAlert(resolvedWorkspaceId, id);
      await queryClient.invalidateQueries({
        queryKey: keywordAlertKeys.list(resolvedWorkspaceId),
      });
      showToast(`Removed keyword "${keyword}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to remove keyword", "error");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section
      aria-labelledby="keyword-alerts-heading"
      className="rounded-[var(--radius-card)] bg-surface border border-[var(--border-hairline)] shadow-sm overflow-hidden"
    >
      <div className="px-4 sm:px-6 py-4 border-b border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-[var(--status-warning-soft)] border border-warning/20 flex items-center justify-center text-warning">
            <BellRing className="h-4 w-4" />
          </div>
          <div>
            <h2
              id="keyword-alerts-heading"
              className="font-display text-[17px] font-semibold text-[var(--text-primary)]"
            >
              Keyword Highlight Alerts
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Get real-time notifications and feed highlights when specific words are posted.
            </p>
          </div>
        </div>

        {!propWorkspaceId && (workspacesQuery.data?.length ?? 0) > 1 && (
          <select
            aria-label="Workspace for keyword alerts"
            value={resolvedWorkspaceId ?? ""}
            onChange={(e) => setSelectedWorkspaceId(e.target.value)}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs text-[var(--text-primary)]"
          >
            {workspacesQuery.data!.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="p-4 sm:p-6 space-y-4">
        <form onSubmit={handleAdd} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={inputValue}
            maxLength={50}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder="Add keyword (e.g. urgent, deploy, security, p0)"
            aria-label="Keyword alert input"
            disabled={!resolvedWorkspaceId || isSubmitting}
            className="flex-1 px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-focus-ring"
          />
          <button
            type="submit"
            disabled={!resolvedWorkspaceId || !inputValue.trim() || isSubmitting}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground text-xs font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
          >
            {isSubmitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            <span>Add Keyword</span>
          </button>
        </form>

        {alertsQuery.isLoading ? (
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>Loading keyword alerts...</span>
          </div>
        ) : alerts.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">
            No keyword alerts configured for this workspace yet.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2" data-testid="keyword-alerts-chips">
            {alerts.map((alert) => (
              <span
                key={alert.id}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--status-warning-soft)] border border-warning/30 text-warning text-xs font-medium"
              >
                <span>{alert.keyword}</span>
                <button
                  type="button"
                  onClick={() => void handleDelete(alert.id, alert.keyword)}
                  disabled={deletingId === alert.id}
                  aria-label={`Remove keyword ${alert.keyword}`}
                  className="hover:text-danger transition-colors cursor-pointer disabled:opacity-50"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
