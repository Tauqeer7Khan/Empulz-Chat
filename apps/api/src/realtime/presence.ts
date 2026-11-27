import type { Redis } from "ioredis";
import type { Pool } from "pg";
import {
  WS_PRESENCE_GRACE_MS,
  WS_PRESENCE_KEY_EXPIRE_SECONDS,
  WS_PRESENCE_SNAPSHOT_LIMIT,
  WS_PRESENCE_TTL_MS,
} from "@empulz/shared";
import { withTenantContext } from "../security/rls-context.js";
import { publishWorkspaceEvent } from "./events.js";
import type { WsLogger } from "./ws-registry.js";

const WORKSPACE_CACHE_TTL_MS = 10_000;

export function presenceKey(userId: string): string {
  return `presence:u:${userId}`;
}

export type TimerHandle = unknown;
export type SetTimerFn = (fn: () => void, ms: number) => TimerHandle;
export type ClearTimerFn = (handle: TimerHandle) => void;

export interface PresenceTrackerOptions {
  now?: () => number;
  setTimer?: SetTimerFn;
  clearTimer?: ClearTimerFn;
  ttlMs?: number;
  keyExpireSeconds?: number;
  graceMs?: number;
  workspaceCacheTtlMs?: number;
  lookupWorkspaces?: (userId: string) => Promise<string[]>;
  logger?: WsLogger;
}

interface WorkspaceCacheEntry {
  workspaceIds: string[];
  expiresAt: number;
}

/**
 * Tracks live WebSocket presence per user in a Valkey ZSET (`presence:u:<userId>`),
 * using `socketId` members scored by expiry timestamp (`now + 45s`).
 * Schedules a 5s disconnect grace timer before broadcasting `presence.changed` offline.
 */
export class PresenceTracker {
  private readonly now: () => number;
  private readonly setTimer: SetTimerFn;
  private readonly clearTimer: ClearTimerFn;
  private readonly ttlMs: number;
  private readonly keyExpireSeconds: number;
  private readonly graceMs: number;
  private readonly workspaceCacheTtlMs: number;
  private readonly lookupWorkspaces: (userId: string) => Promise<string[]>;
  private readonly logger?: WsLogger;

  private readonly pendingOfflineTimers = new Map<string, TimerHandle>();
  private readonly workspaceCache = new Map<string, WorkspaceCacheEntry>();
  private shuttingDown = false;

  constructor(
    private readonly valkey: Redis,
    pool: Pool,
    options?: PresenceTrackerOptions,
  ) {
    this.now = options?.now ?? (() => Date.now());
    this.setTimer = options?.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer =
      options?.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.ttlMs = options?.ttlMs ?? WS_PRESENCE_TTL_MS;
    this.keyExpireSeconds = options?.keyExpireSeconds ?? WS_PRESENCE_KEY_EXPIRE_SECONDS;
    this.graceMs = options?.graceMs ?? WS_PRESENCE_GRACE_MS;
    this.workspaceCacheTtlMs = options?.workspaceCacheTtlMs ?? WORKSPACE_CACHE_TTL_MS;
    this.logger = options?.logger;
    this.lookupWorkspaces =
      options?.lookupWorkspaces ??
      (async (userId: string) =>
        withTenantContext(pool, { userId }, async (_tx, client) => {
          const res = await client.query<{ workspace_id: string }>(
            `SELECT workspace_id FROM workspace_members WHERE user_id = $1`,
            [userId],
          );
          return res.rows.map((r) => r.workspace_id);
        }));
  }

  private hasZsetCommands(): boolean {
    const client = this.valkey as unknown as Partial<Redis>;
    return (
      typeof client.zadd === "function" &&
      typeof client.zcount === "function" &&
      typeof client.zrem === "function" &&
      typeof client.zremrangebyscore === "function" &&
      typeof client.expire === "function"
    );
  }

  private async getUserWorkspaceIds(userId: string): Promise<string[]> {
    const currentNow = this.now();
    const cached = this.workspaceCache.get(userId);
    if (cached && cached.expiresAt > currentNow) {
      return cached.workspaceIds;
    }

    const workspaceIds = await this.lookupWorkspaces(userId);
    this.workspaceCache.set(userId, {
      workspaceIds,
      expiresAt: currentNow + this.workspaceCacheTtlMs,
    });
    return workspaceIds;
  }

  invalidateUserWorkspaces(userId: string): void {
    this.workspaceCache.delete(userId);
  }

  private async broadcastPresence(userId: string, online: boolean): Promise<void> {
    if (this.shuttingDown) {
      return;
    }
    const workspaceIds = await this.getUserWorkspaceIds(userId);
    await Promise.all(
      workspaceIds.map((workspaceId) =>
        publishWorkspaceEvent(
          this.valkey,
          {
            type: "presence.changed",
            workspaceId,
            data: { userId, online },
          },
          this.logger,
        ),
      ),
    );
  }

