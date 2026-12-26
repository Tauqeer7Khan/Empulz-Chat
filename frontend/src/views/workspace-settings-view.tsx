import React, { useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  BarChart3,
  Calendar,
  Check,
  Copy,
  Download,
  GitBranch,
  HardDrive,
  Loader2,
  LogOut,
  Mail,
  Puzzle,
  ScrollText,
  Shield,
  ShieldAlert,
  Sparkles,
  Trash2,
  Users,
  VolumeX,
  Webhook,
} from "lucide-react";
import {
  ASSIGNABLE_WORKSPACE_ROLES,
  WORKSPACE_TEAMS,
  hasRole,
  type WorkspaceRole,
  type WorkspaceTeam,
} from "@empulz/shared";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { AuditLogsTab } from "../components/workspace/audit-logs-tab";
import { SlashCommandsCard } from "../components/settings/slash-commands-card";
import { TimeoutMemberModal } from "../components/workspace/timeout-member-modal";
import { AnalyticsDashboard } from "../components/settings/analytics-dashboard";
import { WorkspaceImporterCard } from "../components/settings/workspace-importer-card";
import { DomainRulesCard } from "../components/settings/domain-rules-card";
import { InviteAllowlistCard } from "../components/settings/invite-allowlist-card";
import { RoleRequestsTab } from "../components/workspace/role-requests-tab";
import { WebhooksSettingsTab } from "../components/workspace/settings/webhooks-settings-tab";
import { WorkspaceRail } from "../components/workspace/workspace-rail";
import { PresenceDot } from "../components/workspace/presence-dot";
import { ApiError } from "../lib/api-client";
import { setMemberGuestExpiry } from "../lib/governance-api";
import {
  buildInviteUrl,
  clearWorkspaceCache,
  connectGitHub,
  connectGoogleCalendar,
  createWorkspaceInvite,
  deleteWorkspace,
  disconnectGitHub,
  disconnectGoogleCalendar,
  getGitHubStatus,
  getGoogleCalendarStatus,
  getGoogleDriveStatus,
  getWorkspaceExportStatus,
  getWorkspacePresence,
  listChannels,
  listWorkspaceInvites,
  listWorkspaceMembers,
  listWorkspaces,
  postGitHubRepoFeed,
  removeWorkspaceMember,
  requestWorkspaceExport,
  revokeWorkspaceInvite,
  sendWorkspaceEmailInvite,
  timeoutWorkspaceMember,
  updateWorkspaceMemberRole,
  updateWorkspaceMemberTeam,
  workspaceKeys,
} from "../lib/workspace-api";
import { messageKeys } from "../lib/message-cache";
import { useAuthStore } from "../stores/auth";
import { setWorkspacePresenceSnapshot, useRealtimeStore } from "../stores/realtime";
import { AvatarContent } from "../components/ui/avatar-content";
import { useUiStore } from "../stores/ui";

