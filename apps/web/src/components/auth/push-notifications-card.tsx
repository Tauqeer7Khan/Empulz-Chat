import React, { useEffect, useState } from "react";
import { Bell, BellOff, Loader2 } from "lucide-react";
import {
  getVapidPublicKey,
  subscribePush,
  unsubscribePush,
  urlBase64ToUint8Array,
} from "../../lib/push-api";
import { formatAuthErrorMessage } from "../../lib/error-formatter";
import { useUiStore } from "../../stores/ui";

export type PushNotificationStatus = "enabled" | "blocked" | "disabled" | "unsupported";

function isPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "Notification" in window &&
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator
  );
}

/**
 * Push notification subscription toggle card rendered within Profile Settings.
 */
export function PushNotificationsCard() {
  const showToast = useUiStore((s) => s.showToast);

  const [status, setStatus] = useState<PushNotificationStatus>(() => {
    if (!isPushSupported()) return "unsupported";
    if (Notification.permission === "denied") return "blocked";
    return "disabled";
  });
  const [activeEndpoint, setActiveEndpoint] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!isPushSupported() || Notification.permission === "denied") {
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const reg = await navigator.serviceWorker.getRegistration?.("/sw.js");
        const existingSub = await reg?.pushManager?.getSubscription();
        if (cancelled) return;
        if (Notification.permission === "granted" && existingSub) {
          setActiveEndpoint(existingSub.endpoint);
          setStatus("enabled");
        } else {
          setStatus("disabled");
        }
      } catch {
        if (!cancelled) {
          setStatus("disabled");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleEnable = async () => {
    if (isBusy || !isPushSupported()) return;
    setIsBusy(true);
    setErrorMessage(null);

    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setStatus(permission === "denied" ? "blocked" : "disabled");
        if (permission === "denied") {
          setErrorMessage(
            "Notifications are blocked in browser settings. Allow notifications for this site to enable alerts.",
          );
        }
        return;
      }

      const registration = await navigator.serviceWorker.register("/sw.js");
      const { vapidPublicKey } = await getVapidPublicKey();
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      });

      const json = subscription.toJSON();
      const p256dh = json.keys?.p256dh;
      const auth = json.keys?.auth;
      if (!subscription.endpoint || !p256dh || !auth) {
        throw new Error("Browser returned an incomplete push subscription");
      }

      await subscribePush({
        endpoint: subscription.endpoint,
        keys: { p256dh, auth },
        userAgent: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
      });

      setActiveEndpoint(subscription.endpoint);
      setStatus("enabled");
      showToast("Push notifications enabled", "info");
    } catch (err) {
      setErrorMessage(formatAuthErrorMessage(err).message);
    } finally {
      setIsBusy(false);
    }
  };

  const handleDisable = async () => {
    if (isBusy || !isPushSupported()) return;
    setIsBusy(true);
    setErrorMessage(null);

    try {
      const registration = await navigator.serviceWorker.getRegistration?.("/sw.js");
      const existingSub = await registration?.pushManager?.getSubscription();
      const endpoint = existingSub?.endpoint ?? activeEndpoint;
      if (endpoint) {
        await unsubscribePush(endpoint);
      }
      if (existingSub) {
        await existingSub.unsubscribe();
      }
      setActiveEndpoint(null);
      setStatus("disabled");
      showToast("Push notifications disabled", "info");
    } catch (err) {
      setErrorMessage(formatAuthErrorMessage(err).message);
    } finally {
      setIsBusy(false);
    }
  };

  const statusLabel =
    status === "enabled"
      ? "Enabled"
      : status === "blocked"
        ? "Blocked in browser"
        : status === "unsupported"
          ? "Unsupported in this browser"
          : "Disabled";

  const statusBadgeClass =
    status === "enabled"
      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
      : status === "blocked"
        ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30"
        : "bg-[var(--bg-canvas)] text-[var(--text-muted)] border-[var(--border-hairline)]";

  return (
    <section
      aria-labelledby="push-notifications-heading"
      className="bg-[var(--bg-elevated)] border border-[var(--border-hairline)] rounded-xl p-6 space-y-4 shadow-sm"
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 p-2 rounded-lg bg-indigo-500/15 border border-indigo-500/25 text-indigo-500 dark:text-indigo-400">
          {status === "enabled" ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
        </div>
        <div className="space-y-1 flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id="push-notifications-heading"
              className="text-[15px] font-semibold text-[var(--text-primary)]"
            >
              Push Notifications
            </h2>
            <span
              data-testid="push-status-badge"
              className={`rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${statusBadgeClass}`}
            >
              {statusLabel}
            </span>
          </div>
          <p className="text-xs text-[var(--text-muted)] leading-relaxed">
            VAPID Web Push via{" "}
            <code className="font-mono text-indigo-500 dark:text-indigo-300">/sw.js</code> for
            direct messages and <code className="font-mono">@mentions</code> when you are offline.
          </p>
        </div>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 text-xs"
        >
          {errorMessage}
        </div>
      )}

      <div className="pt-1">
        {status === "enabled" ? (
          <button
            type="button"
            onClick={() => void handleDisable()}
            disabled={isBusy}
            className="py-2 px-4 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Disable Push Notifications
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleEnable()}
            disabled={isBusy || status === "blocked" || status === "unsupported"}
            className="py-2 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Enable Push Notifications
          </button>
        )}
      </div>
    </section>
  );
}
