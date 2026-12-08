import React, { useRef, useState } from "react";
import { Link } from "react-router";
import { forgotPasswordRequestSchema } from "@empulz/shared";
import { CheckCircle2 } from "lucide-react";
import { Button } from "../components/ui/button";
import { requestPasswordReset } from "../lib/auth-api";
import { formatAuthErrorMessage } from "../lib/error-formatter";
import {
  AUTH_ERROR_CLASS,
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
            <div className="mx-auto h-12 w-12 rounded-[var(--radius-card)] bg-forest-soft border border-forest/30 flex items-center justify-center">
              <CheckCircle2 className="h-7 w-7 text-forest" />
            </div>
            <p className="text-sm text-text">
              If an account exists for that email, we&apos;ve sent reset instructions.
            </p>
            <div className="pt-2">
              <Link
                to="/login"
                className="inline-flex items-center justify-center rounded-[var(--radius-control)] bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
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
                <p id="reset-email-error" role="alert" className={AUTH_ERROR_CLASS}>
                  {fieldError}
                </p>
              )}
            </div>

            <Button
              type="submit"
              isLoading={isSubmitting}
              aria-busy={isSubmitting}
              className="w-full py-2.5 font-semibold"
            >
              {isSubmitting ? "Sending reset link..." : "Send Reset Link"}
            </Button>

            <div className="text-center pt-2 border-t border-[var(--border-hairline)] text-xs text-muted">
              <Link
                to="/login"
                className="font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded px-1"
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
