import { create } from "zustand";
import { apiClient, handleRefreshFailure, requestTokenRefresh } from "../lib/api-client";
import {
  applyServerEvent,
  clearAllMessageCaches,
  clearWorkspaceMessageCaches,
  messageKeys,
  type ChannelMessageCache,
} from "../lib/message-cache";
import { queryClient } from "../lib/query-client";
import { RealtimeClient, type RealtimeIncomingFrame, type RealtimeStatus } from "../lib/realtime";
import { clearWorkspaceCache, workspaceKeys } from "../lib/workspace-api";
import { useAuthStore } from "./auth";
import { useUiStore } from "./ui";

export interface RealtimeStoreState {
  status: RealtimeStatus;
  reconnectSeq: number;
}

export const useRealtimeStore = create<RealtimeStoreState>(() => ({
  status: "idle",
  reconnectSeq: 0,
}));

type NavigatorFn = (to: string, options?: { replace?: boolean }) => void;

let appNavigator: NavigatorFn | null = null;

export function setRealtimeNavigator(fn: NavigatorFn | null): void {
  appNavigator = fn;
}

const MESSAGE_EVENT_TYPES = new Set([
  "message.created",
  "message.updated",
  "message.deleted",
  "reaction.added",
  "reaction.removed",
]);

function handleIncomingFrame(frame: RealtimeIncomingFrame): void {
  if (frame.type === "error" && frame.code === "removed") {
    if (frame.workspaceId) {
      clearWorkspaceCache(frame.workspaceId);
      clearWorkspaceMessageCaches(queryClient, frame.workspaceId);
    }
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
    useUiStore.getState().showToast("You were removed from this workspace", "error");
    appNavigator?.("/", { replace: true });
    return;
  }

  if (MESSAGE_EVENT_TYPES.has(frame.type) && frame.workspaceId && frame.channelId) {
    const key = messageKeys.channel(frame.workspaceId, frame.channelId);
    const currentUserId = useAuthStore.getState().user?.id ?? "";
    queryClient.setQueryData<ChannelMessageCache>(key, (prev) => {
      if (!prev) return prev;
      return applyServerEvent(prev, frame, currentUserId);
    });
  }
}

export const realtimeClient = new RealtimeClient({
  fetchTicket: async () => {
    const res = await apiClient<{ ticket: string }>("/auth/ws-ticket", { method: "POST" });
    return res.ticket;
  },
  refreshAuth: requestTokenRefresh,
  isDev: import.meta.env.DEV,
  onStatusChange: (status) => {
    useRealtimeStore.setState({ status });
  },
  onAuthed: ({ isReconnect }) => {
    if (isReconnect) {
      useRealtimeStore.setState((s) => ({ reconnectSeq: s.reconnectSeq + 1 }));
    }
  },
  onFrame: handleIncomingFrame,
  onWorkspaceRevoked: () => {
    clearAllMessageCaches(queryClient);
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.all });
    useUiStore.getState().showToast("Workspace is unavailable or access was removed", "error");
    appNavigator?.("/", { replace: true });
  },
  onLogout: () => {
    realtimeClient.disconnect();
    clearAllMessageCaches(queryClient);
    queryClient.clear();
    handleRefreshFailure();
  },
});

export function connectRealtime(): void {
  void realtimeClient.connect();
}

export function disconnectRealtime(): void {
  realtimeClient.disconnect();
  useRealtimeStore.setState({ status: "idle", reconnectSeq: 0 });
}

export function subscribeRealtimeWorkspace(workspaceId: string): void {
  realtimeClient.subscribeWorkspace(workspaceId);
}

export function unsubscribeRealtimeWorkspace(workspaceId: string): void {
  realtimeClient.unsubscribeWorkspace(workspaceId);
  if (realtimeClient.getDesiredWorkspaces().size === 0 && realtimeClient.getStatus() !== "open") {
    realtimeClient.disconnect();
  }
}

export function manualReconnectRealtime(): void {
  realtimeClient.manualReconnect();
}
