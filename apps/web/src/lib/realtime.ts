import {
  WS_CLOSE_CODES,
  WS_HEARTBEAT_INTERVAL_MS,
  WS_PROTOCOL_VERSION,
  WS_TYPING_THROTTLE_MS,
} from "@empulz/shared";
import { getWsBaseUrl } from "./env";

export type RealtimeStatus = "idle" | "connecting" | "open" | "reconnecting" | "closed_elsewhere";

export interface WsSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type WsConstructor = new (url: string) => WsSocketLike;

export interface RealtimeIncomingFrame {
  v?: number;
  type: string;
  workspaceId?: string;
  channelId?: string;
  seq?: number;
  ts?: string;
  data?: unknown;
  code?: string;
  message?: string;
  [key: string]: unknown;
}

export type TimerHandle = unknown;

export interface RealtimeClientDeps {
  WebSocketImpl?: WsConstructor;
  fetchTicket: () => Promise<string>;
  refreshAuth: () => Promise<string | null>;
  getWsUrl?: () => string;
  now?: () => number;
  random?: () => number;
  setTimeout?: (fn: () => void, ms: number) => TimerHandle;
  clearTimeout?: (handle: TimerHandle) => void;
  isDev?: boolean;
  onStatusChange?: (status: RealtimeStatus) => void;
  onFrame?: (frame: RealtimeIncomingFrame) => void;
  onAuthed?: (info: { isReconnect: boolean }) => void;
  onWorkspaceRevoked?: () => void;
  onLogout?: () => void;
}

export const WS_PONG_TIMEOUT_MS = 10_000;
export const WS_STABLE_OPEN_MS = 10_000;
export const WS_BACKOFF_BASE_MS = 1_000;
export const WS_BACKOFF_CAP_MS = 30_000;
export const WS_RATE_LIMIT_MIN_BACKOFF_MS = 30_000;

/**
 * Pure, framework-free WebSocket client managing first-frame ticket auth,
 * full-jitter exponential backoff, application ping/pong heartbeat,
 * workspace subscriptions, and deterministic close-code handling.
 */
export class RealtimeClient {
  private status: RealtimeStatus = "idle";
  private socket: WsSocketLike | null = null;
  private readonly desiredWorkspaces = new Set<string>();
  private readonly typingLastSentAt = new Map<string, number>();

  private reconnectAttempt = 0;
  private hasConnectedOnce = false;
  private hasTriedRefreshOn4401 = false;
  private intentionalDisconnect = false;
  private connectSeq = 0;

  private reconnectTimer: TimerHandle | null = null;
  private heartbeatTimer: TimerHandle | null = null;
  private pongTimeoutTimer: TimerHandle | null = null;
  private stableOpenTimer: TimerHandle | null = null;

  private readonly setTimer: (fn: () => void, ms: number) => TimerHandle;
  private readonly clearTimer: (handle: TimerHandle) => void;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly getWsUrl: () => string;
  private readonly isDev: boolean;

