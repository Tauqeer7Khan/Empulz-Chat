import { EventEmitter } from "node:events";
import type { Redis } from "ioredis";

interface StringEntry {
  value: string;
  expiresAt: number | null;
}

interface ZSetEntry {
  members: Map<string, number>;
  expiresAt: number | null;
}

function parseScoreBound(bound: string | number): number {
  if (bound === "-inf") return Number.NEGATIVE_INFINITY;
  if (bound === "+inf") return Number.POSITIVE_INFINITY;
  return Number(bound);
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`);
}

/**
 * In-memory Valkey/Redis shim for single-instance API runtime when external Redis is disabled.
 * Supports KV (with TTL), sliding-window rate-limiting eval, ZSET presence, pipelined ZCOUNT,
 * and in-process Pub/Sub across `duplicate()` subscribers.
 */
export function createMemoryValkeyClient(): Redis {
  const strings = new Map<string, StringEntry>();
  const zsets = new Map<string, ZSetEntry>();
  const bus = new EventEmitter();
  bus.setMaxListeners(0);

  const getValidString = (key: string): StringEntry | null => {
    const entry = strings.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
      strings.delete(key);
      return null;
    }
    return entry;
  };

  const getValidZSet = (key: string): ZSetEntry | null => {
    const entry = zsets.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
      zsets.delete(key);
      return null;
    }
    return entry;
  };

  const createHandle = (): Redis => {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(0);
    const channels = new Set<string>();
    const patterns = new Map<string, RegExp>();
    let status: string = "ready";

    const onBusMessage = (channel: string, message: string) => {
      if (status === "end") return;
      if (channels.has(channel)) {
        emitter.emit("message", channel, message);
      }
      for (const [pattern, regex] of patterns.entries()) {
        if (regex.test(channel)) {
          emitter.emit("pmessage", pattern, channel, message);
        }
      }
    };
    bus.on("pubsub", onBusMessage);

    const client = {
      isInMemoryShim: true,
      get status() {
        return status;
      },
      on(event: string | symbol, listener: (...args: unknown[]) => void) {
        emitter.on(event, listener);
        return client;
      },
      once(event: string | symbol, listener: (...args: unknown[]) => void) {
        emitter.once(event, listener);
        return client;
      },
      off(event: string | symbol, listener: (...args: unknown[]) => void) {
        emitter.off(event, listener);
        return client;
      },
      removeListener(event: string | symbol, listener: (...args: unknown[]) => void) {
        emitter.removeListener(event, listener);
        return client;
      },
      emit(event: string | symbol, ...args: unknown[]) {
        return emitter.emit(event, ...args);
      },
      async ping() {
        return "PONG";
      },
      async get(key: string) {
        return getValidString(key)?.value ?? null;
      },
      async set(key: string, value: string, mode?: string, ttl?: number) {
        let expiresAt: number | null = null;
        if (mode === "EX" && typeof ttl === "number") {
          expiresAt = Date.now() + ttl * 1000;
        } else if (mode === "PX" && typeof ttl === "number") {
          expiresAt = Date.now() + ttl;
        }
        strings.set(key, { value: String(value), expiresAt });
        return "OK";
      },
      async getdel(key: string) {
        const entry = getValidString(key);
        strings.delete(key);
        return entry?.value ?? null;
      },
      async del(...keys: string[]) {
        let removed = 0;
        for (const key of keys) {
          if (strings.delete(key)) removed += 1;
          if (zsets.delete(key)) removed += 1;
        }
        return removed;
      },
      async incr(key: string) {
        const existing = getValidString(key);
        const next = (existing ? Number(existing.value) || 0 : 0) + 1;
        strings.set(key, { value: String(next), expiresAt: existing?.expiresAt ?? null });
        return next;
      },
      async expire(key: string, seconds: number) {
        const expiresAt = Date.now() + seconds * 1000;
        const s = getValidString(key);
        if (s) {
          s.expiresAt = expiresAt;
          return 1;
        }
        const z = getValidZSet(key);
        if (z) {
          z.expiresAt = expiresAt;
          return 1;
        }
        return 0;
      },
      async ttl(key: string) {
        const entry = getValidString(key) ?? getValidZSet(key);
        if (!entry) return -2;
        if (entry.expiresAt === null) return -1;
        return Math.max(0, Math.ceil((entry.expiresAt - Date.now()) / 1000));
      },
      async pttl(key: string) {
        const entry = getValidString(key) ?? getValidZSet(key);
        if (!entry) return -2;
        if (entry.expiresAt === null) return -1;
        return Math.max(0, entry.expiresAt - Date.now());
      },
      async keys(pattern: string) {
        const regex = globToRegExp(pattern);
        const matched = new Set<string>();
        for (const key of strings.keys()) {
          if (getValidString(key) && regex.test(key)) matched.add(key);
        }
        for (const key of zsets.keys()) {
          if (getValidZSet(key) && regex.test(key)) matched.add(key);
        }
        return Array.from(matched);
      },
      async flushdb() {
        strings.clear();
        zsets.clear();
        return "OK";
      },
      async zadd(key: string, score: number | string, member: string) {
        let entry = getValidZSet(key);
        if (!entry) {
          entry = { members: new Map(), expiresAt: null };
          zsets.set(key, entry);
        }
        const isNew = !entry.members.has(member);
        entry.members.set(member, Number(score));
        return isNew ? 1 : 0;
      },
      async zrem(key: string, ...members: string[]) {
        const entry = getValidZSet(key);
        if (!entry) return 0;
        let removed = 0;
        for (const m of members) {
          if (entry.members.delete(m)) removed += 1;
        }
        return removed;
      },
      async zremrangebyscore(key: string, min: number | string, max: number | string) {
        const entry = getValidZSet(key);
        if (!entry) return 0;
        const minNum = parseScoreBound(min);
        const maxNum = parseScoreBound(max);
        let removed = 0;
        for (const [member, score] of entry.members.entries()) {
          if (score >= minNum && score <= maxNum) {
            entry.members.delete(member);
            removed += 1;
          }
        }
        return removed;
      },
      async zcount(key: string, min: number | string, max: number | string) {
        const entry = getValidZSet(key);
        if (!entry) return 0;
        const minNum = parseScoreBound(min);
        const maxNum = parseScoreBound(max);
        let count = 0;
        for (const score of entry.members.values()) {
          if (score >= minNum && score <= maxNum) count += 1;
        }
        return count;
      },
      async zcard(key: string) {
        return getValidZSet(key)?.members.size ?? 0;
      },
      pipeline() {
        const ops: Array<() => Promise<[Error | null, unknown]>> = [];
        const pipe = {
          zcount(key: string, min: number | string, max: number | string) {
            ops.push(async () => [null, await client.zcount(key, min, max)]);
            return pipe;
          },
          async exec() {
            const results: Array<[Error | null, unknown]> = [];
            for (const op of ops) {
              results.push(await op());
            }
            return results;
          },
        };
        return pipe;
      },
      async eval(script: string, _numKeys: number, ...args: Array<string | number>) {
        // Sliding window rate-limiter Lua script emulation
        if (script.includes("ZREMRANGEBYSCORE") && script.includes("ZCARD")) {
          const key = String(args[0]);
          const now = Number(args[1]);
          const windowMs = Number(args[2]);
          const limit = Number(args[3]);
          const uniqueMember = String(args[4]);
          const clearBefore = now - windowMs;

          await client.zremrangebyscore(key, 0, clearBefore);
          const currentRequests = await client.zcard(key);
          if (currentRequests < limit) {
            await client.zadd(key, now, uniqueMember);
            await client.expire(key, Math.ceil(windowMs / 1000));
            return [1, limit - currentRequests - 1, 0];
          }
          const entry = getValidZSet(key);
          let oldestTime = now;
          if (entry && entry.members.size > 0) {
            oldestTime = Math.min(...entry.members.values());
          }
          let resetAfter = Math.ceil((oldestTime + windowMs - now) / 1000);
          if (resetAfter < 1) resetAfter = 1;
          return [0, 0, resetAfter];
        }
        // Fallback GET+DEL script emulation
        const key = String(args[0]);
        return client.getdel(key);
      },
      async publish(channel: string, message: string) {
        bus.emit("pubsub", channel, message);
        return bus.listenerCount("pubsub");
      },
      async subscribe(...newChannels: string[]) {
        for (const ch of newChannels) channels.add(ch);
        return channels.size + patterns.size;
      },
      async unsubscribe(...oldChannels: string[]) {
        for (const ch of oldChannels) channels.delete(ch);
        return channels.size + patterns.size;
      },
      async psubscribe(...newPatterns: string[]) {
        for (const p of newPatterns) patterns.set(p, globToRegExp(p));
        return channels.size + patterns.size;
      },
      async punsubscribe(...oldPatterns: string[]) {
        for (const p of oldPatterns) patterns.delete(p);
        return channels.size + patterns.size;
      },
      duplicate() {
        return createHandle();
      },
      async quit() {
        status = "end";
        channels.clear();
        patterns.clear();
        bus.off("pubsub", onBusMessage);
        return "OK";
      },
      disconnect() {
        status = "end";
        channels.clear();
        patterns.clear();
        bus.off("pubsub", onBusMessage);
      },
    };

    return client as unknown as Redis;
  };

  return createHandle();
}
