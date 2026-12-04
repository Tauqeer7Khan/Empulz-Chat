import React, { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Trash2 } from "lucide-react";
import { deleteAccountSchema } from "@empulz/shared";
import { deleteAccount } from "../../lib/auth-api";
import { formatAuthErrorMessage, type FormattedAuthError } from "../../lib/error-formatter";
import { useAuthStore } from "../../stores/auth";
import { useUiStore } from "../../stores/ui";
import { AUTH_LABEL_CLASS, AuthAlertBanner, authInputClass } from "./auth-shell";

/**
 * Danger Zone / Delete Account card rendered within Profile Settings.
 * Requires password confirmation in an explicit confirmation dialog before anonymization.
 */
export function DeleteAccountCard() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const showToast = useUiStore((s) => s.showToast);

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<FormattedAuthError | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const passwordInputRef = useRef<HTMLInputElement>(null);

  const openDialog = () => {
    setCurrentPassword("");
    setFieldError(null);
    setFormError(null);
    setIsDialogOpen(true);
  };

  const closeDialog = () => {
    if (isSubmitting) return;
    setIsDialogOpen(false);
    setCurrentPassword("");
    setFieldError(null);
    setFormError(null);
  };

  const handleConfirmDelete = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;

    setFieldError(null);
    setFormError(null);

    const parsed = deleteAccountSchema.safeParse({ currentPassword });
    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? "Current password is required");
      passwordInputRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await deleteAccount(parsed.data);
      clearAuth();
      queryClient.clear();
      setIsDialogOpen(false);
      showToast(res.message || "Your account has been permanently deleted.");
      navigate("/login", { replace: true });
    } catch (err) {
      const formatted = formatAuthErrorMessage(err);
      setFormError(formatted);
      showToast(formatted.message, "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <section
        aria-labelledby="delete-account-heading"
        className="rounded-xl bg-[var(--bg-elevated)] border border-red-500/35 shadow-sm overflow-hidden"
      >
        <div className="px-4 sm:px-6 py-4 border-b border-red-500/20 bg-red-500/5 flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-red-500/15 border border-red-500/30 flex items-center justify-center text-red-500 dark:text-red-400">
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div>
            <h2
              id="delete-account-heading"
              className="text-sm font-semibold text-red-600 dark:text-red-400"
            >
              Danger Zone
            </h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Schedule your account for permanent deletion after a 30-day grace period.
            </p>
          </div>
        </div>

        <div className="p-4 sm:p-6 space-y-4">
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
            Your account will be scheduled for deletion with a{" "}
            <span className="font-semibold text-[var(--text-primary)]">30-day grace period</span>{" "}
            before permanent anonymization to{" "}
            <span className="font-semibold text-[var(--text-primary)]">Deleted User</span>. All
            active sessions are revoked immediately, and you can cancel deletion by signing back in
            during those 30 days.
          </p>

          <div className="pt-1 flex justify-end">
            <button
              type="button"
              onClick={openDialog}
              className="w-full sm:w-auto min-h-[44px] sm:min-h-0 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold shadow-sm transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete Account</span>
            </button>
          </div>
        </div>
      </section>

      {isDialogOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-account-dialog-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-[var(--bg-elevated)] border border-red-500/30 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-[var(--border-hairline)] flex items-center gap-3">
              <div className="h-9 w-9 rounded-lg bg-red-500/15 border border-red-500/30 flex items-center justify-center text-red-500 dark:text-red-400">
                <AlertTriangle className="h-4 w-4" />
              </div>
              <div>
                <h3
                  id="delete-account-dialog-title"
                  className="text-sm font-semibold text-[var(--text-primary)]"
                >
                  Confirm Account Deletion
                </h3>
                <p className="text-xs text-[var(--text-secondary)]">
                  30-day grace period before permanent anonymization.
                </p>
              </div>
            </div>

            <form onSubmit={handleConfirmDelete} noValidate className="p-6 space-y-4">
              {formError && <AuthAlertBanner variant="error" message={formError.message} />}

              <div className="rounded-lg border border-red-500/25 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300 leading-relaxed">
                All active sessions will be signed out immediately. Your account will be permanently
                anonymized as <strong>Deleted User</strong> after 30 days unless you sign back in
                and reactivate it.
              </div>

              <div>
                <label htmlFor="deleteAccountPassword" className={AUTH_LABEL_CLASS}>
                  Enter current password to confirm
                </label>
                <input
                  ref={passwordInputRef}
                  id="deleteAccountPassword"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => {
                    setCurrentPassword(e.target.value);
                    if (fieldError) setFieldError(null);
                    if (formError) setFormError(null);
                  }}
                  placeholder="••••••••••••"
                  aria-invalid={Boolean(fieldError)}
                  className={authInputClass(Boolean(fieldError))}
                />
                {fieldError && (
                  <p className="mt-1.5 text-xs text-red-500 dark:text-red-400">{fieldError}</p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={closeDialog}
                  disabled={isSubmitting}
                  className="px-4 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 cursor-pointer"
                >
                  {isSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Permanently Delete Account</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
