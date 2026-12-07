import {
  WS_CLOSE_CODES,
  WS_MAX_BUFFERED_BYTES,
  WS_MAX_SOCKETS_PER_USER,
  WS_MAX_WORKSPACES_PER_SOCKET,
  WS_PROTOCOL_VERSION,
  type WsEventFrame,
  type WsServerFrame,
} from "@empulz/shared";
import type { ControlMembershipEvent, ControlSessionEvent, ControlUserEvent } from "./events.js";

export interface WsLikeSocket {
  readyState: number;
  bufferedAmount: number;
  send(data: string): void;
  close(code?: number, data?: string): void;
  ping(): void;
  terminate(): void;
}

export interface RegisteredSocket {
  id: string;
  socket: WsLikeSocket;
  userId: string;
  sessionId: string;
  isAlive: boolean;
  channelsByWorkspace: Map<string, Map<string, number>>;
}

export const WS_CHANNEL_MEMBERSHIP_CACHE_TTL_MS = 60_000;

export interface WsRegistryOptions {
  now?: () => number;
  channelMembershipTtlMs?: number;
}

export interface WsLogger {
  info(obj: unknown, msg: string): void;
  warn(obj: unknown, msg: string): void;
  error(obj: unknown, msg: string): void;
}

export type ChannelMembershipLookup = (
  workspaceId: string,
  userId: string,
  channelId: string,
) => Promise<boolean>;

export class WsRegistry {
  private readonly allSockets = new Set<RegisteredSocket>();
  private readonly userSockets = new Map<string, RegisteredSocket[]>();
  private readonly sessionSockets = new Map<string, Set<RegisteredSocket>>();
  private readonly workspaceSockets = new Map<string, Set<RegisteredSocket>>();

  private readonly now: () => number;
  private readonly channelMembershipTtlMs: number;

  constructor(
    private readonly logger?: WsLogger,
    options?: WsRegistryOptions,
  ) {
    this.now = options?.now ?? (() => Date.now());
    this.channelMembershipTtlMs =
      options?.channelMembershipTtlMs ?? WS_CHANNEL_MEMBERSHIP_CACHE_TTL_MS;
  }

  get socketCount(): number {
    return this.allSockets.size;
  }

  getWorkspaceSubscribers(workspaceId: string): ReadonlySet<RegisteredSocket> | undefined {
    return this.workspaceSockets.get(workspaceId);
  }

  /**
   * Sends a JSON frame cleanly, checking backpressure (>1 MB closes 4408).
   */
  sendFrame(entry: RegisteredSocket, frame: WsServerFrame): boolean {
    if (entry.socket.readyState !== 1) {
      return false;
    }

    if (entry.socket.bufferedAmount > WS_MAX_BUFFERED_BYTES) {
      this.logger?.warn(
        {
          socketId: entry.id,
          userId: entry.userId,
          bufferedAmount: entry.socket.bufferedAmount,
          code: WS_CLOSE_CODES.BACKPRESSURE,
        },
        "Closing WebSocket due to backpressure",
      );
      this.removeSocket(entry);
      entry.socket.close(WS_CLOSE_CODES.BACKPRESSURE, "Slow consumer backpressure limit exceeded");
      return false;
    }

    entry.socket.send(JSON.stringify(frame));
    return true;
  }

  /**
   * Registers an authenticated socket. Enforces max 5 sockets per user by evicting oldest with 4409.
   */
  registerAuthenticated(entry: RegisteredSocket): void {
    const existing = this.userSockets.get(entry.userId) ?? [];
    while (existing.length >= WS_MAX_SOCKETS_PER_USER) {
      const oldest = existing.shift();
      if (oldest) {
        this.logger?.info(
          {
            socketId: oldest.id,
            userId: oldest.userId,
            code: WS_CLOSE_CODES.SOCKET_LIMIT,
          },
          "Evicting oldest WebSocket due to max connections per user",
        );
        this.removeSocket(oldest);
        oldest.socket.close(WS_CLOSE_CODES.SOCKET_LIMIT, "Maximum connections per user reached");
      }
    }

    existing.push(entry);
    this.userSockets.set(entry.userId, existing);
    this.allSockets.add(entry);

    let sessionSet = this.sessionSockets.get(entry.sessionId);
    if (!sessionSet) {
      sessionSet = new Set();
      this.sessionSockets.set(entry.sessionId, sessionSet);
    }
    sessionSet.add(entry);
  }

