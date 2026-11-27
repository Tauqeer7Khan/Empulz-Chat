import React, { useState, useRef } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { BRAND_NAME, signupSchema } from "@empulz/shared";
import { useAuthStore, type AuthUser } from "../stores/auth";
import { apiClient } from "../lib/api-client";
import { formatAuthErrorMessage, type FormattedAuthError } from "../lib/error-formatter";
import { sanitizeNext } from "../components/route-guards";

interface SignupResponse {
  accessToken: string;
  user: AuthUser;
}

export function SignupView() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const setAuth = useAuthStore((s) => s.setAuth);

  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [fieldErrors, setFieldErrors] = useState<{
    displayName?: string;
    email?: string;
    password?: string;
  }>({});
  const [formError, setFormError] = useState<FormattedAuthError | null>(null);

  const displayNameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const nextParam = searchParams.get("next");
  const loginLink = nextParam ? `/login?next=${encodeURIComponent(nextParam)}` : "/login";

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSubmitting) return;

    setFormError(null);
    setFieldErrors({});

    // Client-side Zod validation
    const result = signupSchema.safeParse({ displayName, email, password });
    if (!result.success) {
      const issues = result.error.format();
      const newFieldErrors: { displayName?: string; email?: string; password?: string } = {};

      if (issues.displayName?._errors[0]) {
        newFieldErrors.displayName = issues.displayName._errors[0];
      }
      if (issues.email?._errors[0]) {
        newFieldErrors.email = issues.email._errors[0];
      }
      if (issues.password?._errors[0]) {
        newFieldErrors.password = issues.password._errors[0];
      }

      setFieldErrors(newFieldErrors);

      // Focus first invalid field
      if (newFieldErrors.displayName) {
        displayNameRef.current?.focus();
      } else if (newFieldErrors.email) {
        emailRef.current?.focus();
      } else if (newFieldErrors.password) {
        passwordRef.current?.focus();
      }
      return;
    }

    setIsSubmitting(true);
    try {
      const data = await apiClient<SignupResponse>("/auth/signup", {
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
    <div className="min-h-screen flex items-center justify-center bg-background px-4 py-12 text-text">
      <div className="w-full max-w-md bg-surface border border-border rounded-xl shadow-xl p-8 space-y-6">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center space-y-2">
          <div className="h-12 w-12 rounded-xl bg-primary text-primary-foreground flex items-center justify-center text-xl font-black shadow-md">
            E
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-text">{BRAND_NAME}</h1>
          <p className="text-sm text-muted">Create your account</p>
        </div>

        {/* Global Error Alert */}
        {formError && (
          <div
            role="alert"
            className="p-3.5 rounded-lg bg-danger/10 border border-danger/30 text-danger text-sm flex flex-col gap-1"
          >
            <span>{formError.message}</span>
            {formError.requestId && (
              <span className="text-xs text-muted font-mono">
                Request ID: {formError.requestId}
              </span>
            )}
          </div>
        )}

        {/* Signup Form */}
        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {/* Display Name Field */}
          <div className="space-y-1.5">
            <label htmlFor="displayName" className="block text-xs font-semibold text-text">
              Display Name
            </label>
            <input
              ref={displayNameRef}
              id="displayName"
              name="displayName"
              type="text"
              autoComplete="name"
              required
              aria-invalid={!!fieldErrors.displayName}
              aria-describedby={fieldErrors.displayName ? "displayName-error" : undefined}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className={`w-full px-3 py-2 rounded-lg bg-surface border text-sm text-text placeholder-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                fieldErrors.displayName
                  ? "border-danger focus-visible:ring-danger"
                  : "border-border"
              }`}
              placeholder="Alex Rivers"
            />
            {fieldErrors.displayName && (
              <p
                id="displayName-error"
                role="alert"
                className="text-xs text-danger font-medium mt-1"
              >
                {fieldErrors.displayName}
              </p>
            )}
          </div>

          {/* Email Field */}
          <div className="space-y-1.5">
            <label htmlFor="email" className="block text-xs font-semibold text-text">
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
              className={`w-full px-3 py-2 rounded-lg bg-surface border text-sm text-text placeholder-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                fieldErrors.email ? "border-danger focus-visible:ring-danger" : "border-border"
              }`}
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
            <label htmlFor="password" className="block text-xs font-semibold text-text">
              Password (min 10 characters)
            </label>
            <div className="relative">
              <input
                ref={passwordRef}
                id="password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                required
                aria-invalid={!!fieldErrors.password}
                aria-describedby={fieldErrors.password ? "password-error" : undefined}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={`w-full px-3 py-2 pr-10 rounded-lg bg-surface border text-sm text-text placeholder-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                  fieldErrors.password ? "border-danger focus-visible:ring-danger" : "border-border"
                }`}
                placeholder="••••••••••"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute inset-y-0 right-0 px-3 flex items-center text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded-r-lg"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {fieldErrors.password && (
              <p id="password-error" role="alert" className="text-xs text-danger font-medium mt-1">
                {fieldErrors.password}
              </p>
            )}
          </div>

          {/* Submit Button */}
          <button
            type="submit"
            disabled={isSubmitting}
            aria-busy={isSubmitting}
            className="w-full mt-2 py-2.5 px-4 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Creating account...</span>
              </>
            ) : (
              <span>Create Account</span>
            )}
          </button>
        </form>

        {/* Footer Link */}
        <div className="text-center pt-2 text-xs text-muted">
          Already have an account?{" "}
          <Link
            to={loginLink}
            className="font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded px-1"
          >
            Sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
