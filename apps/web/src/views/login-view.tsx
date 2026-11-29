import React, { useState, useRef } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { loginSchema } from "@empulz/shared";
import { useAuthStore, type AuthUser } from "../stores/auth";
import { apiClient } from "../lib/api-client";
import { formatAuthErrorMessage, type FormattedAuthError } from "../lib/error-formatter";
import { sanitizeNext } from "../components/route-guards";
import {
  AUTH_LABEL_CLASS,
  AuthAlertBanner,
  AuthBrandHeader,
  AuthCard,
  AuthShell,
  authInputClass,
} from "../components/auth/auth-shell";

interface LoginResponse {
  accessToken: string;
  user: AuthUser;
}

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
    try {
      const data = await apiClient<LoginResponse>("/auth/login", {
        method: "POST",
        body: JSON.stringify(result.data),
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
          badge="login"
          subtitle="Sign in to establish a real-time workspace session"
        />

        {/* Global Error Alert */}
        {formError && (
          <AuthAlertBanner message={formError.message} requestId={formError.requestId} />
        )}

        {/* Login Form */}
        <form onSubmit={handleSubmit} noValidate className="space-y-4">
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
              <p id="email-error" role="alert" className="text-xs text-rose-500 font-medium mt-1">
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
                className="text-xs font-medium text-indigo-500 dark:text-indigo-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded px-1"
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
                className="absolute inset-y-0 right-0 px-3 flex items-center text-[var(--text-muted)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-r-lg cursor-pointer"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {fieldErrors.password && (
              <p
                id="password-error"
                role="alert"
                className="text-xs text-rose-500 font-medium mt-1"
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
            className="w-full mt-2 py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-sm shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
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
        </form>

        {/* Footer Link */}
        <div className="text-center pt-2 border-t border-[var(--border-hairline)] text-xs text-[var(--text-muted)]">
          Don&apos;t have an account?{" "}
          <Link
            to={signupLink}
            className="font-semibold text-indigo-500 dark:text-indigo-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded px-1"
          >
            Create account
          </Link>
        </div>
      </AuthCard>
    </AuthShell>
  );
}
