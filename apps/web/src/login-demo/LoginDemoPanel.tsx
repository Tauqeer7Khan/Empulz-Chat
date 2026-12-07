import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { KeyRound } from "lucide-react";
import { AuthAlertBanner } from "../components/auth/auth-shell";
import { sanitizeNext } from "../components/route-guards";
import { Button } from "../components/ui/button";
import { ApiError } from "../lib/api-client";
import { useAuthStore } from "../stores/auth";
import { fetchLoginDemoStatus, loginWithDemoAccount, type LoginDemoAccountSummary } from "./api";

function formatLoginDemoError(err: unknown): { message: string; requestId?: string } {
  if (err instanceof ApiError) {
    if (err.code === "LOGIN_DEMO_NOT_SEEDED") {
      return {
        message: "Test Login is not seeded yet. Run pnpm login-demo:seed.",
        requestId: err.requestId,
      };
    }
    if (err.statusCode === 429) {
      return {
        message: "Too many attempts, try again shortly.",
        requestId: err.requestId,
      };
    }
    return {
      message: "Unable to sign in with Test Login. Please try again.",
      requestId: err.requestId,
    };
  }
  return {
    message: "Unable to sign in with Test Login. Please try again.",
  };
}

export function LoginDemoPanel() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const setAuth = useAuthStore((s) => s.setAuth);

  const [account, setAccount] = useState<LoginDemoAccountSummary | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [demoError, setDemoError] = useState<{ message: string; requestId?: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    void fetchLoginDemoStatus(controller.signal).then((status) => {
      if (!active || !status?.enabled) return;
      setAccount(status.account);
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  if (!account) {
    return null;
  }

  const nextParam = searchParams.get("next");

  const handleTestLogin = async () => {
    if (isPending) return;

    setDemoError(null);
    setIsPending(true);
    try {
      const data = await loginWithDemoAccount();
      setAuth(data.accessToken, data.user);
      navigate(sanitizeNext(nextParam), { replace: true });
    } catch (err) {
      setDemoError(formatLoginDemoError(err));
    } finally {
      setIsPending(false);
    }
  };

  return (
    <section aria-label="Test Login" className="space-y-3 pt-1">
      <div className="flex items-center gap-3 select-none">
        <div className="flex-1 h-px bg-[var(--border-hairline)]" />
        <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted">
          OR
        </span>
        <div className="flex-1 h-px bg-[var(--border-hairline)]" />
      </div>

      {demoError && <AuthAlertBanner message={demoError.message} requestId={demoError.requestId} />}

      <Button
        type="button"
        variant="outline"
        isLoading={isPending}
        aria-busy={isPending}
        data-testid="test-login-button"
        onClick={() => void handleTestLogin()}
        className="w-full gap-2"
      >
        {!isPending && <KeyRound className="h-4 w-4 text-primary" aria-hidden="true" />}
        <span>{isPending ? "Signing in..." : account.label}</span>
      </Button>

      <p className="text-center text-[11px] text-muted">
        {account.description || "For testing only"}
      </p>
    </section>
  );
}
