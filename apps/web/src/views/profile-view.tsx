import React, { useState, useRef } from "react";
import { Link } from "react-router";
import {
  ArrowLeft,
  BadgeCheck,
  CheckCircle2,
  Loader2,
  Monitor,
  Moon,
  Sun,
  User,
} from "lucide-react";
import { displayNameSchema } from "@empulz/shared";
import { useAuthStore, type AuthUser } from "../stores/auth";
import { useThemeStore, type Theme } from "../stores/theme";
import { SETTINGS_CARD_CLASS } from "../components/settings/settings-styles";
import { apiClient } from "../lib/api-client";
import { formatAuthErrorMessage, type FormattedAuthError } from "../lib/error-formatter";
import { ActiveSessionsCard } from "../components/auth/active-sessions-card";
import { AccountDataExportCard } from "../components/auth/account-data-export-card";
import { AUTH_LABEL_CLASS, AuthAlertBanner, authInputClass } from "../components/auth/auth-shell";
import { ChangePasswordCard } from "../components/auth/change-password-card";
import { PasskeysCard } from "../components/auth/passkeys-card";
import { TwoFactorCard } from "../components/auth/two-factor-card";
import { DeleteAccountCard } from "../components/auth/delete-account-card";
import { PushNotificationsCard } from "../components/auth/push-notifications-card";
import { GoogleCalendarSettings } from "../components/settings/google-calendar-settings";
import { NotificationSettingsCard } from "../components/settings/notification-settings-card";
import { OutOfOfficeCard } from "../components/settings/out-of-office-card";
import { SecurityAccessLogsCard } from "../components/settings/security-access-logs-card";
import { WorkingHoursCard } from "../components/settings/working-hours-card";
import { SiteFooter } from "../components/site-footer";

interface UpdateUserResponse {
  user: AuthUser;
}

