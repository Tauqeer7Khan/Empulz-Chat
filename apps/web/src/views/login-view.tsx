import React, { useState, useRef } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { startAuthentication } from "@simplewebauthn/browser";
import { Eye, Fingerprint, EyeOff, Loader2 } from "lucide-react";
import { loginSchema } from "@empulz/shared";
import { useAuthStore, type AuthUser } from "../stores/auth";
import { apiClient, ApiError } from "../lib/api-client";
import { cancelAccountDeletion } from "../lib/auth-api";
import { formatAuthErrorMessage, type FormattedAuthError } from "../lib/error-formatter";
import { sanitizeNext } from "../components/route-guards";
import { LoginDemoPanel } from "../login-demo/LoginDemoPanel"; // LOGIN-DEMO (removable)
import {
  AUTH_LABEL_CLASS,
  AuthAlertBanner,
  AuthBrandHeader,
  AuthCard,
  AuthShell,
  authInputClass,
} from "../components/auth/auth-shell";
import { SiteFooter } from "../components/site-footer";

type LoginResponse =
  | {
      mfaRequired?: false;
      accessToken: string;
      user: AuthUser;
    }
  | {
      mfaRequired: true;
      mfaTicket: string;
    };

export function LoginView() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const setAuth = useAuthStore((s) => s.setAuth);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState<FormattedAuthError | null>(null);
  const [mfaTicket, setMfaTicket] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [pendingDeletionPrompt, setPendingDeletionPrompt] = useState(false);

  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const nextParam = searchParams.get("next");
  const signupLink = nextParam ? `/signup?next=${encodeURIComponent(nextParam)}` : "/signup";

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;

    setFormError(null);
    setFieldErrors({});

    // Client-side Zod validation
    const result = loginSchema.safeParse({ email, password });
    if (!result.success) {
      const issues = result.error.format();
      const newFieldErrors: { email?: string; password?: string } = {};

      if (issues.email?._errors[0]) {
        newFieldErrors.email = issues.email._errors[0];
      }
      if (issues.password?._errors[0]) {
        newFieldErrors.password = issues.password._errors[0];
      }

      setFieldErrors(newFieldErrors);

      // Focus first invalid field
      if (newFieldErrors.email) {
        emailRef.current?.focus();
      } else if (newFieldErrors.password) {
        passwordRef.current?.focus();
      }
      return;
    }

    setIsSubmitting(true);
    setPendingDeletionPrompt(false);
    try {
      const data = await apiClient<LoginResponse>("/auth/login", {
        method: "POST",
        body: JSON.stringify(result.data),
      });

      if ("mfaRequired" in data && data.mfaRequired) {
        setMfaTicket(data.mfaTicket);
        setMfaCode("");
        setUseRecoveryCode(false);
        return;
      }

      setAuth(data.accessToken, data.user);
      const destination = sanitizeNext(nextParam);
      navigate(destination, { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === "ACCOUNT_PENDING_DELETION") {
        setPendingDeletionPrompt(true);
      }
      setFormError(formatAuthErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleReactivateAccount = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setFormError(null);
    try {
      await cancelAccountDeletion({ email, password });
      setPendingDeletionPrompt(false);
      const data = await apiClient<LoginResponse>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      if ("mfaRequired" in data && data.mfaRequired) {
        setMfaTicket(data.mfaTicket);
        setMfaCode("");
        setUseRecoveryCode(false);
        return;
      }
      setAuth(data.accessToken, data.user);
      navigate(sanitizeNext(nextParam), { replace: true });
    } catch (err) {
      setFormError(formatAuthErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePasskeySignIn = async () => {
    if (isSubmitting) return;
    setFormError(null);
    setIsSubmitting(true);
    try {
      const options = await apiClient<Parameters<typeof startAuthentication>[0]["optionsJSON"]>(
        "/auth/passkeys/auth-options",
        { method: "POST" },
      );
      const authResponse = await startAuthentication({ optionsJSON: options });
      const data = await apiClient<{ accessToken: string; user: AuthUser }>(
        "/auth/passkeys/auth-verify",
        {
          method: "POST",
          body: JSON.stringify({ response: authResponse }),
        },
      );
      setAuth(data.accessToken, data.user);
      const destination = sanitizeNext(nextParam);
      navigate(destination, { replace: true });
    } catch (err) {
      setFormError(formatAuthErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleMfaSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting || !mfaTicket) return;
    setFormError(null);
    setIsSubmitting(true);
    try {
      const data = await apiClient<{ accessToken: string; user: AuthUser }>("/auth/mfa/verify", {
        method: "POST",
        body: JSON.stringify({
          mfaTicket,
          code: mfaCode.trim(),
          isRecoveryCode: useRecoveryCode,
        }),
      });
      setAuth(data.accessToken, data.user);
      const destination = sanitizeNext(nextParam);
      navigate(destination, { replace: true });
    } catch (err) {
      setFormError(formatAuthErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthShell>
      <AuthCard>
        <AuthBrandHeader
          badge={mfaTicket ? "2fa challenge" : "login"}
          subtitle={
            mfaTicket
              ? "Enter your 6-digit authenticator code or a one-time recovery code"
              : "Sign in to establish a real-time workspace session"
          }
        />
        {/* Global Error Alert */}
        {formError && (
          <AuthAlertBanner message={formError.message} requestId={formError.requestId} />
        )}
        {mfaTicket ? (
          <form onSubmit={handleMfaSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="mfa-code" className={AUTH_LABEL_CLASS}>
                {useRecoveryCode ? "Recovery Code" : "6-Digit Authenticator Code"}
              </label>
              <input
                id="mfa-code"
                name="mfaCode"
                type="text"
                inputMode={useRecoveryCode ? "text" : "numeric"}
                required
                value={mfaCode}
                onChange={(e) => setMfaCode(e.target.value)}
                className={authInputClass(false)}
                placeholder={useRecoveryCode ? "ABCD1234EF" : "123456"}
              />
            </div>

            <div className="flex items-center justify-between text-xs">
              <button
                type="button"
                onClick={() => {
                  setUseRecoveryCode((prev) => !prev);
                  setMfaCode("");
                  setFormError(null);
                }}
                className="text-primary hover:underline cursor-pointer"
              >
                {useRecoveryCode ? "Use authenticator code" : "Use recovery code"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMfaTicket(null);
                  setMfaCode("");
                  setFormError(null);
                }}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Back to login
              </button>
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
                  <span>Verifying...</span>
                </>
              ) : (
                <span>Verify</span>
              )}
            </button>
          </form>
        ) : (
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {pendingDeletionPrompt && (
              <div
                role="alert"
                className="rounded-[var(--radius-control)] border border-warning/40 bg-[var(--status-warning-soft)] p-3 text-xs text-warning space-y-2"
              >
                <p>
                  Your account is scheduled for deletion. Do you want to cancel deletion and restore
                  your account?
                </p>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleReactivateAccount}
                  className="px-3 py-1.5 rounded-[var(--radius-row)] bg-warning hover:opacity-90 text-primary-foreground font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50"
                >
                  Cancel Deletion & Restore Account
                </button>
              </div>
            )}
            {/* Email Field */}
            <div className="space-y-1.5">
              <label htmlFor="email" className={AUTH_LABEL_CLASS}>
                Email Address
              </label>
              <input
                ref={emailRef}
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                required
                aria-invalid={!!fieldErrors.email}
                aria-describedby={fieldErrors.email ? "email-error" : undefined}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={authInputClass(!!fieldErrors.email)}
                placeholder="you@example.com"
              />
              {fieldErrors.email && (
                <p id="email-error" role="alert" className="text-xs text-danger font-medium mt-1">
                  {fieldErrors.email}
                </p>
              )}
            </div>

            {/* Password Field */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="password" className={AUTH_LABEL_CLASS}>
                  Password
                </label>
                <Link
                  to="/forgot-password"
                  className="text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded px-1"
                >
                  Forgot password?
                </Link>
              </div>
              <div className="relative">
                <input
                  ref={passwordRef}
                  id="password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  aria-invalid={!!fieldErrors.password}
                  aria-describedby={fieldErrors.password ? "password-error" : undefined}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={authInputClass(!!fieldErrors.password, "pr-10")}
                  placeholder="••••••••••"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute inset-y-0 right-0 px-3 flex items-center text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded-r-[var(--radius-control)] cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {fieldErrors.password && (
                <p
                  id="password-error"
                  role="alert"
                  className="text-xs text-danger font-medium mt-1"
                >
                  {fieldErrors.password}
                </p>
              )}
            </div>

            {/* Submit Button */}
            <button
              type="submit"
              disabled={isSubmitting}
              aria-busy={isSubmitting}
              className="w-full mt-2 py-2.5 px-4 rounded-[var(--radius-control)] bg-primary hover:bg-primary-hover text-primary-foreground font-semibold text-sm shadow-[var(--shadow-sm)] transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Signing in...</span>
                </>
              ) : (
                <span>Sign In</span>
              )}
            </button>

            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => void handlePasskeySignIn()}
              className="w-full py-2 px-4 rounded-[var(--radius-control)] border border-[var(--border-subtle)] bg-surface hover:bg-[var(--bg-hover)] text-text font-medium text-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
            >
              <Fingerprint className="h-4 w-4 text-primary" />
              <span>Sign in with Passkey</span>
            </button>
          </form>
        )}
        <LoginDemoPanel /> {/* LOGIN-DEMO (removable) */}
        {/* Footer Link */}
        <div className="text-center pt-2 border-t border-[var(--border-hairline)] text-xs text-muted">
          Don&apos;t have an account?{" "}
          <Link
            to={signupLink}
            className="font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded px-1"
          >
            Create account
          </Link>
        </div>
      </AuthCard>
      <SiteFooter className="mt-4 border-t-0" />
    </AuthShell>
  );
}
