import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Calendar, CheckCircle2, Loader2, RefreshCw, Unlink } from "lucide-react";
import type { UpdateCalendarPreferencesInput } from "@empulz/shared";
import {
  disconnectCalendar,
  getCalendarStatus,
  getGoogleAuthUrl,
  triggerCalendarSync,
  updateCalendarPreferences,
} from "../../lib/calendar-api";
import { useUiStore } from "../../stores/ui";

export const CALENDAR_STATUS_QUERY_KEY = ["integrations", "google", "status"] as const;

function GoogleLogoIcon() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

export function GoogleCalendarSettings() {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);

  const [isConnecting, setIsConnecting] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [reconnectRequired, setReconnectRequired] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [isSavingPrefs, setIsSavingPrefs] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const googleResult = params.get("google");
    if (googleResult !== "success" && googleResult !== "error") return;

    if (googleResult === "success") {
      showToast("Google Calendar connected successfully.");
      void queryClient.invalidateQueries({ queryKey: CALENDAR_STATUS_QUERY_KEY });
    } else {
      showToast("Google Calendar connection failed. Please try again.", "error");
    }

    params.delete("google");
    params.delete("tab");
    const nextSearch = params.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", nextUrl);
  }, [queryClient, showToast]);

  const statusQuery = useQuery({
    queryKey: CALENDAR_STATUS_QUERY_KEY,
    queryFn: getCalendarStatus,
    retry: false,
  });

  const status = statusQuery.data;

  const handleConnect = async () => {
    setIsConnecting(true);
    try {
      const authUrl = await getGoogleAuthUrl();
      window.location.assign(authUrl);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Could not start Google Calendar connection",
        "error",
      );
      setIsConnecting(false);
    }
  };

  const handleSyncNow = async () => {
    setIsSyncing(true);
    try {
      const res = await triggerCalendarSync();
      setReconnectRequired(false);
      await queryClient.invalidateQueries({ queryKey: CALENDAR_STATUS_QUERY_KEY });
      const count = typeof res.syncedEventsCount === "number" ? res.syncedEventsCount : 0;
      showToast(`Synced ${count} calendar events.`);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === "GOOGLE_RECONNECT_REQUIRED") {
        setReconnectRequired(true);
      }
      showToast(err instanceof Error ? err.message : "Failed to sync calendar", "error");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleDisconnect = async () => {
    setIsDisconnecting(true);
    try {
      await disconnectCalendar();
      await queryClient.invalidateQueries({ queryKey: CALENDAR_STATUS_QUERY_KEY });
      showToast("Google Calendar disconnected.");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to disconnect", "error");
    } finally {
      setIsDisconnecting(false);
    }
  };

  const handlePreferenceUpdate = async (patch: UpdateCalendarPreferencesInput) => {
    setIsSavingPrefs(true);
    try {
      const updated = await updateCalendarPreferences(patch);
      queryClient.setQueryData(CALENDAR_STATUS_QUERY_KEY, updated);
      showToast("Calendar preferences updated.");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to update preferences", "error");
    } finally {
      setIsSavingPrefs(false);
    }
  };

  return (
    <section
      aria-labelledby="google-calendar-settings-heading"
      className="rounded-[var(--radius-card)] bg-surface border border-[var(--border-hairline)] shadow-sm overflow-hidden"
    >
      <div className="px-4 sm:px-6 py-4 border-b border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 shrink-0 rounded-lg bg-[var(--accent-primary-soft)] border border-primary/20 flex items-center justify-center text-primary">
            <Calendar className="h-4 w-4" />
          </div>
          <div>
            <h2
              id="google-calendar-settings-heading"
              className="font-display text-[17px] font-semibold text-[var(--text-primary)]"
            >
              Google Calendar
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Sync upcoming meetings, early reminders, and daily schedule previews.
            </p>
          </div>
        </div>
        {status?.connected && (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-forest-soft text-forest text-[11px] font-medium">
            <CheckCircle2 className="h-3 w-3" />
            Connected
          </span>
        )}
      </div>

      <div className="p-4 sm:p-6 space-y-5">
        {statusQuery.isLoading ? (
          <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading calendar connection...</span>
          </div>
        ) : !status?.connected ? (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="text-xs text-[var(--text-secondary)]">
              Connect your Google account to receive meeting reminders and join links directly in
              Empulz.
            </p>
            <button
              type="button"
              disabled={isConnecting}
              onClick={() => void handleConnect()}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-0 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text-primary)] shadow-xs transition-colors cursor-pointer disabled:opacity-50"
            >
              {isConnecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <GoogleLogoIcon />}
              <span>Connect Google Calendar</span>
            </button>
          </div>
        ) : (
          <>
            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs space-y-0.5">
                <p className="font-semibold text-[var(--text-primary)]">{status.googleEmail}</p>
                <p className="text-[var(--text-secondary)]">
                  Last synced:{" "}
                  {status.lastSyncedAt
                    ? new Date(status.lastSyncedAt).toLocaleString()
                    : "Not synced yet"}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {reconnectRequired && (
                  <button
                    type="button"
                    disabled={isConnecting}
                    onClick={() => void handleConnect()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-medium hover:opacity-95 cursor-pointer disabled:opacity-50"
                  >
                    <span>Reconnect</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={isSyncing}
                  onClick={() => void handleSyncNow()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? "animate-spin" : ""}`} />
                  <span>Sync Now</span>
                </button>
                <button
                  type="button"
                  disabled={isDisconnecting}
                  onClick={() => void handleDisconnect()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-danger/30 bg-[var(--status-danger-soft)] hover:opacity-90 text-xs font-medium text-danger cursor-pointer disabled:opacity-50"
                >
                  <Unlink className="h-3.5 w-3.5" />
                  <span>Disconnect</span>
                </button>
              </div>
            </div>

            {/* Reminders Section */}
            <div className="space-y-3 pt-1">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Reminders
              </h3>
              <label className="flex items-center justify-between gap-3 text-xs cursor-pointer">
                <span className="text-[var(--text-primary)] font-medium">
                  Early Event Reminders
                </span>
                <input
                  type="checkbox"
                  aria-label="Early Event Reminders"
                  disabled={isSavingPrefs}
                  checked={status.remindersEnabled}
                  onChange={(e) =>
                    void handlePreferenceUpdate({ remindersEnabled: e.target.checked })
                  }
                />
              </label>

              <div className="flex items-center justify-between gap-3 text-xs">
                <label
                  htmlFor="calendar-lead-time"
                  className="text-[var(--text-primary)] font-medium"
                >
                  Lead Time
                </label>
                <select
                  id="calendar-lead-time"
                  disabled={isSavingPrefs || !status.remindersEnabled}
                  value={status.reminderLeadMinutes}
                  onChange={(e) =>
                    void handlePreferenceUpdate({ reminderLeadMinutes: Number(e.target.value) })
                  }
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs text-[var(--text-primary)]"
                >
                  <option value={15}>15 minutes</option>
                  <option value={30}>30 minutes</option>
                  <option value={60}>60 minutes (Default)</option>
                  <option value={120}>2 hours</option>
                </select>
              </div>

              <label className="flex items-center justify-between gap-3 text-xs cursor-pointer">
                <div>
                  <span className="text-[var(--text-primary)] font-medium block">
                    Notification Sound
                  </span>
                  <span className="text-[var(--text-muted)] text-[11px]">
                    {status.reminderSoundEnabled ? "Play sound with reminder" : "Silent message"}
                  </span>
                </div>
                <input
                  type="checkbox"
                  aria-label="Notification Sound"
                  disabled={isSavingPrefs || !status.remindersEnabled}
                  checked={status.reminderSoundEnabled}
                  onChange={(e) =>
                    void handlePreferenceUpdate({ reminderSoundEnabled: e.target.checked })
                  }
                />
              </label>
            </div>

            {/* Hidden for now — Daily Morning Agenda / Daily Digest Section (backend kept intact)
            <div className="space-y-3 pt-2 border-t border-[var(--border-hairline)]">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Daily Digest
              </h3>
              <label className="flex items-center justify-between gap-3 text-xs cursor-pointer">
                <span className="text-[var(--text-primary)] font-medium">
                  Daily Schedule Preview
                </span>
                <input
                  type="checkbox"
                  aria-label="Daily Schedule Preview"
                  disabled={isSavingPrefs}
                  checked={status.dailyDigestEnabled}
                  onChange={(e) =>
                    void handlePreferenceUpdate({ dailyDigestEnabled: e.target.checked })
                  }
                />
              </label>

              <div className="flex items-center justify-between gap-3 text-xs">
                <label
                  htmlFor="calendar-digest-time"
                  className="text-[var(--text-primary)] font-medium"
                >
                  Digest Time
                </label>
                <select
                  id="calendar-digest-time"
                  disabled={isSavingPrefs || !status.dailyDigestEnabled}
                  value={status.dailyDigestTime}
                  onChange={(e) => void handlePreferenceUpdate({ dailyDigestTime: e.target.value })}
                  className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs text-[var(--text-primary)]"
                >
                  <option value="08:00">08:00 AM Morning Briefing</option>
                  <option value="09:00">09:00 AM Workday Start</option>
                  <option value="20:00">08:00 PM Previous Evening</option>
                </select>
              </div>
            </div>
            */}
          </>
        )}
      </div>
    </section>
  );
}
