import React, { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, KeyRound, Loader2 } from "lucide-react";
import { changePasswordSchema } from "@empulz/shared";
import { changePassword } from "../../lib/auth-api";
import { formatAuthErrorMessage, type FormattedAuthError } from "../../lib/error-formatter";
import { useUiStore } from "../../stores/ui";
import { AUTH_SESSIONS_QUERY_KEY } from "./active-sessions-card";
import {
  AUTH_LABEL_CLASS,
  AuthAlertBanner,
  PasswordStrengthMeter,
  authInputClass,
} from "./auth-shell";

/**
 * In-app Change Password form card rendered within Profile Settings.
 */
export function ChangePasswordCard() {
  const queryClient = useQueryClient();
  const showToast = useUiStore((s) => s.showToast);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [revokeOtherSessions, setRevokeOtherSessions] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{
    currentPassword?: string;
    newPassword?: string;
    confirmPassword?: string;
  }>({});
  const [formError, setFormError] = useState<FormattedAuthError | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const currentPasswordRef = useRef<HTMLInputElement>(null);
  const newPasswordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;

    setFieldErrors({});
    setFormError(null);
    setSuccessMessage(null);

    const parsed = changePasswordSchema.safeParse({
      currentPassword,
      newPassword,
      revokeOtherSessions,
    });

    const nextErrors: {
      currentPassword?: string;
      newPassword?: string;
      confirmPassword?: string;
    } = {};

    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (key === "currentPassword" && !nextErrors.currentPassword) {
          nextErrors.currentPassword = issue.message;
        } else if (key === "newPassword" && !nextErrors.newPassword) {
          nextErrors.newPassword = issue.message;
        }
      }
    }

    if (newPassword !== confirmPassword) {
      nextErrors.confirmPassword = "Passwords do not match";
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      if (nextErrors.currentPassword) currentPasswordRef.current?.focus();
      else if (nextErrors.newPassword) newPasswordRef.current?.focus();
      else if (nextErrors.confirmPassword) confirmPasswordRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await changePassword(parsed.data!);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      const msg = res.message || "Password updated successfully";
      setSuccessMessage(msg);
      showToast(msg);
      if (revokeOtherSessions) {
        await queryClient.invalidateQueries({ queryKey: AUTH_SESSIONS_QUERY_KEY });
      }
    } catch (err) {
      const formatted = formatAuthErrorMessage(err);
      setFormError(formatted);
      showToast(formatted.message, "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <section
      aria-labelledby="change-password-heading"
      className="bg-[var(--bg-elevated)] border border-[var(--border-hairline)] rounded-xl p-6 space-y-4 shadow-sm"
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 p-2 rounded-lg bg-indigo-500/15 border border-indigo-500/25 text-indigo-500 dark:text-indigo-400">
          <KeyRound className="h-4 w-4" aria-hidden="true" />
        </div>
        <div>
          <h2
            id="change-password-heading"
            className="text-[15px] font-semibold text-[var(--text-primary)]"
          >
            Change Password
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            Update your Argon2id passphrase (minimum 10 characters).
          </p>
        </div>
      </div>

      {successMessage && (
        <div
          role="status"
          className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs flex items-center gap-2"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{successMessage}</span>
        </div>
      )}

      {formError && <AuthAlertBanner message={formError.message} requestId={formError.requestId} />}

      <form onSubmit={handleSubmit} noValidate className="space-y-3.5">
        <div className="space-y-1.5">
          <label htmlFor="currentPassword" className={AUTH_LABEL_CLASS}>
            Current Password
          </label>
          <input
            ref={currentPasswordRef}
            id="currentPassword"
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            required
            aria-invalid={!!fieldErrors.currentPassword}
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className={authInputClass(!!fieldErrors.currentPassword)}
          />
          {fieldErrors.currentPassword && (
            <p role="alert" className="text-xs text-rose-500 font-medium">
              {fieldErrors.currentPassword}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <label htmlFor="newPassword" className={AUTH_LABEL_CLASS}>
            New Password
          </label>
          <input
            ref={newPasswordRef}
            id="newPassword"
            name="newPassword"
            type="password"
            autoComplete="new-password"
            required
            aria-invalid={!!fieldErrors.newPassword}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className={authInputClass(!!fieldErrors.newPassword, "font-mono")}
          />
          <PasswordStrengthMeter password={newPassword} />
          {fieldErrors.newPassword && (
            <p role="alert" className="text-xs text-rose-500 font-medium">
              {fieldErrors.newPassword}
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <label htmlFor="confirmNewPassword" className={AUTH_LABEL_CLASS}>
            Confirm New Password
          </label>
          <input
            ref={confirmPasswordRef}
            id="confirmNewPassword"
            name="confirmNewPassword"
            type="password"
            autoComplete="new-password"
            required
            aria-invalid={!!fieldErrors.confirmPassword}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className={authInputClass(!!fieldErrors.confirmPassword, "font-mono")}
          />
          {fieldErrors.confirmPassword && (
            <p role="alert" className="text-xs text-rose-500 font-medium">
              {fieldErrors.confirmPassword}
            </p>
          )}
        </div>

        <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer select-none pt-1">
          <input
            type="checkbox"
            checked={revokeOtherSessions}
            onChange={(e) => setRevokeOtherSessions(e.target.checked)}
            className="h-4 w-4 rounded border-[var(--border-hairline)] accent-indigo-600"
          />
          <span>Sign out of other devices after updating my password</span>
        </label>

        <div className="pt-1">
          <button
            type="submit"
            disabled={isSubmitting}
            aria-busy={isSubmitting}
            className="py-2 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>Updating Password...</span>
              </>
            ) : (
              <span>Update Password</span>
            )}
          </button>
        </div>
      </form>
    </section>
  );
}
