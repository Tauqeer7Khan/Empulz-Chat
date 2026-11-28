import React, { useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Calendar,
  Check,
  Copy,
  GitBranch,
  Link2,
  Loader2,
  LogOut,
  Mail,
  ScrollText,
  ShieldAlert,
  Trash2,
  Users,
} from "lucide-react";
import { WORKSPACE_ROLES, hasRole, type WorkspaceRole } from "@empulz/shared";
import { Button } from "../components/ui/button";
import { AuditLogsTab } from "../components/workspace/audit-logs-tab";
import { WorkspaceRail } from "../components/workspace/workspace-rail";
import { PresenceDot } from "../components/workspace/presence-dot";
import { ApiError } from "../lib/api-client";
import {
  buildInviteUrl,
  clearWorkspaceCache,
  connectGitHub,
  connectGoogleCalendar,
  createWorkspaceInvite,
  disconnectGitHub,
  disconnectGoogleCalendar,
  getGitHubStatus,
  getGoogleCalendarStatus,
  getWorkspacePresence,
  listChannels,
  listWorkspaceInvites,
  listWorkspaceMembers,
  listWorkspaces,
  postGitHubRepoFeed,
  removeWorkspaceMember,
  revokeWorkspaceInvite,
  sendWorkspaceEmailInvite,
  updateWorkspaceMemberRole,
  workspaceKeys,
} from "../lib/workspace-api";
import { messageKeys } from "../lib/message-cache";
import { useAuthStore } from "../stores/auth";
import { setWorkspacePresenceSnapshot, useRealtimeStore } from "../stores/realtime";
import { useUiStore } from "../stores/ui";

