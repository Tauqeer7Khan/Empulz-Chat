import { describe, expect, it, vi } from "vitest";
import type { Redis } from "ioredis";
import type { Pool } from "pg";
import { PresenceTracker, getWorkspaceOnlineUsers, presenceKey } from "./presence.js";

function createInMemoryPresenceValkey() {
  const zsets = new Map<string, Map<string, number>>();
  const expires = new Map<string, number>();
  const published: Array<{ channel: string; payload: unknown }> = [];

  const getZset = (key: string) => {
    let z = zsets.get(key);
    if (!z) {
      z = new Map<string, number>();
      zsets.set(key, z);
    }
    return z;
  };

  const mock = {
    async zadd(key: string, score: number, member: string) {
      getZset(key).set(member, score);
      return 1;
    },
    async zrem(key: string, member: string) {
      const removed = getZset(key).delete(member) ? 1 : 0;
      return removed;
    },
    async zremrangebyscore(key: string, _min: string | number, max: number) {
      const z = getZset(key);
      let count = 0;
      for (const [member, score] of z.entries()) {
        if (score <= max) {
          z.delete(member);
          count += 1;
        }
      }
      return count;
    },
    async zcount(key: string, min: number, _max: string) {
      const z = zsets.get(key);
      if (!z) return 0;
      let count = 0;
      for (const score of z.values()) {
        if (score >= min) {
          count += 1;
        }
      }
      return count;
    },
    async expire(key: string, seconds: number) {
      expires.set(key, seconds);
      return 1;
    },
    async publish(channel: string, raw: string) {
      published.push({ channel, payload: JSON.parse(raw) });
      return 1;
    },
    pipeline() {
      const ops: Array<() => Promise<[null, number]>> = [];
      const pipe = {
        zcount(key: string, min: number, max: string) {
          ops.push(async () => [null, await mock.zcount(key, min, max)]);
          return pipe;
        },
        async exec() {
          const out: Array<[null, number]> = [];
          for (const op of ops) {
            out.push(await op());
          }
          return out;
        },
      };
      return pipe;
    },
  };

  return {
    valkey: mock as unknown as Redis,
    zsets,
    expires,
    published,
  };
}

function createFakeTimers() {
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; fireAt: number }>();
  let now = 1_000_000;

  return {
    now: () => now,
    advanceBy: async (ms: number) => {
      now += ms;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.fireAt <= now) {
          timers.delete(id);
          entry.fn();
          await Promise.resolve();
          await Promise.resolve();
        }
      }
    },
    setTimer: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { fn, fireAt: now + ms });
      return id;
    },
    clearTimer: (handle: unknown) => {
      timers.delete(handle as number);
    },
    pendingCount: () => timers.size,
  };
}

describe("PresenceTracker (fake clock + fake timers)", () => {
  const userId = "00000000-0000-4000-8000-000000000001";
  const ws1 = "00000000-0000-4000-8000-000000000010";
  const ws2 = "00000000-0000-4000-8000-000000000020";

  it("sets ZSET score = now + 45s, sets key TTL = 120s, and refreshes TTL on ping/pong", async () => {
    const { valkey, zsets, expires, published } = createInMemoryPresenceValkey();
    const clock = createFakeTimers();

    const tracker = new PresenceTracker(valkey, {} as Pool, {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      lookupWorkspaces: vi.fn(async () => [ws1]),
    });

    await tracker.onSocketAuthed(userId, "sock-1");
    expect(zsets.get(presenceKey(userId))?.get("sock-1")).toBe(1_000_000 + 45_000);
    expect(expires.get(presenceKey(userId))).toBe(120);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      channel: `evt:workspace:${ws1}`,
      payload: { type: "presence.changed", data: { userId, online: true } },
    });

    await clock.advanceBy(20_000);
    await tracker.refreshSocket(userId, "sock-1");
    expect(zsets.get(presenceKey(userId))?.get("sock-1")).toBe(1_020_000 + 45_000);
    expect(expires.get(presenceKey(userId))).toBe(120);

    // Original expiry at +45_000 would have passed at 1_045_000, but refreshed to 1_065_000
    await clock.advanceBy(30_000); // now = 1_050_000
    const online = await getWorkspaceOnlineUsers(valkey, [userId], clock.now());
    expect(online).toEqual([userId]);

    // After full 45s from refresh -> expired
    await clock.advanceBy(15_000); // now = 1_065_000
    const onlineAfterExpiry = await getWorkspaceOnlineUsers(valkey, [userId], clock.now());
    expect(onlineAfterExpiry).toEqual([]);
  });

  it("multi-socket: closing one socket keeps user online; closing both publishes offline only after 5s grace", async () => {
    const { valkey, published } = createInMemoryPresenceValkey();
    const clock = createFakeTimers();

    const tracker = new PresenceTracker(valkey, {} as Pool, {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      lookupWorkspaces: vi.fn(async () => [ws1, ws2]),
    });

    await tracker.onSocketAuthed(userId, "sock-1");
    await tracker.onSocketAuthed(userId, "sock-2");
    expect(published).toHaveLength(2); // 2 workspaces, 1 online burst

    // Close sock-1 -> sock-2 still active, no grace timer, no offline
    await tracker.onSocketClosed(userId, "sock-1");
    expect(clock.pendingCount()).toBe(0);
    expect(published).toHaveLength(2);

    // Close sock-2 -> grace timer starts, still no offline at +4_999ms
    await tracker.onSocketClosed(userId, "sock-2");
    expect(clock.pendingCount()).toBe(1);
    await clock.advanceBy(4_999);
    expect(published).toHaveLength(2);

    // At +5_000ms -> grace expires and publishes offline=false to both workspaces
    await clock.advanceBy(1);
    expect(published).toHaveLength(4);
    expect(published.slice(2)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          channel: `evt:workspace:${ws1}`,
          payload: expect.objectContaining({
            type: "presence.changed",
            data: { userId, online: false },
          }),
        }),
        expect.objectContaining({
          channel: `evt:workspace:${ws2}`,
          payload: expect.objectContaining({
            type: "presence.changed",
            data: { userId, online: false },
          }),
        }),
      ]),
    );
  });

  it("reconnect within 5s grace cancels offline timer with zero flapping", async () => {
    const { valkey, published } = createInMemoryPresenceValkey();
    const clock = createFakeTimers();

    const tracker = new PresenceTracker(valkey, {} as Pool, {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      lookupWorkspaces: vi.fn(async () => [ws1]),
    });

    await tracker.onSocketAuthed(userId, "sock-1");
    expect(published).toHaveLength(1);

    await tracker.onSocketClosed(userId, "sock-1");
    expect(clock.pendingCount()).toBe(1);

    await clock.advanceBy(3_000);
    await tracker.onSocketAuthed(userId, "sock-2");
    expect(clock.pendingCount()).toBe(0);

    await clock.advanceBy(10_000);
    // Still only the initial online=true event!
    expect(published).toHaveLength(1);
  });
});
