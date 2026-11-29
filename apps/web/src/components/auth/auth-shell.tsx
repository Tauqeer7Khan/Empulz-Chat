import React, { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Info } from "lucide-react";
import { BRAND_NAME } from "@empulz/shared";

interface AuthShellProps {
  children: React.ReactNode;
  maxWidthClass?: string;
}

/**
 * Centered engineering backdrop for standalone auth and onboarding screens.
 */
export function AuthShell({ children, maxWidthClass = "max-w-md" }: AuthShellProps) {
  return (
    <div className="relative flex-1 min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-primary)] px-4 py-12 overflow-y-auto select-text">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 opacity-60"
        style={{
          backgroundImage:
            "radial-gradient(circle at 50% 0%, rgba(99, 102, 241, 0.14), transparent 55%), linear-gradient(to right, rgba(128, 128, 128, 0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(128, 128, 128, 0.06) 1px, transparent 1px)",
          backgroundSize: "100% 100%, 32px 32px, 32px 32px",
        }}
      />
      <div className={`relative z-10 w-full ${maxWidthClass}`}>{children}</div>
    </div>
  );
}

interface AuthCardProps {
  children: React.ReactNode;
  className?: string;
}

/**
 * Elevated high-contrast container matching StandaloneViews.tsx.
 */
export function AuthCard({ children, className = "" }: AuthCardProps) {
  return (
    <div
      className={`w-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl rounded-2xl p-8 space-y-6 ${className}`}
    >
      {children}
    </div>
  );
}

interface AuthBrandHeaderProps {
  subtitle: string;
  title?: string;
  badge?: string;
}

/**
 * Shared brand header with lightning badge, brand title, and optional route tag.
 */
export function AuthBrandHeader({ subtitle, title = BRAND_NAME, badge }: AuthBrandHeaderProps) {
  return (
    <div className="flex flex-col items-center text-center space-y-2.5">
      <div className="flex items-center gap-3">
        <div className="h-11 w-11 rounded-xl bg-gradient-to-br from-indigo-500 to-indigo-700 text-white flex items-center justify-center text-lg font-black shadow-md shadow-indigo-500/20">
          ⚡
        </div>
        <div className="text-left">
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight bg-gradient-to-r from-[var(--text-primary)] to-indigo-400 bg-clip-text text-transparent">
              {title}
            </h1>
            {badge && (
              <span className="px-2 py-0.5 rounded bg-indigo-500/10 border border-indigo-500/25 font-mono text-[10.5px] text-indigo-500 dark:text-indigo-300">
                {badge}
              </span>
            )}
          </div>
          <p className="text-[11px] font-mono text-[var(--text-muted)]">
            Fast as Pumble. Engineered like Slack.
          </p>
        </div>
      </div>
      <p className="text-sm text-[var(--text-secondary)]">{subtitle}</p>
    </div>
  );
}

