import React, { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, KeyRound, Loader2 } from "lucide-react";
import { changePasswordSchema } from "@empulz/shared";
import { changePassword } from "../../lib/auth-api";
import { formatAuthErrorMessage, type FormattedAuthError } from "../../lib/error-formatter";
import { useUiStore } from "../../stores/ui";
import { AUTH_SESSIONS_QUERY_KEY } from "./active-sessions-card";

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
      className="bg-surface border border-border rounded-xl p-6 space-y-4 shadow-sm"
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 p-2 rounded-lg bg-primary/10 text-primary">
          <KeyRound className="h-4 w-4" aria-hidden="true" />
        </div>
        <div>
          <h2 id="change-password-heading" className="text-base font-semibold text-text">
            Change Password
          </h2>
          <p className="text-xs text-muted">
            Update your password using a strong passphrase of at least 10 characters.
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

      {formError && (
        <div
          role="alert"
          className="p-3 rounded-lg bg-danger/10 border border-danger/30 text-danger text-xs space-y-0.5"
        >
          <p>{formError.message}</p>
          {formError.requestId && (
            <p className="text-[11px] text-muted font-mono">Request ID: {formError.requestId}</p>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="currentPassword" className="block text-xs font-semibold text-text">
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
            className={`w-full px-3 py-2 rounded-lg bg-surface border text-sm text-text placeholder-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
              fieldErrors.currentPassword ? "border-danger" : "border-border"
            }`}
          />
          {fieldErrors.currentPassword && (
            <p role="alert" className="text-xs text-danger font-medium">
              {fieldErrors.currentPassword}
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="newPassword" className="block text-xs font-semibold text-text">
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
              className={`w-full px-3 py-2 rounded-lg bg-surface border text-sm text-text placeholder-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                fieldErrors.newPassword ? "border-danger" : "border-border"
              }`}
            />
            {fieldErrors.newPassword && (
              <p role="alert" className="text-xs text-danger font-medium">
                {fieldErrors.newPassword}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="confirmNewPassword" className="block text-xs font-semibold text-text">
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
              className={`w-full px-3 py-2 rounded-lg bg-surface border text-sm text-text placeholder-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                fieldErrors.confirmPassword ? "border-danger" : "border-border"
              }`}
            />
            {fieldErrors.confirmPassword && (
              <p role="alert" className="text-xs text-danger font-medium">
                {fieldErrors.confirmPassword}
              </p>
            )}
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-text cursor-pointer select-none">
          <input
            type="checkbox"
            checked={revokeOtherSessions}
            onChange={(e) => setRevokeOtherSessions(e.target.checked)}
            className="h-4 w-4 rounded border-border text-primary focus:ring-focus-ring"
          />
          <span>Sign out of other devices after updating my password</span>
        </label>

        <div>
          <button
            type="submit"
            disabled={isSubmitting}
            aria-busy={isSubmitting}
            className="py-2.5 px-5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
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