export function WorkspaceSettingsView() {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const currentUserId = useAuthStore((s) => s.user?.id ?? "");
  const showToast = useUiStore((s) => s.showToast);
  const presenceMap = useRealtimeStore((s) =>
    workspaceId ? s.presenceByWorkspace[workspaceId] : undefined,
  );

  const [activeTab, setActiveTab] = useState<"members" | "invites" | "audit-logs">("members");
  const [actionError, setActionError] = useState<string | null>(null);
  const [githubConnectedBanner, setGithubConnectedBanner] = useState(() => {
    const searchStr =
      location.search || (typeof window !== "undefined" ? window.location.search : "");
    return new URLSearchParams(searchStr).get("github") === "connected";
  });
  const [googleConnectedBanner, setGoogleConnectedBanner] = useState(() => {
    const searchStr =
      location.search || (typeof window !== "undefined" ? window.location.search : "");
    return new URLSearchParams(searchStr).get("google") === "connected";
  });
  const handledOAuthReturnRef = useRef(false);
  const [isGitHubPending, setIsGitHubPending] = useState(false);
  const [isGooglePending, setIsGooglePending] = useState(false);

  // GitHub Repo Activity Feed form state
  const [feedRepo, setFeedRepo] = useState("facebook/react");
  const [feedChannelId, setFeedChannelId] = useState("");
  const [isPostingFeed, setIsPostingFeed] = useState(false);
  const [feedSuccessMessage, setFeedSuccessMessage] = useState<string | null>(null);
  const [feedErrorMessage, setFeedErrorMessage] = useState<string | null>(null);

  // Invite form state
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"member" | "admin">("member");
  const [isSendingEmailInvite, setIsSendingEmailInvite] = useState(false);
  const [maxUsesInput, setMaxUsesInput] = useState("");
  const [expiresHoursInput, setExpiresHoursInput] = useState("168");
  const [isCreatingInvite, setIsCreatingInvite] = useState(false);
  const [createdInviteLink, setCreatedInviteLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const workspacesQuery = useQuery({
    queryKey: workspaceKeys.all,
    queryFn: listWorkspaces,
  });

  const workspaces = workspacesQuery.data ?? [];
  const activeWorkspace = workspaces.find((w) => w.id === workspaceId);
  const myRole = activeWorkspace?.role ?? "member";
  const canManageInvites = hasRole(myRole, "admin");
  const isOwner = hasRole(myRole, "owner");

  const membersQuery = useQuery({
    queryKey: workspaceKeys.members(workspaceId ?? ""),
    queryFn: () => listWorkspaceMembers(workspaceId!),
    enabled: Boolean(workspaceId),
    retry: false,
  });

  const channelsQuery = useQuery({
    queryKey: workspaceKeys.channels(workspaceId ?? ""),
    queryFn: () => listChannels(workspaceId!),
    enabled: Boolean(workspaceId),
    retry: false,
  });

  const presenceQuery = useQuery({
    queryKey: workspaceKeys.presence(workspaceId ?? ""),
    queryFn: () => getWorkspacePresence(workspaceId!),
    enabled: Boolean(workspaceId),
    refetchInterval: 60_000,
    retry: false,
  });

  useEffect(() => {
    if (workspaceId && presenceQuery.data) {
      setWorkspacePresenceSnapshot(workspaceId, presenceQuery.data);
    }
  }, [workspaceId, presenceQuery.data]);

  const invitesQuery = useQuery({
    queryKey: workspaceKeys.invites(workspaceId ?? ""),
    queryFn: () => listWorkspaceInvites(workspaceId!),
    enabled: Boolean(workspaceId && canManageInvites && activeTab === "invites"),
    retry: false,
  });

  const githubStatusQuery = useQuery({
    queryKey: workspaceKeys.githubStatus(workspaceId ?? ""),
    queryFn: () => getGitHubStatus(workspaceId!),
    enabled: Boolean(workspaceId),
    retry: false,
  });

  const googleStatusQuery = useQuery({
    queryKey: workspaceKeys.googleCalendarStatus(workspaceId ?? ""),
    queryFn: () => getGoogleCalendarStatus(workspaceId!),
    enabled: Boolean(workspaceId),
    retry: false,
  });

  useEffect(() => {
    if (handledOAuthReturnRef.current) return;
    const searchStr =
      location.search || (typeof window !== "undefined" ? window.location.search : "");
    const searchParams = new URLSearchParams(searchStr);
    const hasGithub = searchParams.get("github") === "connected";
    const hasGoogle = searchParams.get("google") === "connected";
    if (hasGithub || hasGoogle) {
      handledOAuthReturnRef.current = true;
      if (hasGithub) {
        showToast("GitHub account connected");
      }
      if (hasGoogle) {
        showToast("Google Calendar connected");
      }
      if (typeof window !== "undefined") {
        const url = new URL(window.location.href);
        url.searchParams.delete("github");
        url.searchParams.delete("google");
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      }
    }
  }, [location.search, showToast]);

  // Redirect cleanly if 403/404 on workspace
  useEffect(() => {
    if (!workspaceId) return;
    if (membersQuery.isError) {
      const err = membersQuery.error;
      if (err instanceof ApiError && (err.statusCode === 403 || err.statusCode === 404)) {
        clearWorkspaceCache(workspaceId);
        void queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
        showToast("Workspace unavailable or access removed", "error");
        navigate("/", { replace: true });
      }
    } else if (workspacesQuery.isSuccess && !activeWorkspace) {
      clearWorkspaceCache(workspaceId);
      showToast("Workspace not found or access denied", "error");
      navigate("/", { replace: true });
    }
  }, [
    workspaceId,
    membersQuery.isError,
    membersQuery.error,
    workspacesQuery.isSuccess,
    activeWorkspace,
    queryClient,
    showToast,
    navigate,
  ]);

  if (!workspaceId) {
    return <Navigate to="/" replace />;
  }

  const handleRoleChange = async (userId: string, nextRole: WorkspaceRole) => {
    setActionError(null);
    try {
      await updateWorkspaceMemberRole(workspaceId, userId, nextRole);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.members(workspaceId) });
      showToast("Member role updated");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to update role");
    }
  };

  const handleRemoveMember = async (userId: string, displayName: string) => {
    setActionError(null);
    try {
      await removeWorkspaceMember(workspaceId, userId);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.members(workspaceId) });
      showToast(`Removed ${displayName} from workspace`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to remove member");
    }
  };

  const handleLeaveWorkspace = async () => {
    setActionError(null);
    try {
      await removeWorkspaceMember(workspaceId, "me");
      clearWorkspaceCache(workspaceId);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
      showToast(`Left ${activeWorkspace?.name ?? "workspace"}`);
      navigate("/", { replace: true });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not leave workspace");
    }
  };

  const handleSendEmailInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSendingEmailInvite || !inviteEmail.trim()) return;
    setActionError(null);
    setIsSendingEmailInvite(true);
    try {
      await sendWorkspaceEmailInvite(workspaceId, {
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      setInviteEmail("");
      setInviteRole("member");
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.invites(workspaceId) });
      showToast("Invitation email sent");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to send invitation email");
    } finally {
      setIsSendingEmailInvite(false);
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreatingInvite) return;
    setActionError(null);
    setCreatedInviteLink(null);
    setCopied(false);

    const maxUsesNum = maxUsesInput.trim() ? Number(maxUsesInput.trim()) : null;
    const expiresNum = expiresHoursInput.trim() ? Number(expiresHoursInput.trim()) : 168;

    setIsCreatingInvite(true);
    try {
      const invite = await createWorkspaceInvite(workspaceId, {
        maxUses: maxUsesNum,
        expiresInHours: expiresNum,
      });
      setCreatedInviteLink(buildInviteUrl(invite.token));
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.invites(workspaceId) });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to create invite");
    } finally {
      setIsCreatingInvite(false);
    }
  };

  const handleCopyInvite = async () => {
    if (!createdInviteLink) return;
    try {
      await navigator.clipboard.writeText(createdInviteLink);
      setCopied(true);
      showToast("Invite link copied to clipboard");
    } catch {
      showToast("Failed to copy link", "error");
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    setActionError(null);
    try {
      await revokeWorkspaceInvite(workspaceId, inviteId);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.invites(workspaceId) });
      showToast("Invite revoked");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to revoke invite");
    }
  };

  const handleConnectGitHub = async () => {
    if (isGitHubPending) return;
    setActionError(null);
    setIsGitHubPending(true);
    try {
      const { authorizeUrl } = await connectGitHub(workspaceId);
      const parsed = new URL(authorizeUrl);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("Invalid GitHub authorization URL");
      }
      window.location.assign(parsed.toString());
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to start GitHub connection");
      setIsGitHubPending(false);
    }
  };

  const handleDisconnectGitHub = async () => {
    if (isGitHubPending) return;
    setActionError(null);
    setIsGitHubPending(true);
    try {
      await disconnectGitHub(workspaceId);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.githubStatus(workspaceId) });
      setGithubConnectedBanner(false);
      showToast("GitHub account disconnected");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to disconnect GitHub");
    } finally {
      setIsGitHubPending(false);
    }
  };

  const handleConnectGoogle = async () => {
    if (isGooglePending) return;
    setActionError(null);
    setIsGooglePending(true);
    try {
      const { authorizeUrl } = await connectGoogleCalendar(workspaceId);
      const parsed = new URL(authorizeUrl);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("Invalid Google authorization URL");
      }
      window.location.assign(parsed.toString());
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to start Google Calendar setup");
      setIsGooglePending(false);
    }
  };

  const handleDisconnectGoogle = async () => {
    if (isGooglePending) return;
    setActionError(null);
    setIsGooglePending(true);
    try {
      await disconnectGoogleCalendar(workspaceId);
      await queryClient.invalidateQueries({
        queryKey: workspaceKeys.googleCalendarStatus(workspaceId),
      });
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.members(workspaceId) });
      setGoogleConnectedBanner(false);
      showToast("Google Calendar disconnected");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to disconnect Google Calendar");
    } finally {
      setIsGooglePending(false);
    }
  };

  if (workspacesQuery.isLoading || !activeWorkspace) {
    return (
      <div role="status" className="flex-1 flex items-center justify-center p-6 text-sm text-muted">
        Loading workspace settings...
      </div>
    );
  }

  const members = membersQuery.data ?? [];
  const invites = invitesQuery.data ?? [];
  const joinedChannels = (channelsQuery.data ?? []).filter((c) => c.isMember);
  const effectiveFeedChannelId =
    feedChannelId && joinedChannels.some((c) => c.id === feedChannelId)
      ? feedChannelId
      : (joinedChannels[0]?.id ?? "");

  const handlePostGitHubFeed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isPostingFeed || !effectiveFeedChannelId || !feedRepo.trim()) return;
    setFeedSuccessMessage(null);
    setFeedErrorMessage(null);
    setIsPostingFeed(true);
    try {
      const res = await postGitHubRepoFeed(workspaceId, {
        repo: feedRepo.trim(),
        channelId: effectiveFeedChannelId,
      });
      const msg = `Posted ${res.itemCount} activity items from ${res.repo}`;
      setFeedSuccessMessage(msg);
      showToast(msg);
      await queryClient.invalidateQueries({
        queryKey: messageKeys.channel(workspaceId, effectiveFeedChannelId),
      });
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) });
    } catch (err) {
      setFeedErrorMessage(
        err instanceof Error ? err.message : "Failed to post GitHub repository activity",
      );
    } finally {
      setIsPostingFeed(false);
    }
  };

  return (
    <div className="flex flex-1 overflow-hidden min-h-0 bg-background text-text">
      <WorkspaceRail workspaces={workspaces} activeWorkspaceId={workspaceId} />

      <main id="main-content" className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl mx-auto space-y-6">
          <div className="flex items-center justify-between gap-4 border-b border-border pb-4">
            <div className="space-y-1">
              <Link
                to={`/w/${workspaceId}`}
                className="inline-flex items-center gap-1.5 text-xs text-muted hover:text-text"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to {activeWorkspace.name}
              </Link>
              <h1 className="text-xl font-bold text-text">{activeWorkspace.name} Settings</h1>
            </div>
            <span className="text-xs px-2.5 py-1 rounded-full bg-surface border border-border text-muted uppercase tracking-wider font-semibold">
              Your role: {myRole}
            </span>
          </div>

          {actionError && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-danger/10 border border-danger/30 text-danger text-sm"
            >
              {actionError}
            </div>
          )}

          {githubConnectedBanner && (
            <div
              role="status"
              className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-sm flex items-center justify-between gap-2"
            >
              <span>GitHub account connected successfully.</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setGithubConnectedBanner(false)}
                className="text-xs"
              >
                Dismiss
              </Button>
            </div>
          )}

          {googleConnectedBanner && (
            <div
              role="status"
              className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-sm flex items-center justify-between gap-2"
            >
              <span>Google Calendar connected successfully.</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setGoogleConnectedBanner(false)}
                className="text-xs"
              >
                Dismiss
              </Button>
            </div>
          )}

          {/* Integrations Section */}
          <section aria-label="Integrations" className="space-y-3">
            <h2 className="text-sm font-semibold text-text">Integrations</h2>
            <div
              data-testid="integration-github"
              className="bg-surface border border-border rounded-xl p-4 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <GitBranch className="h-4 w-4 text-text" />
                    <span className="text-sm font-semibold text-text">GitHub</span>
                    {githubStatusQuery.data && !githubStatusQuery.data.configured ? (
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-background border border-border text-muted">
                        Not configured on server
                      </span>
                    ) : githubStatusQuery.data?.connected ? (
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-medium">
                        Connected as @{githubStatusQuery.data.externalUsername}
                      </span>
                    ) : githubStatusQuery.isSuccess ? (
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-background border border-border text-muted">
                        Not connected
                      </span>
                    ) : null}
                  </div>

                  {githubStatusQuery.isLoading ? (
                    <p className="text-xs text-muted">Checking GitHub connection status...</p>
                  ) : githubStatusQuery.data && !githubStatusQuery.data.configured ? (
                    <p className="text-xs text-muted">
                      GitHub OAuth is not configured on this server. Ask an operator to set GitHub
                      OAuth credentials.
                    </p>
                  ) : githubStatusQuery.data?.connected ? (
                    <p className="text-xs text-muted">
                      {githubStatusQuery.data.scopes
                        ? `Scopes: ${githubStatusQuery.data.scopes}`
                        : "Connected for private issue, PR, and repository link previews."}
                    </p>
                  ) : (
                    <p className="text-xs text-muted">
                      Connect your GitHub account to unfurl private repositories, issues, and pull
                      requests in chat.
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {githubStatusQuery.data?.connected ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isGitHubPending}
                      onClick={() => void handleDisconnectGitHub()}
                      className="gap-1.5"
                    >
                      {isGitHubPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Disconnect
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      disabled={
                        isGitHubPending ||
                        githubStatusQuery.isLoading ||
                        githubStatusQuery.data?.configured === false
                      }
                      onClick={() => void handleConnectGitHub()}
                      className="gap-1.5"
                    >
                      {isGitHubPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Connect GitHub
                    </Button>
                  )}
                </div>
              </div>

              <div className="pt-3 border-t border-border/60 space-y-2.5">
                <h3 className="text-xs font-semibold text-text">
                  Post Repo Activity Feed to Channel
                </h3>
                {joinedChannels.length === 0 ? (
                  <p className="text-xs text-muted">
                    Join a channel to post repository activity feeds.
                  </p>
                ) : (
                  <form
                    onSubmit={handlePostGitHubFeed}
                    className="flex flex-wrap items-end gap-2.5"
                  >
                    <label className="space-y-1 flex-1 min-w-[180px]">
                      <span className="block text-[11px] font-medium text-muted">Repository</span>
                      <input
                        type="text"
                        data-testid="github-feed-repo-input"
                        value={feedRepo}
                        onChange={(e) => setFeedRepo(e.target.value)}
                        placeholder="facebook/react"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                      />
                    </label>

                    <label className="space-y-1 min-w-[160px]">
                      <span className="block text-[11px] font-medium text-muted">Channel</span>
                      <select
                        data-testid="github-feed-channel-select"
                        aria-label="Target channel for GitHub feed"
                        value={effectiveFeedChannelId}
                        onChange={(e) => setFeedChannelId(e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-border bg-background text-xs text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                      >
                        {joinedChannels.map((ch) => (
                          <option key={ch.id} value={ch.id}>
                            {ch.type === "dm"
                              ? `DM: ${ch.otherUser?.displayName ?? "Direct Message"}`
                              : `#${ch.name}`}
                          </option>
                        ))}
                      </select>
                    </label>

                    <Button
                      type="submit"
                      size="sm"
                      variant="outline"
                      data-testid="github-feed-submit-btn"
                      disabled={isPostingFeed || !feedRepo.trim() || !effectiveFeedChannelId}
                      className="gap-1.5 text-xs"
                    >
                      {isPostingFeed && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                      Post Activity Feed
                    </Button>
                  </form>
                )}

                {feedSuccessMessage && (
                  <p
                    role="status"
                    className="text-xs text-emerald-700 dark:text-emerald-300 font-medium"
                  >
                    {feedSuccessMessage}
                  </p>
                )}
                {feedErrorMessage && (
                  <p role="alert" className="text-xs text-danger">
                    {feedErrorMessage}
                  </p>
                )}
              </div>
            </div>

            <div
              data-testid="integration-google-calendar"
              className="bg-surface border border-border rounded-xl p-4 flex flex-wrap items-center justify-between gap-4"
            >
              <div className="space-y-1 max-w-xl">
                <div className="flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-text" />
                  <span className="text-sm font-semibold text-text">Google Calendar</span>
                  {googleStatusQuery.data && !googleStatusQuery.data.configured ? (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-background border border-border text-muted">
                      Not configured on server
                    </span>
                  ) : googleStatusQuery.data?.connected ? (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-medium">
                      Connected as {googleStatusQuery.data.accountEmail ?? "Google account"}
                    </span>
                  ) : googleStatusQuery.isSuccess ? (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-background border border-border text-muted">
                      Not connected
                    </span>
                  ) : null}
                </div>

                {googleStatusQuery.isLoading ? (
                  <p className="text-xs text-muted">Checking Google Calendar status...</p>
                ) : googleStatusQuery.data && !googleStatusQuery.data.configured ? (
                  <p className="text-xs text-muted">
                    Google Calendar OAuth is not configured on this server. Ask an operator to set
                    Google OAuth credentials.
                  </p>
                ) : (
                  <p className="text-xs text-muted">
                    Automatically sets your status to 📅 &apos;In a meeting&apos; during scheduled
                    Google Calendar events without overriding your manual status.
                  </p>
                )}
              </div>

              <div className="flex items-center gap-2">
                {googleStatusQuery.data?.connected ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isGooglePending}
                    onClick={() => void handleDisconnectGoogle()}
                    className="gap-1.5"
                  >
                    {isGooglePending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Disconnect
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={
                      isGooglePending ||
                      googleStatusQuery.isLoading ||
                      googleStatusQuery.data?.configured === false
                    }
                    onClick={() => void handleConnectGoogle()}
                    className="gap-1.5"
                  >
                    {isGooglePending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Connect Google Calendar
                  </Button>
                )}
              </div>
            </div>
          </section>

          {/* Tabs */}
          <div
            role="tablist"
            aria-label="Workspace settings sections"
            className="flex gap-2 border-b border-border"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "members"}
              onClick={() => setActiveTab("members")}
              className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors cursor-pointer ${
                activeTab === "members"
                  ? "border-primary text-primary"
                  : "border-transparent text-muted hover:text-text"
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                <Users className="h-4 w-4" />
                Members
              </span>
            </button>

            {canManageInvites && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "invites"}
                onClick={() => setActiveTab("invites")}
                className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors cursor-pointer ${
                  activeTab === "invites"
                    ? "border-primary text-primary"
                    : "border-transparent text-muted hover:text-text"
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Link2 className="h-4 w-4" />
                  Invites
                </span>
              </button>
            )}

            {canManageInvites && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === "audit-logs"}
                onClick={() => setActiveTab("audit-logs")}
                className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors cursor-pointer ${
                  activeTab === "audit-logs"
                    ? "border-primary text-primary"
                    : "border-transparent text-muted hover:text-text"
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <ScrollText className="h-4 w-4" />
                  Audit Logs
                </span>
              </button>
            )}
          </div>

          {/* Members Tab */}
          {activeTab === "members" && (
            <section aria-label="Members" className="space-y-6">
              {membersQuery.isLoading ? (
                <div role="status" className="text-sm text-muted">
                  Loading members...
                </div>
              ) : membersQuery.isError ? (
                <div role="alert" className="space-y-2">
                  <p className="text-sm text-danger">Failed to load members.</p>
                  <Button size="sm" variant="outline" onClick={() => membersQuery.refetch()}>
                    Retry
                  </Button>
                </div>
              ) : (
                <div className="bg-surface border border-border rounded-xl divide-y divide-border">
                  {members.map((member) => {
                    const isSelf = member.id === currentUserId;
                    const canChangeRole = isOwner && !isSelf;
                    const canRemove =
                      !isSelf &&
                      (isOwner || (hasRole(myRole, "admin") && !hasRole(member.role, "admin")));

                    return (
                      <div
                        key={member.id}
                        className="p-4 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <PresenceDot online={Boolean(presenceMap?.[member.id])} />
                            <span className="font-medium text-sm text-text">
                              {member.displayName}
                            </span>
                            {isSelf && (
                              <span className="text-[11px] px-1.5 py-0.5 rounded bg-primary/10 text-primary font-medium">
                                You
                              </span>
                            )}
                            <span className="text-[11px] px-2 py-0.5 rounded bg-background border border-border text-muted uppercase tracking-wider">
                              {member.role}
                            </span>
                          </div>
                          {member.email && (
                            <p className="text-xs text-muted mt-0.5">{member.email}</p>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          {canChangeRole && (
                            <select
                              aria-label={`Role for ${member.displayName}`}
                              value={member.role}
                              onChange={(e) =>
                                handleRoleChange(member.id, e.target.value as WorkspaceRole)
                              }
                              className="px-2.5 py-1.5 rounded-md bg-background border border-border text-xs text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                            >
                              {WORKSPACE_ROLES.map((r) => (
                                <option key={r} value={r}>
                                  {r}
                                </option>
                              ))}
                            </select>
                          )}

                          {canRemove && (
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() => handleRemoveMember(member.id, member.displayName)}
                              className="gap-1 text-xs"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Remove
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Leave Workspace */}
              <div className="p-4 rounded-xl border border-danger/30 bg-danger/5 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5 text-sm font-semibold text-text">
                    <ShieldAlert className="h-4 w-4 text-danger" />
                    Leave workspace
                  </div>
                  <p className="text-xs text-muted">
                    Leaving removes your access to channels in {activeWorkspace.name}.
                  </p>
                </div>
                <Button
                  variant="danger"
                  size="sm"
                  onClick={handleLeaveWorkspace}
                  className="gap-1.5"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Leave workspace
                </Button>
              </div>
            </section>
          )}

          {/* Invites Tab (Admin+) */}
          {activeTab === "invites" && canManageInvites && (
            <section aria-label="Invites" className="space-y-6">
              <form
                onSubmit={handleSendEmailInvite}
                className="bg-surface border border-border rounded-xl p-5 space-y-4"
              >
                <div className="flex items-center gap-2">
                  <Mail className="h-4 w-4 text-primary" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-text">Invite by Email</h2>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1 sm:col-span-2">
                    <label htmlFor="invite-email" className="block text-xs font-medium text-text">
                      Email address
                    </label>
                    <input
                      id="invite-email"
                      type="email"
                      required
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="teammate@company.com"
                      className="w-full px-3 py-2 rounded-lg bg-background border border-border text-sm text-text"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="invite-role" className="block text-xs font-medium text-text">
                      Role
                    </label>
                    <select
                      id="invite-role"
                      value={inviteRole}
                      onChange={(e) => setInviteRole(e.target.value as "member" | "admin")}
                      className="w-full px-3 py-2 rounded-lg bg-background border border-border text-sm text-text"
                    >
                      <option value="member">Member</option>
                      <option value="admin">Admin</option>
                    </select>
                  </div>
                </div>
                <Button
                  type="submit"
                  disabled={isSendingEmailInvite || !inviteEmail.trim()}
                  className="gap-1.5"
                >
                  {isSendingEmailInvite && <Loader2 className="h-4 w-4 animate-spin" />}
                  Send Invite
                </Button>
              </form>

              <form
                onSubmit={handleCreateInvite}
                className="bg-surface border border-border rounded-xl p-5 space-y-4"
              >
                <h2 className="text-sm font-semibold text-text">Create invite link</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label
                      htmlFor="invite-max-uses"
                      className="block text-xs font-medium text-text"
                    >
                      Max uses (optional)
                    </label>
                    <input
                      id="invite-max-uses"
                      type="number"
                      min={1}
                      value={maxUsesInput}
                      onChange={(e) => setMaxUsesInput(e.target.value)}
                      placeholder="Unlimited"
                      className="w-full px-3 py-2 rounded-lg bg-background border border-border text-sm text-text"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="invite-expires" className="block text-xs font-medium text-text">
                      Expires in hours (1-168)
                    </label>
                    <input
                      id="invite-expires"
                      type="number"
                      min={1}
                      max={168}
                      value={expiresHoursInput}
                      onChange={(e) => setExpiresHoursInput(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-background border border-border text-sm text-text"
                    />
                  </div>
                </div>
                <Button type="submit" disabled={isCreatingInvite} className="gap-1.5">
                  {isCreatingInvite && <Loader2 className="h-4 w-4 animate-spin" />}
                  Create invite
                </Button>
              </form>

              {/* Show full invite link ONCE */}
              {createdInviteLink && (
                <div
                  role="status"
                  className="p-4 rounded-xl border border-primary/40 bg-primary/5 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-primary">
                      Invite created — copy it now, it won&apos;t be shown again.
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleCopyInvite}
                      className="gap-1.5"
                    >
                      {copied ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copied ? "Copied" : "Copy"}
                    </Button>
                  </div>
                  <code className="block p-2.5 rounded bg-background border border-border text-xs break-all select-all">
                    {createdInviteLink}
                  </code>
                </div>
              )}

              {/* Existing invites list (no tokens) */}
              <div className="space-y-2">
                <h2 className="text-sm font-semibold text-text">Existing invites</h2>
                {invitesQuery.isLoading ? (
                  <p className="text-xs text-muted">Loading invites...</p>
                ) : invites.length === 0 ? (
                  <p className="text-xs text-muted">No invites created yet.</p>
                ) : (
                  <div className="bg-surface border border-border rounded-xl divide-y divide-border">
                    {invites.map((inv) => {
                      const isRevoked = Boolean(inv.revokedAt);
                      const isAccepted = Boolean(inv.acceptedAt);
                      const isExpired = new Date(inv.expiresAt) <= new Date();
                      const isExhausted = inv.maxUses !== null && inv.useCount >= inv.maxUses;
                      const isActive = !isRevoked && !isAccepted && !isExpired && !isExhausted;

                      return (
                        <div
                          key={inv.id}
                          className="p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
                        >
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-text">
                                {inv.email || `${inv.id.slice(0, 8)}...`}
                              </span>
                              {inv.role && (
                                <span className="px-2 py-0.5 rounded bg-background border border-border text-muted uppercase">
                                  {inv.role}
                                </span>
                              )}
                              <span
                                className={`px-2 py-0.5 rounded font-medium ${
                                  isActive
                                    ? "bg-primary/10 text-primary"
                                    : isAccepted
                                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                      : "bg-danger/10 text-danger"
                                }`}
                              >
                                {isAccepted
                                  ? "Accepted"
                                  : isRevoked
                                    ? "Revoked"
                                    : isExpired
                                      ? "Expired"
                                      : isExhausted
                                        ? "Exhausted"
                                        : "Active"}
                              </span>
                            </div>
                            <p className="text-muted">
                              Uses: {inv.useCount} / {inv.maxUses ?? "∞"} • Expires:{" "}
                              {new Date(inv.expiresAt).toLocaleString()}
                            </p>
                          </div>

                          {isActive && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => handleRevokeInvite(inv.id)}
                            >
                              Revoke
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Audit Logs Tab (Admin+) */}
          {activeTab === "audit-logs" && canManageInvites && (
            <AuditLogsTab workspaceId={workspaceId} />
          )}
        </div>
      </main>
    </div>
  );
}