  /**
   * Registers an authenticated socket for presence tracking.
   * Cancels any pending offline grace timer cleanly to avoid reconnect flapping.
   */
  async onSocketAuthed(userId: string, socketId: string): Promise<void> {
    if (this.shuttingDown || !this.hasZsetCommands()) {
      return;
    }

    let cancelledGrace = false;
    const pendingTimer = this.pendingOfflineTimers.get(userId);
    if (pendingTimer !== undefined) {
      this.clearTimer(pendingTimer);
      this.pendingOfflineTimers.delete(userId);
      cancelledGrace = true;
    }

    const key = presenceKey(userId);
    const currentNow = this.now();
    const expiresAt = currentNow + this.ttlMs;

    await this.valkey.zremrangebyscore(key, "-inf", currentNow);
    const activeBefore = await this.valkey.zcount(key, currentNow + 1, "+inf");
    await this.valkey.zadd(key, expiresAt, socketId);
    await this.valkey.expire(key, this.keyExpireSeconds);

    if (!cancelledGrace && activeBefore === 0) {
      await this.broadcastPresence(userId, true);
    }
  }

  /**
   * Refreshes the socket's presence expiry score on ping/pong activity.
   */
  async refreshSocket(userId: string, socketId: string): Promise<void> {
    if (this.shuttingDown || !this.hasZsetCommands()) {
      return;
    }

    const key = presenceKey(userId);
    const currentNow = this.now();
    const expiresAt = currentNow + this.ttlMs;

    await this.valkey.zremrangebyscore(key, "-inf", currentNow);
    await this.valkey.zadd(key, expiresAt, socketId);
    await this.valkey.expire(key, this.keyExpireSeconds);
  }

  /**
   * Removes the closed socket from Valkey and schedules the offline grace timer
   * only when no active sockets remain for the user.
   */
  async onSocketClosed(userId: string, socketId: string): Promise<void> {
    if (this.shuttingDown || !this.hasZsetCommands()) {
      return;
    }

    const key = presenceKey(userId);
    const currentNow = this.now();

    await this.valkey.zremrangebyscore(key, "-inf", currentNow);
    await this.valkey.zrem(key, socketId);
    const remaining = await this.valkey.zcount(key, currentNow + 1, "+inf");
    await this.valkey.expire(key, this.keyExpireSeconds);

    if (remaining > 0) {
      return;
    }

    const existingTimer = this.pendingOfflineTimers.get(userId);
    if (existingTimer !== undefined) {
      this.clearTimer(existingTimer);
    }

    const handle = this.setTimer(() => {
      this.pendingOfflineTimers.delete(userId);
      void this.handleGraceExpired(userId).catch((err) => {
        this.logger?.error({ err, userId }, "Failed during presence offline grace check");
      });
    }, this.graceMs);

    this.pendingOfflineTimers.set(userId, handle);
  }

  private async handleGraceExpired(userId: string): Promise<void> {
    if (this.shuttingDown || !this.hasZsetCommands()) {
      return;
    }
    const key = presenceKey(userId);
    const currentNow = this.now();
    const active = await this.valkey.zcount(key, currentNow + 1, "+inf");
    if (active === 0) {
      await this.broadcastPresence(userId, false);
    }
  }

  shutdown(): void {
    this.shuttingDown = true;
    for (const handle of this.pendingOfflineTimers.values()) {
      this.clearTimer(handle);
    }
    this.pendingOfflineTimers.clear();
  }
}

/**
 * Returns online user IDs among up to `WS_PRESENCE_SNAPSHOT_LIMIT` workspace members
 * using a single pipelined Valkey `ZCOUNT` batch.
 */
export async function getWorkspaceOnlineUsers(
  valkey: Redis,
  memberUserIds: string[],
  nowMs = Date.now(),
): Promise<string[]> {
  if (memberUserIds.length === 0) {
    return [];
  }

  const bounded = memberUserIds.slice(0, WS_PRESENCE_SNAPSHOT_LIMIT);
  const client = valkey as unknown as Partial<Redis>;
  if (typeof client.pipeline !== "function") {
    return [];
  }

  const pipeline = valkey.pipeline();
  for (const userId of bounded) {
    pipeline.zcount(presenceKey(userId), nowMs + 1, "+inf");
  }

  const results = await pipeline.exec();
  if (!results) {
    return [];
  }

  const online: string[] = [];
  for (let i = 0; i < bounded.length; i += 1) {
    const entry = results[i];
    if (entry && entry[0] === null && Number(entry[1]) > 0) {
      online.push(bounded[i]!);
    }
  }

  return online;
}
