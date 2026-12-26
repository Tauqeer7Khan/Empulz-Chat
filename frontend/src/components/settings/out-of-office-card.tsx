import { useEffect, useState } from "react";
import { CalendarSync, CheckCircle2, Loader2, Palmtree } from "lucide-react";
import { apiClient } from "../../lib/api-client";
import {
  SETTINGS_CARD_CLASS,
  SETTINGS_ERROR_BANNER_CLASS,
  SETTINGS_SUCCESS_BANNER_CLASS,
} from "./settings-styles";

interface OutOfOfficeResponse {
  enabled: boolean;
  message: string;
  startTime: string | null;
  endTime: string | null;
  statusEmoji: string;
  autoSyncGcal: boolean;
  updatedAt: string | null;
}

const DEFAULT_MESSAGE = "I am currently out of office with limited access to messages.";

function toDateInputValue(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

export function OutOfOfficeCard() {
  const [enabled, setEnabled] = useState(false);
  const [message, setMessage] = useState(DEFAULT_MESSAGE);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [statusEmoji, setStatusEmoji] = useState("🌴");
  const [autoSyncGcal, setAutoSyncGcal] = useState(true);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiClient<OutOfOfficeResponse>("/users/me/out-of-office");
        if (cancelled) return;
        setEnabled(Boolean(data.enabled));
        setMessage(data.message || DEFAULT_MESSAGE);
        setStartDate(toDateInputValue(data.startTime));
        setEndDate(toDateInputValue(data.endTime));
        setStatusEmoji(data.statusEmoji || "🌴");
        setAutoSyncGcal(Boolean(data.autoSyncGcal));
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load Out-of-Office settings");
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async () => {
    setError(null);
    setSavedNotice(false);
    setIsSaving(true);
    try {
      const startTime = startDate ? new Date(`${startDate}T00:00:00.000Z`).toISOString() : null;
      const endTime = endDate ? new Date(`${endDate}T23:59:59.999Z`).toISOString() : null;
      const saved = await apiClient<OutOfOfficeResponse>("/users/me/out-of-office", {
        method: "PUT",
        body: JSON.stringify({
          enabled,
          message: message.trim() || DEFAULT_MESSAGE,
          startTime,
          endTime,
          statusEmoji: statusEmoji.trim() || "🌴",
          autoSyncGcal,
        }),
      });
      setEnabled(Boolean(saved.enabled));
      setMessage(saved.message);
      setStartDate(toDateInputValue(saved.startTime));
      setEndDate(toDateInputValue(saved.endTime));
      setStatusEmoji(saved.statusEmoji);
      setAutoSyncGcal(Boolean(saved.autoSyncGcal));
      setSavedNotice(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save Out-of-Office settings");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section className={`${SETTINGS_CARD_CLASS} space-y-5`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)] flex items-center gap-2">
            <Palmtree className="h-4 w-4 text-forest" aria-hidden="true" />
            <span>Out of Office</span>
            {enabled && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-forest-soft border border-forest/30 text-forest text-[11px] font-medium">
                {statusEmoji || "🌴"} Active
              </span>
            )}
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            Automatically reply to direct messages (once per sender every 24h) and display your OOO
            badge.
          </p>
        </div>

        <label className="inline-flex items-center gap-2.5 cursor-pointer select-none shrink-0">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => {
              setSavedNotice(false);
              setEnabled(e.target.checked);
            }}
            disabled={isLoading || isSaving}
            className="h-4 w-4 rounded border-[var(--border-hairline)] text-primary focus:ring-focus-ring"
          />
          <span className="text-xs font-medium text-[var(--text-primary)]">
            Out of Office Auto-Reply
          </span>
        </label>
      </div>

      {error && (
        <div role="alert" className={SETTINGS_ERROR_BANNER_CLASS}>
          {error}
        </div>
      )}

      {savedNotice && (
        <div role="status" className={SETTINGS_SUCCESS_BANNER_CLASS}>
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span>Out-of-Office settings saved.</span>
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] py-4">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Loading Out-of-Office settings...</span>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="ooo-message"
              className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
            >
              Auto-Reply Message
            </label>
            <textarea
              id="ooo-message"
              rows={2}
              maxLength={500}
              value={message}
              onChange={(e) => {
                setSavedNotice(false);
                setMessage(e.target.value);
              }}
              placeholder={DEFAULT_MESSAGE}
              className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-focus-ring"
            />
          </div>

          <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-4">
            <div className="space-y-1.5">
              <label
                htmlFor="ooo-start-date"
                className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
              >
                Start Date (Optional)
              </label>
              <input
                id="ooo-start-date"
                type="date"
                value={startDate}
                onChange={(e) => {
                  setSavedNotice(false);
                  setStartDate(e.target.value);
                }}
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-focus-ring"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="ooo-end-date"
                className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
              >
                End Date (Optional)
              </label>
              <input
                id="ooo-end-date"
                type="date"
                value={endDate}
                onChange={(e) => {
                  setSavedNotice(false);
                  setEndDate(e.target.value);
                }}
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-focus-ring"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="ooo-emoji"
                className="block text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
              >
                Status Emoji
              </label>
              <input
                id="ooo-emoji"
                type="text"
                maxLength={8}
                value={statusEmoji}
                onChange={(e) => {
                  setSavedNotice(false);
                  setStatusEmoji(e.target.value);
                }}
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-focus-ring"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2.5 cursor-pointer select-none pt-1">
            <input
              type="checkbox"
              checked={autoSyncGcal}
              onChange={(e) => {
                setSavedNotice(false);
                setAutoSyncGcal(e.target.checked);
              }}
              className="h-4 w-4 rounded border-[var(--border-hairline)] text-primary focus:ring-focus-ring"
            />
            <CalendarSync className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            <span className="text-xs text-[var(--text-primary)]">
              Sync automatically with Google Calendar OOO events
            </span>
          </label>

          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving}
              className="py-2 px-4 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground font-semibold text-xs transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50 flex items-center gap-2 cursor-pointer"
            >
              {isSaving ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Saving...</span>
                </>
              ) : (
                <span>Save Out of Office</span>
              )}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
