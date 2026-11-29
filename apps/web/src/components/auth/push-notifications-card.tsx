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
      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30"
      : status === "blocked"
        ? "bg-danger/15 text-danger border-danger/30"
        : "bg-background text-muted border-border";

  return (
    <section
      aria-labelledby="push-notifications-heading"
      className="bg-surface border border-border rounded-xl p-6 space-y-4 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {status === "enabled" ? (
              <Bell className="h-4 w-4 text-primary" />
            ) : (
              <BellOff className="h-4 w-4 text-muted" />
            )}
            <h2 id="push-notifications-heading" className="text-base font-semibold text-text">
              Push Notifications
            </h2>
            <span
              data-testid="push-status-badge"
              className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusBadgeClass}`}
            >
              {statusLabel}
            </span>
          </div>
          <p className="text-xs text-muted">
            Receive desktop alerts for direct messages and @mentions when you are offline.
          </p>
        </div>

        {status === "enabled" ? (
          <button
            type="button"
            onClick={() => void handleDisable()}
            disabled={isBusy}
            className="py-2 px-4 rounded-lg border border-border bg-background hover:bg-surface text-text font-medium text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Disable Push Notifications
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleEnable()}
            disabled={isBusy || status === "blocked" || status === "unsupported"}
            className="py-2 px-4 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
          >
            {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Enable Push Notifications
          </button>
        )}
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="p-3 rounded-lg bg-danger/10 border border-danger/30 text-danger text-xs"
        >
          {errorMessage}
        </div>
      )}
    </section>
  );
}
