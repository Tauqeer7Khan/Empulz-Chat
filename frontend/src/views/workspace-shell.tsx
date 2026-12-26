import { useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import {
  AtSign,
  Hash,
  Inbox,
  Loader2,
  Lock,
  Menu,
  RefreshCw,
  Search,
  WifiOff,
  X,
} from "lucide-react";
import { Button } from "../components/ui/button";
import { WorkspaceSkeleton } from "../components/workspace/workspace-skeleton";
import { WorkspaceRail } from "../components/workspace/workspace-rail";
import { ChannelSidebar } from "../components/workspace/channel-sidebar";
import { ChannelArea } from "../components/workspace/channel-area";
import { MeetingsView } from "../features/meetings/MeetingsView";
import { MEETING_CHANNEL } from "../features/meetings/meetingConfig";
import { ChannelMembersDrawer } from "../components/workspace/channel-members-drawer";
import { ThreadDrawer } from "../components/chat/thread-drawer";
import { PinnedMessagesDrawer } from "../components/chat/pinned-messages-drawer";
import { ChannelCanvasDrawer } from "../components/workspace/channel-canvas-drawer";
import { SavedItemsDrawer } from "../components/workspace/drawers/saved-items-drawer";
import { MessageSearchModal } from "../components/workspace/message-search-modal";
import { PasskeyOfferDialog } from "../components/auth/passkey-offer-dialog";
import { ApiError } from "../lib/api-client";
import { listPasskeys } from "../lib/passkeys";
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
import { listMentionsReactions, listUnreads } from "../lib/messages-api";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";
import { FilesView } from "../components/workspace/files-view";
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
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [passkeyOfferOpen, setPasskeyOfferOpen] = useState(false);
  const passkeyOfferCheckedRef = useRef(false);

  useEffect(() => {
    const rawState = location.state as Record<string, unknown> | null;
    if (!channelId || !rawState?.offerPasskey || passkeyOfferCheckedRef.current) return;
    passkeyOfferCheckedRef.current = true;

    const restState = { ...rawState };
    delete restState.offerPasskey;
    navigate(location.pathname + location.search, {
      replace: true,
      state: Object.keys(restState).length > 0 ? restState : null,
    });

    if (!browserSupportsWebAuthn()) return;

    listPasskeys()
      .then((passkeys) => {
        if (passkeys.length === 0) {
          setPasskeyOfferOpen(true);
        }
      })
      .catch(() => {
        // Do not show offer on error
      });
  }, [channelId, location.pathname, location.search, location.state, navigate]);

  const currentUserId = useAuthStore((s) => s.user?.id ?? "");
  const tourStorageKey = `empulz_tour_dismissed_${currentUserId || "anon"}`;
  const [tourDismissed, setTourDismissed] = useState<boolean>(() => {
    try {
      return typeof window !== "undefined" && window.localStorage.getItem(tourStorageKey) === "1";
    } catch {
      return false;
    }
  });
  const handleDismissTour = () => {
    setTourDismissed(true);
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem(tourStorageKey, "1");
      }
    } catch {
      // Ignore storage errors
    }
  };
  const isOnline = useNetworkStore((s) => s.isOnline);
  const wsStatus = useNetworkStore((s) => s.wsStatus);
  const drawerOpen = useUiStore((s) => s.drawerOpen);
  const setDrawerOpen = useUiStore((s) => s.setDrawerOpen);
  const pinsOpen = useUiStore((s) => s.pinsOpen);
  const setPinsOpen = useUiStore((s) => s.setPinsOpen);
  const savedItemsOpen = useUiStore((s) => s.savedItemsOpen);
  const setSavedItemsOpen = useUiStore((s) => s.setSavedItemsOpen);
  const canvasOpen = useUiStore((s) => s.canvasOpen);
  const setCanvasOpen = useUiStore((s) => s.setCanvasOpen);
  const activeThreadParentId = useUiStore((s) => s.activeThreadParentId);
  const closeThread = useUiStore((s) => s.closeThread);
  const searchOpen = useUiStore((s) => s.searchOpen);
  const setSearchOpen = useUiStore((s) => s.setSearchOpen);
  const toggleSearch = useUiStore((s) => s.toggleSearch);
  const setQuickSwitcherOpen = useUiStore((s) => s.setQuickSwitcherOpen);
  const mainNavFilter = useUiStore((s) => s.mainNavFilter);
  const setMainNavFilter = useUiStore((s) => s.setMainNavFilter);
  const triggerJumpHighlight = useUiStore((s) => s.triggerJumpHighlight);
  const showToast = useUiStore((s) => s.showToast);

  const prevWorkspaceIdRef = useRef<string | undefined>(workspaceId);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        toggleSearch();
      } else if (e.key === "Escape") {
        setDrawerOpen(false);
        setPinsOpen(false);
        setSavedItemsOpen(false);
        setCanvasOpen(false);
        closeThread();
        setSearchOpen(false);
        setQuickSwitcherOpen(false);
        setMobileSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    toggleSearch,
    setDrawerOpen,
    setPinsOpen,
    setSavedItemsOpen,
    setCanvasOpen,
    closeThread,
    setSearchOpen,
    setQuickSwitcherOpen,
  ]);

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
      setCanvasOpen(false);
      closeThread();
      setSearchOpen(false);
    }
    prevWorkspaceIdRef.current = workspaceId;
    if (workspaceId) {
      setLastWorkspaceId(workspaceId);
    }
  }, [workspaceId, setDrawerOpen, setPinsOpen, setCanvasOpen, closeThread, setSearchOpen]);

  // Close thread, pins & canvas drawers when switching channels
  useEffect(() => {
    closeThread();
    setPinsOpen(false);
    setCanvasOpen(false);
    setMainNavFilter("channel");
  }, [channelId, closeThread, setPinsOpen, setCanvasOpen, setMainNavFilter]);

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

  const unreadsQuery = useInfiniteQuery({
    queryKey: ["workspace", workspaceId ?? "", "unreads"],
    queryFn: ({ pageParam }) =>
      listUnreads(workspaceId!, {
        cursor: typeof pageParam === "string" ? pageParam : undefined,
        limit: 25,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) =>
      lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined,
    enabled: Boolean(workspaceId && mainNavFilter === "unreads"),
    retry: false,
  });

  const mentionsReactionsQuery = useInfiniteQuery({
    queryKey: ["workspace", workspaceId ?? "", "mentions-reactions"],
    queryFn: ({ pageParam }) =>
      listMentionsReactions(workspaceId!, {
        cursor: typeof pageParam === "string" ? pageParam : undefined,
        limit: 25,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) =>
      lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined,
    enabled: Boolean(workspaceId && mainNavFilter === "mentions"),
    retry: false,
  });

  const unreadItems = (unreadsQuery.data?.pages.flatMap((p) => p?.items ?? []) ?? []).filter(
    Boolean,
  );
  const mentionReactionItems = (
    mentionsReactionsQuery.data?.pages.flatMap((p) => p?.items ?? []) ?? []
  ).filter(Boolean);

  const channels = channelsQuery.data ?? [];
  const isMeetingChannelRoute = channelId === MEETING_CHANNEL.slug;
  const channelFromList = channelId ? channels.find((c) => c.id === channelId) : undefined;

  const singleChannelQuery = useQuery({
    queryKey: workspaceKeys.channelDetail(workspaceId ?? "", channelId ?? ""),
    queryFn: () => getChannel(workspaceId!, channelId!),
    enabled: Boolean(
      workspaceId &&
      channelId &&
      !isMeetingChannelRoute &&
      channelsQuery.isSuccess &&
      !channelFromList,
    ),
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

  // Clear expired custom statuses immediately and schedule a timer for the next expiry
  const membersList = membersQuery.data;
  useEffect(() => {
    const members = membersList;
    if (!workspaceId || !members || members.length === 0) return;

    const nowMs = Date.now();
    let hasExpired = false;
    let earliestFutureMs = Infinity;

    for (const m of members) {
      if (!m.customStatusExpiresAt) continue;
      const expMs = new Date(m.customStatusExpiresAt).getTime();
      if (Number.isNaN(expMs)) continue;
      if (expMs <= nowMs) {
        if (m.customStatusText || m.customStatusEmoji || m.customStatusExpiresAt) {
          hasExpired = true;
        }
      } else if (expMs < earliestFutureMs) {
        earliestFutureMs = expMs;
      }
    }

    const clearExpired = () => {
      const checkNow = Date.now();
      queryClient.setQueryData(workspaceKeys.members(workspaceId), (prev: typeof membersList) => {
        if (!Array.isArray(prev)) return prev;
        let changed = false;
        const next = prev.map((m) => {
          if (!m.customStatusExpiresAt) return m;
          const expMs = new Date(m.customStatusExpiresAt).getTime();
          if (!Number.isNaN(expMs) && expMs <= checkNow) {
            changed = true;
            return {
              ...m,
              customStatusText: null,
              customStatusEmoji: null,
              customStatusExpiresAt: null,
            };
          }
          return m;
        });
        return changed ? next : prev;
      });
    };

    if (hasExpired) {
      clearExpired();
    }

    if (!Number.isFinite(earliestFutureMs)) return;
    const delayMs = Math.min(2_147_483_647, Math.max(0, earliestFutureMs - nowMs));
    const timer = setTimeout(clearExpired, delayMs);
    return () => clearTimeout(timer);
  }, [workspaceId, membersList, queryClient]);

  const virtualMeetingChannel =
    isMeetingChannelRoute && activeWorkspace
      ? {
          id: MEETING_CHANNEL.id,
          workspaceId: activeWorkspace.id,
          type: "public" as const,
          name: MEETING_CHANNEL.name,
          topic: "Meeting details and the invite conversation",
          createdBy: "jordan",
          archivedAt: null,
          createdAt: new Date(0).toISOString(),
          isMember: true,
          hasUnread: false,
          mentionCount: 0,
        }
      : undefined;

  const activeChannel = virtualMeetingChannel ?? channelFromList ?? singleChannelQuery.data;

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

  const hasRightDrawer = Boolean(
    (drawerOpen || activeThreadParentId || pinsOpen || savedItemsOpen || canvasOpen) &&
    activeChannel,
  );
  const isOverlayOpen = mobileSidebarOpen || hasRightDrawer;

  useEffect(() => {
    if (!isOverlayOpen || typeof document === "undefined") return;
    const prevOverflow = document.body.style.overflow;
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 1023px)").matches
    ) {
      document.body.style.overflow = "hidden";
    }
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isOverlayOpen]);

  if (!workspaceId) {
    return <Navigate to="/" replace />;
  }

  // Redirect /w/:workspaceId -> #general (or first active joined channel) when channels exist
  if (!channelId && channelsQuery.isSuccess && activeWorkspace) {
    const activeNonArchived = channels.filter((c) => !c.archivedAt && c.isMember);
    const general = activeNonArchived.find((c) => c.type !== "dm" && c.name === "general");
    const target = general ?? activeNonArchived[0];
    if (target) {
      return <Navigate to={`/w/${workspaceId}/c/${target.id}`} replace state={location.state} />;
    }
  }

  if (workspacesQuery.isLoading || !activeWorkspace) {
    return <WorkspaceSkeleton label="Loading workspace" />;
  }

  return (
    <div
      data-mobile-overlay-open={isOverlayOpen ? "true" : "false"}
      className={`flex flex-1 flex-col overflow-hidden min-h-0 text-[var(--text-primary)] ${
        isOverlayOpen ? "max-lg:overflow-hidden" : ""
      }`}
    >
      {(!isOnline || wsStatus === "reconnecting") && (
        <div
          role="status"
          data-testid="offline-reconnect-banner"
          className="flex items-center justify-between gap-3 border-b border-warning/35 bg-[var(--status-warning-soft)] px-4 py-2 text-[12.5px] text-text shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            <WifiOff className="h-4 w-4 text-warning shrink-0 animate-pulse" />
            <span className="truncate font-medium">
              You are currently offline. Reconnecting to Empulz Chat...
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={retryConnectionNow}
            className="h-7 px-3 text-[11.5px] gap-1.5 border-warning/40 bg-[var(--status-warning-soft)] hover:bg-warning/20 shrink-0"
          >
            <RefreshCw className={`h-3 w-3 ${wsStatus === "reconnecting" ? "animate-spin" : ""}`} />
            <span>Retry Now</span>
          </Button>
        </div>
      )}

      {/* Phone (<640px) Compact Workspace & Navigation Bar */}
      <div className="sm:hidden flex items-center justify-between gap-2 px-2.5 py-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] text-[var(--text-primary)] shrink-0">
        <button
          type="button"
          data-testid="mobile-sidebar-toggle"
          aria-label={mobileSidebarOpen ? "Close navigation menu" : "Open navigation menu"}
          aria-expanded={mobileSidebarOpen}
          onClick={() => setMobileSidebarOpen((v) => !v)}
          className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-[var(--radius-row)] text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer shrink-0"
        >
          <Menu className="h-5 w-5" aria-hidden="true" />
        </button>

        <div
          aria-label="Mobile workspace switcher"
          className="flex items-center gap-1.5 overflow-x-auto min-w-0 flex-1 py-0.5"
        >
          {workspaces.map((ws) => {
            const isActive = ws.id === workspaceId;
            return (
              <button
                key={ws.id}
                type="button"
                onClick={() => {
                  if (ws.id !== workspaceId) {
                    clearWorkspaceCache(workspaceId);
                  }
                  setLastWorkspaceId(ws.id);
                  setMobileSidebarOpen(false);
                  navigate(`/w/${ws.id}`);
                }}
                aria-current={isActive ? "page" : undefined}
                className={`px-2.5 min-h-[36px] rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
                  isActive
                    ? "bg-primary text-primary-foreground shadow-xs"
                    : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {ws.name}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          data-testid="quick-switcher-trigger"
          aria-label="Quick switcher"
          onClick={() => setQuickSwitcherOpen(true)}
          className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-[var(--radius-row)] text-[var(--text-secondary)] hover:text-text hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring cursor-pointer shrink-0"
        >
          <Search className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex flex-1 overflow-hidden min-h-0 relative sm:gap-2.5 sm:p-2.5">
        {/* Zone 1: Workspace Rail (64px on tablet & laptop) */}
        <div className="hidden sm:flex h-full shrink-0">
          <WorkspaceRail
            workspaces={workspaces}
            activeWorkspaceId={workspaceId}
            filesOpen={mainNavFilter === "files"}
            onToggleFiles={() => setMainNavFilter(mainNavFilter === "files" ? "channel" : "files")}
          />
        </div>

        {/* Tablet/Phone Sidebar Backdrop */}
        {mobileSidebarOpen && (
          <button
            type="button"
            data-testid="mobile-sidebar-backdrop"
            aria-label="Close navigation menu"
            onClick={() => setMobileSidebarOpen(false)}
            className="fixed inset-0 z-30 bg-black/50 lg:hidden cursor-pointer"
          />
        )}

        {/* Zone 2: Navigation Sidebar (Off-canvas drawer <1024px, inline >=1024px) */}
        <div
          data-testid="responsive-sidebar-container"
          onClick={(e) => {
            if ((e.target as HTMLElement).closest("a[href]")) {
              setMobileSidebarOpen(false);
            }
          }}
          className={`fixed inset-y-0 left-0 z-40 w-full sm:w-[280px] max-w-full flex h-full shrink-0 responsive-drawer-transition transition-transform duration-150 ease-out pt-[var(--safe-top)] pb-[var(--safe-bottom)] pl-[var(--safe-left)] lg:static lg:z-auto lg:w-auto lg:pt-0 lg:pb-0 lg:pl-0 lg:translate-x-0 lg:pointer-events-auto ${
            mobileSidebarOpen
              ? "translate-x-0 pointer-events-auto"
              : "-translate-x-full pointer-events-none"
          }`}
        >
          <ChannelSidebar
            workspace={activeWorkspace}
            channels={channels}
            activeChannelId={channelId}
            isLoading={channelsQuery.isLoading}
            onCloseMobile={() => setMobileSidebarOpen(false)}
          />
        </div>

        {/* Zone 3: Main Viewport */}
        <div className="glass-panel chat-stage max-sm:border-0 sm:rounded-[20px] flex-1 flex flex-col min-w-0 h-full relative overflow-hidden">
          {!tourDismissed && (
            <section
              aria-label="Quick start tour"
              className="shrink-0 px-4 py-2.5 bg-subtle/80 border-b border-[var(--border-hairline)] flex items-start justify-between gap-3 text-xs"
            >
              <div className="space-y-1 min-w-0">
                <p className="font-semibold text-[var(--text-primary)]">
                  Quick tour: how to get around
                </p>
                <p className="text-[var(--text-secondary)] leading-relaxed">
                  <strong>Channels</strong> organize topics in the sidebar. <strong>Sending</strong>{" "}
                  works in any open channel. <strong>Threads</strong> keep replies tidy.{" "}
                  <strong>Mentions</strong> (<code className="font-mono">@name</code>) notify
                  teammates. <strong>Files</strong> attach right in the composer.{" "}
                  <strong>Search</strong> finds past messages. <strong>Status</strong> shows your
                  availability.
                </p>
              </div>
              <button
                type="button"
                aria-label="Dismiss tour"
                onClick={handleDismissTour}
                className="shrink-0 p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </section>
          )}
          <div className="flex-1 flex min-w-0 min-h-0 relative overflow-hidden">
            {mainNavFilter === "unreads" ? (
              <main
                id="main-content"
                className="flex-1 min-w-0 lg:min-w-[480px] h-full flex flex-col overflow-y-auto p-4 sm:p-6 space-y-4"
              >
                <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <button
                      type="button"
                      aria-label="Open navigation menu"
                      aria-expanded={mobileSidebarOpen}
                      onClick={() => setMobileSidebarOpen(true)}
                      className="lg:hidden inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                    >
                      <Menu className="h-5 w-5" aria-hidden="true" />
                    </button>
                    <Inbox className="h-5 w-5 text-primary shrink-0" />
                    <div>
                      <h1 className="font-display text-lg font-semibold text-text">
                        Aggregated Unreads Stream
                      </h1>
                      <p className="text-[12.5px] text-muted">
                        Channels and direct messages with unread activity in {activeWorkspace.name}.
                      </p>
                    </div>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => setMainNavFilter("channel")}>
                    Back to Channel
                  </Button>
                </div>

                {unreadsQuery.isLoading ? (
                  <div className="flex items-center justify-center p-8 text-sm text-muted">
                    <Loader2 className="h-4 w-4 animate-spin mr-2 text-primary" />
                    Loading unreads...
                  </div>
                ) : unreadsQuery.isError ? (
                  <div
                    role="alert"
                    className="p-8 rounded-xl border border-dashed border-[var(--border-hairline)] text-center space-y-3"
                  >
                    <p className="text-sm text-danger">Failed to load unread channels.</p>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void unreadsQuery.refetch()}
                      className="gap-1.5"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Retry
                    </Button>
                  </div>
                ) : unreadItems.length === 0 ? (
                  <div className="p-8 rounded-xl border border-dashed border-[var(--border-hairline)] text-center text-sm text-[var(--text-muted)]">
                    All caught up! Zero unread channels in {activeWorkspace.name}.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {unreadItems.map((item) => {
                      const channelLabel =
                        item.channelType === "dm"
                          ? (item.otherUserDisplayName ?? "Direct Message")
                          : `#${item.channelName ?? "channel"}`;
                      return (
                        <div
                          key={item.channelId}
                          className="p-4 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-hairline)] flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className=" text-xs text-primary font-semibold">
                                {channelLabel}
                              </span>
                              <span className="px-2 py-0.5 rounded-full bg-[var(--accent-primary-soft)] text-primary text-[11px] font-bold tabular-nums">
                                {item.unreadCount} unread
                              </span>
                              {item.mentionCount > 0 && (
                                <span className="px-2 py-0.5 rounded-full bg-danger text-danger-foreground text-[11px] font-bold tabular-nums">
                                  @{item.mentionCount}
                                </span>
                              )}
                              <span className=" text-[11px] text-[var(--text-muted)]">
                                {new Date(item.latestCreatedAt).toLocaleTimeString([], {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </span>
                            </div>
                            <div className="text-xs text-[var(--text-secondary)] truncate">
                              {item.latestAuthorDisplayName ? (
                                <span className="font-semibold text-[var(--text-primary)] mr-1.5">
                                  {item.latestAuthorDisplayName}:
                                </span>
                              ) : null}
                              <span>{item.latestExcerpt || "Sent an attachment"}</span>
                            </div>
                          </div>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => {
                              setMainNavFilter("channel");
                              navigate(`/w/${workspaceId}/c/${item.channelId}`);
                            }}
                          >
                            Open →
                          </Button>
                        </div>
                      );
                    })}
                    {unreadsQuery.hasNextPage && (
                      <div className="pt-2 flex justify-center">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={unreadsQuery.isFetchingNextPage}
                          onClick={() => void unreadsQuery.fetchNextPage()}
                        >
                          {unreadsQuery.isFetchingNextPage ? "Loading..." : "Load more"}
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </main>
            ) : mainNavFilter === "mentions" ? (
              <main
                id="main-content"
                className="flex-1 min-w-0 lg:min-w-[480px] h-full flex flex-col overflow-y-auto p-4 sm:p-6 space-y-4"
              >
                <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <button
                      type="button"
                      aria-label="Open navigation menu"
                      aria-expanded={mobileSidebarOpen}
                      onClick={() => setMobileSidebarOpen(true)}
                      className="lg:hidden inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                    >
                      <Menu className="h-5 w-5" aria-hidden="true" />
                    </button>
                    <AtSign className="h-5 w-5 text-warning shrink-0" />
                    <div>
                      <h1 className="font-display text-lg font-semibold text-text">
                        Mentions &amp; Reactions Activity
                      </h1>
                      <p className="text-[12.5px] text-muted">
                        @mentions, broadcasts, and reactions on your messages across{" "}
                        {activeWorkspace.name}.
                      </p>
                    </div>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => setMainNavFilter("channel")}>
                    Back to Channel
                  </Button>
                </div>

                {mentionsReactionsQuery.isLoading ? (
                  <div className="flex items-center justify-center p-8 text-sm text-muted">
                    <Loader2 className="h-4 w-4 animate-spin mr-2 text-warning" />
                    Loading mentions &amp; reactions...
                  </div>
                ) : mentionsReactionsQuery.isError ? (
                  <div
                    role="alert"
                    className="p-8 rounded-xl border border-dashed border-[var(--border-hairline)] text-center space-y-3"
                  >
                    <p className="text-sm text-danger">Failed to load mentions &amp; reactions.</p>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void mentionsReactionsQuery.refetch()}
                      className="gap-1.5"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      Retry
                    </Button>
                  </div>
                ) : mentionReactionItems.length === 0 ? (
                  <div className="p-8 rounded-xl border border-dashed border-[var(--border-hairline)] text-center text-sm text-[var(--text-muted)]">
                    No mentions or reactions yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {mentionReactionItems.map((item) => {
                      const channelLabel =
                        item.channelType === "dm"
                          ? (item.otherUserDisplayName ?? "Direct Message")
                          : `#${item.channelName ?? "channel"}`;
                      return (
                        <div
                          key={item.id}
                          className="p-4 rounded-[var(--radius-card)] bg-surface border border-warning/25 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className=" text-xs text-warning font-semibold">
                                {channelLabel}
                              </span>
                              <span className="text-xs font-semibold text-[var(--text-primary)]">
                                {item.actorDisplayName}
                              </span>
                              <span className="text-[11px] text-[var(--text-muted)]">
                                {item.kind === "reaction"
                                  ? `reacted ${item.emoji ?? ""}`
                                  : "mentioned you"}
                              </span>
                              <span className=" text-[11px] text-[var(--text-muted)]">
                                {new Date(item.occurredAt).toLocaleTimeString([], {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </span>
                            </div>
                            <div className="text-xs text-[var(--text-secondary)] truncate">
                              {item.excerpt || "Message"}
                            </div>
                          </div>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => {
                              triggerJumpHighlight(item.messageId);
                              setMainNavFilter("channel");
                              navigate(`/w/${workspaceId}/c/${item.channelId}`);
                            }}
                          >
                            Jump to message →
                          </Button>
                        </div>
                      );
                    })}
                    {mentionsReactionsQuery.hasNextPage && (
                      <div className="pt-2 flex justify-center">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={mentionsReactionsQuery.isFetchingNextPage}
                          onClick={() => void mentionsReactionsQuery.fetchNextPage()}
                        >
                          {mentionsReactionsQuery.isFetchingNextPage ? "Loading..." : "Load more"}
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </main>
            ) : mainNavFilter === "files" ? (
              <FilesView
                servers={workspaces}
                mobileSidebarOpen={mobileSidebarOpen}
                onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
                onBackToChannel={() => setMainNavFilter("channel")}
                onShowInChat={(item) => {
                  triggerJumpHighlight(item.messageId);
                  setMainNavFilter("channel");
                  navigate(`/w/${item.workspaceId}/c/${item.channelId}`);
                }}
              />
            ) : mainNavFilter === "meetings" ? (
              <MeetingsView
                workspaceId={workspaceId}
                workspaceName={activeWorkspace.name}
                backChannelName={activeChannel?.name ?? "general"}
                onBackToChannel={() => setMainNavFilter("channel")}
                onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
                mobileSidebarOpen={mobileSidebarOpen}
              />
            ) : channelsQuery.isError ? (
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
                className="flex-1 flex items-center justify-center p-6 text-sm text-[var(--text-muted)]"
              >
                Loading channel...
              </main>
            ) : !activeChannel ? (
              // Graceful empty state for pre-DC-2b dev workspaces without #general
              <main
                id="main-content"
                className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3"
              >
                <div className="h-12 w-12 rounded-[var(--radius-control)] bg-surface border border-[var(--border-hairline)] flex items-center justify-center text-primary">
                  <Hash className="h-6 w-6" />
                </div>
                <h1 className="font-display text-lg font-semibold text-text">
                  No channels yet, create one
                </h1>
                <p className="text-sm text-[var(--text-muted)] max-w-sm">
                  Use the + button in the Channels sidebar to create your first channel in{" "}
                  {activeWorkspace.name}.
                </p>
              </main>
            ) : activeChannel.type === "private" && !activeChannel.isMember ? (
              <main
                id="main-content"
                className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3"
              >
                <div className="h-12 w-12 rounded-[var(--radius-control)] bg-surface border border-[var(--border-hairline)] flex items-center justify-center text-muted">
                  <Lock className="h-6 w-6" />
                </div>
                <h1 className="font-display text-lg font-semibold text-text">
                  #{activeChannel.name}
                </h1>
                <p className="text-sm text-[var(--text-muted)] max-w-sm">Ask an admin for access</p>
              </main>
            ) : (
              <ChannelArea
                workspaceId={workspaceId}
                myRole={activeWorkspace.role}
                currentUserId={currentUserId}
                channel={activeChannel}
                mobileSidebarOpen={mobileSidebarOpen}
                onToggleMobileSidebar={() => setMobileSidebarOpen((v) => !v)}
              />
            )}
          </div>
        </div>

        {/* Zone 4: Context Right Drawer Backdrop & Container */}
        {hasRightDrawer &&
          activeChannel &&
          !(activeChannel.type === "private" && !activeChannel.isMember) && (
            <>
              <button
                type="button"
                data-testid="mobile-drawer-backdrop"
                aria-label="Close context drawer"
                onClick={() => {
                  setDrawerOpen(false);
                  setPinsOpen(false);
                  setSavedItemsOpen(false);
                  setCanvasOpen(false);
                  closeThread();
                }}
                className="fixed inset-0 z-30 bg-black/50 lg:hidden cursor-pointer"
              />
              <div className="fixed inset-x-0 bottom-0 max-h-[82vh] rounded-t-[var(--radius-modal)] sm:left-auto sm:w-[396px] z-40 responsive-drawer-transition lg:static lg:z-auto lg:w-[396px] lg:max-h-none lg:rounded-[20px] shrink-0 h-full bg-surface glass-drawer flex flex-col overflow-hidden [&>aside]:w-full [&>aside]:flex-1 [&>aside]:h-full pt-[var(--safe-top)] pb-[var(--safe-bottom)] lg:pt-0 lg:pb-0">
                {drawerOpen && (
                  <ChannelMembersDrawer
                    workspaceId={workspaceId}
                    channel={activeChannel}
                    myRole={activeWorkspace.role}
                    onClose={() => setDrawerOpen(false)}
                  />
                )}

                {!drawerOpen && activeThreadParentId && (
                  <ThreadDrawer
                    workspaceId={workspaceId}
                    channel={activeChannel}
                    parentId={activeThreadParentId}
                    currentUserId={currentUserId}
                    members={membersQuery.data ?? []}
                    onClose={closeThread}
                  />
                )}

                {!drawerOpen && !activeThreadParentId && pinsOpen && (
                  <PinnedMessagesDrawer
                    workspaceId={workspaceId}
                    channel={activeChannel}
                    myRole={activeWorkspace.role}
                    currentUserId={currentUserId}
                    members={membersQuery.data ?? []}
                    onClose={() => setPinsOpen(false)}
                  />
                )}

                {!drawerOpen && !activeThreadParentId && !pinsOpen && savedItemsOpen && (
                  <SavedItemsDrawer
                    workspaceId={workspaceId}
                    onJumpToMessage={(targetChannelId, targetMessageId) => {
                      navigate(`/w/${workspaceId}/c/${targetChannelId}`);
                      useUiStore.getState().triggerJumpHighlight(targetMessageId);
                    }}
                    onClose={() => setSavedItemsOpen(false)}
                  />
                )}

                {!drawerOpen &&
                  !activeThreadParentId &&
                  !pinsOpen &&
                  !savedItemsOpen &&
                  canvasOpen && (
                    <ChannelCanvasDrawer
                      workspaceId={workspaceId}
                      channel={activeChannel}
                      myRole={activeWorkspace.role}
                      currentUserId={currentUserId}
                      members={membersQuery.data ?? []}
                      onClose={() => setCanvasOpen(false)}
                    />
                  )}
              </div>
            </>
          )}

        {/* Full-Text Message Search Modal */}
        <MessageSearchModal
          open={searchOpen}
          onOpenChange={setSearchOpen}
          workspaceId={workspaceId}
          joinedChannels={channels.filter((c) => c.isMember)}
          members={membersQuery.data ?? []}
          onSelectChannel={(targetChannelId, targetMessageId) => {
            navigate(`/w/${workspaceId}/c/${targetChannelId}`);
            if (targetMessageId) {
              useUiStore.getState().triggerJumpHighlight(targetMessageId);
            }
          }}
        />

        <PasskeyOfferDialog
          open={passkeyOfferOpen}
          onSuccess={() => {
            setPasskeyOfferOpen(false);
            showToast("Passkey created");
          }}
          onSkip={() => {
            setPasskeyOfferOpen(false);
            showToast("You can add a passkey anytime from Profile.");
          }}
        />
      </div>
    </div>
  );
}
