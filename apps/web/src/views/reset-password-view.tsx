import React, { useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { resetPasswordConfirmSchema } from "@empulz/shared";
import { CheckCircle2, Eye, EyeOff, Loader2, XCircle } from "lucide-react";
import { confirmPasswordReset } from "../lib/auth-api";
import { formatAuthErrorMessage } from "../lib/error-formatter";
import { useAuthStore } from "../stores/auth";
import {
  AUTH_LABEL_CLASS,
  AuthAlertBanner,
  AuthBrandHeader,
  AuthCard,
  AuthShell,
  PasswordStrengthMeter,
  authInputClass,
} from "../components/auth/auth-shell";

export function ResetPasswordView() {
  const [searchParams] = useSearchParams();
  const token = (searchParams.get("token") ?? "").trim();

  const newPasswordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ newPassword?: string; confirm?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [succeeded, setSucceeded] = useState(false);

  const clearAuth = useAuthStore((s) => s.clearAuth);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldErrors({});
    setFormError(null);

    const parsed = resetPasswordConfirmSchema.safeParse({ token, newPassword });
    const nextErrors: { newPassword?: string; confirm?: string } = {};

    if (!parsed.success) {
      const pwIssue = parsed.error.issues.find((i) => i.path[0] === "newPassword");
      if (pwIssue) {
        nextErrors.newPassword = pwIssue.message;
      } else {
        setFormError(parsed.error.issues[0]?.message ?? "Invalid reset token");
        return;
      }
    }

    if (newPassword !== confirmPassword) {
      nextErrors.confirm = "Passwords do not match";
    }

    if (nextErrors.newPassword || nextErrors.confirm) {
      setFieldErrors(nextErrors);
      if (nextErrors.newPassword) {
        newPasswordRef.current?.focus();
      } else {
        confirmPasswordRef.current?.focus();
      }
      return;
    }

    setIsSubmitting(true);
    try {
      await confirmPasswordReset(token, parsed.data!.newPassword);
      clearAuth();
      setSucceeded(true);
    } catch (err) {
      setFormError(formatAuthErrorMessage(err).message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell>
      <AuthCard>
        <AuthBrandHeader badge="reset-password" subtitle="Choose a new password" />

        {!token ? (
          <div role="alert" className="space-y-4 text-center py-2">
            <div className="mx-auto h-12 w-12 rounded-[var(--radius-card)] bg-[var(--status-danger-soft)] border border-danger/30 flex items-center justify-center">
              <XCircle className="h-6 w-6 text-danger" />
            </div>
            <p className="text-sm text-danger">
              Password reset link is missing a valid token. Request a new link to continue.
            </p>
            <Link
              to="/forgot-password"
              className="inline-flex items-center justify-center rounded-[var(--radius-control)] bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
            >
              Request Password Reset
            </Link>
          </div>
        ) : succeeded ? (
          <div role="status" className="space-y-4 text-center py-2">
            <div className="mx-auto h-12 w-12 rounded-[var(--radius-card)] bg-forest-soft border border-forest/30 flex items-center justify-center">
              <CheckCircle2 className="h-7 w-7 text-forest" />
            </div>
            <div className="space-y-1">
              <h2 className="font-display text-lg font-medium text-text">Password updated</h2>
              <p className="text-sm text-[var(--text-secondary)]">
                Your password has been reset. Please log in with your new password.
              </p>
            </div>
            <Link
              to="/login"
              className="inline-flex items-center justify-center rounded-[var(--radius-control)] bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
            >
              Sign In
            </Link>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
            {formError && <AuthAlertBanner message={formError} />}

            <div className="space-y-1.5">
              <label htmlFor="new-password" className={AUTH_LABEL_CLASS}>
                New Password
              </label>
              <div className="relative">
                <input
                  ref={newPasswordRef}
                  id="new-password"
                  name="newPassword"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  required
                  aria-invalid={Boolean(fieldErrors.newPassword)}
                  aria-describedby={fieldErrors.newPassword ? "new-password-error" : undefined}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 10 characters"
                  className={authInputClass(Boolean(fieldErrors.newPassword), "pr-10 font-mono")}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute inset-y-0 right-0 px-3 flex items-center text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded-r-[var(--radius-control)] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <PasswordStrengthMeter password={newPassword} />
              {fieldErrors.newPassword && (
                <p id="new-password-error" role="alert" className="text-xs text-danger font-medium">
                  {fieldErrors.newPassword}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="confirm-password" className={AUTH_LABEL_CLASS}>
                Confirm New Password
              </label>
              <input
                ref={confirmPasswordRef}
                id="confirm-password"
                name="confirmPassword"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                aria-invalid={Boolean(fieldErrors.confirm)}
                aria-describedby={fieldErrors.confirm ? "confirm-password-error" : undefined}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter your new password"
                className={authInputClass(Boolean(fieldErrors.confirm), "font-mono")}
              />
              {fieldErrors.confirm && (
                <p
                  id="confirm-password-error"
                  role="alert"
                  className="text-xs text-danger font-medium"
                >
                  {fieldErrors.confirm}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              aria-busy={isSubmitting}
              className="w-full py-2.5 px-4 rounded-[var(--radius-control)] bg-primary hover:bg-primary-hover text-primary-foreground font-semibold text-sm shadow-[var(--shadow-sm)] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Resetting password...</span>
                </>
              ) : (
                <span>Reset Password</span>
              )}
            </button>
          </form>
        )}
      </AuthCard>
    </AuthShell>
  );
}