export function extractRetryAfterSeconds(message: string): number | null {
  const match = /try again in (\d+)\s+second/i.exec(message);
  if (!match) return null;
  const parsed = Number.parseInt(match[1] ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

interface AuthAlertBannerProps {
  variant?: "error" | "info" | "success";
  message: string;
  requestId?: string;
}

/**
 * Clean alert banner with live Retry-After countdown when a 429 retry window is detected.
 */
export function AuthAlertBanner({ variant = "error", message, requestId }: AuthAlertBannerProps) {
  const initialSeconds = variant === "error" ? extractRetryAfterSeconds(message) : null;
  const [tick, setTick] = useState<{ key: string; elapsed: number }>({
    key: message,
    elapsed: 0,
  });

  useEffect(() => {
    if (initialSeconds === null) return;
    const timer = window.setInterval(() => {
      setTick((prev) => ({
        key: message,
        elapsed: Math.min(initialSeconds, (prev.key === message ? prev.elapsed : 0) + 1),
      }));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [initialSeconds, message]);

  const elapsed = tick.key === message ? tick.elapsed : 0;
  const remaining = initialSeconds !== null ? Math.max(0, initialSeconds - elapsed) : null;

  const styles =
    variant === "success"
      ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
      : variant === "info"
        ? "bg-indigo-500/10 border-indigo-500/30 text-indigo-700 dark:text-indigo-300"
        : "bg-rose-500/10 border-rose-500/35 text-rose-700 dark:text-rose-300";

  const Icon = variant === "success" ? CheckCircle2 : variant === "info" ? Info : AlertCircle;

  const displayMessage =
    remaining !== null && initialSeconds !== null && remaining !== initialSeconds
      ? message.replace(/try again in \d+\s+seconds?/i, `try again in ${remaining} seconds`)
      : message;

  return (
    <div
      role={variant === "error" ? "alert" : "status"}
      className={`p-3.5 rounded-lg border text-[13px] flex items-start gap-2.5 text-left ${styles}`}
    >
      <Icon className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
      <div className="flex flex-col gap-1 min-w-0">
        <span>{displayMessage}</span>
        {requestId && (
          <span className="text-[11px] text-[var(--text-muted)] font-mono">
            Request ID: {requestId}
          </span>
        )}
      </div>
    </div>
  );
}

export function getPasswordEntropyScore(password: string): {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  barClass: string;
  textClass: string;
} {
  if (!password) {
    return {
      score: 0,
      label: "Empty",
      barClass: "bg-[var(--border-subtle)]",
      textClass: "text-[var(--text-muted)]",
    };
  }
  let points = 0;
  if (password.length >= 10) points += 1;
  if (password.length >= 14) points += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) points += 1;
  if (/\d/.test(password) && /[^A-Za-z0-9]/.test(password)) points += 1;

  const clamped = Math.max(1, Math.min(4, points)) as 1 | 2 | 3 | 4;
  if (clamped === 1) {
    return {
      score: 1,
      label: "Weak",
      barClass: "bg-rose-500",
      textClass: "text-rose-600 dark:text-rose-400",
    };
  }
  if (clamped === 2) {
    return {
      score: 2,
      label: "Fair",
      barClass: "bg-amber-500",
      textClass: "text-amber-600 dark:text-amber-400",
    };
  }
  if (clamped === 3) {
    return {
      score: 3,
      label: "Good",
      barClass: "bg-indigo-500",
      textClass: "text-indigo-600 dark:text-indigo-400",
    };
  }
  return {
    score: 4,
    label: "High (Argon2id ready)",
    barClass: "bg-emerald-500",
    textClass: "text-emerald-600 dark:text-emerald-400",
  };
}

interface PasswordStrengthMeterProps {
  password: string;
}

/**
 * 4-segment password entropy indicator for signup, reset-password, and change-password.
 */
export function PasswordStrengthMeter({ password }: PasswordStrengthMeterProps) {
  const { score, label, barClass, textClass } = getPasswordEntropyScore(password);

  return (
    <div className="pt-1 space-y-1">
      <div className="flex gap-1 h-1.5" aria-hidden="true">
        {[1, 2, 3, 4].map((segment) => (
          <div
            key={segment}
            className={`flex-1 rounded-full transition-colors ${
              segment <= score ? barClass : "bg-[var(--border-hairline)]"
            }`}
          />
        ))}
      </div>
      <div className={`text-[11px] font-mono ${textClass}`}>
        Entropy: {label}
        {password.length > 0 ? ` • ${password.length} chars` : ""}
      </div>
    </div>
  );
}

export const AUTH_LABEL_CLASS =
  "block text-xs font-mono uppercase tracking-wider text-[var(--text-muted)]";

export function authInputClass(hasError?: boolean, extra = "") {
  return `w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border text-sm text-[var(--text-primary)] placeholder-[var(--text-muted)] transition-colors focus:outline-none focus-visible:outline-none focus:border-indigo-500 focus-visible:ring-2 focus-visible:ring-indigo-500/30 ${
    hasError
      ? "border-rose-500 focus:border-rose-500 focus-visible:ring-rose-500/30"
      : "border-[var(--border-hairline)]"
  } ${extra}`.trim();
}
