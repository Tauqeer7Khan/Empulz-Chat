import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, UserPlus } from "lucide-react";
import { Button } from "../components/ui/button";
import { SplashScreen } from "../components/route-guards";
import { ApiError } from "../lib/api-client";
import {
  extractInviteTokenFromHash,
  redeemInviteToken,
  setLastWorkspaceId,
  workspaceKeys,
} from "../lib/workspace-api";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";

export function InviteView() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const authStatus = useAuthStore((s) => s.status);
  const pendingInviteToken = useUiStore((s) => s.pendingInviteToken);
  const setPendingInviteToken = useUiStore((s) => s.setPendingInviteToken);
  const clearPendingInviteToken = useUiStore((s) => s.clearPendingInviteToken);

  const [isRedeeming, setIsRedeeming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Immediately read #t=<token> from URL fragment, persist in memory ONLY, and clear location.hash.
  const rawHash = location.hash || (typeof window !== "undefined" ? window.location.hash : "");
  const hashToken = extractInviteTokenFromHash(rawHash);

  useEffect(() => {
    if (hashToken && pendingInviteToken !== hashToken) {
      setPendingInviteToken(hashToken);
    }
    if (rawHash && typeof window !== "undefined") {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    }
  }, [rawHash, hashToken, pendingInviteToken, setPendingInviteToken]);

  const activeToken = hashToken ?? pendingInviteToken;

  // Wait until hash token has been stripped from URL & persisted in memory before redirecting.
  if (authStatus === "bootstrapping" || Boolean(hashToken && pendingInviteToken !== hashToken)) {
    return <SplashScreen />;
  }

  if (authStatus === "guest") {
    return <Navigate to="/login?next=/invite" replace />;
  }

  const handleJoinClick = async () => {
    if (!activeToken || isRedeeming) return;
    setError(null);
    setIsRedeeming(true);
    try {
      const res = await redeemInviteToken(activeToken);
      clearPendingInviteToken();
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
      setLastWorkspaceId(res.workspaceId);
      navigate(`/w/${res.workspaceId}`, { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.statusCode === 429) {
        setError(
          err.retryAfter
            ? `Too many invite attempts. Try again in ${err.retryAfter} seconds.`
            : "Too many invite attempts. Please wait and try again.",
        );
      } else {
        setError("This invite is invalid or expired");
      }
    } finally {
      setIsRedeeming(false);
    }
  };

  return (
    <div className="paper-canvas flex-1 flex items-center justify-center bg-background text-text p-6">
      <div className="relative z-10 w-full max-w-md bg-surface border border-[var(--border-hairline)] rounded-[var(--radius-card)] shadow-[var(--shadow-sm)] p-8 text-center space-y-6">
        <div className="mx-auto h-12 w-12 rounded-[var(--radius-control)] bg-[var(--accent-primary-soft)] border border-primary/20 text-primary flex items-center justify-center">
          <UserPlus className="h-6 w-6" />
        </div>

        {!activeToken ? (
          <div className="space-y-4">
            <h1 className="font-display text-xl font-medium text-text">Invite unavailable</h1>
            <p role="alert" className="text-sm text-danger">
              This invite is invalid or expired
            </p>
            <Link
              to="/"
              className="inline-flex items-center justify-center px-4 py-2 rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary-hover"
            >
              Go to workspaces
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            <h1 className="text-xl font-bold text-text">Join workspace?</h1>
            <p className="text-sm text-muted">
              Click below to accept this workspace invitation and join the #general channel.
            </p>

            {error && (
              <p
                role="alert"
                className="p-3 rounded-lg bg-danger/10 border border-danger/30 text-danger text-sm"
              >
                {error}
              </p>
            )}

            <div className="flex flex-col sm:flex-row gap-3 justify-center pt-2">
              <Button onClick={handleJoinClick} disabled={isRedeeming} className="gap-2">
                {isRedeeming && <Loader2 className="h-4 w-4 animate-spin" />}
                Join
              </Button>
              <Link
                to="/"
                onClick={() => clearPendingInviteToken()}
                className="inline-flex items-center justify-center px-4 py-2 rounded-md text-sm font-medium border border-border bg-background hover:bg-surface text-text"
              >
                Cancel
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
