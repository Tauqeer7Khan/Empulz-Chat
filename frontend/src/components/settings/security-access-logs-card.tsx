import { useEffect, useState } from "react";
import { Laptop, Loader2, LogOut, ShieldCheck } from "lucide-react";
import { ShowAllButton } from "./show-all-button";
import { apiClient } from "../../lib/api-client";

interface ActiveSessionItem {
  id: string;
  createdAt: string;
  lastActiveAt: string;
  isCurrentSession: boolean;
  userAgent: string | null;
  deviceSummary: string;
  ipAddress: string | null;
}

interface AccessLogItem {
  id: string;
  action: string;
  ipAddress: string | null;
  userAgent: string | null;
  deviceSummary: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

interface AccessLogsResponse {
  items: AccessLogItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

function formatEventLabel(action: string): string {
  switch (action) {
    case "auth.login":
      return "Login";
    case "auth.login_failed":
      return "Failed Login";
    case "auth.signup":
      return "Account Created";
    case "auth.mfa_verified":
    case "auth.mfa_enabled":
      return "2FA Verification";
    case "auth.passkey_verified":
    case "auth.passkey_registered":
      return "Passkey";
    case "auth.password_changed":
    case "auth.password_reset":
    case "auth.password_reset_completed":
      return "Password Change";
    case "auth.session_revoked":
    case "auth.sessions_other_revoked":
      return "Session Revoked";
    default:
      return action.replace(/^auth\./, "").replace(/_/g, " ");
  }
}

function isFailedEvent(log: AccessLogItem): boolean {
  if (log.action.includes("failed")) return true;
  if (log.metadata?.success === false || log.metadata?.status === "failed") return true;
  return false;
}

export function SecurityAccessLogsCard() {
  const [showAll, setShowAll] = useState(false);
  const [sessions, setSessions] = useState<ActiveSessionItem[]>([]);
  const [logs, setLogs] = useState<AccessLogItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [sessRes, logsRes] = await Promise.all([
          apiClient<{ sessions: ActiveSessionItem[] }>("/users/me/sessions"),
          apiClient<AccessLogsResponse>("/users/me/access-logs?limit=20"),
        ]);
        if (cancelled) return;
        setSessions(Array.isArray(sessRes?.sessions) ? sessRes.sessions : []);
        setLogs(Array.isArray(logsRes?.items) ? logsRes.items : []);
        setNextCursor(logsRes?.nextCursor ?? null);
        setHasMore(Boolean(logsRes?.hasMore));
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load security access logs");
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRevokeSession = async (sessionId: string) => {
    setError(null);
    setRevokingId(sessionId);
    try {
      await apiClient<{ ok: boolean }>(`/users/me/sessions/${sessionId}`, {
        method: "DELETE",
      });
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke session");
    } finally {
      setRevokingId(null);
    }
  };

  const handleRevokeOthers = async () => {
    setError(null);
    setRevokingOthers(true);
    try {
      await apiClient<{ ok: boolean; revokedCount: number }>("/users/me/sessions/revoke-others", {
        method: "POST",
      });
      setSessions((prev) => prev.filter((s) => s.isCurrentSession));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to sign out other sessions");
    } finally {
      setRevokingOthers(false);
    }
  };

  const handleLoadMore = async () => {
    if (!nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const res = await apiClient<AccessLogsResponse>(
        `/users/me/access-logs?limit=20&cursor=${encodeURIComponent(nextCursor)}`,
      );
      setLogs((prev) => [...prev, ...res.items]);
      setNextCursor(res.nextCursor);
      setHasMore(res.hasMore);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load more access logs");
    } finally {
      setIsLoadingMore(false);
    }
  };

  const otherSessionsCount = sessions.filter((s) => !s.isCurrentSession).length;
  const thisSession = sessions.find((s) => s.isCurrentSession) ?? sessions[0];
  const shownSessions = showAll || !thisSession ? sessions : [thisSession];

  return (
    <section className="bg-surface border border-[var(--border-hairline)] rounded-[var(--radius-card)] p-4 sm:p-6 space-y-6 shadow-sm">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)] flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
            <span>Security Access Log &amp; Sessions</span>
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            Inspect recent sign-in activity and revoke active devices.
          </p>
        </div>

