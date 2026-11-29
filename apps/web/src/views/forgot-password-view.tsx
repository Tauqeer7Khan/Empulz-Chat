import React, { useRef, useState } from "react";
import { Link } from "react-router";
import { forgotPasswordRequestSchema } from "@empulz/shared";
import { CheckCircle2, Loader2 } from "lucide-react";
import { requestPasswordReset } from "../lib/auth-api";
import { formatAuthErrorMessage } from "../lib/error-formatter";
import {
  AUTH_LABEL_CLASS,
  AuthAlertBanner,
  AuthBrandHeader,
  AuthCard,
  AuthShell,
  authInputClass,
} from "../components/auth/auth-shell";

export function ForgotPasswordView() {
  const emailRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldError(null);
    setFormError(null);

    const parsed = forgotPasswordRequestSchema.safeParse({ email });
    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? "Please enter a valid email address");
      emailRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      await requestPasswordReset(parsed.data.email);
      setSubmitted(true);
    } catch (err) {
      setFormError(formatAuthErrorMessage(err).message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell>
      <AuthCard>
        <AuthBrandHeader badge="recovery" subtitle="Reset your password" />

        {submitted ? (
          <div role="status" className="space-y-4 text-center py-2">
            <div className="mx-auto h-12 w-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
              <CheckCircle2 className="h-7 w-7 text-emerald-500" />
            </div>
            <p className="text-sm text-[var(--text-primary)]">
              If an account exists for that email, we&apos;ve sent reset instructions.
            </p>
            <div className="pt-2">
              <Link
                to="/login"
                className="inline-flex items-center justify-center rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500"
              >
                Return to sign in
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
            {formError && <AuthAlertBanner message={formError} />}

            <p className="text-xs text-[var(--text-muted)]">
              Single-use reset tokens expire after 15 minutes and invalidate prior links.
            </p>

            <div className="space-y-1.5">
              <label htmlFor="reset-email" className={AUTH_LABEL_CLASS}>
                Email Address
              </label>
              <input
                ref={emailRef}
                id="reset-email"
                name="email"
                type="email"
                autoComplete="email"
                required
                aria-invalid={Boolean(fieldError)}
                aria-describedby={fieldError ? "reset-email-error" : undefined}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className={authInputClass(Boolean(fieldError))}
              />
              {fieldError && (
                <p
                  id="reset-email-error"
                  role="alert"
                  className="text-xs text-rose-500 font-medium"
                >
                  {fieldError}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              aria-busy={isSubmitting}
              className="w-full py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-sm shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Sending reset link...</span>
                </>
              ) : (
                <span>Send Reset Link</span>
              )}
            </button>

            <div className="text-center pt-2 border-t border-[var(--border-hairline)] text-xs text-[var(--text-muted)]">
              <Link
                to="/login"
                className="font-semibold text-indigo-500 dark:text-indigo-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded px-1"
              >
                Return to sign in
              </Link>
            </div>
          </form>
        )}
      </AuthCard>
    </AuthShell>
  );
}
