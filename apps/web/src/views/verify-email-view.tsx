import React, { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { CheckCircle2, Loader2, MailWarning, XCircle } from "lucide-react";
import { BRAND_NAME } from "@empulz/shared";
import { Button } from "../components/ui/button";
import { confirmEmailVerification, requestEmailVerification } from "../lib/auth-api";
import { formatAuthErrorMessage } from "../lib/error-formatter";
import { useAuthStore } from "../stores/auth";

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
    <div className="flex-1 flex items-center justify-center bg-background px-4 py-12 text-text">
      <div className="w-full max-w-md bg-surface border border-border rounded-xl shadow-xl p-8 space-y-6 text-center">
        <div className="flex flex-col items-center space-y-2">
          <div className="h-12 w-12 rounded-xl bg-primary text-primary-foreground flex items-center justify-center text-xl font-black shadow-md">
            E
          </div>
          <h1 className="text-xl font-bold tracking-tight text-text">{BRAND_NAME}</h1>
        </div>

        {state === "loading" && (
          <div role="status" className="space-y-3 py-4">
            <Loader2 className="h-8 w-8 animate-spin text-primary mx-auto" />
            <p className="text-sm text-muted">Verifying your email address...</p>
          </div>
        )}

        {state === "success" && (
          <div className="space-y-4 py-2">
            <CheckCircle2 className="h-10 w-10 text-success mx-auto" />
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-text">Email verified</h2>
              <p className="text-sm text-muted">
                Your email address has been confirmed successfully.
              </p>
            </div>
            <div className="pt-2 flex justify-center gap-3">
              {authStatus === "authed" ? (
                <Link
                  to="/"
                  className="inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
                >
                  Go to Chat
                </Link>
              ) : (
                <Link
                  to="/login"
                  className="inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
                >
                  Sign In
                </Link>
              )}
            </div>
          </div>
        )}

        {(state === "error" || state === "missing") && (
          <div className="space-y-4 py-2">
            {state === "error" ? (
              <XCircle className="h-10 w-10 text-danger mx-auto" />
            ) : (
              <MailWarning className="h-10 w-10 text-muted mx-auto" />
            )}
            <div className="space-y-1">
              <h2 className="text-lg font-semibold text-text">
                {state === "missing"
                  ? "Verification link incomplete"
                  : "Invalid or expired verification link"}
              </h2>
              <p className="text-sm text-muted">
                {state === "error" && errorMessage
                  ? errorMessage
                  : "Request a fresh verification email below."}
              </p>
            </div>

            {resendFeedback && (
              <div
                role="status"
                className="rounded-lg border border-border bg-surface/60 px-3 py-2 text-xs text-text"
              >
                {resendFeedback}
              </div>
            )}
            {resendError && (
              <div
                role="alert"
                className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger"
              >
                {resendError}
              </div>
            )}

            <form onSubmit={(e) => void handleRequestNewLink(e)} className="space-y-3 pt-1">
              {!currentUser && (
                <input
                  type="email"
                  required
                  value={resendEmail}
                  onChange={(e) => setResendEmail(e.target.value)}
                  placeholder="Enter your account email"
                  aria-label="Account email"
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-text placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                />
              )}
              <Button type="submit" disabled={resendSending} className="w-full">
                {resendSending && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />}
                Request new link
              </Button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
