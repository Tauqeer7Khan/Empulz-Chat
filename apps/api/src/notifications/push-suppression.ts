import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { isUserInQuietHours } from "../authz/quiet-hours.js";
import { presenceKey } from "../realtime/presence.js";

export const DESKTOP_PUSH_SUPPRESSION_WINDOW_MS = 45_000;

export type PushSuppressionReason = "desktop_active" | "quiet_hours";

export interface PushSuppressionResult {
  suppressed: boolean;
  reason: PushSuppressionReason | null;
}

/**
 * Checks whether the user has an active desktop presence heartbeat within the last
 * 45 seconds in Valkey (`presence:u:<userId>` ZSET or `presence:<userId>` key).
 */
export async function isDesktopHeartbeatActive(
  valkey: Pick<Redis, "zcount" | "get"> | undefined,
  userId: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!valkey) return false;

  if (typeof valkey.zcount === "function") {
    const activeCount = await valkey.zcount(presenceKey(userId), nowMs + 1, "+inf");
    if (Number(activeCount) > 0) {
      return true;
    }
  }

  if (typeof valkey.get === "function") {
    const raw = await valkey.get(`presence:${userId}`);
    if (raw) {
      let lastActiveAt: number | null = null;
      try {
        const parsed = JSON.parse(raw) as number | { lastActiveAt?: number | string };
        if (typeof parsed === "number") {
          lastActiveAt = parsed;
        } else if (parsed && parsed.lastActiveAt !== undefined) {
          lastActiveAt =
            typeof parsed.lastActiveAt === "number"
              ? parsed.lastActiveAt
              : Date.parse(String(parsed.lastActiveAt));
        }
      } catch {
        const num = Number(raw);
        if (!Number.isNaN(num)) lastActiveAt = num;
      }
      if (lastActiveAt !== null && !Number.isNaN(lastActiveAt)) {
        return nowMs - lastActiveAt < DESKTOP_PUSH_SUPPRESSION_WINDOW_MS;
      }
    }
  }

  return false;
}

/**
 * Evaluates whether external WebPush delivery should be suppressed for `userId`
 * due to active work-hour quiet hours or an active desktop heartbeat (< 45s).
 */
export async function evaluatePushSuppression(params: {
  pool: Pool;
  valkey?: Pick<Redis, "zcount" | "get">;
  userId: string;
  nowMs?: number;
}): Promise<PushSuppressionResult> {
  const nowMs = params.nowMs ?? Date.now();

  if (await isUserInQuietHours(params.pool, params.userId, new Date(nowMs))) {
    return { suppressed: true, reason: "quiet_hours" };
  }

  if (await isDesktopHeartbeatActive(params.valkey, params.userId, nowMs)) {
    return { suppressed: true, reason: "desktop_active" };
  }

  return { suppressed: false, reason: null };
}
