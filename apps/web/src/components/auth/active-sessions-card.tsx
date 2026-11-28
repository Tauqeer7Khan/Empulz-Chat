import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Laptop, Loader2, LogOut, ShieldCheck, Smartphone, Trash2 } from "lucide-react";
import {
  fetchActiveSessions,
  revokeOtherSessions,
  revokeSession,
  type ActiveSessionDto,
} from "../../lib/auth-api";
import { formatAuthErrorMessage } from "../../lib/error-formatter";
import { useUiStore } from "../../stores/ui";

export const AUTH_SESSIONS_QUERY_KEY = ["auth", "sessions"] as const;

function describeUserAgent(userAgent: string | null): {
  label: string;
  isMobile: boolean;
} {
  if (!userAgent) {
    return { label: "Unknown browser / device", isMobile: false };
  }

  const isMobile = /Mobile|Android|iPhone|iPad/i.test(userAgent);
  const browser = /Edg\//i.test(userAgent)
    ? "Microsoft Edge"
    : /Chrome\//i.test(userAgent)
      ? "Chrome"
      : /Firefox\//i.test(userAgent)
        ? "Firefox"
        : /Safari\//i.test(userAgent)
          ? "Safari"
          : /curl\//i.test(userAgent)
            ? "curl"
            : null;

  const os = /Mac OS X|Macintosh/i.test(userAgent)
    ? "macOS"
    : /Windows/i.test(userAgent)
      ? "Windows"
      : /Linux/i.test(userAgent)
        ? "Linux"
        : /iPhone|iPad/i.test(userAgent)
          ? "iOS"
          : /Android/i.test(userAgent)
            ? "Android"
            : null;

  if (browser && os) {
    return { label: `${browser} on ${os}`, isMobile };
  }
  return { label: userAgent, isMobile };
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Security & Active Sessions card rendered within Profile Settings.
 */
export function ActiveSessionsCard() {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);

  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmingOther, setConfirmingOther] = useState(false);

  const sessionsQuery = useQuery({
    queryKey: AUTH_SESSIONS_QUERY_KEY,
    queryFn: fetchActiveSessions,
  });

  const revokeOneMutation = useMutation({
    mutationFn: (sessionId: string) => revokeSession(sessionId),
    onMutate: (sessionId) => {
      setRevokingId(sessionId);
    },
    onSuccess: async (data) => {
      await queryClient.invalidateQueries({ queryKey: AUTH_SESSIONS_QUERY_KEY });
      showToast(data.message || "Session revoked successfully");
    },
    onError: (err) => {
      showToast(formatAuthErrorMessage(err).message, "error");
    },
    onSettled: () => {
      setRevokingId(null);
    },
  });

  const revokeOthersMutation = useMutation({
    mutationFn: () => revokeOtherSessions(),
    onSuccess: async (data) => {
      setConfirmingOther(false);
      await queryClient.invalidateQueries({ queryKey: AUTH_SESSIONS_QUERY_KEY });
      showToast(data.message || "All other sessions revoked");
    },
    onError: (err) => {
      showToast(formatAuthErrorMessage(err).message, "error");
    },
  });

  const sessions: ActiveSessionDto[] = sessionsQuery.data ?? [];
  const otherSessionsCount = sessions.filter((s) => !s.isCurrent).length;

  return (
    <section
      aria-labelledby="active-sessions-heading"
      className="bg-surface border border-border rounded-xl p-6 space-y-4 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 p-2 rounded-lg bg-primary/10 text-primary">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h2 id="active-sessions-heading" className="text-base font-semibold text-text">
              Active Sessions
            </h2>
            <p className="text-xs text-muted">
              Devices currently signed into your account. Revoke any session you do not recognize.
            </p>
          </div>
        </div>

        {otherSessionsCount > 0 && !confirmingOther && (
          <button
            type="button"
            onClick={() => setConfirmingOther(true)}
            disabled={revokeOthersMutation.isPending}
            className="px-3 py-1.5 rounded-lg border border-danger/40 text-danger hover:bg-danger/10 text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Sign out of all other sessions</span>
          </button>
        )}
      </div>

      {confirmingOther && (
        <div
          role="alertdialog"
          aria-label="Confirm revoking all other sessions"
          className="p-3.5 rounded-lg border border-danger/30 bg-danger/5 flex flex-wrap items-center justify-between gap-3"
        >
          <p className="text-xs text-text font-medium">
            Sign out of {otherSessionsCount} other active{" "}
            {otherSessionsCount === 1 ? "session" : "sessions"}? Your current session will stay
            signed in.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmingOther(false)}
              disabled={revokeOthersMutation.isPending}
              className="px-2.5 py-1.5 rounded-md border border-border text-xs font-medium text-text hover:bg-background transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => revokeOthersMutation.mutate()}
              disabled={revokeOthersMutation.isPending}
              className="px-2.5 py-1.5 rounded-md bg-danger text-white hover:bg-danger/90 text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {revokeOthersMutation.isPending && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              <span>Confirm Sign Out</span>
            </button>
          </div>
        </div>
      )}

      {sessionsQuery.isLoading ? (
        <div className="py-6 flex items-center justify-center gap-2 text-xs text-muted">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading active sessions...</span>
        </div>
      ) : sessionsQuery.isError ? (
        <div
          role="alert"
          className="p-3 rounded-lg bg-danger/10 border border-danger/30 text-danger text-xs flex items-center justify-between gap-2"
        >
          <span>{formatAuthErrorMessage(sessionsQuery.error).message}</span>
          <button
            type="button"
            onClick={() => sessionsQuery.refetch()}
            className="underline font-semibold cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : sessions.length === 0 ? (
        <p className="text-xs text-muted py-4 text-center">No active sessions found.</p>
      ) : (
        <ul className="divide-y divide-border" data-testid="active-sessions-list">
          {sessions.map((session) => {
            const { label, isMobile } = describeUserAgent(session.userAgent);
            const DeviceIcon = isMobile ? Smartphone : Laptop;
            const isRevokingThis = revokingId === session.id && revokeOneMutation.isPending;

            return (
              <li
                key={session.id}
                data-testid={`session-item-${session.id}`}
                className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3"
              >
                <div className="flex items-start gap-3 min-w-0">
                  <div className="mt-0.5 p-2 rounded-lg bg-background border border-border text-muted shrink-0">
                    <DeviceIcon className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="text-sm font-medium text-text truncate"
                        title={session.userAgent ?? undefined}
                      >
                        {label}
                      </span>
                      {session.isCurrent && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                          Current Session
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted font-mono">
                      IP: {session.ipAddress || "Unknown"} · Last active{" "}
                      {formatTimestamp(session.lastActiveAt)}
                    </p>
                    <p className="text-[11px] text-muted">
                      Signed in {formatTimestamp(session.createdAt)}
                    </p>
                  </div>
                </div>

                {!session.isCurrent && (
                  <button
                    type="button"
                    onClick={() => revokeOneMutation.mutate(session.id)}
                    disabled={isRevokingThis || revokeOthersMutation.isPending}
                    aria-label={`Revoke session ${label}`}
                    className="px-2.5 py-1.5 rounded-lg border border-border text-xs font-medium text-text hover:text-danger hover:border-danger/40 hover:bg-danger/5 transition-colors flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    {isRevokingThis ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Revoke</span>
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