  subscribeWorkspace(
    entry: RegisteredSocket,
    workspaceId: string,
    initialChannelIds: Iterable<string>,
  ): boolean {
    if (
      !entry.channelsByWorkspace.has(workspaceId) &&
      entry.channelsByWorkspace.size >= WS_MAX_WORKSPACES_PER_SOCKET
    ) {
      return false;
    }

    const expiresAt = this.now() + this.channelMembershipTtlMs;
    const channelMap = new Map<string, number>();
    for (const channelId of initialChannelIds) {
      channelMap.set(channelId, expiresAt);
    }

    entry.channelsByWorkspace.set(workspaceId, channelMap);
    let wsSet = this.workspaceSockets.get(workspaceId);
    if (!wsSet) {
      wsSet = new Set();
      this.workspaceSockets.set(workspaceId, wsSet);
    }
    wsSet.add(entry);
    return true;
  }

  unsubscribeWorkspace(entry: RegisteredSocket, workspaceId: string): void {
    entry.channelsByWorkspace.delete(workspaceId);
    const wsSet = this.workspaceSockets.get(workspaceId);
    if (wsSet) {
      wsSet.delete(entry);
      if (wsSet.size === 0) {
        this.workspaceSockets.delete(workspaceId);
      }
    }
  }

  removeSocket(entry: RegisteredSocket): void {
    if (!this.allSockets.delete(entry)) {
      return;
    }

    const uList = this.userSockets.get(entry.userId);
    if (uList) {
      const filtered = uList.filter((s) => s !== entry);
      if (filtered.length > 0) {
        this.userSockets.set(entry.userId, filtered);
      } else {
        this.userSockets.delete(entry.userId);
      }
    }

    const sSet = this.sessionSockets.get(entry.sessionId);
    if (sSet) {
      sSet.delete(entry);
      if (sSet.size === 0) {
        this.sessionSockets.delete(entry.sessionId);
      }
    }

    for (const workspaceId of entry.channelsByWorkspace.keys()) {
      const wsSet = this.workspaceSockets.get(workspaceId);
      if (wsSet) {
        wsSet.delete(entry);
        if (wsSet.size === 0) {
          this.workspaceSockets.delete(workspaceId);
        }
      }
    }
    entry.channelsByWorkspace.clear();
  }

  /**
   * Checks the 60s cached positive channel membership for (socket, workspaceId, channelId).
   * Evicts stale entries if expired.
   */
  hasFreshChannelAccess(entry: RegisteredSocket, workspaceId: string, channelId: string): boolean {
    const channelMap = entry.channelsByWorkspace.get(workspaceId);
    if (!channelMap) {
      return false;
    }
    const cachedExpiresAt = channelMap.get(channelId);
    if (cachedExpiresAt === undefined) {
      return false;
    }
    if (cachedExpiresAt > this.now()) {
      return true;
    }
    channelMap.delete(channelId);
    return false;
  }

  /**
   * Caches positive channel membership across all subscribed sockets of `userId` for 60s.
   */
  markChannelAccess(workspaceId: string, userId: string, channelId: string): void {
    const expiresAt = this.now() + this.channelMembershipTtlMs;
    for (const sibling of this.userSockets.get(userId) ?? []) {
      sibling.channelsByWorkspace.get(workspaceId)?.set(channelId, expiresAt);
    }
  }

