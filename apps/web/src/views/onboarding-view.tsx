import React, { useState, useRef } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Building2, Link2, Loader2 } from "lucide-react";
import { BRAND_NAME, createWorkspaceSchema } from "@empulz/shared";
import { Button } from "../components/ui/button";
import { ApiError } from "../lib/api-client";
import {
  createWorkspace,
  extractInviteTokenFromInput,
  redeemInviteToken,
  setLastWorkspaceId,
  workspaceKeys,
} from "../lib/workspace-api";
import {
  AUTH_LABEL_CLASS,
  AuthAlertBanner,
  AuthBrandHeader,
  AuthShell,
  authInputClass,
} from "../components/auth/auth-shell";

export function OnboardingView() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Create workspace state
  const [wsName, setWsName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const wsNameRef = useRef<HTMLInputElement>(null);

  // Join invite state
  const [inviteInput, setInviteInput] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [isJoining, setIsJoining] = useState(false);
  const inviteInputRef = useRef<HTMLInputElement>(null);

  const previewSlug = wsName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreating) return;
    setCreateError(null);

    const parsed = createWorkspaceSchema.safeParse({ name: wsName });
    if (!parsed.success) {
      setCreateError(parsed.error.issues[0]?.message ?? "Invalid workspace name");
      wsNameRef.current?.focus();
      return;
    }

    setIsCreating(true);
    try {
      const workspace = await createWorkspace(parsed.data.name);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
      setLastWorkspaceId(workspace.id);
      navigate(`/w/${workspace.id}`, { replace: true });
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Failed to create workspace");
    } finally {
      setIsCreating(false);
    }
  };

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isJoining) return;
    setJoinError(null);

    const token = extractInviteTokenFromInput(inviteInput);
    if (!token) {
      setJoinError("Please paste a valid invite link or token");
      inviteInputRef.current?.focus();
      return;
    }

    setIsJoining(true);
    try {
      const res = await redeemInviteToken(token);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
      setLastWorkspaceId(res.workspaceId);
      navigate(`/w/${res.workspaceId}`, { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.statusCode === 429) {
        setJoinError(
          err.retryAfter
            ? `Too many attempts. Please try again in ${err.retryAfter} seconds.`
            : "Too many attempts. Please try again later.",
        );
      } else {
        setJoinError("This invite is invalid or expired");
      }
    } finally {
      setIsJoining(false);
    }
  };

  return (
    <AuthShell maxWidthClass="max-w-3xl">
      <div className="w-full space-y-8">
        <AuthBrandHeader
          title={`Welcome to ${BRAND_NAME}`}
          badge="onboarding"
          subtitle="Create a new workspace for your team or join an existing one with an invite link."
        />

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Card 1: Create a workspace */}
          <section
            aria-labelledby="create-workspace-heading"
            className="bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-2xl p-6 shadow-2xl flex flex-col justify-between space-y-5"
          >
            <div className="space-y-2">
              <div className="h-10 w-10 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-500 dark:text-indigo-400 flex items-center justify-center">
                <Building2 className="h-5 w-5" />
              </div>
              <h2
                id="create-workspace-heading"
                className="text-lg font-semibold text-[var(--text-primary)]"
              >
                Create a workspace
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Start fresh with a new workspace and auto-created{" "}
                <code className="font-mono text-indigo-500 dark:text-indigo-300">#general</code>{" "}
                channel.
              </p>
            </div>

            <form onSubmit={handleCreateSubmit} noValidate className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="onboarding-ws-name" className={AUTH_LABEL_CLASS}>
                  Workspace name
                </label>
                <input
                  ref={wsNameRef}
                  id="onboarding-ws-name"
                  type="text"
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                  placeholder="Acme Engineering"
                  aria-invalid={!!createError}
                  aria-describedby={createError ? "onboarding-create-error" : undefined}
                  className={authInputClass(!!createError)}
                />
                {createError && (
                  <p
                    id="onboarding-create-error"
                    role="alert"
                    className="text-xs text-rose-500 font-medium"
                  >
                    {createError}
                  </p>
                )}
              </div>

              <div className="px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-[11.5px] text-indigo-500 dark:text-indigo-300 truncate">
                empulz.chat/w/{previewSlug || "workspace"}
              </div>

              <Button type="submit" disabled={isCreating} className="w-full gap-2">
                {isCreating && <Loader2 className="h-4 w-4 animate-spin" />}
                Create workspace
              </Button>
            </form>
          </section>

          {/* Card 2: Join with an invite link */}
          <section
            aria-labelledby="join-invite-heading"
            className="bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-2xl p-6 shadow-2xl flex flex-col justify-between space-y-5"
          >
            <div className="space-y-2">
              <div className="h-10 w-10 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-500 dark:text-indigo-400 flex items-center justify-center">
                <Link2 className="h-5 w-5" />
              </div>
              <h2
                id="join-invite-heading"
                className="text-lg font-semibold text-[var(--text-primary)]"
              >
                Join with an invite link
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Paste a workspace invite link or raw token shared by an admin.
              </p>
            </div>

            <form onSubmit={handleJoinSubmit} noValidate className="space-y-4">
              {joinError && joinError.toLowerCase().includes("too many attempts") && (
                <AuthAlertBanner message={joinError} />
              )}

              <div className="space-y-1.5">
                <label htmlFor="onboarding-invite-token" className={AUTH_LABEL_CLASS}>
                  Invite link or token
                </label>
                <input
                  ref={inviteInputRef}
                  id="onboarding-invite-token"
                  type="text"
                  value={inviteInput}
                  onChange={(e) => setInviteInput(e.target.value)}
                  placeholder="http://localhost:5173/invite#t=..."
                  aria-invalid={!!joinError}
                  aria-describedby={joinError ? "onboarding-join-error" : undefined}
                  className={authInputClass(!!joinError, "font-mono text-xs")}
                />
                {joinError && !joinError.toLowerCase().includes("too many attempts") && (
                  <p
                    id="onboarding-join-error"
                    role="alert"
                    className="text-xs text-rose-500 font-medium"
                  >
                    {joinError}
                  </p>
                )}
              </div>

              <Button type="submit" variant="outline" disabled={isJoining} className="w-full gap-2">
                {isJoining && <Loader2 className="h-4 w-4 animate-spin" />}
                Join workspace
              </Button>
            </form>
          </section>
        </div>
      </div>
    </AuthShell>
  );
}
