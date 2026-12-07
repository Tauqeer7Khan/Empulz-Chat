import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Mail, UserPlus } from "lucide-react";
import { Button } from "../components/ui/button";
import { SplashScreen } from "../components/route-guards";
import { ApiError } from "../lib/api-client";
import {
  acceptInviteToken,
  inspectInviteToken,
  setLastWorkspaceId,
  workspaceKeys,
} from "../lib/workspace-api";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";
import {
  AuthAlertBanner,
  AuthBrandHeader,
  AuthCard,
  AuthShell,
} from "../components/auth/auth-shell";

export function AcceptInviteView() {
  const { token = "" } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const authStatus = useAuthStore((s) => s.status);
  const userEmail = useAuthStore((s) => s.user?.email);
  const showToast = useUiStore((s) => s.showToast);

  const [isAccepting, setIsAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  const inviteQuery = useQuery({
    queryKey: ["invites", "inspect", token] as const,
    queryFn: () => inspectInviteToken(token),
    enabled: token.length > 0,
    retry: false,
  });

  if (authStatus === "bootstrapping" || inviteQuery.isLoading) {
    return <SplashScreen />;
  }

  const nextPath = `/invite/${encodeURIComponent(token)}`;
  const loginHref = `/login?next=${encodeURIComponent(nextPath)}`;
  const signupHref = `/signup?next=${encodeURIComponent(nextPath)}`;

  const handleAccept = async () => {
    if (!token || isAccepting) return;
    setAcceptError(null);
    setIsAccepting(true);
    try {
      const res = await acceptInviteToken(token);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
      setLastWorkspaceId(res.workspaceId);
      showToast(`Joined ${inviteQuery.data?.workspace.name ?? "workspace"}`);
      navigate(`/w/${res.workspaceId}`, { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setAcceptError(err.message);
      } else {
        setAcceptError("Failed to accept invitation");
      }
    } finally {
      setIsAccepting(false);
    }
  };

  return (
    <AuthShell>
      <AuthCard className="text-center">
        <AuthBrandHeader badge="invite" subtitle="Workspace collaboration invitation" />

        {inviteQuery.isError || !inviteQuery.data ? (
          <div className="space-y-4">
            <div className="mx-auto h-12 w-12 rounded-[var(--radius-card)] bg-[var(--status-danger-soft)] border border-danger/30 text-danger flex items-center justify-center">
              <UserPlus className="h-6 w-6" aria-hidden="true" />
            </div>
            <h1 className="font-display text-xl font-medium text-text">Invitation unavailable</h1>
            <p role="alert" className="text-sm text-danger">
              This invitation link is invalid, expired, or has already been accepted.
            </p>
            <Link
              to="/"
              className="inline-flex items-center justify-center px-4 py-2.5 rounded-[var(--radius-control)] text-sm font-semibold bg-primary text-primary-foreground hover:bg-primary-hover"
            >
              Go to workspaces
            </Link>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="p-4 rounded-[var(--radius-control)] bg-subtle border border-[var(--border-hairline)] space-y-2.5">
              <div className="w-12 h-12 rounded-[var(--radius-card)] bg-primary text-primary-foreground font-bold text-lg flex items-center justify-center mx-auto shadow-[var(--shadow-sm)]">
                {inviteQuery.data.workspace.name.slice(0, 2).toUpperCase()}
              </div>
              <p className="text-[11px] font-mono uppercase tracking-wider font-semibold text-primary">
                Workspace Invitation
              </p>
              <h1 className="font-display text-xl font-medium text-text">
                Join {inviteQuery.data.workspace.name} as {inviteQuery.data.role}
              </h1>
              <p className="text-sm text-[var(--text-secondary)]">
                <strong className="text-[var(--text-primary)]">
                  {inviteQuery.data.inviter.displayName}
                </strong>{" "}
                invited you to collaborate in{" "}
                <strong className="text-[var(--text-primary)]">
                  {inviteQuery.data.workspace.name}
                </strong>
                .
              </p>
              {inviteQuery.data.email && (
                <p className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)] font-mono bg-[var(--bg-elevated)] border border-[var(--border-hairline)] px-2.5 py-1 rounded-full">
                  <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{inviteQuery.data.email}</span>
                </p>
              )}
            </div>

            {acceptError && <AuthAlertBanner message={acceptError} />}

            {authStatus === "guest" ? (
              <div className="space-y-3 pt-1">
                <p className="text-xs text-[var(--text-muted)]">
                  Sign in or create an account to accept this invitation.
                </p>
                <div className="flex flex-col sm:flex-row gap-3 justify-center">
                  <Link
                    to={loginHref}
                    className="inline-flex items-center justify-center px-4 py-2.5 rounded-[var(--radius-control)] text-sm font-semibold bg-primary text-primary-foreground hover:bg-primary-hover"
                  >
                    Sign In to Accept
                  </Link>
                  <Link
                    to={signupHref}
                    className="inline-flex items-center justify-center px-4 py-2.5 rounded-[var(--radius-control)] text-sm font-semibold border border-[var(--border-hairline)] bg-surface hover:bg-[var(--bg-hover)] text-text"
                  >
                    Create Account to Accept
                  </Link>
                </div>
              </div>
            ) : (
              <div className="space-y-3 pt-1">
                {inviteQuery.data.email &&
                  userEmail &&
                  inviteQuery.data.email.toLowerCase() !== userEmail.toLowerCase() && (
                    <p
                      role="alert"
                      className="p-3 rounded-[var(--radius-control)] bg-[var(--status-warning-soft)] border border-warning/30 text-warning text-xs"
                    >
                      You are signed in as <strong>{userEmail}</strong>, but this invite was sent to{" "}
                      <strong>{inviteQuery.data.email}</strong>.
                    </p>
                  )}

                <div className="flex flex-col sm:flex-row gap-3 justify-center">
                  <Button
                    onClick={handleAccept}
                    disabled={isAccepting}
                    className="gap-2"
                    data-testid="accept-invite-btn"
                  >
                    {isAccepting ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>Accept Invite</span>
                  </Button>
                  <Link
                    to="/"
                    className="inline-flex items-center justify-center px-4 py-2 rounded-lg text-sm font-medium border border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]"
                  >
                    Cancel
                  </Link>
                </div>
              </div>
            )}
          </div>
        )}
      </AuthCard>
    </AuthShell>
  );
}
