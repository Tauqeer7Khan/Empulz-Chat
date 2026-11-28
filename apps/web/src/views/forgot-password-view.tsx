import React, { useRef, useState } from "react";
import { Link } from "react-router";
import { BRAND_NAME, forgotPasswordRequestSchema } from "@empulz/shared";
import { CheckCircle2, Loader2 } from "lucide-react";
import { requestPasswordReset } from "../lib/auth-api";
import { formatAuthErrorMessage } from "../lib/error-formatter";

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
    <div className="min-h-screen flex items-center justify-center bg-background px-4 py-12 text-text">
      <div className="w-full max-w-md bg-surface border border-border rounded-xl shadow-xl p-8 space-y-6">
        <div className="flex flex-col items-center text-center space-y-2">
          <div className="h-12 w-12 rounded-xl bg-primary text-primary-foreground flex items-center justify-center text-xl font-black shadow-md">
            E
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-text">{BRAND_NAME}</h1>
          <p className="text-sm text-muted">Reset your password</p>
        </div>

        {submitted ? (
          <div role="status" className="space-y-4 text-center py-2">
            <CheckCircle2 className="h-10 w-10 text-success mx-auto" />
            <p className="text-sm text-text">
              If an account exists for that email, we&apos;ve sent reset instructions.
            </p>
            <div className="pt-2">
              <Link
                to="/login"
                className="inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
              >
                Return to sign in
              </Link>
            </div>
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
              <label htmlFor="reset-email" className="block text-xs font-semibold text-text">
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
                className={`w-full px-3 py-2 rounded-lg bg-surface border text-sm text-text placeholder-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                  fieldError ? "border-danger focus-visible:ring-danger" : "border-border"
                }`}
              />
              {fieldError && (
                <p id="reset-email-error" role="alert" className="text-xs text-danger font-medium">
                  {fieldError}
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
                  <span>Sending reset link...</span>
                </>
              ) : (
                <span>Send Reset Link</span>
              )}
            </button>

            <div className="text-center pt-1 text-xs text-muted">
              <Link
                to="/login"
                className="font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded px-1"
              >
                Return to sign in
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