  /**
   * Fans out a workspace event to subscribed sockets.
   * Channel-less events are delivered ONLY for `presence.changed` (to all workspace subscribers).
   * `typing.started` is never echoed back to the sender's own `userId`.
   * Performs at most one DB check per un-cached (userId, channelId) pair and caches positives only.
   */
  async dispatchWorkspaceEvent(
    event: WsEventFrame,
    lookupChannelMembership: ChannelMembershipLookup,
  ): Promise<void> {
    const subscribers = this.workspaceSockets.get(event.workspaceId);
    if (!subscribers || subscribers.size === 0) {
      return;
    }

    const snapshot = Array.from(subscribers);

    if (!event.channelId) {
      if (
        event.type !== "presence.changed" &&
        event.type !== "member.status_updated" &&
        event.type !== "workspace.member_added"
      ) {
        return;
      }
      for (const entry of snapshot) {
        if (entry.channelsByWorkspace.has(event.workspaceId)) {
          this.sendFrame(entry, event);
        }
      }
      return;
    }

    const channelId = event.channelId;
    const senderUserId =
      event.type === "typing.started"
        ? (event.data as { userId?: string } | undefined)?.userId
        : undefined;
    const perUserLookup = new Map<string, boolean>();
    const currentNow = this.now();

    for (const entry of snapshot) {
      if (senderUserId && entry.userId === senderUserId) {
        continue;
      }

      const channelMap = entry.channelsByWorkspace.get(event.workspaceId);
      if (!channelMap) {
        continue;
      }

      const cachedExpiresAt = channelMap.get(channelId);
      const isFreshPositive = cachedExpiresAt !== undefined && cachedExpiresAt > currentNow;

      if (!isFreshPositive) {
        if (cachedExpiresAt !== undefined) {
          channelMap.delete(channelId);
        }

        let allowed = perUserLookup.get(entry.userId);
        if (allowed === undefined) {
          allowed = await lookupChannelMembership(event.workspaceId, entry.userId, channelId);
          perUserLookup.set(entry.userId, allowed);
        }

        if (!allowed) {
          channelMap.delete(channelId);
          continue;
        }

        // Cache positive membership across all sockets of this user subscribed to this workspace
        this.markChannelAccess(event.workspaceId, entry.userId, channelId);
      }

      const currentExpiresAt = entry.channelsByWorkspace.get(event.workspaceId)?.get(channelId);
      if (currentExpiresAt !== undefined && currentExpiresAt > this.now()) {
        this.sendFrame(entry, event);
      }
    }
  }

  handleControlUser(event: ControlUserEvent): void {
    const sockets = [...(this.userSockets.get(event.userId) ?? [])];
    if (sockets.length === 0) {
      return;
    }

    if (event.type === "calendar.reminder" || event.type === "calendar.daily_digest") {
      for (const entry of sockets) {
        this.sendFrame(entry, event as unknown as WsServerFrame);
      }
      return;
    }

    const frame: WsServerFrame =
      event.type === "notification.reminder_due"
        ? {
            v: WS_PROTOCOL_VERSION,
            type: "notification.reminder_due",
            workspaceId: event.workspaceId,
            channelId: event.channelId,
            ts: new Date().toISOString(),
            data: {
              reminderId: event.reminderId,
              messageId: event.messageId,
            },
          }
        : event.type === "notification.keyword_alert"
          ? {
              v: WS_PROTOCOL_VERSION,
              type: "notification.keyword_alert",
              workspaceId: event.workspaceId,
              channelId: event.channelId,
              ts: new Date().toISOString(),
              data: {
                keyword: event.keyword,
                messageId: event.messageId,
                ...(event.silent ? { silent: true } : {}),
              },
            }
          : {
              v: WS_PROTOCOL_VERSION,
              type: "read.updated",
              userId: event.userId,
              workspaceId: event.workspaceId,
              channelId: event.channelId,
              lastReadMessageId: event.lastReadMessageId,
              mentionCount: event.mentionCount,
            };

    for (const entry of sockets) {
      this.sendFrame(entry, frame);
    }
  }

