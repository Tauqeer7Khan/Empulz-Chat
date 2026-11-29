import { useEffect, useRef } from "react";
import { Navigate, useNavigate, useParams } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Hash, RefreshCw, WifiOff } from "lucide-react";
import { Button } from "../components/ui/button";
import { WorkspaceRail } from "../components/workspace/workspace-rail";
import { ChannelSidebar } from "../components/workspace/channel-sidebar";
import { ChannelArea } from "../components/workspace/channel-area";
import { ChannelMembersDrawer } from "../components/workspace/channel-members-drawer";
import { ThreadDrawer } from "../components/chat/thread-drawer";
import { PinnedMessagesDrawer } from "../components/chat/pinned-messages-drawer";
import { MessageSearchModal } from "../components/workspace/message-search-modal";
import { ApiError } from "../lib/api-client";
import {
  clearWorkspaceCache,
  getChannel,
  getWorkspacePresence,
  listChannels,
  listWorkspaceMembers,
  listWorkspaces,
  setLastWorkspaceId,
  workspaceKeys,
} from "../lib/workspace-api";
import {
  attachNetworkListeners,
  NETWORK_HEARTBEAT_INTERVAL_MS,
  useNetworkStore,
} from "../lib/network";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";
import {
  connectRealtime,
  retryConnectionNow,
  setRealtimeNavigator,
  setWorkspacePresenceSnapshot,
  subscribeRealtimeWorkspace,
  unsubscribeRealtimeWorkspace,
} from "../stores/realtime";

