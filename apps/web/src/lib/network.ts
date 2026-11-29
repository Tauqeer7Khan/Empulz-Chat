import { create } from "zustand";
import type { RealtimeStatus } from "./realtime";

export type NetworkWsStatus = "connected" | "connecting" | "reconnecting" | "offline";

export interface NetworkStoreState {
  isOnline: boolean;
  reconnecting: boolean;
  wsStatus: NetworkWsStatus;
  lastConnectedAt: string | null;
}

function getInitialOnline(): boolean {
  return typeof navigator !== "undefined" ? navigator.onLine : true;
}

export const useNetworkStore = create<NetworkStoreState>(() => ({
  isOnline: getInitialOnline(),
  reconnecting: false,
  wsStatus: getInitialOnline() ? "connecting" : "offline",
  lastConnectedAt: null,
}));

const onlineSubscribers = new Set<() => void>();

export function onNetworkOnline(listener: () => void): () => void {
  onlineSubscribers.add(listener);
  return () => {
    onlineSubscribers.delete(listener);
  };
}

function deriveWsStatus(isOnline: boolean, realtimeStatus: RealtimeStatus): NetworkWsStatus {
  if (!isOnline) return "offline";
  if (realtimeStatus === "open") return "connected";
  if (realtimeStatus === "reconnecting") return "reconnecting";
  if (realtimeStatus === "closed_elsewhere") return "offline";
  return "connecting";
}

let lastRealtimeStatus: RealtimeStatus = "idle";

export function syncRealtimeStatusToNetwork(realtimeStatus: RealtimeStatus): void {
  lastRealtimeStatus = realtimeStatus;
  useNetworkStore.setState((state) => {
    const wsStatus = deriveWsStatus(state.isOnline, realtimeStatus);
    const reconnecting = !state.isOnline || realtimeStatus === "reconnecting";
    const lastConnectedAt =
      wsStatus === "connected" ? new Date().toISOString() : state.lastConnectedAt;
    return {
      wsStatus,
      reconnecting,
      lastConnectedAt,
    };
  });
}

export function setBrowserOnlineState(online: boolean): void {
  const prevOnline = useNetworkStore.getState().isOnline;
  useNetworkStore.setState((state) => {
    const wsStatus = deriveWsStatus(online, lastRealtimeStatus);
    return {
      isOnline: online,
      wsStatus,
      reconnecting: !online || lastRealtimeStatus === "reconnecting",
      lastConnectedAt: wsStatus === "connected" ? new Date().toISOString() : state.lastConnectedAt,
    };
  });

  if (online && !prevOnline) {
    for (const cb of onlineSubscribers) {
      cb();
    }
  }
}

export async function pingNetworkHealth(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl("/api/health", {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
    });
    if (res.ok) {
      setBrowserOnlineState(true);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export const NETWORK_HEARTBEAT_INTERVAL_MS = 30_000;

export function attachNetworkListeners(options?: {
  target?: Window;
  fetchImpl?: typeof fetch;
  heartbeatMs?: number;
}): () => void {
  const win = options?.target ?? (typeof window !== "undefined" ? window : undefined);
  if (!win) {
    return () => {};
  }

  const handleOnline = () => {
    setBrowserOnlineState(true);
    void pingNetworkHealth(options?.fetchImpl);
  };
  const handleOffline = () => {
    setBrowserOnlineState(false);
  };

  win.addEventListener("online", handleOnline);
  win.addEventListener("offline", handleOffline);

  let timer: ReturnType<typeof setInterval> | null = null;
  if (options?.heartbeatMs && options.heartbeatMs > 0) {
    timer = setInterval(() => {
      if (useNetworkStore.getState().isOnline) {
        void pingNetworkHealth(options?.fetchImpl);
      }
    }, options.heartbeatMs);
  }

  return () => {
    win.removeEventListener("online", handleOnline);
    win.removeEventListener("offline", handleOffline);
    if (timer !== null) {
      clearInterval(timer);
    }
  };
}

// Attach passive browser online/offline listeners once in browser environments.
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  attachNetworkListeners();
}
