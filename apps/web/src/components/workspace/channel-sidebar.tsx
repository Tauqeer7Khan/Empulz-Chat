import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  AtSign,
  Bell,
  BellOff,
  Bookmark,
  ChevronDown,
  ChevronRight,
  Compass,
  Hash,
  Headphones,
  Inbox,
  Loader2,
  Lock,
  LogOut,
  Megaphone,
  MessageSquarePlus,
  Mic,
  Plus,
  Search,
  Settings,
  Shield,
  ShieldPlus,
  SidebarOpen,
  Users,
  VolumeX,
  X,
} from "lucide-react";
import { createChannelSchema, hasRole, type ChannelCategoryDto } from "@empulz/shared";
import { MEETING_CHANNEL } from "../../features/meetings/meetingConfig";
import { PreviewTools } from "../../features/meetings/PreviewTools";
import { useUpcomingMeeting } from "../../features/meetings/useUpcomingMeeting";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { ApiError } from "../../lib/api-client";
import { getAvatarTone } from "../../lib/avatar-colors";
import { CreateGroupDmModal } from "./dialogs/create-group-dm-modal";
import { clearAllMessageCaches } from "../../lib/message-cache";
import {
  clearLastWorkspaceId,
  createChannel,
  createOrGetDm,
  createRoleRequest,
  joinChannel,
  listChannelCategories,
  listRoles,
  listWorkspaceMembers,
  workspaceKeys,
  type ChannelDto,
  type DmChannelDto,
  type PublicOrPrivateChannelDto,
  type WorkspaceDto,
  type WorkspaceMemberDto,
} from "../../lib/workspace-api";
import { useUiStore } from "../../stores/ui";
import { useAuthStore } from "../../stores/auth";
import { disconnectRealtime, useRealtimeStore } from "../../stores/realtime";
import { PresenceDot } from "./presence-dot";
import { QuickSwitcherModal } from "./quick-switcher-modal";
import { StatusModal } from "./status-modal";

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || "U";
}

interface ChannelSidebarProps {
  workspace: WorkspaceDto;
  channels: ChannelDto[];
  categories?: ChannelCategoryDto[];
  activeChannelId?: string;
  isLoading: boolean;
  onCloseMobile?: () => void;
}

