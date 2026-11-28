import React, { useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { BRAND_NAME, resetPasswordConfirmSchema } from "@empulz/shared";
import { CheckCircle2, Eye, EyeOff, Loader2, XCircle } from "lucide-react";
import { confirmPasswordReset } from "../lib/auth-api";
import { formatAuthErrorMessage } from "../lib/error-formatter";
import { useAuthStore } from "../stores/auth";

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
    <div className="min-h-screen flex items-center justify-center bg-background px-4 py-12 text-text">
      <div className="w-full max-w-md bg-surface border border-border rounded-xl shadow-xl p-8 space-y-6">
        <div className="flex flex-col items-center text-center space-y-2">
          <div className="h-12 w-12 rounded-xl bg-primary text-primary-foreground flex items-center justify-center text-xl font-black shadow-md">
            E
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-text">{BRAND_NAME}</h1>
          <p className="text-sm text-muted">Choose a new password</p>
        </div>

        {!token ? (
          <div role="alert" className="space-y-4 text-center py-2">
            <XCircle className="h-10 w-10 text-danger mx-auto" />
            <p className="text-sm text-danger">
              Password reset link is missing a valid token. Request a new link to continue.
            </p>
            <Link
              to="/forgot-password"
              className="inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
            >
              Request Password Reset
            </Link>
          </div>
        ) : succeeded ? (
          <div role="status" className="space-y-4 text-center py-2">
            <CheckCircle2 className="h-10 w-10 text-success mx-auto" />
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-text">Password updated</h2>
              <p className="text-sm text-muted">
                Your password has been reset. Please log in with your new password.
              </p>
            </div>
            <Link
              to="/login"
              className="inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
            >
              Sign In
            </Link>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
            {formError && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-danger/10 border border-danger/30 text-danger text-sm"
              >
                {formError}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="new-password" className="block text-xs font-semibold text-text">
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
                  className={`w-full px-3 py-2 pr-10 rounded-lg bg-surface border text-sm text-text placeholder-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                    fieldErrors.newPassword
                      ? "border-danger focus-visible:ring-danger"
                      : "border-border"
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute inset-y-0 right-0 px-3 flex items-center text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded-r-lg"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {fieldErrors.newPassword && (
                <p id="new-password-error" role="alert" className="text-xs text-danger font-medium">
                  {fieldErrors.newPassword}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="confirm-password" className="block text-xs font-semibold text-text">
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
                className={`w-full px-3 py-2 rounded-lg bg-surface border text-sm text-text placeholder-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                  fieldErrors.confirm ? "border-danger focus-visible:ring-danger" : "border-border"
                }`}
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
              className="w-full py-2.5 px-4 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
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
      </div>
    </div>
  );
}
