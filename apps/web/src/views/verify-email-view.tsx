import React, { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { CheckCircle2, Loader2, MailWarning, XCircle } from "lucide-react";
import { Button } from "../components/ui/button";
import { confirmEmailVerification, requestEmailVerification } from "../lib/auth-api";
import { formatAuthErrorMessage } from "../lib/error-formatter";
import { useAuthStore } from "../stores/auth";
import {
  AUTH_LABEL_CLASS,
  AuthAlertBanner,
  AuthBrandHeader,
  AuthCard,
  AuthShell,
  authInputClass,
} from "../components/auth/auth-shell";

type VerifyState = "loading" | "success" | "error" | "missing";

const inflightConfirmations = new Map<string, Promise<{ ok: boolean; message: string }>>();

function confirmOnce(token: string) {
  let promise = inflightConfirmations.get(token);
  if (!promise) {
    promise = confirmEmailVerification(token);
    inflightConfirmations.set(token, promise);
  }
  return promise;
}

export function VerifyEmailView() {
  const [searchParams] = useSearchParams();
  const token = (searchParams.get("token") ?? "").trim();

  const authStatus = useAuthStore((s) => s.status);
  const currentUser = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);

  const [state, setState] = useState<VerifyState>(() => (token ? "loading" : "missing"));
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [resendEmail, setResendEmail] = useState<string>("");
  const [resendSending, setResendSending] = useState(false);
  const [resendFeedback, setResendFeedback] = useState<string | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      return;
    }

    let cancelled = false;
    void confirmOnce(token)
      .then(() => {
        if (cancelled) return;
        const latestUser = useAuthStore.getState().user;
        if (latestUser) {
          setUser({ ...latestUser, emailVerified: true });
        }
        setState("success");
      })
      .catch((err) => {
        if (cancelled) return;
        setErrorMessage(
          err instanceof Error && err.message
            ? err.message
            : "Invalid or expired verification link",
        );
        setState("error");
      });

    return () => {
      cancelled = true;
    };
  }, [token, setUser]);

  const handleRequestNewLink = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setResendSending(true);
    setResendError(null);
    setResendFeedback(null);
    try {
      const targetEmail = currentUser?.email ? undefined : resendEmail.trim() || undefined;
      const res = await requestEmailVerification(targetEmail);
      setResendFeedback(res.message);
    } catch (err) {
      setResendError(formatAuthErrorMessage(err).message);
    } finally {
      setResendSending(false);
    }
  };

  return (
    <AuthShell>
      <AuthCard className="text-center">
        <AuthBrandHeader badge="verify-email" subtitle="Account email address verification" />

        {state === "loading" && (
          <div role="status" className="space-y-3 py-4">
            <Loader2 className="h-8 w-8 animate-spin text-primary mx-auto" />
            <p className="text-sm text-[var(--text-secondary)]">Verifying your email address...</p>
          </div>
        )}

        {state === "success" && (
          <div className="space-y-4 py-2">
            <div className="mx-auto h-12 w-12 rounded-[var(--radius-card)] bg-forest-soft border border-forest/30 flex items-center justify-center">
              <CheckCircle2 className="h-7 w-7 text-forest" />
            </div>
            <div className="space-y-1">
              <h2 className="font-display text-lg font-medium text-text">Email verified</h2>
              <p className="text-sm text-[var(--text-secondary)]">
                Your email address has been confirmed successfully.
              </p>
            </div>
            <div className="pt-2 flex justify-center gap-3">
              {authStatus === "authed" ? (
                <Link
                  to="/"
                  className="inline-flex items-center justify-center rounded-[var(--radius-control)] bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
                >
                  Go to Chat
                </Link>
              ) : (
                <Link
                  to="/login"
                  className="inline-flex items-center justify-center rounded-[var(--radius-control)] bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary-hover"
                >
                  Sign In
                </Link>
              )}
            </div>
          </div>
        )}

        {(state === "error" || state === "missing") && (
          <div className="space-y-4 py-2">
            <div className="mx-auto h-12 w-12 rounded-[var(--radius-card)] bg-background border border-[var(--border-hairline)] flex items-center justify-center">
              {state === "error" ? (
                <XCircle className="h-6 w-6 text-danger" />
              ) : (
                <MailWarning className="h-6 w-6 text-muted" />
              )}
            </div>
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-[var(--text-primary)]">
                {state === "missing"
                  ? "Verification link incomplete"
                  : "Invalid or expired verification link"}
              </h2>
              <p className="text-sm text-[var(--text-secondary)]">
                {state === "error" && errorMessage
                  ? errorMessage
                  : "Request a fresh verification email below."}
              </p>
            </div>

            {resendFeedback && <AuthAlertBanner variant="info" message={resendFeedback} />}
            {resendError && <AuthAlertBanner variant="error" message={resendError} />}

            <form
              onSubmit={(e) => void handleRequestNewLink(e)}
              className="space-y-3 pt-1 text-left"
            >
              {!currentUser && (
                <div className="space-y-1.5">
                  <label htmlFor="resend-email" className={AUTH_LABEL_CLASS}>
                    Account email
                  </label>
                  <input
                    id="resend-email"
                    type="email"
                    required
                    value={resendEmail}
                    onChange={(e) => setResendEmail(e.target.value)}
                    placeholder="Enter your account email"
                    aria-label="Account email"
                    className={authInputClass(false)}
                  />
                </div>
              )}
              <Button type="submit" disabled={resendSending} className="w-full">
                {resendSending && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />}
                Request new link
              </Button>
            </form>
          </div>
        )}
      </AuthCard>
    </AuthShell>
  );
}