  constructor(private readonly deps: RealtimeClientDeps) {
    this.setTimer = deps.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
    this.clearTimer =
      deps.clearTimeout ??
      ((handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.now = deps.now ?? (() => Date.now());
    this.random = deps.random ?? (() => Math.random());
    this.isDev = deps.isDev ?? false;
    this.getWsUrl = deps.getWsUrl ?? getWsBaseUrl;
  }

  getStatus(): RealtimeStatus {
    return this.status;
  }

  getDesiredWorkspaces(): ReadonlySet<string> {
    return this.desiredWorkspaces;
  }

  private setStatus(next: RealtimeStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.deps.onStatusChange?.(next);
  }

  private clearAllTimers(): void {
    if (this.reconnectTimer !== null) {
      this.clearTimer(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      this.clearTimer(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pongTimeoutTimer !== null) {
      this.clearTimer(this.pongTimeoutTimer);
      this.pongTimeoutTimer = null;
    }
    if (this.stableOpenTimer !== null) {
      this.clearTimer(this.stableOpenTimer);
      this.stableOpenTimer = null;
    }
  }

  private clearActiveTimersOnly(): void {
    if (this.heartbeatTimer !== null) {
      this.clearTimer(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pongTimeoutTimer !== null) {
      this.clearTimer(this.pongTimeoutTimer);
      this.pongTimeoutTimer = null;
    }
    if (this.stableOpenTimer !== null) {
      this.clearTimer(this.stableOpenTimer);
      this.stableOpenTimer = null;
    }
  }

  async connect(): Promise<void> {
    if (this.socket || this.status === "connecting" || this.status === "open") {
      return;
    }

    this.intentionalDisconnect = false;
    if (this.reconnectTimer !== null) {
      this.clearTimer(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.status !== "reconnecting") {
      this.setStatus("connecting");
    }

    const seq = ++this.connectSeq;
    let ticket: string;
    try {
      ticket = await this.deps.fetchTicket();
    } catch (err) {
      if (seq !== this.connectSeq || this.intentionalDisconnect) {
        return;
      }
      const statusCode = (err as { statusCode?: number } | null)?.statusCode;
      if (statusCode === 401) {
        await this.handle4401RefreshOrLogout(seq);
        return;
      }
      this.scheduleBackoffReconnect(seq);
      return;
    }

    if (seq !== this.connectSeq || this.intentionalDisconnect) {
      return;
    }

    const WsCtor =
      this.deps.WebSocketImpl ?? (globalThis.WebSocket as unknown as WsConstructor | undefined);
    if (!WsCtor) {
      this.setStatus("idle");
      return;
    }

    const socket = new WsCtor(this.getWsUrl());
    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket || this.intentionalDisconnect) return;
      this.sendJson(socket, {
        v: WS_PROTOCOL_VERSION,
        type: "auth",
        ticket,
      });
    };

    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      this.handleRawMessage(socket, event.data);
    };

    socket.onerror = () => {
      // Close event handles transition and backoff cleanly
    };

    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.clearActiveTimersOnly();

      if (this.intentionalDisconnect) {
        this.setStatus("idle");
        return;
      }

      void this.handleCloseCode(event.code, seq);
    };
  }

  manualReconnect(): void {
    this.reconnectAttempt = 0;
    this.hasTriedRefreshOn4401 = false;
    this.intentionalDisconnect = false;
    if (this.status === "connecting" || this.socket) {
      this.connectSeq += 1;
      this.clearActiveTimersOnly();
      if (this.socket) {
        const prev = this.socket;
        this.socket = null;
        try {
          prev.onopen = null;
          prev.onmessage = null;
          prev.onerror = null;
          prev.onclose = null;
          prev.close(1000, "Manual reconnect");
        } catch {
          // Ignore close error
        }
      }
      this.setStatus("reconnecting");
    }
    void this.connect();
  }

  subscribeWorkspace(workspaceId: string): void {
    const isNew = !this.desiredWorkspaces.has(workspaceId);
    this.desiredWorkspaces.add(workspaceId);
    if (isNew && this.status === "open" && this.socket) {
      this.sendJson(this.socket, {
        v: WS_PROTOCOL_VERSION,
        type: "subscribe",
        workspaceId,
      });
    }
  }

  unsubscribeWorkspace(workspaceId: string): void {
    const removed = this.desiredWorkspaces.delete(workspaceId);
    if (removed && this.status === "open" && this.socket) {
      this.sendJson(this.socket, {
        v: WS_PROTOCOL_VERSION,
        type: "unsubscribe",
        workspaceId,
      });
    }
  }

  /**
   * Sends a throttled `{ type: "typing" }` frame (at most once per 3000ms per channel)
   * while the socket is open and subscribed to `workspaceId`.
   */
  sendTyping(workspaceId: string, channelId: string): boolean {
    if (this.status !== "open" || !this.socket || !this.desiredWorkspaces.has(workspaceId)) {
      return false;
    }
    const key = `${workspaceId}:${channelId}`;
    const currentNow = this.now();
    const prev = this.typingLastSentAt.get(key);
    if (prev !== undefined && currentNow - prev < WS_TYPING_THROTTLE_MS) {
      return false;
    }
    this.typingLastSentAt.set(key, currentNow);
    this.sendJson(this.socket, {
      v: WS_PROTOCOL_VERSION,
      type: "typing",
      workspaceId,
      channelId,
    });
    return true;
  }

  disconnect(): void {
    this.intentionalDisconnect = true;
    this.connectSeq += 1;
    this.reconnectAttempt = 0;
    this.hasConnectedOnce = false;
    this.hasTriedRefreshOn4401 = false;
    this.desiredWorkspaces.clear();
    this.clearAllTimers();

    if (this.socket) {
      const sock = this.socket;
      this.socket = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onclose = null;
      sock.onerror = null;
      try {
        sock.close(1000, "Client logout");
      } catch {
        // ignore close errors on closing sockets
      }
    }

    this.setStatus("idle");
  }

  private sendJson(socket: WsSocketLike, payload: unknown): void {
    try {
      socket.send(JSON.stringify(payload));
    } catch {
      // close handler deals with broken sockets
    }
  }

  private handleRawMessage(socket: WsSocketLike, rawData: unknown): void {
    if (typeof rawData !== "string") return;

    let frame: RealtimeIncomingFrame;
    try {
      const parsed: unknown = JSON.parse(rawData);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return;
      }
      const record = parsed as Record<string, unknown>;
      if (typeof record.type !== "string") {
        return;
      }
      frame = record as RealtimeIncomingFrame;
    } catch {
      return;
    }

    if (frame.type === "pong") {
      if (this.pongTimeoutTimer !== null) {
        this.clearTimer(this.pongTimeoutTimer);
        this.pongTimeoutTimer = null;
      }
      return;
    }

    if (frame.type === "authed") {
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.hasTriedRefreshOn4401 = false;
      this.setStatus("open");
      this.startHeartbeatLoop(socket);
      this.startStableOpenResetTimer();
      for (const workspaceId of this.desiredWorkspaces) {
        this.sendJson(socket, {
          v: WS_PROTOCOL_VERSION,
          type: "subscribe",
          workspaceId,
        });
      }
      this.deps.onAuthed?.({ isReconnect });
      return;
    }

    this.deps.onFrame?.(frame);
  }

  private startHeartbeatLoop(socket: WsSocketLike): void {
    if (this.heartbeatTimer !== null) {
      this.clearTimer(this.heartbeatTimer);
    }

    const scheduleNextPing = () => {
      this.heartbeatTimer = this.setTimer(() => {
        if (this.socket !== socket || this.status !== "open") return;
        this.sendJson(socket, { v: WS_PROTOCOL_VERSION, type: "ping" });

        if (this.pongTimeoutTimer !== null) {
          this.clearTimer(this.pongTimeoutTimer);
        }
        this.pongTimeoutTimer = this.setTimer(() => {
          if (this.socket !== socket) return;
          this.pongTimeoutTimer = null;
          // Force close & reconnect on missed pong within 10s
          try {
            socket.close(4000, "Heartbeat pong timeout");
          } catch {
            // fallback if fake/closed socket doesn't trigger close synchronously
          }
          if (this.socket === socket) {
            this.socket = null;
            this.clearActiveTimersOnly();
            this.scheduleBackoffReconnect(this.connectSeq);
          }
        }, WS_PONG_TIMEOUT_MS);

        scheduleNextPing();
      }, WS_HEARTBEAT_INTERVAL_MS);
    };

    scheduleNextPing();
  }

  private startStableOpenResetTimer(): void {
    if (this.stableOpenTimer !== null) {
      this.clearTimer(this.stableOpenTimer);
    }
    this.stableOpenTimer = this.setTimer(() => {
      this.stableOpenTimer = null;
      if (this.status === "open") {
        this.reconnectAttempt = 0;
      }
    }, WS_STABLE_OPEN_MS);
  }

  private async handleCloseCode(code: number, seq: number): Promise<void> {
    if (code === WS_CLOSE_CODES.AUTH_FAILED) {
      await this.handle4401RefreshOrLogout(seq);
      return;
    }

    if (code === WS_CLOSE_CODES.WORKSPACE_REMOVED) {
      this.desiredWorkspaces.clear();
      this.setStatus("idle");
      this.deps.onWorkspaceRevoked?.();
      return;
    }

    if (code === WS_CLOSE_CODES.SOCKET_LIMIT) {
      this.setStatus("closed_elsewhere");
      return;
    }

    if (code === WS_CLOSE_CODES.INVALID_FRAMES) {
      if (this.isDev) {
        // eslint-disable-next-line no-console
        console.error("WebSocket closed due to invalid protocol frames (4400)");
      }
      this.setStatus("idle");
      return;
    }

    if (code === WS_CLOSE_CODES.RATE_LIMITED) {
      this.scheduleBackoffReconnect(seq, WS_RATE_LIMIT_MIN_BACKOFF_MS);
      return;
    }

    this.scheduleBackoffReconnect(seq);
  }

  private async handle4401RefreshOrLogout(seq: number): Promise<void> {
    if (this.hasTriedRefreshOn4401) {
      this.setStatus("idle");
      this.deps.onLogout?.();
      return;
    }
    this.hasTriedRefreshOn4401 = true;

    const refreshedToken = await this.deps.refreshAuth();
    if (seq !== this.connectSeq || this.intentionalDisconnect) {
      return;
    }

    if (!refreshedToken) {
      this.setStatus("idle");
      this.deps.onLogout?.();
      return;
    }

    this.setStatus("reconnecting");
    void this.connect();
  }

  private scheduleBackoffReconnect(seq: number, minDelayMs = 0): void {
    if (this.intentionalDisconnect || seq !== this.connectSeq) {
      return;
    }

    const expDelay = Math.min(WS_BACKOFF_CAP_MS, WS_BACKOFF_BASE_MS * 2 ** this.reconnectAttempt);
    const jitterDelay = Math.floor(this.random() * expDelay);
    const delayMs = Math.max(minDelayMs, jitterDelay);
    this.reconnectAttempt += 1;

    this.setStatus("reconnecting");
    this.reconnectTimer = this.setTimer(() => {
      this.reconnectTimer = null;
      if (seq !== this.connectSeq || this.intentionalDisconnect) return;
      void this.connect();
    }, delayMs);
  }
}