type SettingsTab =
  | "overview"
  | "members"
  | "governance"
  | "invites"
  | "role-requests"
  | "integrations"
  | "webhooks"
  | "data-management"
  | "analytics"
  | "audit-logs";

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
}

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
  const [activeTab, setActiveTab] = useState<SettingsTab>(() => {
    const searchStr =
      location.search || (typeof window !== "undefined" ? window.location.search : "");
    const params = new URLSearchParams(searchStr);
    if (params.get("github") === "connected" || params.get("google") === "connected") {
      return "integrations";
    }
    return "members";
  });
  const [actionError, setActionError] = useState<string | null>(null);
  const [expiryEditorMemberId, setExpiryEditorMemberId] = useState<string | null>(null);
  const [customExpiryDate, setCustomExpiryDate] = useState("");
  const [timeoutTargetMember, setTimeoutTargetMember] = useState<{
    id: string;
    displayName: string;
  } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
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
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [isDeletingWorkspace, setIsDeletingWorkspace] = useState(false);

  const workspacesQuery = useQuery({
    queryKey: workspaceKeys.all,
    queryFn: listWorkspaces,
  });

  const workspaces = workspacesQuery.data ?? [];
  const activeWorkspace = workspaces.find((w) => w.id === workspaceId);
  const myRole = activeWorkspace?.role ?? "member";
  const canManageInvites = hasRole(myRole, "admin");
  const isSuperadmin = myRole === "superadmin";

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

  const gdriveStatusQuery = useQuery({
    queryKey: workspaceKeys.googleDriveStatus(workspaceId ?? ""),
    queryFn: () => getGoogleDriveStatus(workspaceId!),
    enabled: Boolean(workspaceId),
    retry: false,
  });

  const [exportRequesting, setExportRequesting] = useState(false);
  const workspaceExportQuery = useQuery({
    queryKey: ["workspace", workspaceId ?? "", "export-status"],
    queryFn: () => getWorkspaceExportStatus(workspaceId!),
    enabled: Boolean(workspaceId && canManageInvites && activeTab === "data-management"),
    refetchInterval: (q) =>
      q.state.data?.status === "pending" || q.state.data?.status === "processing" ? 2000 : false,
    retry: false,
  });

  const handleRequestWorkspaceExport = async () => {
    if (!workspaceId || exportRequesting) return;
    setExportRequesting(true);
    try {
      await requestWorkspaceExport(workspaceId);
      await workspaceExportQuery.refetch();
      showToast("Workspace export started. You can download the archive once ready.");
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "Failed to request workspace export";
      showToast(message, "error");
    } finally {
      setExportRequesting(false);
    }
  };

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

  const handleTeamChange = async (userId: string, nextTeam: string) => {
    setActionError(null);
    try {
      await updateWorkspaceMemberTeam(
        workspaceId,
        userId,
        nextTeam === "" ? null : (nextTeam as WorkspaceTeam),
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: workspaceKeys.members(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspaceId) }),
      ]);
      showToast("Member team updated");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to update team");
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
        role: isSuperadmin ? inviteRole : "member",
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
      <div
        role="status"
        className="flex-1 flex items-center justify-center p-6 text-sm text-[var(--text-muted)]"
      >
        Loading workspace settings...
      </div>
    );
  }

  const members = membersQuery.data ?? [];
  const invites = invitesQuery.data ?? [];
  const allChannels = channelsQuery.data ?? [];
  const joinedChannels = allChannels.filter((c) => c.isMember);
  const effectiveFeedChannelId =
    feedChannelId && joinedChannels.some((c) => c.id === feedChannelId)
      ? feedChannelId
      : (joinedChannels[0]?.id ?? "");

  const onlineCount = members.filter((m) => Boolean(presenceMap?.[m.id])).length;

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

  const tabs: {
    id: SettingsTab;
    label: string;
    icon: React.ReactNode;
    visible: boolean;
  }[] = [
    {
      id: "overview",
      label: "Overview",
      icon: <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />,
      visible: true,
    },
    {
      id: "members",
      label: `Members (${members.length})`,
      icon: <Users className="h-3.5 w-3.5" aria-hidden="true" />,
      visible: true,
    },
    {
      id: "governance",
      label: "Access & Governance",
      icon: <Shield className="h-3.5 w-3.5" aria-hidden="true" />,
      visible: canManageInvites,
    },
    {
      id: "invites",
      label: "Invites & SMTP",
      icon: <Mail className="h-3.5 w-3.5" aria-hidden="true" />,
      visible: canManageInvites,
    },
    {
      id: "role-requests",
      label: "Role Requests",
      icon: <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />,
      visible: canManageInvites,
    },
    {
      id: "webhooks",
      label: "Webhooks",
      icon: <Webhook className="h-3.5 w-3.5" aria-hidden="true" />,
      visible: canManageInvites,
    },
    {
      id: "integrations",
      label: "Integrations (3)",
      icon: <Puzzle className="h-3.5 w-3.5" aria-hidden="true" />,
      visible: true,
    },
    {
      id: "data-management",
      label: "Data & Import",
      icon: <Download className="h-3.5 w-3.5" aria-hidden="true" />,
      visible: canManageInvites,
    },
    {
      id: "analytics",
      label: "Analytics",
      icon: <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />,
      visible: canManageInvites,
    },
    {
      id: "audit-logs",
      label: "Audit Logs",
      icon: <ScrollText className="h-3.5 w-3.5" aria-hidden="true" />,
      visible: canManageInvites,
    },
  ];

  return (
    <div className="flex flex-1 overflow-hidden min-h-0 sm:gap-2.5 sm:p-2.5 text-[var(--text-primary)] select-text">
      <div className="hidden sm:flex h-full shrink-0">
        <WorkspaceRail workspaces={workspaces} activeWorkspaceId={workspaceId} />
      </div>

      <main
        id="main-content"
        className="glass-panel max-sm:border-0 sm:rounded-[20px] flex-1 min-w-0 overflow-y-auto"
      >
        {/* Sticky 56px Header */}
        <header className="min-h-[56px] px-3 sm:px-6 py-2 border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] backdrop-blur-xl flex flex-wrap items-center justify-between gap-2 sm:gap-4 sticky top-0 z-10">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              to={`/w/${workspaceId}`}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline)] text-[12.5px] font-medium text-[var(--text-primary)] transition-colors shrink-0"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to {activeWorkspace.name}</span>
            </Link>
            <div className="h-4 w-px bg-[var(--border-hairline)] shrink-0" />
            <h1 className="font-display text-[17px] font-semibold text-[var(--text-primary)] flex items-center gap-2 truncate">
              <span className="truncate">{activeWorkspace.name} Settings</span>
              <span className="hidden md:inline-block px-2 py-0.5 rounded bg-[var(--accent-primary-soft)] border border-primary/25 text-[11px] text-primary">
                /w/{activeWorkspace.slug}/settings
              </span>
            </h1>
          </div>

          <span className="inline-flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-hairline)] text-[var(--text-secondary)] uppercase tracking-wider font-semibold shrink-0">
            <Shield className="h-3 w-3 text-forest" aria-hidden="true" />
            Your role: {myRole}
          </span>
        </header>

        <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6">
          {actionError && (
            <div
              role="alert"
              className="p-3 rounded-lg bg-[var(--status-danger-soft)] border border-danger/30 text-danger text-sm"
            >
              {actionError}
            </div>
          )}

          {githubConnectedBanner && (
            <div
              role="status"
              className="p-3 rounded-lg bg-forest-soft border border-forest/30 text-forest text-sm flex items-center justify-between gap-2"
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
              className="p-3 rounded-lg bg-forest-soft border border-forest/30 text-forest text-sm flex items-center justify-between gap-2"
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

          {/* Horizontal Tab Switcher */}
          <div
            role="tablist"
            aria-label="Workspace settings sections"
            className="flex overflow-x-auto sm:flex-wrap items-center gap-1.5 p-1 rounded-xl bg-[var(--bg-sidebar)] border border-[var(--border-hairline)]"
          >
            {tabs
              .filter((t) => t.visible)
              .map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === t.id}
                  onClick={() => setActiveTab(t.id)}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 min-h-[40px] sm:min-h-0 rounded-lg text-[13px] font-medium transition-colors cursor-pointer shrink-0 whitespace-nowrap ${
                    activeTab === t.id
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {t.icon}
                  <span>{t.label}</span>
                </button>
              ))}
          </div>

          {/* Overview Tab */}
          {activeTab === "overview" && (
            <section aria-label="Overview" className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="md:col-span-2 p-5 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-hairline)] space-y-4">
                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                  Workspace Identity &amp; Routing
                </h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="overview-ws-name"
                      className="block text-[11px] uppercase text-[var(--text-muted)] mb-1"
                    >
                      Workspace Name
                    </label>
                    <input
                      id="overview-ws-name"
                      type="text"
                      readOnly
                      value={activeWorkspace.name}
                      className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[13.5px] text-[var(--text-primary)]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="overview-ws-slug"
                      className="block text-[11px] uppercase text-[var(--text-muted)] mb-1"
                    >
                      Canonical URL Slug
                    </label>
                    <input
                      id="overview-ws-slug"
                      type="text"
                      readOnly
                      value={`empulz.chat/w/${activeWorkspace.slug}`}
                      className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[12.5px] text-[var(--text-muted)]"
                    />
                  </div>
                </div>
                <div className="pt-3 border-t border-[var(--border-hairline)] grid grid-cols-1 sm:grid-cols-3 gap-3 text-center">
                  <div className="p-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)]">
                    <div className="text-xl font-bold text-[var(--text-primary)] tabular-nums">
                      {members.length}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">Workspace Members</div>
                  </div>
                  <div className="p-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)]">
                    <div className="text-xl font-bold text-forest tabular-nums">{onlineCount}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">Online Now</div>
                  </div>
                  <div className="p-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)]">
                    <div className="text-xl font-bold text-primary tabular-nums">
                      {allChannels.length}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">Channels</div>
                  </div>
                </div>
              </div>

              <div className="p-5 rounded-[var(--radius-card)] bg-surface border border-[var(--border-hairline)] shadow-sm space-y-4">
                <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)]">
                  Storage &amp; Governance
                </h2>
                <div className="space-y-2 text-[12px] text-[var(--text-secondary)]">
                  <div className="p-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[11.5px] flex items-center justify-between">
                    <span className="text-[var(--text-muted)]">Created</span>
                    <span className="text-[var(--text-primary)]">
                      {new Date(activeWorkspace.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <p>• Max upload per file: 10 MB (up to 5 files/message)</p>
                  <p>• Row-Level Security (RLS) tenant isolation active</p>
                  <p>• Signed S3/R2 &amp; local attachment streaming supported</p>
                </div>
              </div>
            </section>
          )}

          {/* Members Tab */}
          {activeTab === "members" && (
            <section aria-label="Members" className="space-y-6">
              {membersQuery.isLoading ? (
                <div role="status" className="text-sm text-[var(--text-muted)]">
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
                <div className="rounded-[var(--radius-card)] bg-surface border border-[var(--border-hairline)] overflow-hidden shadow-sm">
                  <div className="px-5 py-4 border-b border-[var(--border-hairline)]">
                    <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                      Workspace Member Governance
                    </h2>
                    <p className="text-xs text-[var(--text-muted)]">
                      Manage RBAC roles (Superadmin, Admin, Member) or remove workspace members.
                    </p>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[640px] text-left border-collapse text-[13px]">
                      <thead>
                        <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)] text-[11px] uppercase text-[var(--text-muted)]">
                          <th className="py-3 px-4">Member</th>
                          <th className="py-3 px-4">Role (RBAC)</th>
                          <th className="py-3 px-4">Team</th>
                          <th className="py-3 px-4">Presence &amp; Status</th>
                          <th className="py-3 px-4">Joined</th>
                          <th className="py-3 px-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-hairline)]">
                        {members.map((member) => {
                          const isSelf = member.id === currentUserId;
                          const canChangeRole =
                            isSuperadmin && !isSelf && member.role !== "superadmin";
                          const canChangeTeam =
                            isSuperadmin || (hasRole(myRole, "admin") && member.role === "member");
                          const canManageMember =
                            !isSelf &&
                            (isSuperadmin
                              ? member.role !== "superadmin"
                              : hasRole(myRole, "admin") && member.role === "member");
                          const isOnline = Boolean(presenceMap?.[member.id]);

                          return (
                            <tr key={member.id} className="hover:bg-[var(--bg-hover)]">
                              <td className="py-3 px-4">
                                <div className="flex items-center gap-2.5">
                                  <div className="w-8 h-8 rounded-lg bg-primary text-primary-foreground flex items-center justify-center text-xs font-semibold shrink-0">
                                    <AvatarContent userId={member.id}>
                                      {getInitials(member.displayName)}
                                    </AvatarContent>
                                  </div>
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-semibold text-[var(--text-primary)] truncate">
                                        {member.displayName}
                                      </span>
                                      {isSelf && (
                                        <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--accent-primary-soft)] text-primary font-medium">
                                          You
                                        </span>
                                      )}
                                      {member.guestExpiresAt && (
                                        <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--status-warning-soft)] text-warning border border-warning/30 font-medium whitespace-nowrap">
                                          ⏱️ Expires on{" "}
                                          {new Date(member.guestExpiresAt).toLocaleDateString()}
                                        </span>
                                      )}
                                      {member.timeoutUntil &&
                                        new Date(member.timeoutUntil).getTime() > nowMs && (
                                          <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--status-danger-soft)] text-danger border border-danger/30 font-medium whitespace-nowrap">
                                            🔇 Timed Out (until{" "}
                                            {new Date(member.timeoutUntil).toLocaleTimeString([], {
                                              hour: "2-digit",
                                              minute: "2-digit",
                                            })}
                                            )
                                          </span>
                                        )}
                                    </div>
                                    {member.email && (
                                      <div className=" text-[11.5px] text-[var(--text-muted)] truncate">
                                        {member.email}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </td>
                              <td className="py-3 px-4">
                                {canChangeRole ? (
                                  <select
                                    aria-label={`Role for ${member.displayName}`}
                                    value={member.role}
                                    onChange={(e) =>
                                      handleRoleChange(member.id, e.target.value as WorkspaceRole)
                                    }
                                    className="px-2.5 py-1 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                                  >
                                    {ASSIGNABLE_WORKSPACE_ROLES.map((r) => (
                                      <option key={r} value={r}>
                                        {r}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <span className="text-[11px] px-2 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-secondary)] uppercase tracking-wider">
                                    {member.role}
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-4">
                                {canChangeTeam ? (
                                  <select
                                    aria-label={`Team for ${member.displayName}`}
                                    value={member.team ?? ""}
                                    onChange={(e) => handleTeamChange(member.id, e.target.value)}
                                    className="px-2.5 py-1 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                                  >
                                    <option value="">None</option>
                                    {WORKSPACE_TEAMS.map((t) => (
                                      <option key={t} value={t}>
                                        {t}
                                      </option>
                                    ))}
                                  </select>
                                ) : (
                                  <span className="text-[11px] px-2 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-secondary)] uppercase tracking-wider">
                                    {member.team ?? "None"}
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-4">
                                <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                                  <PresenceDot online={isOnline} />
                                  <span>
                                    {member.customStatusText &&
                                    (!member.customStatusExpiresAt ||
                                      new Date(member.customStatusExpiresAt).getTime() > nowMs)
                                      ? `${member.customStatusEmoji ?? ""} ${member.customStatusText}`.trim()
                                      : isOnline
                                        ? "online"
                                        : "offline"}
                                  </span>
                                </div>
                              </td>
                              <td className="py-3 px-4 text-[11.5px] text-[var(--text-muted)] whitespace-nowrap">
                                {new Date(member.joinedAt).toLocaleDateString()}
                              </td>
                              <td className="py-3 px-4 text-right">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  {canManageMember && (
                                    <div className="relative">
                                      <Button
                                        size="sm"
                                        variant="secondary"
                                        onClick={() => {
                                          setExpiryEditorMemberId((prev) =>
                                            prev === member.id ? null : member.id,
                                          );
                                          setCustomExpiryDate("");
                                        }}
                                        className="text-xs"
                                      >
                                        Set Expiration Date
                                      </Button>
                                      {expiryEditorMemberId === member.id && (
                                        <div className="absolute right-0 mt-1.5 z-20 w-56 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 shadow-lg text-left space-y-1.5">
                                          <div className="text-[11px] uppercase text-[var(--text-muted)] px-1">
                                            Guest expiry
                                          </div>
                                          {[7, 30, 90].map((days) => (
                                            <button
                                              key={days}
                                              type="button"
                                              onClick={async () => {
                                                if (!workspaceId) return;
                                                const iso = new Date(
                                                  Date.now() + days * 86_400_000,
                                                ).toISOString();
                                                await setMemberGuestExpiry(
                                                  workspaceId,
                                                  member.id,
                                                  iso,
                                                );
                                                await queryClient.invalidateQueries({
                                                  queryKey: workspaceKeys.members(workspaceId),
                                                });
                                                setExpiryEditorMemberId(null);
                                                showToast(`Guest expiry set to ${days} days`);
                                              }}
                                              className="w-full text-left px-2 py-1 rounded text-xs text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                            >
                                              {days} days
                                            </button>
                                          ))}
                                          <div className="pt-1 border-t border-[var(--border-hairline)] space-y-1">
                                            <input
                                              type="date"
                                              aria-label={`Custom expiration date for ${member.displayName}`}
                                              value={customExpiryDate}
                                              onChange={(e) => setCustomExpiryDate(e.target.value)}
                                              className="w-full px-2 py-1 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)]"
                                            />
                                            <div className="flex items-center justify-between gap-1">
                                              <button
                                                type="button"
                                                disabled={!customExpiryDate}
                                                onClick={async () => {
                                                  if (!workspaceId || !customExpiryDate) return;
                                                  const iso = new Date(
                                                    `${customExpiryDate}T23:59:59.000Z`,
                                                  ).toISOString();
                                                  await setMemberGuestExpiry(
                                                    workspaceId,
                                                    member.id,
                                                    iso,
                                                  );
                                                  await queryClient.invalidateQueries({
                                                    queryKey: workspaceKeys.members(workspaceId),
                                                  });
                                                  setExpiryEditorMemberId(null);
                                                  showToast("Guest expiry updated");
                                                }}
                                                className="px-2 py-1 rounded bg-primary text-primary-foreground text-xs disabled:opacity-50"
                                              >
                                                Apply
                                              </button>
                                              {member.guestExpiresAt && (
                                                <button
                                                  type="button"
                                                  onClick={async () => {
                                                    if (!workspaceId) return;
                                                    await setMemberGuestExpiry(
                                                      workspaceId,
                                                      member.id,
                                                      null,
                                                    );
                                                    await queryClient.invalidateQueries({
                                                      queryKey: workspaceKeys.members(workspaceId),
                                                    });
                                                    setExpiryEditorMemberId(null);
                                                    showToast("Guest expiry cleared");
                                                  }}
                                                  className="px-2 py-1 rounded text-xs text-danger hover:bg-[var(--status-danger-soft)]"
                                                >
                                                  Clear
                                                </button>
                                              )}
                                            </div>
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                  {canManageMember &&
                                    (member.timeoutUntil &&
                                    new Date(member.timeoutUntil).getTime() > nowMs ? (
                                      <Button
                                        size="sm"
                                        variant="secondary"
                                        onClick={async () => {
                                          if (!workspaceId) return;
                                          await timeoutWorkspaceMember(workspaceId, member.id, {
                                            durationSeconds: null,
                                          });
                                          await queryClient.invalidateQueries({
                                            queryKey: workspaceKeys.members(workspaceId),
                                          });
                                          showToast(`Removed timeout for ${member.displayName}`);
                                        }}
                                        className="gap-1 text-xs"
                                      >
                                        Remove Timeout
                                      </Button>
                                    ) : (
                                      <Button
                                        size="sm"
                                        variant="secondary"
                                        onClick={() =>
                                          setTimeoutTargetMember({
                                            id: member.id,
                                            displayName: member.displayName,
                                          })
                                        }
                                        className="gap-1 text-xs"
                                      >
                                        <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                                        Timeout Member
                                      </Button>
                                    ))}
                                  {canManageMember && (
                                    <Button
                                      size="sm"
                                      variant="danger"
                                      onClick={() =>
                                        handleRemoveMember(member.id, member.displayName)
                                      }
                                      className="gap-1 text-xs"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      Remove
                                    </Button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Leave Workspace (hidden for last superadmin) */}
              {!(isSuperadmin && members.filter((m) => m.role === "superadmin").length <= 1) && (
                <div className="p-4 rounded-[var(--radius-card)] border border-danger/30 bg-[var(--status-danger-soft)] flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
                      <ShieldAlert className="h-4 w-4 text-danger" />
                      Leave workspace
                    </div>
                    <p className="text-xs text-[var(--text-muted)]">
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
              )}

              {/* Delete Workspace (superadmin only) */}
              {isSuperadmin && (
                <div className="p-4 rounded-[var(--radius-card)] border border-danger/30 bg-[var(--status-danger-soft)] flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
                      <Trash2 className="h-4 w-4 text-danger" />
                      Delete workspace
                    </div>
                    <p className="text-xs text-[var(--text-muted)]">
                      Permanently delete {activeWorkspace.name} and all of its data. Only
                      superadmins can do this.
                    </p>
                  </div>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      setDeleteConfirmation("");
                      setDeleteDialogOpen(true);
                    }}
                    className="gap-1.5"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete workspace
                  </Button>

                  <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
                    <DialogContent className="sm:max-w-[440px]">
                      <DialogHeader>
                        <DialogTitle>Delete workspace</DialogTitle>
                        <DialogDescription>
                          This action permanently deletes{" "}
                          <span className="font-semibold text-[var(--text-primary)]">
                            {activeWorkspace.name}
                          </span>{" "}
                          and all its channels, messages, and files. Type{" "}
                          <code className="font-mono text-danger">
                            I want to delete {activeWorkspace.name}
                          </code>{" "}
                          to confirm.
                        </DialogDescription>
                      </DialogHeader>
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (!workspaceId || isDeletingWorkspace) return;
                          const expected = `I want to delete ${activeWorkspace.name}`;
                          if (deleteConfirmation !== expected) return;
                          setIsDeletingWorkspace(true);
                          try {
                            await deleteWorkspace(workspaceId, deleteConfirmation);
                            clearWorkspaceCache(workspaceId);
                            await queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
                            setDeleteDialogOpen(false);
                            showToast(`Deleted workspace ${activeWorkspace.name}`);
                            navigate("/", { replace: true });
                          } catch (err) {
                            showToast(
                              err instanceof Error ? err.message : "Failed to delete workspace",
                              "error",
                            );
                          } finally {
                            setIsDeletingWorkspace(false);
                          }
                        }}
                        className="space-y-4 pt-2"
                      >
                        <div className="space-y-1.5">
                          <label
                            htmlFor="delete-workspace-confirmation"
                            className="block text-xs font-medium text-[var(--text-secondary)]"
                          >
                            Confirmation
                          </label>
                          <input
                            id="delete-workspace-confirmation"
                            type="text"
                            value={deleteConfirmation}
                            onChange={(e) => setDeleteConfirmation(e.target.value)}
                            placeholder={`I want to delete ${activeWorkspace.name}`}
                            className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => setDeleteDialogOpen(false)}
                          >
                            Cancel
                          </Button>
                          <Button
                            type="submit"
                            variant="danger"
                            disabled={
                              isDeletingWorkspace ||
                              deleteConfirmation !== `I want to delete ${activeWorkspace.name}`
                            }
                            className="gap-1.5"
                          >
                            {isDeletingWorkspace && <Loader2 className="h-4 w-4 animate-spin" />}
                            Permanently delete
                          </Button>
                        </div>
                      </form>
                    </DialogContent>
                  </Dialog>
                </div>
              )}
            </section>
          )}

          {/* Access & Governance Tab (Admin+) */}
          {activeTab === "governance" && canManageInvites && workspaceId && (
            <section aria-label="Access and governance" className="space-y-6">
              <DomainRulesCard workspaceId={workspaceId} />
              <InviteAllowlistCard workspaceId={workspaceId} />
            </section>
          )}

          {/* Analytics Tab (Admin+) */}
          {activeTab === "analytics" && canManageInvites && workspaceId && (
            <AnalyticsDashboard workspaceId={workspaceId} />
          )}

          {/* Invites Tab (Admin+) */}
          {activeTab === "invites" && canManageInvites && (
            <section aria-label="Invites" className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <form
                  onSubmit={handleSendEmailInvite}
                  className="bg-surface border border-[var(--border-hairline)] rounded-[var(--radius-card)] p-5 space-y-4 shadow-sm"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Mail className="h-4 w-4 text-primary" aria-hidden="true" />
                      <h2 className="font-display text-[17px] font-semibold text-[var(--text-primary)]">
                        Invite by Email
                      </h2>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-forest-soft text-forest border border-forest/30 text-[10.5px]">
                      SMTP Dispatcher
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="space-y-1 sm:col-span-2">
                      <label
                        htmlFor="invite-email"
                        className="block text-[11px] uppercase text-[var(--text-muted)]"
                      >
                        Email address
                      </label>
                      <input
                        id="invite-email"
                        type="email"
                        required
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        placeholder="teammate@company.com"
                        className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="invite-role"
                        className="block text-[11px] uppercase text-[var(--text-muted)]"
                      >
                        Role
                      </label>
                      <select
                        id="invite-role"
                        value={isSuperadmin ? inviteRole : "member"}
                        onChange={(e) => setInviteRole(e.target.value as "member" | "admin")}
                        className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
                      >
                        <option value="member">Member</option>
                        {isSuperadmin && <option value="admin">Admin</option>}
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
                  className="bg-[var(--bg-elevated)] border border-[var(--border-hairline)] rounded-xl p-5 space-y-4 shadow-sm"
                >
                  <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                    Create invite link
                  </h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label
                        htmlFor="invite-max-uses"
                        className="block text-[11px] uppercase text-[var(--text-muted)]"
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
                        className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="invite-expires"
                        className="block text-[11px] uppercase text-[var(--text-muted)]"
                      >
                        Expires in hours (1-168)
                      </label>
                      <input
                        id="invite-expires"
                        type="number"
                        min={1}
                        max={168}
                        value={expiresHoursInput}
                        onChange={(e) => setExpiresHoursInput(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
                      />
                    </div>
                  </div>
                  <Button type="submit" disabled={isCreatingInvite} className="gap-1.5">
                    {isCreatingInvite && <Loader2 className="h-4 w-4 animate-spin" />}
                    Create invite
                  </Button>
                </form>
              </div>

              {/* Show full invite link ONCE */}
              {createdInviteLink && (
                <div
                  role="status"
                  className="p-4 rounded-xl border border-primary/40 bg-[var(--accent-primary-soft)] space-y-2"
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
                  <code className="block p-2.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-xs break-all select-all">
                    {createdInviteLink}
                  </code>
                </div>
              )}

              {/* Existing invites list (no tokens) */}
              <div className="space-y-2">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Existing invites
                </h2>
                {invitesQuery.isLoading ? (
                  <p className="text-xs text-[var(--text-muted)]">Loading invites...</p>
                ) : invites.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">No invites created yet.</p>
                ) : (
                  <div className="bg-[var(--bg-elevated)] border border-[var(--border-hairline)] rounded-xl divide-y divide-[var(--border-hairline)]">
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
                              <span className=" text-[var(--text-primary)]">
                                {inv.email || `${inv.id.slice(0, 8)}...`}
                              </span>
                              {inv.role && (
                                <span className="px-2 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-muted)] uppercase">
                                  {inv.role}
                                </span>
                              )}
                              <span
                                className={`px-2 py-0.5 rounded font-medium ${
                                  isActive
                                    ? "bg-[var(--accent-primary-soft)] text-primary"
                                    : isAccepted
                                      ? "bg-forest-soft text-forest"
                                      : "bg-[var(--status-danger-soft)] text-danger"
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
                            <p className="text-[var(--text-muted)] text-[11px]">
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

          {/* Integrations Tab */}
          {activeTab === "integrations" && (
            <section aria-label="Integrations" className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* GitHub Card */}
              <div
                data-testid="integration-github"
                className="bg-surface border border-[var(--border-hairline)] rounded-[var(--radius-card)] p-5 space-y-4 shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-subtle border border-[var(--border-hairline)] flex items-center justify-center shrink-0">
                      <GitBranch className="h-5 w-5 text-primary" />
                    </div>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                          GitHub
                        </span>
                        {githubStatusQuery.data && !githubStatusQuery.data.configured ? (
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-muted)]">
                            Not configured on server
                          </span>
                        ) : githubStatusQuery.data?.connected ? (
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-forest-soft border border-forest/30 text-forest font-medium">
                            Connected as @{githubStatusQuery.data.externalUsername}
                          </span>
                        ) : githubStatusQuery.isSuccess ? (
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-muted)]">
                            Not connected
                          </span>
                        ) : null}
                      </div>

                      {githubStatusQuery.isLoading ? (
                        <p className="text-xs text-[var(--text-muted)]">
                          Checking GitHub connection status...
                        </p>
                      ) : githubStatusQuery.data && !githubStatusQuery.data.configured ? (
                        <p className="text-xs text-[var(--text-muted)]">
                          GitHub OAuth is not configured on this server. Ask an operator to set
                          GitHub OAuth credentials.
                        </p>
                      ) : githubStatusQuery.data?.connected ? (
                        <p className="text-xs text-[var(--text-muted)]">
                          {githubStatusQuery.data.scopes
                            ? `Scopes: ${githubStatusQuery.data.scopes}`
                            : "Connected for private issue, PR, and repository link previews."}
                        </p>
                      ) : (
                        <p className="text-xs text-[var(--text-muted)]">
                          Connect your GitHub account to unfurl private repositories, issues, and
                          pull requests in chat.
                        </p>
                      )}
                    </div>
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

                <div className="pt-3 border-t border-[var(--border-hairline)] space-y-2.5">
                  <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                    Post Repo Activity Feed to Channel
                  </h3>
                  {joinedChannels.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)]">
                      Join a channel to post repository activity feeds.
                    </p>
                  ) : (
                    <form
                      onSubmit={handlePostGitHubFeed}
                      className="flex flex-wrap items-end gap-2.5"
                    >
                      <label className="space-y-1 flex-1 min-w-[160px]">
                        <span className="block text-[11px] uppercase text-[var(--text-muted)]">
                          Repository
                        </span>
                        <input
                          type="text"
                          data-testid="github-feed-repo-input"
                          value={feedRepo}
                          onChange={(e) => setFeedRepo(e.target.value)}
                          placeholder="facebook/react"
                          className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                        />
                      </label>

                      <label className="space-y-1 min-w-[150px]">
                        <span className="block text-[11px] uppercase text-[var(--text-muted)]">
                          Channel
                        </span>
                        <select
                          data-testid="github-feed-channel-select"
                          aria-label="Target channel for GitHub feed"
                          value={effectiveFeedChannelId}
                          onChange={(e) => setFeedChannelId(e.target.value)}
                          className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-xs text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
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
                    <p role="status" className="text-xs text-forest font-medium">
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

              {/* Google Calendar Card */}
              <div
                data-testid="integration-google-calendar"
                className="bg-surface border border-[var(--border-hairline)] rounded-[var(--radius-card)] p-5 flex flex-col justify-between gap-4 shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3 max-w-xl">
                    <div className="w-10 h-10 rounded-xl bg-[var(--accent-primary-soft)] border border-primary/30 flex items-center justify-center shrink-0">
                      <Calendar className="h-5 w-5 text-primary" />
                    </div>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                          Google Calendar
                        </span>
                        {googleStatusQuery.data && !googleStatusQuery.data.configured ? (
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-muted)]">
                            Not configured on server
                          </span>
                        ) : googleStatusQuery.data?.connected ? (
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-forest-soft border border-forest/30 text-forest font-medium">
                            Connected as {googleStatusQuery.data.accountEmail ?? "Google account"}
                          </span>
                        ) : googleStatusQuery.isSuccess ? (
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-muted)]">
                            Not connected
                          </span>
                        ) : null}
                      </div>

                      {googleStatusQuery.isLoading ? (
                        <p className="text-xs text-[var(--text-muted)]">
                          Checking Google Calendar status...
                        </p>
                      ) : googleStatusQuery.data && !googleStatusQuery.data.configured ? (
                        <p className="text-xs text-[var(--text-muted)]">
                          Google Calendar OAuth is not configured on this server. Ask an operator to
                          set Google OAuth credentials.
                        </p>
                      ) : (
                        <p className="text-xs text-[var(--text-muted)]">
                          Automatically sets your status to 📅 &apos;In a meeting&apos; during
                          scheduled Google Calendar events without overriding your manual status.
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end pt-3 border-t border-[var(--border-hairline)]">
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

              {/* Google Drive Link Previews Card */}
              <div
                data-testid="integration-google-drive"
                className="lg:col-span-2 bg-surface border border-[var(--border-hairline)] rounded-[var(--radius-card)] p-5 space-y-4 shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-[var(--status-info-soft)] border border-info/30 flex items-center justify-center shrink-0">
                      <HardDrive className="h-5 w-5 text-info" />
                    </div>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                          Google Drive Link Previews
                        </span>
                        {gdriveStatusQuery.data?.configured ? (
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-forest-soft border border-forest/30 text-forest font-medium">
                            API Key Configured
                          </span>
                        ) : (
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--accent-primary-soft)] border border-primary/30 text-primary font-medium">
                            OpenGraph Public Fallback
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[var(--text-muted)]">
                        Automatically unfurls{" "}
                        <code className="font-mono">drive.google.com/file/d/:id</code> and{" "}
                        <code className="font-mono">
                          docs.google.com/(document|spreadsheets|presentation)/d/:id
                        </code>{" "}
                        links posted in chat.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-secondary)] space-y-1">
                  <p className="font-semibold text-[var(--text-primary)]">
                    Configuration Instructions
                  </p>
                  <p>
                    Set <code className="font-mono text-primary">GOOGLE_DRIVE_API_KEY</code> on the
                    API &amp; worker runtime to enrich Drive metadata, thumbnails, and icons via
                    Google Drive API v3. Without an API key, publicly shared Google Docs/Drive links
                    still unfurl via SSRF-safe OpenGraph fallback.
                  </p>
                </div>
              </div>

              {canManageInvites && workspaceId && <SlashCommandsCard workspaceId={workspaceId} />}

              {canManageInvites && workspaceId && <SlashCommandsCard workspaceId={workspaceId} />}
            </section>
          )}

          {/* Role Requests Tab (Admin+) */}
          {activeTab === "role-requests" && canManageInvites && (
            <RoleRequestsTab workspaceId={workspaceId} />
          )}

          {/* Webhooks Tab (Admin+) */}
          {activeTab === "webhooks" && canManageInvites && (
            <WebhooksSettingsTab
              workspaceId={workspaceId}
              channels={allChannels.map((c) => ({
                id: c.id,
                name: c.type === "dm" ? null : c.name,
                type: c.type,
              }))}
            />
          )}

          {/* Data & Import Tab (Admin+) */}
          {activeTab === "data-management" && canManageInvites && (
            <div className="space-y-6">
              {workspaceId && <WorkspaceImporterCard workspaceId={workspaceId} />}
              <section className="rounded-[var(--radius-card)] bg-surface border border-[var(--border-hairline)] p-6 shadow-sm space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
                      Workspace Data Export
                    </h2>
                    <p className="text-xs text-[var(--text-secondary)] mt-1">
                      Export a ZIP archive containing workspace metadata, channels, and channel
                      messages. Limited to one export per 24 hours; download links expire after 7
                      days.
                    </p>
                  </div>
                  <Button
                    type="button"
                    onClick={handleRequestWorkspaceExport}
                    disabled={
                      exportRequesting ||
                      workspaceExportQuery.data?.status === "pending" ||
                      workspaceExportQuery.data?.status === "processing"
                    }
                  >
                    {exportRequesting ||
                    workspaceExportQuery.data?.status === "pending" ||
                    workspaceExportQuery.data?.status === "processing" ? (
                      <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                    ) : (
                      <Download className="h-4 w-4 mr-1.5" />
                    )}
                    Export Workspace Data
                  </Button>
                </div>

                {workspaceExportQuery.data && (
                  <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 flex items-center justify-between gap-4">
                    <div className="text-xs space-y-1">
                      <p className="font-medium text-[var(--text-primary)]">
                        Status:{" "}
                        <span className="uppercase tracking-wide">
                          {workspaceExportQuery.data.status}
                        </span>
                      </p>
                      <p className="text-[var(--text-secondary)]">
                        Requested: {new Date(workspaceExportQuery.data.createdAt).toLocaleString()}
                        {workspaceExportQuery.data.fileSizeBytes !== null &&
                        workspaceExportQuery.data.fileSizeBytes !== undefined
                          ? ` · ${(workspaceExportQuery.data.fileSizeBytes / 1024).toFixed(1)} KB`
                          : ""}
                      </p>
                      {workspaceExportQuery.data.errorMessage && (
                        <p className="text-danger">{workspaceExportQuery.data.errorMessage}</p>
                      )}
                    </div>

                    {workspaceExportQuery.data.status === "completed" &&
                      workspaceExportQuery.data.downloadUrl && (
                        <a
                          href={workspaceExportQuery.data.downloadUrl}
                          download
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary hover:bg-primary-hover text-primary-foreground text-xs font-semibold transition-colors"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Download Archive
                        </a>
                      )}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* Audit Logs Tab (Admin+) */}
          {activeTab === "audit-logs" && canManageInvites && (
            <AuditLogsTab workspaceId={workspaceId} />
          )}

          {workspaceId && (
            <TimeoutMemberModal
              open={Boolean(timeoutTargetMember)}
              onOpenChange={(open) => {
                if (!open) setTimeoutTargetMember(null);
              }}
              workspaceId={workspaceId}
              member={timeoutTargetMember}
              onSuccess={async () => {
                await queryClient.invalidateQueries({
                  queryKey: workspaceKeys.members(workspaceId),
                });
                showToast("Member timeout applied");
              }}
            />
          )}
        </div>
      </main>
    </div>
  );
}