  handleControlMembership(event: ControlMembershipEvent): void {
    const sockets = [...(this.userSockets.get(event.userId) ?? [])];
    if (sockets.length === 0) {
      return;
    }

    if (event.type === "channel.member_added") {
      const expiresAt = this.now() + this.channelMembershipTtlMs;
      for (const entry of sockets) {
        entry.channelsByWorkspace.get(event.workspaceId)?.set(event.channelId, expiresAt);
      }
      return;
    }

    if (event.type === "channel.member_removed") {
      for (const entry of sockets) {
        entry.channelsByWorkspace.get(event.workspaceId)?.delete(event.channelId);
        if (entry.channelsByWorkspace.has(event.workspaceId)) {
          this.sendFrame(entry, {
            v: WS_PROTOCOL_VERSION,
            type: "channel.member_removed",
            workspaceId: event.workspaceId,
            channelId: event.channelId,
            ts: new Date(this.now()).toISOString(),
            data: { channelId: event.channelId, userId: event.userId },
          });
        }
      }
      return;
    }

    if (event.type === "channel.access_updated") {
      const expiresAt = this.now() + this.channelMembershipTtlMs;
      for (const entry of sockets) {
        const chMap = entry.channelsByWorkspace.get(event.workspaceId);
        if (!chMap) continue;
        if (event.allowed) {
          chMap.set(event.channelId, expiresAt);
        } else {
          chMap.delete(event.channelId);
        }
        this.sendFrame(entry, {
          v: WS_PROTOCOL_VERSION,
          type: "channel.access_updated",
          workspaceId: event.workspaceId,
          channelId: event.channelId,
          allowed: event.allowed,
        });
      }
      return;
    }

    if (event.type === "member.evicted") {
      for (const entry of sockets) {
        if (!entry.channelsByWorkspace.has(event.workspaceId)) {
          continue;
        }
        this.sendFrame(entry, {
          v: WS_PROTOCOL_VERSION,
          type: "member.evicted",
          workspaceId: event.workspaceId,
          ...(event.channelId ? { channelId: event.channelId } : {}),
          reason: event.reason,
        });
        if (event.channelId) {
          entry.channelsByWorkspace.get(event.workspaceId)?.delete(event.channelId);
        } else {
          this.unsubscribeWorkspace(entry, event.workspaceId);
          if (entry.channelsByWorkspace.size === 0) {
            this.removeSocket(entry);
            entry.socket.close(WS_CLOSE_CODES.WORKSPACE_REMOVED, "Removed from workspace");
          }
        }
      }
      return;
    }

    if (event.type === "member.removed") {
      for (const entry of sockets) {
        if (!entry.channelsByWorkspace.has(event.workspaceId)) {
          continue;
        }

        this.sendFrame(entry, {
          v: WS_PROTOCOL_VERSION,
          type: "error",
          code: "removed",
          message: "You have been removed from this workspace",
        });

        this.unsubscribeWorkspace(entry, event.workspaceId);

        if (entry.channelsByWorkspace.size === 0) {
          this.logger?.info(
            {
              socketId: entry.id,
              userId: entry.userId,
              workspaceId: event.workspaceId,
              code: WS_CLOSE_CODES.WORKSPACE_REMOVED,
            },
            "Closing WebSocket after workspace removal",
          );
          this.removeSocket(entry);
          entry.socket.close(WS_CLOSE_CODES.WORKSPACE_REMOVED, "Removed from workspace");
        }
      }
    }
  }

  handleControlSession(event: ControlSessionEvent): void {
    if (event.type !== "session.revoked") {
      return;
    }

    const sockets = [...(this.sessionSockets.get(event.sessionId) ?? [])];
    for (const entry of sockets) {
      this.logger?.info(
        {
          socketId: entry.id,
          userId: entry.userId,
          sessionId: entry.sessionId,
          code: WS_CLOSE_CODES.AUTH_FAILED,
        },
        "Closing WebSocket after session revocation",
      );
      this.removeSocket(entry);
      entry.socket.close(WS_CLOSE_CODES.AUTH_FAILED, "Session revoked");
    }
  }

  runHeartbeat(): void {
    for (const entry of [...this.allSockets]) {
      if (!entry.isAlive) {
        this.logger?.info(
          { socketId: entry.id, userId: entry.userId, reason: "heartbeat_timeout" },
          "Terminating unresponsive WebSocket",
        );
        this.removeSocket(entry);
        entry.socket.terminate();
        continue;
      }

      entry.isAlive = false;
      if (entry.socket.readyState === 1) {
        entry.socket.ping();
      }
    }
  }

  closeAll(code: number, reason: string): void {
    for (const entry of [...this.allSockets]) {
      this.removeSocket(entry);
      if (entry.socket.readyState === 1 || entry.socket.readyState === 0) {
        entry.socket.close(code, reason);
      }
    }
  }
}
