import React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CheckCircle2, Clock, Download, FileJson, Loader2 } from "lucide-react";
import {
  fetchDataExportStatus,
  requestDataExport,
  type DataExportJobDto,
} from "../../lib/auth-api";
import { formatAuthErrorMessage } from "../../lib/error-formatter";
import { useUiStore } from "../../stores/ui";
import { AuthAlertBanner } from "./auth-shell";

export const AUTH_DATA_EXPORT_QUERY_KEY = ["auth", "data-export-status"] as const;

function formatExportDate(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getStatusBadge(status: DataExportJobDto["status"]) {
  switch (status) {
    case "completed":
      return {
        label: "Ready for download",
        className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 border-emerald-500/20",
        icon: CheckCircle2,
      };
    case "processing":
      return {
        label: "Processing archive…",
        className: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border-indigo-500/20",
        icon: Loader2,
        spin: true,
      };
    case "pending":
      return {
        label: "Queued",
        className: "bg-amber-500/10 text-amber-600 dark:text-amber-300 border-amber-500/20",
        icon: Clock,
      };
    case "failed":
      return {
        label: "Export failed",
        className: "bg-red-500/10 text-red-600 dark:text-red-300 border-red-500/20",
        icon: AlertCircle,
      };
  }
}

/**
 * GDPR Account Data Export card rendered within Profile Settings.
 * Polls job status automatically while pending or processing.
 */
export function AccountDataExportCard() {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);

  const statusQuery = useQuery({
    queryKey: AUTH_DATA_EXPORT_QUERY_KEY,
    queryFn: async () => {
      try {
        const fetched = await fetchDataExportStatus();
        return {
          job: fetched,
          isExpired: fetched?.expiresAt
            ? new Date(fetched.expiresAt).getTime() <= Date.now()
            : false,
        };
      } catch (err) {
        const status =
          typeof err === "object" && err !== null && "status" in err
            ? Number((err as { status?: number }).status)
            : undefined;
        if (status === 404) {
          return { job: null, isExpired: false };
        }
        throw err;
      }
    },
    refetchInterval: (query) => {
      const status = query.state.data?.job?.status;
      return status === "pending" || status === "processing" ? 2000 : false;
    },
  });

  const exportMutation = useMutation({
    mutationFn: () => requestDataExport(),
    onSuccess: (createdJob) => {
      queryClient.setQueryData(AUTH_DATA_EXPORT_QUERY_KEY, {
        job: createdJob,
        isExpired: createdJob?.expiresAt
          ? new Date(createdJob.expiresAt).getTime() <= Date.now()
          : false,
      });
      showToast("Data export requested. Preparing your archive…");
    },
    onError: (err) => {
      const formatted = formatAuthErrorMessage(err);
      showToast(formatted.message, "error");
    },
  });

  const job = statusQuery.data?.job ?? null;
  const isInProgress = job?.status === "pending" || job?.status === "processing";
  const isExpired = statusQuery.data?.isExpired ?? false;
  const badge = job ? getStatusBadge(job.status) : null;
  const BadgeIcon = badge?.icon;

  return (
    <section
      aria-labelledby="data-export-heading"
      className="rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-hairline)] shadow-sm overflow-hidden"
    >
      <div className="px-6 py-4 border-b border-[var(--border-hairline)] flex items-center gap-3">
        <div className="h-9 w-9 rounded-lg bg-indigo-500/15 border border-indigo-500/25 flex items-center justify-center text-indigo-500 dark:text-indigo-400">
          <FileJson className="h-4 w-4" />
        </div>
        <div>
          <h2 id="data-export-heading" className="text-sm font-semibold text-[var(--text-primary)]">
            Account Data Export
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            Download a GDPR JSON archive of your profile, workspaces, and messages.
          </p>
        </div>
      </div>

      <div className="p-6 space-y-4">
        {exportMutation.isError && (
          <AuthAlertBanner
            variant="error"
            message={formatAuthErrorMessage(exportMutation.error).message}
          />
        )}

        {statusQuery.isError && (
          <AuthAlertBanner
            variant="error"
            message={formatAuthErrorMessage(statusQuery.error).message}
          />
        )}

        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
          Exports include your account metadata, workspace memberships, and authored message
          history. Requests are limited to once per hour and expire 24 hours after completion.
        </p>

        {job && badge && BadgeIcon && (
          <div
            data-testid="data-export-status-box"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium border ${badge.className}`}
              >
                <BadgeIcon className={`h-3.5 w-3.5 ${badge.spin ? "animate-spin" : ""}`} />
                <span>{badge.label}</span>
              </span>
              <span className="text-[11px] font-mono text-[var(--text-muted)]">
                Requested {formatExportDate(job.createdAt)}
              </span>
            </div>

            {job.status === "completed" && job.downloadUrl && !isExpired && (
              <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
                <span className="text-[11px] text-[var(--text-muted)]">
                  Expires {formatExportDate(job.expiresAt)}
                </span>
                <a
                  href={job.downloadUrl}
                  download={`empulz-data-export-${job.id}.json`}
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-3.5 py-2 text-xs font-semibold transition-colors shadow-sm"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download Export Archive</span>
                </a>
              </div>
            )}

            {job.status === "completed" && isExpired && (
              <p className="text-xs text-amber-600 dark:text-amber-300">
                This export link has expired. Request a new export below.
              </p>
            )}
          </div>
        )}

        {!job && !statusQuery.isLoading && (
          <p className="text-xs font-mono text-[var(--text-muted)]">
            No data export requested yet.
          </p>
        )}

        <div className="pt-1 flex justify-end">
          <button
            type="button"
            onClick={() => exportMutation.mutate()}
            disabled={exportMutation.isPending || isInProgress}
            className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 cursor-pointer"
          >
            {exportMutation.isPending || isInProgress ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            <span>Request Data Export</span>
          </button>
        </div>
      </div>
    </section>
  );
}