        {otherSessionsCount > 0 && (
          <button
            type="button"
            disabled={revokingOthers}
            onClick={() => void handleRevokeOthers()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-danger/35 bg-[var(--status-danger-soft)] hover:opacity-90 text-danger text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer shrink-0"
          >
            {revokingOthers ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LogOut className="h-3.5 w-3.5" />
            )}
            <span>Sign out all other sessions</span>
          </button>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 rounded-lg bg-[var(--status-danger-soft)] border border-danger/30 text-danger text-xs"
        >
          {error}
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] py-4">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Loading security logs and sessions...</span>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Active Sessions Section */}
          <div className="min-w-0 space-y-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Active Sessions ({sessions.length})
            </h3>
            <div className="divide-y divide-[var(--border-hairline)] border border-[var(--border-hairline)] rounded-lg max-h-80 overflow-y-auto">
              {sessions.length === 0 ? (
                <div className="p-3 text-xs text-[var(--text-muted)]">
                  No active sessions found.
                </div>
              ) : (
                shownSessions.map((s) => (
                  <div
                    key={s.id}
                    className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 px-3.5 py-2.5 bg-[var(--bg-canvas)]/50"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Laptop className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                            {s.deviceSummary}
                          </span>
                          {s.isCurrentSession && (
                            <span className="px-2 py-0.5 rounded-full bg-forest-soft border border-forest/30 text-forest text-[10px] font-semibold shrink-0">
                              This Device
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] truncate">
                          {s.ipAddress ?? "Unknown IP"} • Last active{" "}
                          {new Date(s.lastActiveAt).toLocaleString()}
                        </div>
                      </div>
                    </div>

                    {!s.isCurrentSession && (
                      <button
                        type="button"
                        disabled={revokingId === s.id}
                        onClick={() => void handleRevokeSession(s.id)}
                        className="px-2.5 py-1 rounded border border-[var(--border-hairline)] bg-[var(--bg-elevated)] hover:bg-[var(--status-danger-soft)] hover:text-danger text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer shrink-0"
                      >
                        {revokingId === s.id ? "Revoking..." : "Revoke"}
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
            {sessions.length > 1 && (
              <ShowAllButton
                isOpen={showAll}
                onToggle={() => setShowAll((v) => !v)}
                label={`Show all ${sessions.length} sessions`}
              />
            )}
          </div>

          {/* Recent Security Activity Table */}
          <div className="min-w-0 space-y-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Recent Security Activity
            </h3>
            <div className="max-h-80 overflow-auto border border-[var(--border-hairline)] rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0">
                  <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    <th className="py-2 px-3">Event</th>
                    <th className="py-2 px-3">Device / Browser</th>
                    <th className="py-2 px-3">IP Address</th>
                    <th className="py-2 px-3">Date &amp; Time</th>
                    <th className="py-2 px-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {logs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-4 px-3 text-center text-[var(--text-muted)]">
                        No recent security events recorded.
                      </td>
                    </tr>
                  ) : (
                    logs.map((log) => {
                      const failed = isFailedEvent(log);
                      return (
                        <tr key={log.id} className="hover:bg-[var(--bg-hover)]/50">
                          <td className="py-2 px-3 font-medium text-[var(--text-primary)] whitespace-nowrap">
                            {formatEventLabel(log.action)}
                          </td>
                          <td className="py-2 px-3 text-[var(--text-secondary)]">
                            {log.deviceSummary}
                          </td>
                          <td className="py-2 px-3 font-mono text-[11px] text-[var(--text-muted)]">
                            {log.ipAddress ?? "—"}
                          </td>
                          <td className="py-2 px-3 text-[var(--text-muted)] whitespace-nowrap">
                            {new Date(log.createdAt).toLocaleString()}
                          </td>
                          <td className="py-2 px-3 whitespace-nowrap">
                            {failed ? (
                              <span className="inline-flex px-2 py-0.5 rounded-full bg-[var(--status-danger-soft)] border border-danger/30 text-danger text-[10.5px] font-semibold">
                                Failed
                              </span>
                            ) : (
                              <span className="inline-flex px-2 py-0.5 rounded-full bg-forest-soft border border-forest/30 text-forest text-[10.5px] font-semibold">
                                Success
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {hasMore && (
              <div className="flex justify-center pt-1">
                <button
                  type="button"
                  disabled={isLoadingMore}
                  onClick={() => void handleLoadMore()}
                  className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
                >
                  {isLoadingMore ? "Loading..." : "Load more"}
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
