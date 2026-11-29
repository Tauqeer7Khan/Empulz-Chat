import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Compass,
  Hash,
  Loader2,
  Lock,
  MessageSquarePlus,
  Plus,
  Search,
  Settings,
  SidebarClose,
  SidebarOpen,
} from "lucide-react";
import { createChannelSchema } from "@empulz/shared";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { ApiError } from "../../lib/api-client";
import {
  createChannel,
  createOrGetDm,
  joinChannel,
  listWorkspaceMembers,
  workspaceKeys,
  type ChannelDto,
  type DmChannelDto,
  type PublicOrPrivateChannelDto,
  type WorkspaceDto,
} from "../../lib/workspace-api";
import { useUiStore } from "../../stores/ui";
import { useAuthStore } from "../../stores/auth";
import { useRealtimeStore } from "../../stores/realtime";
import { PresenceDot } from "./presence-dot";
import { QuickSwitcherModal } from "./quick-switcher-modal";
import { StatusModal } from "./status-modal";

interface ChannelSidebarProps {
  workspace: WorkspaceDto;
  channels: ChannelDto[];
  activeChannelId?: string;
  isLoading: boolean;
}

export function ChannelSidebar({
  workspace,
  channels,
  activeChannelId,
  isLoading,
}: ChannelSidebarProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const currentUser = useAuthStore((s) => s.user);
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  const setSidebarOpen = useUiStore((s) => s.setSidebarOpen);
  const showToast = useUiStore((s) => s.showToast);
  const presenceMap = useRealtimeStore((s) => s.presenceByWorkspace[workspace.id]);

  const [createOpen, setCreateOpen] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [dmOpen, setDmOpen] = useState(false);
  const [statusModalOpen, setStatusModalOpen] = useState(false);
  const [quickSwitcherOpen, setQuickSwitcherOpen] = useState(false);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQuickSwitcherOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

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

  const membersQuery = useQuery({
    queryKey: workspaceKeys.members(workspace.id),
    queryFn: () => listWorkspaceMembers(workspace.id),
    enabled: Boolean(workspace.id),
    retry: false,
  });

  const selfMember = currentUser?.id
    ? (membersQuery.data ?? []).find((m) => m.id === currentUser.id)
    : undefined;

  // Joined channels remain listed (archived channels rendered muted with an archive icon)
  const joinedChannels = channels.filter(
    (c): c is PublicOrPrivateChannelDto =>
      (c.type === "public" || c.type === "private") && c.isMember,
  );
  const unjoinedPublicChannels = channels.filter(
    (c): c is PublicOrPrivateChannelDto => c.type === "public" && !c.isMember && !c.archivedAt,
  );
  const dmChannels = channels.filter((c): c is DmChannelDto => c.type === "dm");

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
      });
      await queryClient.invalidateQueries({ queryKey: workspaceKeys.channels(workspace.id) });
      setChanName("");
      setChanTopic("");
      setChanType("public");
      setCreateOpen(false);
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
        navigate(`/w/${workspace.id}/c/${targetChannelId}`);
      }}
    />
  );

  if (!sidebarOpen) {
    return (
      <>
        <div className="border-r border-border bg-surface/20 p-2 flex flex-col shrink-0">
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
      className="w-64 border-r border-border bg-surface/40 flex flex-col shrink-0"
    >
      {/* Workspace Header */}
      <div className="h-12 border-b border-border flex items-center justify-between px-3 gap-1">
        <span className="font-semibold text-sm truncate" title={workspace.name}>
          {workspace.name}
        </span>
        <div className="flex items-center gap-0.5 shrink-0">
          <Link
            to={`/w/${workspace.id}/settings`}
            aria-label="Workspace settings"
            title="Workspace settings"
            className="h-8 w-8 inline-flex items-center justify-center rounded-md text-muted hover:text-text hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <Settings className="h-4 w-4" />
          </Link>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Collapse sidebar"
            onClick={() => setSidebarOpen(false)}
          >
            <SidebarClose className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Scrollable Sections */}
      <div className="flex-1 overflow-y-auto p-3 space-y-5">
        <button
          type="button"
          data-testid="quick-switcher-trigger"
          onClick={() => setQuickSwitcherOpen(true)}
          className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-border bg-background hover:bg-surface text-xs text-muted hover:text-text transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
        >
          <span className="flex items-center gap-1.5 truncate">
            <Search className="h-3.5 w-3.5 shrink-0" />
            <span>Jump to... (⌘K)</span>
          </span>
        </button>

        {isLoading ? (
          <div role="status" aria-label="Loading channels" className="space-y-2 animate-pulse">
            <div className="h-4 bg-surface rounded w-1/2" />
            <div className="h-7 bg-surface rounded" />
            <div className="h-7 bg-surface rounded" />
          </div>
        ) : (
          <>
            {/* Channels Section */}
            <div>
              <div className="flex items-center justify-between mb-1.5 px-1">
                <span className="text-xs font-semibold text-muted uppercase tracking-wider">
                  Channels
                </span>
                <button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  aria-label="Create channel"
                  title="Create channel"
                  className="p-0.5 rounded text-muted hover:text-text hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-0.5 text-sm">
                {joinedChannels.length === 0 ? (
                  <p className="px-2 py-1.5 text-xs text-muted">No channels joined yet.</p>
                ) : (
                  joinedChannels.map((ch) => {
                    const isActive = ch.id === activeChannelId;
                    const isUnread = ch.hasUnread === true;
                    const mentionCount = ch.mentionCount ?? 0;
                    const isChannelArchived = Boolean(ch.archivedAt);
                    return (
                      <Link
                        key={ch.id}
                        to={`/w/${workspace.id}/c/${ch.id}`}
                        aria-current={isActive ? "page" : undefined}
                        className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                          isChannelArchived ? "opacity-60 " : ""
                        }${
                          isActive
                            ? "bg-surface text-text font-medium shadow-xs"
                            : isUnread
                              ? "text-foreground font-semibold hover:bg-surface/80"
                              : "text-muted hover:text-text hover:bg-surface/80"
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          {isChannelArchived ? (
                            <Archive
                              className="h-3.5 w-3.5 shrink-0"
                              aria-label="Archived channel"
                            />
                          ) : ch.type === "private" ? (
                            <Lock className="h-3.5 w-3.5 shrink-0" aria-label="Private channel" />
                          ) : (
                            <Hash className="h-4 w-4 shrink-0" aria-hidden="true" />
                          )}
                          <span className="truncate">{ch.name}</span>
                        </span>
                        {mentionCount > 0 && (
                          <span
                            aria-label={`${mentionCount} unread mentions`}
                            className="px-1.5 py-0.2 rounded-full bg-danger text-white text-[10px] font-bold leading-4 shrink-0"
                          >
                            {mentionCount >= 100 ? "99+" : mentionCount}
                          </span>
                        )}
                      </Link>
                    );
                  })
                )}

                <button
                  type="button"
                  onClick={() => setBrowseOpen(true)}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-xs text-muted hover:text-text hover:bg-surface/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer mt-1"
                >
                  <Compass className="h-3.5 w-3.5 shrink-0" />
                  <span>Browse channels</span>
                </button>
              </div>
            </div>

            {/* Direct Messages Section */}
            <div>
              <div className="flex items-center justify-between mb-1.5 px-1">
                <span className="text-xs font-semibold text-muted uppercase tracking-wider">
                  Direct messages
                </span>
                <button
                  type="button"
                  onClick={() => setDmOpen(true)}
                  aria-label="New message"
                  title="New message"
                  className="p-0.5 rounded text-muted hover:text-text hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
                >
                  <MessageSquarePlus className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-0.5 text-sm">
                {dmChannels.length === 0 ? (
                  <p className="px-2 py-1.5 text-xs text-muted">No direct messages yet.</p>
                ) : (
                  dmChannels.map((dm) => {
                    const isActive = dm.id === activeChannelId;
                    const label = dm.otherUser?.displayName ?? "Direct Message";
                    const isUnread = dm.hasUnread === true;
                    const mentionCount = dm.mentionCount ?? 0;
                    const isOnline = Boolean(dm.otherUser?.id && presenceMap?.[dm.otherUser.id]);
                    return (
                      <Link
                        key={dm.id}
                        to={`/w/${workspace.id}/c/${dm.id}`}
                        aria-current={isActive ? "page" : undefined}
                        className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring ${
                          isActive
                            ? "bg-surface text-text font-medium shadow-xs"
                            : isUnread
                              ? "text-foreground font-semibold hover:bg-surface/80"
                              : "text-muted hover:text-text hover:bg-surface/80"
                        }`}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <PresenceDot online={isOnline} />
                          <span className="truncate">{label}</span>
                        </span>
                        {mentionCount > 0 && (
                          <span
                            aria-label={`${mentionCount} unread mentions`}
                            className="px-1.5 py-0.2 rounded-full bg-danger text-white text-[10px] font-bold leading-4 shrink-0"
                          >
                            {mentionCount >= 100 ? "99+" : mentionCount}
                          </span>
                        )}
                      </Link>
                    );
                  })
                )}
              </div>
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
                className="block text-xs font-semibold text-text"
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
                className="w-full px-3 py-2 rounded-lg bg-background border border-border text-sm text-text placeholder-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
              />
              <p className="text-[11px] text-muted">
                Must start with a lowercase letter or number. Only a-z, 0-9, -, and _ allowed.
              </p>
            </div>

            <fieldset className="space-y-1.5">
              <legend className="block text-xs font-semibold text-text">Visibility</legend>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center gap-2 p-2.5 rounded-lg border border-border bg-background cursor-pointer text-xs">
                  <input
                    type="radio"
                    name="channel-type"
                    value="public"
                    checked={chanType === "public"}
                    onChange={() => setChanType("public")}
                  />
                  <span>Public (anyone in workspace)</span>
                </label>
                <label className="flex items-center gap-2 p-2.5 rounded-lg border border-border bg-background cursor-pointer text-xs">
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
                className="block text-xs font-semibold text-text"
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
                className="w-full px-3 py-2 rounded-lg bg-background border border-border text-sm text-text placeholder-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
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
              <p className="text-sm text-muted py-4 text-center">
                No unjoined public channels available.
              </p>
            ) : (
              unjoinedPublicChannels.map((ch) => (
                <div
                  key={ch.id}
                  className="flex items-center justify-between gap-3 p-3 rounded-lg border border-border bg-background"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-medium text-sm">
                      <Hash className="h-3.5 w-3.5 text-muted shrink-0" />
                      <span className="truncate">{ch.name}</span>
                    </div>
                    {ch.topic && <p className="text-xs text-muted truncate">{ch.topic}</p>}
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
              <div role="status" className="text-xs text-muted py-4 text-center">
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
              <p className="text-sm text-muted py-4 text-center">No members found.</p>
            ) : (
              (membersQuery.data ?? []).map((member) => (
                <button
                  key={member.id}
                  type="button"
                  onClick={() => handleStartDm(member.id)}
                  disabled={creatingDmUserId === member.id}
                  className="w-full flex items-center justify-between p-3 rounded-lg border border-border bg-background hover:border-primary/50 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer"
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

      {/* Sidebar User Status Footer */}
      {currentUser && (
        <div className="border-t border-border p-2.5 bg-surface/50">
          <button
            type="button"
            onClick={() => setStatusModalOpen(true)}
            aria-label="Set custom status"
            className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-surface transition-colors text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            <div className="min-w-0 flex items-center gap-2">
              <PresenceDot online={Boolean(presenceMap?.[currentUser.id])} />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-text truncate flex items-center gap-1">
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
                <div className="text-[11px] text-muted truncate">
                  {selfMember?.customStatusText ? selfMember.customStatusText : "Set a status"}
                </div>
              </div>
            </div>
          </button>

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
      {quickSwitcherModalNode}
    </aside>
  );
}