export function WorkspaceShell() {
  const { workspaceId, channelId } = useParams<{ workspaceId: string; channelId?: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const currentUserId = useAuthStore((s) => s.user?.id ?? "");
  const isOnline = useNetworkStore((s) => s.isOnline);
  const wsStatus = useNetworkStore((s) => s.wsStatus);
  const drawerOpen = useUiStore((s) => s.drawerOpen);
  const setDrawerOpen = useUiStore((s) => s.setDrawerOpen);
  const pinsOpen = useUiStore((s) => s.pinsOpen);
  const setPinsOpen = useUiStore((s) => s.setPinsOpen);
  const activeThreadParentId = useUiStore((s) => s.activeThreadParentId);
  const closeThread = useUiStore((s) => s.closeThread);
  const searchOpen = useUiStore((s) => s.searchOpen);
  const setSearchOpen = useUiStore((s) => s.setSearchOpen);
  const toggleSearch = useUiStore((s) => s.toggleSearch);
  const showToast = useUiStore((s) => s.showToast);

  const prevWorkspaceIdRef = useRef<string | undefined>(workspaceId);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        toggleSearch();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSearch]);

  useEffect(() => {
    return attachNetworkListeners({ heartbeatMs: NETWORK_HEARTBEAT_INTERVAL_MS });
  }, []);

  useEffect(() => {
    if (!workspaceId) return;
    setRealtimeNavigator(navigate);
    subscribeRealtimeWorkspace(workspaceId);
    connectRealtime();

    return () => {
      unsubscribeRealtimeWorkspace(workspaceId);
    };
  }, [workspaceId, navigate]);

  // Clear old workspace-scoped cache on workspace switch
  useEffect(() => {
    const prev = prevWorkspaceIdRef.current;
    if (prev && workspaceId && prev !== workspaceId) {
      clearWorkspaceCache(prev);
      setDrawerOpen(false);
      setPinsOpen(false);
      closeThread();
      setSearchOpen(false);
    }
    prevWorkspaceIdRef.current = workspaceId;
    if (workspaceId) {
      setLastWorkspaceId(workspaceId);
    }
  }, [workspaceId, setDrawerOpen, setPinsOpen, closeThread, setSearchOpen]);

  // Close thread & pins drawers when switching channels
  useEffect(() => {
    closeThread();
    setPinsOpen(false);
  }, [channelId, closeThread, setPinsOpen]);

  const workspacesQuery = useQuery({
    queryKey: workspaceKeys.all,
    queryFn: listWorkspaces,
  });

  const workspaces = workspacesQuery.data ?? [];
  const activeWorkspace = workspaces.find((w) => w.id === workspaceId);

  const channelsQuery = useQuery({
    queryKey: workspaceKeys.channels(workspaceId ?? ""),
    queryFn: () => listChannels(workspaceId!),
    enabled: Boolean(workspaceId),
    retry: false,
  });

  const membersQuery = useQuery({
    queryKey: workspaceKeys.members(workspaceId ?? ""),
    queryFn: () => listWorkspaceMembers(workspaceId!),
    enabled: Boolean(workspaceId),
    retry: false,
  });

  const channels = channelsQuery.data ?? [];
  const channelFromList = channelId ? channels.find((c) => c.id === channelId) : undefined;

  const singleChannelQuery = useQuery({
    queryKey: workspaceKeys.channelDetail(workspaceId ?? "", channelId ?? ""),
    queryFn: () => getChannel(workspaceId!, channelId!),
    enabled: Boolean(workspaceId && channelId && channelsQuery.isSuccess && !channelFromList),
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

  const activeChannel = channelFromList ?? singleChannelQuery.data;

  // Handle 403 / 404 on workspace or channel -> toast + purge cache + redirect
  useEffect(() => {
    if (!workspaceId) return;

    if (channelsQuery.isError) {
      const err = channelsQuery.error;
      if (err instanceof ApiError && (err.statusCode === 403 || err.statusCode === 404)) {
        clearWorkspaceCache(workspaceId);
        void queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
        showToast("Workspace is unavailable or access was removed", "error");
        navigate("/", { replace: true });
      }
      return;
    }

    if (workspacesQuery.isSuccess && !activeWorkspace) {
      clearWorkspaceCache(workspaceId);
      showToast("Workspace not found or access denied", "error");
      navigate("/", { replace: true });
      return;
    }

    if (channelId && singleChannelQuery.isError) {
      const err = singleChannelQuery.error;
      if (err instanceof ApiError) {
        if (err.statusCode === 403) {
          clearWorkspaceCache(workspaceId);
          void queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
          showToast("You no longer have access to that workspace", "error");
          navigate("/", { replace: true });
        } else if (err.statusCode === 404) {
          showToast("Channel not found or you are not a member", "error");
          navigate(`/w/${workspaceId}`, { replace: true });
        }
      }
    }
  }, [
    workspaceId,
    channelId,
    workspacesQuery.isSuccess,
    activeWorkspace,
    channelsQuery.isError,
    channelsQuery.error,
    singleChannelQuery.isError,
    singleChannelQuery.error,
    queryClient,
    showToast,
    navigate,
  ]);

  if (!workspaceId) {
    return <Navigate to="/" replace />;
  }

  // Redirect /w/:workspaceId -> #general (or first active channel) when channels exist
  if (!channelId && channelsQuery.isSuccess && activeWorkspace) {
    const activeNonArchived = channels.filter((c) => !c.archivedAt);
    const general = activeNonArchived.find((c) => c.type !== "dm" && c.name === "general");
    const target = general ?? activeNonArchived[0];
    if (target) {
      return <Navigate to={`/w/${workspaceId}/c/${target.id}`} replace />;
    }
  }

  if (workspacesQuery.isLoading || !activeWorkspace) {
    return (
      <div
        role="status"
        aria-label="Loading workspace"
        className="flex-1 flex items-center justify-center p-6 text-sm text-muted"
      >
        Loading workspace...
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden min-h-0 bg-background text-text">
      {(!isOnline || wsStatus === "reconnecting") && (
        <div
          role="status"
          data-testid="offline-reconnect-banner"
          className="flex items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs text-text shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            <WifiOff className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            <span className="truncate font-medium">
              You are currently offline. Reconnecting to Empulz Chat...
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={retryConnectionNow}
            className="h-6 px-2.5 text-xs shrink-0"
          >
            Retry Now
          </Button>
        </div>
      )}

      <div className="flex flex-1 overflow-hidden min-h-0">
        {/* Zone 1: Workspace Rail */}
        <WorkspaceRail workspaces={workspaces} activeWorkspaceId={workspaceId} />

        {/* Zone 2: Navigation Sidebar */}
        <ChannelSidebar
          workspace={activeWorkspace}
          channels={channels}
          activeChannelId={channelId}
          isLoading={channelsQuery.isLoading}
        />

        {/* Zone 3: Main Viewport */}
        {channelsQuery.isError ? (
          <main id="main-content" className="flex-1 flex items-center justify-center p-6">
            <div role="alert" className="text-center space-y-3">
              <p className="text-sm text-danger">Failed to load channels.</p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => channelsQuery.refetch()}
                className="gap-1.5"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Retry
              </Button>
            </div>
          </main>
        ) : channelsQuery.isLoading ||
          (channelId && !activeChannel && singleChannelQuery.isLoading) ? (
          <main
            id="main-content"
            role="status"
            aria-label="Loading channel"
            className="flex-1 flex items-center justify-center p-6 text-sm text-muted"
          >
            Loading channel...
          </main>
        ) : !activeChannel ? (
          // Graceful empty state for pre-DC-2b dev workspaces without #general
          <main
            id="main-content"
            className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3"
          >
            <div className="h-12 w-12 rounded-full bg-surface border border-border flex items-center justify-center text-primary">
              <Hash className="h-6 w-6" />
            </div>
            <h1 className="text-lg font-semibold text-text">No channels yet, create one</h1>
            <p className="text-sm text-muted max-w-sm">
              Use the + button in the Channels sidebar to create your first channel in{" "}
              {activeWorkspace.name}.
            </p>
          </main>
        ) : (
          <ChannelArea
            workspaceId={workspaceId}
            myRole={activeWorkspace.role}
            currentUserId={currentUserId}
            channel={activeChannel}
          />
        )}

        {/* Zone 4: Context Right Drawer (Members OR Active Thread) */}
        {drawerOpen && activeChannel && (
          <ChannelMembersDrawer
            workspaceId={workspaceId}
            channel={activeChannel}
            myRole={activeWorkspace.role}
            onClose={() => setDrawerOpen(false)}
          />
        )}

        {!drawerOpen && activeThreadParentId && activeChannel && (
          <ThreadDrawer
            workspaceId={workspaceId}
            channel={activeChannel}
            parentId={activeThreadParentId}
            currentUserId={currentUserId}
            members={membersQuery.data ?? []}
            onClose={closeThread}
          />
        )}

        {!drawerOpen && !activeThreadParentId && pinsOpen && activeChannel && (
          <PinnedMessagesDrawer
            workspaceId={workspaceId}
            channel={activeChannel}
            myRole={activeWorkspace.role}
            currentUserId={currentUserId}
            members={membersQuery.data ?? []}
            onClose={() => setPinsOpen(false)}
          />
        )}

        {/* Full-Text Message Search Modal */}
        <MessageSearchModal
          open={searchOpen}
          onOpenChange={setSearchOpen}
          workspaceId={workspaceId}
          joinedChannels={channels.filter((c) => c.isMember)}
          members={membersQuery.data ?? []}
          onSelectChannel={(targetChannelId) => {
            navigate(`/w/${workspaceId}/c/${targetChannelId}`);
          }}
        />
      </div>
    </div>
  );
}