export function ProfileView() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);

  const [displayName, setDisplayName] = useState(user?.displayName || "");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<FormattedAuthError | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const displayNameRef = useRef<HTMLInputElement>(null);

  const isUnchanged = displayName.trim() === (user?.displayName || "").trim();
  const initialsSource = displayName.trim() || user?.displayName || "";
  const initials = initialsSource
    ? initialsSource
        .split(" ")
        .filter(Boolean)
        .map((n) => n[0])
        .join("")
        .slice(0, 2)
        .toUpperCase()
    : "";

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting || isUnchanged) return;

    setFieldError(null);
    setFormError(null);
    setSuccessMessage(null);

    const result = displayNameSchema.safeParse(displayName);
    if (!result.success) {
      setFieldError(result.error.issues[0]?.message || "Invalid display name");
      displayNameRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const data = await apiClient<UpdateUserResponse>("/me", {
        method: "PATCH",
        body: JSON.stringify({ displayName: result.data }),
      });

      setUser(data.user);
      setSuccessMessage("Profile updated successfully");
    } catch (err) {
      setFormError(formatAuthErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex-1 h-full overflow-y-auto paper-canvas bg-[var(--bg-canvas)] text-[var(--text-primary)] select-text">
      {/* Sticky Top Bar */}
      <header className="min-h-[56px] px-3 sm:px-6 py-2 border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] flex items-center justify-between sticky top-0 z-10">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            to="/"
            aria-label="Back to chat"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline)] text-[12.5px] font-medium text-[var(--text-primary)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Workspace</span>
          </Link>
          <div className="h-4 w-px bg-[var(--border-hairline)] shrink-0" />
          <h1 className="font-display text-[17px] font-semibold text-[var(--text-primary)] flex items-center gap-2 truncate">
            <span className="truncate">Profile Settings</span>
            <span className="hidden sm:inline-block px-2 py-0.5 rounded bg-[var(--accent-primary-soft)] border border-primary/25 font-mono text-[11px] text-primary">
              /settings/profile
            </span>
          </h1>
        </div>
      </header>

      <div className="max-w-4xl mx-auto p-4 sm:p-6 space-y-6">
        {/* Feedback Messages */}
        {successMessage && (
          <div
            role="status"
            className="p-3.5 rounded-lg bg-forest-soft border border-forest/30 text-forest text-sm flex items-center gap-2"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{successMessage}</span>
          </div>
        )}

        {formError && (
          <AuthAlertBanner message={formError.message} requestId={formError.requestId} />
        )}

        {/* 1. Profile Identity Card */}
        <section className="bg-surface border border-[var(--border-hairline)] rounded-[var(--radius-card)] p-4 sm:p-6 space-y-5 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)]">
              Identity &amp; Profile
            </h2>
            {user?.emailVerified && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-forest-soft border border-forest/30 text-forest text-[11px] font-medium">
                <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Verified Email
              </span>
            )}
          </div>

          <form onSubmit={handleSubmit} noValidate className="space-y-5">
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5">
              <div
                aria-label="Avatar preview"
                className="h-16 w-16 rounded-2xl bg-primary text-primary-foreground flex items-center justify-center text-xl font-bold shadow-md shrink-0"
              >
                {initials || <User className="h-7 w-7" />}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 flex-1 w-full">
                <div className="space-y-1.5">
                  <label htmlFor="displayName" className={AUTH_LABEL_CLASS}>
                    Display Name
                  </label>
                  <input
                    ref={displayNameRef}
                    id="displayName"
                    name="displayName"
                    type="text"
                    required
                    aria-invalid={!!fieldError}
                    aria-describedby={fieldError ? "displayName-error" : undefined}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className={authInputClass(!!fieldError)}
                    placeholder="Your display name"
                  />
                  {fieldError && (
                    <p
                      id="displayName-error"
                      role="alert"
                      className="text-xs text-danger font-medium mt-1"
                    >
                      {fieldError}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="email" className={AUTH_LABEL_CLASS}>
                    Email Address
                  </label>
                  <input
                    id="email"
                    type="email"
                    disabled
                    value={user?.email || ""}
                    className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)]/70 border border-[var(--border-hairline)] text-[13px] text-[var(--text-muted)] cursor-not-allowed select-none"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-[var(--border-hairline)]">
              <p className="text-xs text-[var(--text-muted)]">
                Display initials update automatically across channels and threads.
              </p>
              <button
                type="submit"
                disabled={isSubmitting || isUnchanged}
                aria-busy={isSubmitting}
                className="w-full sm:w-auto min-h-[44px] sm:min-h-0 py-2 px-4 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground font-semibold text-xs transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer shrink-0"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <span>Save Changes</span>
                )}
              </button>
            </div>
          </form>
        </section>

        {/* 1b. Appearance */}
        <section className={`${SETTINGS_CARD_CLASS} space-y-4`}>
          <div>
            <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)]">
              Appearance
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Choose Warm Paper light, dark espresso, or match your system preference.
            </p>
          </div>
          <div
            role="radiogroup"
            aria-label="Appearance"
            className="grid grid-cols-1 sm:grid-cols-3 gap-2.5"
          >
            {(
              [
                { value: "light", label: "Light", icon: Sun },
                { value: "dark", label: "Dark", icon: Moon },
                { value: "system", label: "Match system", icon: Monitor },
              ] as const satisfies ReadonlyArray<{ value: Theme; label: string; icon: typeof Sun }>
            ).map((option) => {
              const Icon = option.icon;
              const selected = theme === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setTheme(option.value)}
                  className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-[var(--radius-control)] border text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                    selected
                      ? "bg-[var(--accent-primary-soft)] border-primary text-primary"
                      : "bg-[var(--bg-canvas)] border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{option.label}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 2. Active Multi-Device Sessions & Security Access Log */}
        <ActiveSessionsCard />
        <SecurityAccessLogsCard />

        {/* 3. Security Password Rotation, Two-Factor Authentication, Passkeys & Web Push */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
          <ChangePasswordCard />
          <TwoFactorCard />
          <PasskeysCard />
          <PushNotificationsCard />
        </div>

        {/* 3b. Connected Integrations, Keyword Alerts, Working Hours & Out of Office */}
        <GoogleCalendarSettings />
        <NotificationSettingsCard />
        <WorkingHoursCard />
        <OutOfOfficeCard />

        {/* 4. GDPR Data Export & Danger Zone */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
          <AccountDataExportCard />
          <DeleteAccountCard />
        </div>
      </div>
      <SiteFooter className="mt-8 bg-surface" />
    </div>
  );
}