export function ChannelSidebar({
  workspace,
  channels,
  categories: categoriesProp,
  activeChannelId,
  isLoading,
  onCloseMobile,
}: ChannelSidebarProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const currentUser = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const setSidebarOpen = useUiStore((s) => s.setSidebarOpen);
  const quickSwitcherOpen = useUiStore((s) => s.quickSwitcherOpen);
  const setQuickSwitcherOpen = useUiStore((s) => s.setQuickSwitcherOpen);
  const statusModalOpen = useUiStore((s) => s.statusModalOpen);
  const setStatusModalOpen = useUiStore((s) => s.setStatusModalOpen);
  const mainNavFilter = useUiStore((s) => s.mainNavFilter);
  const setMainNavFilter = useUiStore((s) => s.setMainNavFilter);
  const savedItemsOpen = useUiStore((s) => s.savedItemsOpen);
  const toggleSavedItems = useUiStore((s) => s.toggleSavedItems);
  const clearPendingInviteToken = useUiStore((s) => s.clearPendingInviteToken);
  const dismissToast = useUiStore((s) => s.dismissToast);
  const showToast = useUiStore((s) => s.showToast);
  const presenceMap = useRealtimeStore((s) => s.presenceByWorkspace[workspace.id]);

  const [workspaceDropdownOpen, setWorkspaceDropdownOpen] = useState(false);
  const [channelsExpanded, setChannelsExpanded] = useState(true);
  const [meetingsExpanded, setMeetingsExpanded] = useState(true);
  const [dmsExpanded, setDmsExpanded] = useState(true);
  const {
    meeting,
    isInvited: isMeetingInvited,
    unreadMention: meetingUnreadMention,
    unmute: unmuteMeeting,
    markMentionsAsRead: markMeetingMentionsAsRead,
  } = useUpcomingMeeting();
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
  const [createCategoryId, setCreateCategoryId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [dmOpen, setDmOpen] = useState(false);
  const [roleRequestOpen, setRoleRequestOpen] = useState(false);
  const [selectedRoleId, setSelectedRoleId] = useState("");
  const [roleReason, setRoleReason] = useState("");
  const [isRequestingRole, setIsRequestingRole] = useState(false);
  const [roleRequestError, setRoleRequestError] = useState<string | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const categoriesQuery = useQuery({
    queryKey: workspaceKeys.categories(workspace.id),
    queryFn: async () => {
      try {
        return await listChannelCategories(workspace.id);
      } catch {
        return [];
      }
    },
    enabled: Boolean(workspace.id) && categoriesProp === undefined,
  });

  const rolesQuery = useQuery({
    queryKey: workspaceKeys.roles(workspace.id),
    queryFn: async () => {
      try {
        return await listRoles(workspace.id);
      } catch {
        return [];
      }
    },
    enabled: Boolean(workspace.id) && roleRequestOpen,
  });

  const categories = categoriesProp ?? categoriesQuery.data ?? [];
  const isWorkspaceAdmin = hasRole(workspace.role, "admin");

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQuickSwitcherOpen(!useUiStore.getState().quickSwitcherOpen);
      } else if (e.key === "Escape") {
        setWorkspaceDropdownOpen(false);
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [setQuickSwitcherOpen]);

  useEffect(() => {
    if (!workspaceDropdownOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setWorkspaceDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [workspaceDropdownOpen]);

  // Create channel form state
  const [chanName, setChanName] = useState("");
  const [chanType, setChanType] = useState<"public" | "private">("public");
  const [chanTopic, setChanTopic] = useState("");
  const [chanError, setChanError] = useState<string | null>(null);
  const [isCreatingChannel, setIsCreatingChannel] = useState(false);

  // Browse join state
  const [joiningId, setJoiningId] = useState<string | null>(null);

  // New DM state
  const [creatingDmUserId, setCreatingDmUserId] = useState<string | null>(null);
  const [groupDmOpen, setGroupDmOpen] = useState(false);
  const mutedChannelIds = useUiStore((s) => s.mutedChannelIds);

  const membersQuery = useQuery({
    queryKey: workspaceKeys.members(workspace.id),
    queryFn: () => listWorkspaceMembers(workspace.id),
    enabled: Boolean(workspace.id),
    retry: false,
  });

  const selfMember = currentUser?.id
    ? (membersQuery.data ?? []).find((m) => m.id === currentUser.id)
    : undefined;

  const membersList = membersQuery.data;
  const memberById = useMemo(() => {
    const map = new Map<string, WorkspaceMemberDto>();
    for (const member of membersList ?? []) {
      map.set(member.id, member);
    }
    return map;
  }, [membersList]);

  // Joined channels remain listed (archived channels rendered muted with ARCH pill)
  const joinedChannels = channels.filter(
    (c): c is PublicOrPrivateChannelDto =>
      (c.type === "public" || c.type === "private") && c.isMember,
  );
  const unjoinedPublicChannels = channels.filter(
    (c): c is PublicOrPrivateChannelDto => c.type === "public" && !c.isMember && !c.archivedAt,
  );
  const dmChannels = channels.filter((c): c is DmChannelDto => c.type === "dm");

  const totalUnreadChannels = useMemo(() => channels.filter((c) => c.hasUnread).length, [channels]);
  const totalMentionCount = useMemo(
    () => channels.reduce((sum, c) => sum + (c.mentionCount ?? 0), 0),
    [channels],
  );

  const handleLogout = async () => {
    setWorkspaceDropdownOpen(false);
    disconnectRealtime();
    await logout();
    clearAllMessageCaches(queryClient);
    clearPendingInviteToken();
    clearLastWorkspaceId();
    dismissToast();
    queryClient.clear();
    navigate("/login");
  };

  const handleCreateChannelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreatingChannel) return;
    setChanError(null);

    const parsed = createChannelSchema.safeParse({
      name: chanName,
      type: chanType,
      topic: chanTopic.trim() === "" ? undefined : chanTopic.trim(),
    });
    if (!parsed.success) {
      setChanError(parsed.error.issues[0]?.message ?? "Invalid channel details");
      return;
    }

    setIsCreatingChannel(true);
    try {
      const created = await createChannel(workspace.id, {
        name: parsed.data.name,
        type: parsed.data.type,
        topic: parsed.data.topic ?? null,
        ...(createCategoryId ? { categoryId: createCategoryId } : {}),
      });
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspace.id) });
      setChanName("");
      setChanTopic("");
      setChanType("public");
      setCreateCategoryId(null);
      setCreateOpen(false);
      setMainNavFilter("channel");
      navigate(`/w/${workspace.id}/c/${created.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.statusCode === 409) {
        setChanError("A channel with this name already exists");
      } else {
        setChanError(err instanceof Error ? err.message : "Failed to create channel");
      }
    } finally {
      setIsCreatingChannel(false);
    }
  };

  const handleJoinPublic = async (channelId: string) => {
    if (joiningId) return;
    setJoiningId(channelId);
    try {
      await joinChannel(workspace.id, channelId);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspace.id) });
      setBrowseOpen(false);
      setMainNavFilter("channel");
      navigate(`/w/${workspace.id}/c/${channelId}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not join channel", "error");
    } finally {
      setJoiningId(null);
    }
  };

  const handleStartDm = async (userId: string) => {
    if (creatingDmUserId) return;
    setCreatingDmUserId(userId);
    try {
      const dm = await createOrGetDm(workspace.id, userId);
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspace.id) });
      setDmOpen(false);
      setMainNavFilter("channel");
      navigate(`/w/${workspace.id}/c/${dm.id}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Could not start direct message", "error");
    } finally {
      setCreatingDmUserId(null);
    }
  };

  const quickSwitcherModalNode = (
    <QuickSwitcherModal
      open={quickSwitcherOpen}
      onOpenChange={setQuickSwitcherOpen}
      workspaceId={workspace.id}
      currentUserId={currentUser?.id ?? ""}
      joinedChannels={[...joinedChannels, ...dmChannels]}
      browseableChannels={unjoinedPublicChannels}
      members={membersQuery.data ?? []}
      onSelectChannel={(targetChannelId) => {
        setMainNavFilter("channel");
        navigate(`/w/${workspace.id}/c/${targetChannelId}`);
      }}
    />
  );

  if (!sidebarOpen) {
    return (
      <>
        <div className="border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] p-2 flex flex-col shrink-0">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Expand sidebar"
            onClick={() => setSidebarOpen(true)}
          >
            <SidebarOpen className="h-4 w-4" />
          </Button>
        </div>
        {quickSwitcherModalNode}
      </>
    );
  }

  return (
    <aside
      aria-label="Channels and Direct Messages"
      className="w-full lg:w-[264px] shrink-0 h-full border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] flex flex-col select-none relative z-20"
    >
      {/* Workspace Header */}
      <div
        ref={dropdownRef}
        className="px-3 pt-3 pb-2 border-b border-[var(--border-hairline)] flex items-center justify-between gap-2 shrink-0 relative"
      >
        <button
          type="button"
          onClick={() => setWorkspaceDropdownOpen((open) => !open)}
          aria-expanded={workspaceDropdownOpen}
          aria-haspopup="menu"
          aria-label={`Workspace menu for ${workspace.name}`}
          className="flex items-center justify-between gap-2 min-w-0 flex-1 py-1.5 px-2 rounded-[var(--radius-control)] hover:bg-[var(--bg-hover)] transition-colors text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className="font-display font-semibold text-[18px] tracking-tight text-text truncate leading-tight"
                title={workspace.name}
              >
                {workspace.name}
              </span>
              <ChevronDown className="h-3.5 w-3.5 text-muted shrink-0" />
            </div>
            {workspace.role && membersList && (
              <div className="flex items-center gap-1.5 text-[12px] text-muted leading-tight mt-0.5">
                <span className="font-medium text-primary capitalize">{workspace.role}</span>
                <span>·</span>
                <span>
                  {membersList.length} {membersList.length === 1 ? "member" : "members"}
                </span>
              </div>
            )}
          </div>
        </button>

        <button
          type="button"
          data-testid="quick-switcher-trigger"
          onClick={() => setQuickSwitcherOpen(true)}
          aria-label="Jump to channel or person (Cmd+K)"
          title="Quick Switcher (⌘K)"
          className="w-8 h-8 rounded-[var(--radius-row)] bg-surface hover:bg-[var(--bg-hover)] border border-[var(--border-hairline)] shadow-sm flex items-center justify-center text-[var(--text-secondary)] hover:text-primary transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <Search className="h-4 w-4" />
        </button>

        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close sidebar"
            className="lg:hidden inline-flex items-center justify-center min-h-[44px] min-w-[44px] -mr-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}

        {workspaceDropdownOpen && (
          <div
            role="menu"
            aria-label="Workspace actions"
            className="absolute top-[54px] left-2.5 right-2.5 rounded-[var(--radius-card)] border border-[var(--border-subtle)] bg-surface shadow-[var(--shadow-lg)] p-1.5 z-40 space-y-0.5 text-[12.5px]"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setWorkspaceDropdownOpen(false);
                navigate(`/w/${workspace.id}/settings`);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-[var(--radius-row)] hover:bg-[var(--bg-hover)] text-text text-left cursor-pointer"
            >
              <Shield className="h-3.5 w-3.5 text-primary shrink-0" />
              <span>Workspace Settings (Admin)</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setWorkspaceDropdownOpen(false);
                navigate(`/w/${workspace.id}/settings`);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-[var(--radius-row)] hover:bg-[var(--bg-hover)] text-text text-left cursor-pointer"
            >
              <Users className="h-3.5 w-3.5 text-forest shrink-0" />
              <span>Invite Members</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setWorkspaceDropdownOpen(false);
                setCreateCategoryId(null);
                setCreateOpen(true);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-[var(--radius-row)] hover:bg-[var(--bg-hover)] text-text text-left cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5 text-primary shrink-0" />
              <span>Create Channel</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setWorkspaceDropdownOpen(false);
                setRoleRequestError(null);
                setRoleRequestOpen(true);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-[var(--radius-row)] hover:bg-[var(--bg-hover)] text-text text-left cursor-pointer"
            >
              <ShieldPlus className="h-3.5 w-3.5 text-primary shrink-0" />
              <span>Request Role</span>
            </button>
            <div className="h-px bg-[var(--border-hairline)] my-1" />
            <button
              type="button"
              role="menuitem"
              onClick={() => void handleLogout()}
              className="w-full flex items-center gap-2 px-3 py-2 rounded-[var(--radius-row)] hover:bg-[var(--status-danger-soft)] text-danger text-left cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5 shrink-0" />
              <span>Sign Out</span>
            </button>
            <div className="h-px bg-[var(--border-hairline)] my-1" />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-[11px] text-muted">
              <Link
                to="/status"
                onClick={() => setWorkspaceDropdownOpen(false)}
                className="hover:text-text transition-colors"
              >
                System Status
              </Link>
              <Link
                to="/termsofconditions"
                onClick={() => setWorkspaceDropdownOpen(false)}
                className="hover:text-text transition-colors"
              >
                Terms
              </Link>
              <Link
                to="/privacypolicy"
                onClick={() => setWorkspaceDropdownOpen(false)}
                className="hover:text-text transition-colors"
              >
                Privacy
              </Link>
            </div>
            {import.meta.env.DEV && (
              <div className="px-2 pt-1 border-t border-[var(--border-hairline)]">
                <PreviewTools />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Scrollable Navigation Tree */}
      <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-4">
        {/* Quick Views: Unreads, Mentions & Saved items */}
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => setMainNavFilter(mainNavFilter === "unreads" ? "channel" : "unreads")}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[var(--radius-row)] text-[13.5px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
              mainNavFilter === "unreads"
                ? "bg-surface shadow-sm text-text font-semibold"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-text"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Inbox
                className={`h-4 w-4 shrink-0 ${mainNavFilter === "unreads" ? "text-primary" : "text-muted"}`}
              />
              <span>Unreads</span>
            </span>
            {totalUnreadChannels > 0 && (
              <span className="text-[12px] font-medium text-muted tabular-nums">
                {totalUnreadChannels > 99 ? "99+" : totalUnreadChannels}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setMainNavFilter(mainNavFilter === "mentions" ? "channel" : "mentions")}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[var(--radius-row)] text-[13.5px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
              mainNavFilter === "mentions"
                ? "bg-surface shadow-sm text-text font-semibold"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-text"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <AtSign
                className={`h-4 w-4 shrink-0 ${mainNavFilter === "mentions" ? "text-primary" : "text-muted"}`}
              />
              <span>Mentions &amp; Reactions</span>
            </span>
            {totalMentionCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-mention text-mention-text font-mono text-[10.5px] font-semibold tabular-nums">
                {totalMentionCount >= 100 ? "99+" : totalMentionCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={toggleSavedItems}
            aria-pressed={savedItemsOpen}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-[var(--radius-row)] text-[13.5px] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
              savedItemsOpen
                ? "bg-surface shadow-sm text-text font-semibold"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-text"
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Bookmark
                className={`h-4 w-4 shrink-0 ${savedItemsOpen ? "text-primary" : "text-muted"}`}
              />
              <span>Saved items</span>
            </span>
          </button>
        </div>

        {isLoading ? (
          <div role="status" aria-label="Loading channels" className="space-y-2 px-2 animate-pulse">
            <div className="h-4 bg-[var(--bg-elevated)] rounded w-1/2" />
            <div className="h-7 bg-[var(--bg-elevated)] rounded" />
            <div className="h-7 bg-[var(--bg-elevated)] rounded" />
          </div>
        ) : (
          <>
            {(() => {
              const renderChannelItem = (ch: PublicOrPrivateChannelDto) => {
                const isActive = mainNavFilter === "channel" && ch.id === activeChannelId;
                const isUnread = ch.hasUnread === true;
                const mentionCount = ch.mentionCount ?? 0;
                const isChannelArchived = Boolean(ch.archivedAt);
                const isMuted = Boolean(mutedChannelIds[ch.id]);
                return (
                  <Link
                    key={ch.id}
                    to={`/w/${workspace.id}/c/${ch.id}`}
                    onClick={() => setMainNavFilter("channel")}
                    aria-current={isActive ? "page" : undefined}
                    className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[var(--radius-row)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                      isChannelArchived ? "opacity-65 " : ""
                    }${
                      isActive
                        ? "bg-surface shadow-sm text-text font-semibold"
                        : isMuted
                          ? "text-muted/60 opacity-60 hover:bg-[var(--bg-hover)]"
                          : isUnread
                            ? "text-text font-semibold hover:bg-[var(--bg-hover)]"
                            : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {isChannelArchived ? (
                        <Archive
                          className="h-3.5 w-3.5 shrink-0 text-muted"
                          aria-label="Archived channel"
                        />
                      ) : ch.isAnnouncement ? (
                        <Megaphone
                          className={`h-3.5 w-3.5 shrink-0 ${isActive ? "text-primary" : "text-warning"}`}
                          aria-label="Announcement channel"
                        />
                      ) : ch.type === "private" ? (
                        <Lock
                          className={`h-3.5 w-3.5 shrink-0 ${isActive ? "text-primary" : "text-warning/90"}`}
                          aria-label="Private channel"
                        />
                      ) : (
                        <Hash
                          className={`h-3.5 w-3.5 shrink-0 ${isActive ? "text-primary" : "opacity-75"}`}
                          aria-hidden="true"
                        />
                      )}
                      <span className="truncate">{ch.name}</span>
                      {isMuted && (
                        <BellOff
                          className="h-3 w-3 shrink-0 text-muted"
                          aria-label="Muted channel"
                        />
                      )}
                      {ch.isDefault && (
                        <span
                          title="Default workspace channel"
                          className="px-1 py-0.2 rounded bg-subtle border border-[var(--border-hairline)] font-mono text-[9px] uppercase text-muted shrink-0"
                        >
                          DEF
                        </span>
                      )}
                      {isChannelArchived && (
                        <span className="px-1 py-0.2 rounded bg-[var(--bg-hover)] border border-[var(--border-hairline)] font-mono text-[9px] uppercase text-muted shrink-0">
                          ARCH
                        </span>
                      )}
                    </span>
                    {mentionCount > 0 ? (
                      <span
                        aria-label={`${mentionCount} unread mentions`}
                        className="px-1.5 py-0.2 rounded-full bg-mention text-mention-text font-mono text-[10px] font-bold leading-4 tabular-nums shrink-0"
                      >
                        {mentionCount >= 100 ? "99+" : mentionCount}
                      </span>
                    ) : isUnread && !isActive && !isMuted ? (
                      <span
                        aria-hidden="true"
                        className="w-1.5 h-1.5 rounded-full bg-primary shrink-0"
                      />
                    ) : null}
                  </Link>
                );
              };

              const categorizedChannels = new Map<string, PublicOrPrivateChannelDto[]>();
              const uncategorizedChannels: PublicOrPrivateChannelDto[] = [];
              const categoryIds = new Set(categories.map((cat) => cat.id));

              for (const ch of joinedChannels) {
                if (ch.categoryId && categoryIds.has(ch.categoryId)) {
                  const arr = categorizedChannels.get(ch.categoryId) ?? [];
                  arr.push(ch);
                  categorizedChannels.set(ch.categoryId, arr);
                } else {
                  uncategorizedChannels.push(ch);
                }
              }

              return (
                <>
                  {/* CATEGORIZED CHANNEL ACCORDIONS */}
                  {categories.map((cat) => {
                    const catChannels = categorizedChannels.get(cat.id) ?? [];
                    const isCollapsed = collapsedCategories[cat.id] ?? cat.isCollapsedDefault;
                    const catMentions = catChannels.reduce(
                      (sum, c) => sum + (c.mentionCount ?? 0),
                      0,
                    );
                    const catHasUnread = catChannels.some((c) => c.hasUnread);

                    return (
                      <div key={cat.id} className="group/category">
                        <div className="flex items-center justify-between px-2 mb-1">
                          <button
                            type="button"
                            aria-expanded={!isCollapsed}
                            onClick={() =>
                              setCollapsedCategories((prev) => ({
                                ...prev,
                                [cat.id]: !isCollapsed,
                              }))
                            }
                            className="flex items-center gap-1 font-display italic text-[13px] text-muted hover:text-text cursor-pointer min-w-0"
                          >
                            {isCollapsed ? (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                            )}
                            <span className="truncate">{cat.name}</span>
                            {isCollapsed && catMentions > 0 && (
                              <span
                                data-testid={`category-mention-badge-${cat.id}`}
                                className="ml-1 px-1.5 py-0.2 rounded-full bg-mention text-mention-text font-mono text-[10px] font-bold tabular-nums"
                              >
                                {catMentions >= 100 ? "99+" : catMentions}
                              </span>
                            )}
                            {isCollapsed && catMentions === 0 && catHasUnread && (
                              <span
                                data-testid={`category-unread-dot-${cat.id}`}
                                className="ml-1 h-2 w-2 rounded-full bg-primary inline-block"
                              />
                            )}
                          </button>
                          {isWorkspaceAdmin && (
                            <button
                              type="button"
                              onClick={() => {
                                setCreateCategoryId(cat.id);
                                setCreateOpen(true);
                              }}
                              aria-label={`Create channel in ${cat.name}`}
                              title={`Create channel in ${cat.name}`}
                              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] opacity-80 group-hover/category:opacity-100 cursor-pointer shrink-0"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                        {!isCollapsed && (
                          <div className="space-y-0.5 text-[13px] pl-1">
                            {catChannels.map(renderChannelItem)}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* CHANNELS SECTION */}
                  <div className="group/channels">
                    <div className="flex items-center justify-between px-2 mb-1">
                      <button
                        type="button"
                        onClick={() => setChannelsExpanded((v) => !v)}
                        className="flex items-center gap-1 font-display italic text-[13px] text-muted hover:text-text cursor-pointer"
                      >
                        {channelsExpanded ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        <span>Channels</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCreateCategoryId(null);
                          setCreateOpen(true);
                        }}
                        aria-label="Create channel"
                        title="Create channel"
                        className="p-1 rounded hover:bg-[var(--bg-hover)] text-muted hover:text-text opacity-80 group-hover/channels:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {channelsExpanded && (
                      <div className="space-y-0.5 text-[13px]">
                        {joinedChannels.length === 0 ? (
                          <p className="px-2.5 py-1.5 text-xs text-muted">
                            No channels joined yet.
                          </p>
                        ) : (
                          uncategorizedChannels.map(renderChannelItem)
                        )}

                        <button
                          type="button"
                          onClick={() => setBrowseOpen(true)}
                          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[var(--radius-row)] text-xs text-muted hover:text-text hover:bg-[var(--bg-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer mt-1"
                        >
                          <Compass className="h-3.5 w-3.5 shrink-0" />
                          <span>Browse channels</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* MEETINGS SECTION */}
                  {isMeetingInvited && (
                    <div className="group/meetings">
                      <div className="flex items-center justify-between px-2 mb-1">
                        <button
                          type="button"
                          aria-expanded={meetingsExpanded}
                          onClick={() => setMeetingsExpanded((v) => !v)}
                          className="flex items-center gap-1 font-display italic text-[13px] text-muted hover:text-text cursor-pointer"
                        >
                          {meetingsExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                          <span>Meetings</span>
                        </button>
                      </div>

                      {meetingsExpanded && (
                        <div className="space-y-0.5 text-[13px]">
                          <div className="relative flex items-center">
                            <Link
                              to={`/w/${workspace.id}/c/${MEETING_CHANNEL.slug}`}
                              onClick={() => {
                                setMainNavFilter("channel");
                                markMeetingMentionsAsRead();
                              }}
                              aria-label={
                                meetingUnreadMention
                                  ? `${MEETING_CHANNEL.name}, 1 unread mention`
                                  : MEETING_CHANNEL.name
                              }
                              aria-current={
                                mainNavFilter === "channel" &&
                                activeChannelId === MEETING_CHANNEL.slug
                                  ? "page"
                                  : undefined
                              }
                              className={`flex-1 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[var(--radius-row)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                                meeting?.isMuted ? "pr-8 " : ""
                              }${
                                mainNavFilter === "channel" &&
                                activeChannelId === MEETING_CHANNEL.slug
                                  ? "bg-surface shadow-sm text-text font-semibold"
                                  : meetingUnreadMention
                                    ? "text-text font-semibold hover:bg-[var(--bg-hover)]"
                                    : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <Hash
                                  className={`h-3.5 w-3.5 shrink-0 ${
                                    mainNavFilter === "channel" &&
                                    activeChannelId === MEETING_CHANNEL.slug
                                      ? "text-primary"
                                      : "opacity-75"
                                  }`}
                                  aria-hidden="true"
                                />
                                <span className="truncate">{MEETING_CHANNEL.name}</span>
                              </span>
                              {meetingUnreadMention && (
                                <span
                                  aria-hidden="true"
                                  className="px-1.5 py-0.2 rounded-full bg-mention text-mention-text font-mono text-[10px] font-bold leading-4 tabular-nums shrink-0"
                                >
                                  1
                                </span>
                              )}
                            </Link>
                            {meeting?.isMuted && (
                              <button
                                type="button"
                                aria-label="Unmute meeting"
                                title="Unmute meeting"
                                onClick={unmuteMeeting}
                                className="absolute right-1 p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                              >
                                <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              );
            })()}

            {/* DIRECT MESSAGES SECTION */}
            <div className="group/dms">
              <div className="flex items-center justify-between px-2 mb-1">
                <button
                  type="button"
                  onClick={() => setDmsExpanded((v) => !v)}
                  className="flex items-center gap-1 font-display italic text-[13px] text-muted hover:text-text cursor-pointer"
                >
                  {dmsExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  <span>Direct messages</span>
                </button>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => setGroupDmOpen(true)}
                    aria-label="Start a direct message"
                    title="New group DM"
                    className="p-1 rounded hover:bg-[var(--bg-hover)] text-muted hover:text-text opacity-80 group-hover/dms:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDmOpen(true)}
                    aria-label="New message"
                    title="New direct message"
                    className="p-1 rounded hover:bg-[var(--bg-hover)] text-muted hover:text-text opacity-80 group-hover/dms:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {dmsExpanded && (
                <div className="space-y-0.5 text-[13px]">
                  {dmChannels.length === 0 ? (
                    <p className="px-2.5 py-1.5 text-xs text-[var(--text-muted)]">
                      No direct messages yet.
                    </p>
                  ) : (
                    dmChannels.map((dm) => {
                      const isActive = mainNavFilter === "channel" && dm.id === activeChannelId;
                      const isGroupDm = Boolean(dm.isGroupDm);
                      const label = isGroupDm
                        ? dm.name || dm.members?.map((m) => m.displayName).join(", ") || "Group DM"
                        : (dm.otherUser?.displayName ?? "Direct Message");
                      const isUnread = dm.hasUnread === true;
                      const isMuted = Boolean(mutedChannelIds[dm.id]);
                      const mentionCount = dm.mentionCount ?? 0;
                      const isOnline = Boolean(
                        !isGroupDm && dm.otherUser?.id && presenceMap?.[dm.otherUser.id],
                      );
                      const partner =
                        !isGroupDm && dm.otherUser?.id
                          ? memberById.get(dm.otherUser.id)
                          : undefined;
                      return (
                        <Link
                          key={dm.id}
                          to={`/w/${workspace.id}/c/${dm.id}`}
                          onClick={() => setMainNavFilter("channel")}
                          aria-current={isActive ? "page" : undefined}
                          className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[var(--radius-row)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                            isActive
                              ? "bg-surface shadow-sm text-text font-semibold"
                              : isMuted
                                ? "text-muted/60 opacity-60 hover:bg-[var(--bg-hover)]"
                                : isUnread
                                  ? "text-text font-semibold hover:bg-[var(--bg-hover)]"
                                  : "text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            {isGroupDm ? (
                              <span className="relative shrink-0 flex items-center">
                                <span className="w-5 h-5 rounded-md bg-[var(--accent-primary-soft)] text-primary font-bold text-[10px] flex items-center justify-center border border-primary/30">
                                  <Users className="h-3 w-3" />
                                </span>
                                {dm.members && dm.members.length > 0 && (
                                  <span className="ml-0.5 px-1 rounded bg-surface border border-[var(--border-hairline)] font-mono text-[9px] text-muted">
                                    {dm.members.length}
                                  </span>
                                )}
                              </span>
                            ) : (
                              <span className="relative shrink-0">
                                <span
                                  className={`w-5 h-5 rounded-full font-semibold text-[10px] flex items-center justify-center ${getAvatarTone(dm.otherUser?.id ?? dm.id)}`}
                                >
                                  {getInitials(label)}
                                </span>
                                <span className="absolute -bottom-0.5 -right-0.5">
                                  <PresenceDot online={isOnline} />
                                </span>
                              </span>
                            )}
                            <span className="truncate">{label}</span>
                            {isMuted && (
                              <BellOff
                                className="h-3 w-3 shrink-0 text-muted"
                                aria-label="Muted conversation"
                              />
                            )}
                            {partner?.customStatusEmoji && (
                              <span
                                className="text-xs shrink-0"
                                title={partner.customStatusText ?? undefined}
                              >
                                {partner.customStatusEmoji}
                              </span>
                            )}
                          </span>
                          {mentionCount > 0 ? (
                            <span
                              aria-label={`${mentionCount} unread mentions`}
                              className="px-1.5 py-0.2 rounded-full bg-mention text-mention-text font-mono text-[10px] font-bold leading-4 tabular-nums shrink-0"
                            >
                              {mentionCount >= 100 ? "99+" : mentionCount}
                            </span>
                          ) : isUnread && !isActive && !isMuted ? (
                            <span
                              aria-hidden="true"
                              className="w-1.5 h-1.5 rounded-full bg-primary shrink-0"
                            />
                          ) : null}
                        </Link>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Create Channel Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create channel</DialogTitle>
            <DialogDescription>
              Use lowercase letters, numbers, hyphens, or underscores (no spaces).
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateChannelSubmit} noValidate className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="create-channel-name"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Channel name
              </label>
              <input
                id="create-channel-name"
                type="text"
                value={chanName}
                onChange={(e) => setChanName(e.target.value)}
                placeholder="e.g. design-reviews"
                aria-invalid={!!chanError}
                className="w-full px-3 py-2 rounded-[var(--radius-control)] bg-background border border-[var(--border-hairline)] text-sm text-text placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              />
              <p className="text-[11px] text-[var(--text-muted)]">
                Must start with a lowercase letter or number. Only a-z, 0-9, -, and _ allowed.
              </p>
            </div>

            <fieldset className="space-y-1.5">
              <legend className="block text-xs font-semibold text-[var(--text-primary)]">
                Visibility
              </legend>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center gap-2 p-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] cursor-pointer text-xs">
                  <input
                    type="radio"
                    name="channel-type"
                    value="public"
                    checked={chanType === "public"}
                    onChange={() => setChanType("public")}
                  />
                  <span>Public (anyone in workspace)</span>
                </label>
                <label className="flex items-center gap-2 p-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] cursor-pointer text-xs">
                  <input
                    type="radio"
                    name="channel-type"
                    value="private"
                    checked={chanType === "private"}
                    onChange={() => setChanType("private")}
                  />
                  <span>Private (invite only)</span>
                </label>
              </div>
            </fieldset>

            <div className="space-y-1.5">
              <label
                htmlFor="create-channel-topic"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Topic (optional)
              </label>
              <input
                id="create-channel-topic"
                type="text"
                value={chanTopic}
                onChange={(e) => setChanTopic(e.target.value)}
                placeholder="What is this channel for?"
                maxLength={250}
                className="w-full px-3 py-2 rounded-[var(--radius-control)] bg-background border border-[var(--border-hairline)] text-sm text-text placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              />
            </div>

            {chanError && (
              <p role="alert" className="text-xs text-danger font-medium">
                {chanError}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={isCreatingChannel} className="gap-1.5">
                {isCreatingChannel && <Loader2 className="h-4 w-4 animate-spin" />}
                Create channel
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Browse Channels Dialog */}
      <Dialog open={browseOpen} onOpenChange={setBrowseOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Browse channels</DialogTitle>
            <DialogDescription>Join public channels in {workspace.name}.</DialogDescription>
          </DialogHeader>

          <div className="space-y-2 max-h-72 overflow-y-auto">
            {unjoinedPublicChannels.length === 0 ? (
              <p className="text-sm text-[var(--text-muted)] py-4 text-center">
                No unjoined public channels available.
              </p>
            ) : (
              unjoinedPublicChannels.map((ch) => (
                <div
                  key={ch.id}
                  className="flex items-center justify-between gap-3 p-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium text-sm">
                      <Hash className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                      <span className="truncate">{ch.name}</span>
                    </div>
                    {ch.topic && (
                      <p className="text-xs text-[var(--text-muted)] truncate">{ch.topic}</p>
                    )}
                  </div>
                  <Button
                    size="sm"
                    onClick={() => handleJoinPublic(ch.id)}
                    disabled={joiningId === ch.id}
                  >
                    {joiningId === ch.id ? "Joining..." : "Join"}
                  </Button>
                </div>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      <CreateGroupDmModal
        open={groupDmOpen}
        onOpenChange={setGroupDmOpen}
        workspaceId={workspace.id}
        members={membersQuery.data ?? []}
        currentUserId={currentUser?.id ?? ""}
        onCreated={(channelId) => {
          setMainNavFilter("channel");
          void navigate(`/w/${workspace.id}/c/${channelId}`);
        }}
      />

      {/* New Direct Message Dialog */}
      <Dialog open={dmOpen} onOpenChange={setDmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New message</DialogTitle>
            <DialogDescription>
              Select a member of {workspace.name} to open a direct message.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 max-h-72 overflow-y-auto">
            {membersQuery.isLoading ? (
              <div role="status" className="text-xs text-[var(--text-muted)] py-4 text-center">
                Loading members...
              </div>
            ) : membersQuery.isError ? (
              <div className="text-center py-4 space-y-2">
                <p role="alert" className="text-xs text-danger">
                  Failed to load members.
                </p>
                <Button size="sm" variant="outline" onClick={() => membersQuery.refetch()}>
                  Retry
                </Button>
              </div>
            ) : (membersQuery.data ?? []).length === 0 ? (
              <p className="text-sm text-[var(--text-muted)] py-4 text-center">No members found.</p>
            ) : (
              (membersQuery.data ?? []).map((member) => (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => handleStartDm(member.id)}
                  disabled={creatingDmUserId === member.id}
                  className="w-full flex items-center justify-between p-3 rounded-[var(--radius-control)] border border-[var(--border-hairline)] bg-background hover:border-primary/50 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-text truncate">
                      {member.displayName}
                    </div>
                    {member.email && (
                      <div className="text-xs text-muted truncate">{member.email}</div>
                    )}
                  </div>
                  <span className="text-xs font-medium text-primary shrink-0">
                    {creatingDmUserId === member.id ? "Opening..." : "Message"}
                  </span>
                </button>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Sidebar Footer: Status + Visual Audio Placeholders + Profile Settings */}
      {currentUser && (
        <div className="p-2 border-t border-[var(--border-hairline)] bg-[var(--bg-sidebar)] shrink-0">
          <div className="flex items-center justify-between px-1.5 py-1.5 rounded-[var(--radius-control)] bg-surface border border-[var(--border-hairline)] shadow-[var(--shadow-sm)] gap-1">
            <button
              type="button"
              onClick={() => setStatusModalOpen(true)}
              aria-label="Set custom status"
              className="flex items-center gap-1.5 min-w-0 flex-1 p-0.5 rounded-[var(--radius-row)] hover:bg-[var(--bg-hover)] text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <div className="relative shrink-0">
                <div className="w-7 h-7 rounded-full bg-forest flex items-center justify-center text-primary-foreground font-medium text-[12px]">
                  {getInitials(currentUser.displayName)}
                </div>
                <span
                  className={`w-2.5 h-2.5 rounded-full ring-2 ring-surface absolute -bottom-0.5 -right-0.5 ${
                    presenceMap?.[currentUser.id] ? "bg-forest" : "bg-muted"
                  }`}
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-text leading-tight truncate flex items-center gap-1">
                  <span className="truncate">{currentUser.displayName}</span>
                  {selfMember?.customStatusEmoji && (
                    <span
                      title={selfMember.customStatusText ?? undefined}
                      aria-label={selfMember.customStatusText ?? "Custom status"}
                    >
                      {selfMember.customStatusEmoji}
                    </span>
                  )}
                </div>
                <div className="text-[11.5px] text-muted leading-tight truncate">
                  {selfMember?.customStatusText ? selfMember.customStatusText : "Set a status"}
                </div>
              </div>
            </button>

            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                aria-label="Toggle microphone"
                aria-disabled="true"
                title="Voice and video calls coming soon"
                className="w-6 h-6 rounded-lg text-[var(--text-secondary)] opacity-50 cursor-not-allowed flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <Mic className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Toggle headphones"
                aria-disabled="true"
                title="Voice and video calls coming soon"
                className="w-6 h-6 rounded-lg text-[var(--text-secondary)] opacity-50 cursor-not-allowed flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <Headphones className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Mute all notifications"
                aria-disabled="true"
                title="Voice and video calls coming soon"
                className="w-6 h-6 rounded-lg text-[var(--text-secondary)] opacity-50 cursor-not-allowed flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              >
                <Bell className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <Link
                to="/settings/profile"
                aria-label="Profile and session settings"
                title="Profile & Active Sessions"
                className="w-6 h-6 rounded-lg text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)] flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring shrink-0"
              >
                <Settings className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>

          <StatusModal
            key={`${currentUser.id}-${selfMember?.customStatusEmoji ?? ""}-${selfMember?.customStatusText ?? ""}`}
            open={statusModalOpen}
            onOpenChange={setStatusModalOpen}
            workspaceId={workspace.id}
            currentUserId={currentUser.id}
            initialEmoji={selfMember?.customStatusEmoji}
            initialText={selfMember?.customStatusText}
          />
        </div>
      )}

      {/* Request Role Dialog */}
      <Dialog open={roleRequestOpen} onOpenChange={setRoleRequestOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request Workspace Role</DialogTitle>
            <DialogDescription>
              Ask workspace administrators to assign you a custom role in {workspace.name}.
            </DialogDescription>
          </DialogHeader>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!selectedRoleId || isRequestingRole) return;
              setRoleRequestError(null);
              setIsRequestingRole(true);
              try {
                await createRoleRequest(workspace.id, {
                  roleId: selectedRoleId,
                  reason: roleReason.trim() || undefined,
                });
                showToast("Role request submitted");
                setRoleReason("");
                setSelectedRoleId("");
                setRoleRequestOpen(false);
              } catch (err) {
                setRoleRequestError(
                  err instanceof Error ? err.message : "Failed to submit role request",
                );
              } finally {
                setIsRequestingRole(false);
              }
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <label
                htmlFor="request-role-select"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Role
              </label>
              <select
                id="request-role-select"
                value={selectedRoleId}
                onChange={(e) => setSelectedRoleId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
              >
                <option value="">Select a role...</option>
                {(rolesQuery.data ?? []).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="request-role-reason"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                Reason (optional)
              </label>
              <textarea
                id="request-role-reason"
                value={roleReason}
                onChange={(e) => setRoleReason(e.target.value)}
                rows={3}
                maxLength={500}
                placeholder="Why do you need this role?"
                className="w-full px-3 py-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
              />
            </div>

            {roleRequestError && (
              <p role="alert" className="text-xs text-danger font-medium">
                {roleRequestError}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setRoleRequestOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!selectedRoleId || isRequestingRole}>
                {isRequestingRole && <Loader2 className="h-4 w-4 animate-spin mr-1.5" />}
                Submit Request
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {quickSwitcherModalNode}
    </aside>
  );
}
