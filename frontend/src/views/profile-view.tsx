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
import { useSkinStore } from "../stores/skin";
import { useThemeStore, type Theme } from "../stores/theme";
import { SETTINGS_CARD_CLASS } from "../components/settings/settings-styles";
import { apiClient } from "../lib/api-client";
import { formatAuthErrorMessage, type FormattedAuthError } from "../lib/error-formatter";
import { ResendVerificationButton } from "../components/auth/resend-verification-button";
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
import { THEME_OPTIONS } from "../components/newyear/theme-picker";
import { ProfilePhoto } from "../components/settings/profile-photo";
import { SiteFooter } from "../components/site-footer";

interface UpdateUserResponse {
  user: AuthUser;
}

export function ProfileView() {
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const skin = useSkinStore((s) => s.skin);
  const setSkin = useSkinStore((s) => s.setSkin);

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
    <div className="relative isolate h-full min-h-0 flex-1">
      {/* Its own layer: on the scroller, the blur would trap the fixed dialogs inside the cards */}
      <div aria-hidden="true" className="absolute inset-0 -z-10 backdrop-blur-[5px]" />
      <div className="h-full overflow-y-auto text-[var(--text-primary)] select-text">
        {/* Sticky Top Bar */}
        <header className="min-h-[56px] px-3 sm:px-6 py-2 border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] backdrop-blur-xl flex items-center justify-between sticky top-0 z-10">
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

        <div className="mx-auto max-w-[2200px] space-y-5 p-4 sm:p-6 lg:px-8">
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

          {/* Two columns, bigger and smaller cards, each as tall as its content. On a phone the columns
              merge into one list that starts with the profile and the appearance. */}
          <div className="settings-cards grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,8fr)_minmax(0,5fr)] lg:items-start">
            <div className="contents lg:grid lg:grid-cols-1 lg:gap-5">
              {/* 1. Profile Identity Card */}
              <section
                className={`${SETTINGS_CARD_CLASS} flex flex-col gap-5 -order-2 lg:order-none`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)]">
                    Identity &amp; Profile
                  </h2>
                  {user?.emailVerified && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-forest-soft border border-forest/30 text-forest text-[11px] font-medium">
                      <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      Verified Email
                    </span>
                  )}
                  {user?.emailVerified === false && <ResendVerificationButton />}
                </div>

                <form onSubmit={handleSubmit} noValidate className="flex flex-1 flex-col gap-5">
                  <div className="flex flex-1 flex-col items-center gap-6 sm:flex-row">
                    <ProfilePhoto>{initials || <User className="h-7 w-7" />}</ProfilePhoto>

                    <div className="grid w-full grid-cols-1 gap-4 sm:flex-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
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

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-[var(--border-hairline)]">
                    <p className="text-xs text-[var(--text-muted)]">
                      Your name and picture are shown in channels and threads.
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

              <ActiveSessionsCard />
              <SecurityAccessLogsCard />
              <WorkingHoursCard />
              <OutOfOfficeCard />
            </div>
            <div className="contents lg:grid lg:grid-cols-1 lg:gap-5">
              {/* 1b. Appearance */}
              <section
                className={`${SETTINGS_CARD_CLASS} flex flex-col gap-4 -order-1 lg:order-none`}
              >
                <div>
                  <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)]">
                    Appearance
                  </h2>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    Pick a site theme, then light, dark, or match your system.
                  </p>
                </div>
                <div
                  role="radiogroup"
                  aria-label="Site theme"
                  className="grid flex-1 grid-cols-[repeat(auto-fit,minmax(210px,1fr))] content-center gap-2.5"
                >
                  {THEME_OPTIONS.map((option) => {
                    const selected = skin === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setSkin(option.value)}
                        className={`flex min-w-0 cursor-pointer items-center overflow-hidden rounded-xl border-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                          selected
                            ? "border-primary bg-[var(--accent-primary-soft)]"
                            : "border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-primary/50"
                        }`}
                      >
                        <img
                          src={option.preview}
                          alt=""
                          className={`h-[68px] w-24 shrink-0 object-cover ${
                            option.value === "newyear" ? "bg-[#171433]" : "bg-[#fff0df]"
                          }`}
                        />
                        <span className="flex min-w-0 flex-1 items-center justify-between gap-2 px-3 py-2">
                          <span className="text-sm font-semibold text-text">{option.name}</span>
                          {selected && (
                            <CheckCircle2
                              className="h-5 w-5 shrink-0 text-primary"
                              aria-hidden="true"
                            />
                          )}
                        </span>
                      </button>
                    );
                  })}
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
                    ] as const satisfies ReadonlyArray<{
                      value: Theme;
                      label: string;
                      icon: typeof Sun;
                    }>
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

              <ChangePasswordCard />
              <TwoFactorCard />
              <PasskeysCard />
              <PushNotificationsCard />
              <GoogleCalendarSettings />
              <NotificationSettingsCard />
              <AccountDataExportCard />
              <DeleteAccountCard />
            </div>
          </div>
        </div>
        <SiteFooter className="mt-8 bg-surface" />
      </div>
    </div>
  );
}
