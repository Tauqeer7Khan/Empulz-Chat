import { describe, it, expect, vi } from "vitest";
import { WS_CLOSE_CODES, WS_MAX_BUFFERED_BYTES } from "@empulz/shared";
import { WsRegistry, type RegisteredSocket, type WsLikeSocket } from "./ws-registry.js";

function createFakeSocket(bufferedAmount = 0): WsLikeSocket & {
  sent: string[];
  closedWith: Array<{ code?: number; reason?: string }>;
  terminated: boolean;
  pings: number;
} {
  return {
    readyState: 1,
    bufferedAmount,
    sent: [],
    closedWith: [],
    terminated: false,
    pings: 0,
    send(data: string) {
      this.sent.push(data);
    },
    close(code?: number, reason?: string) {
      this.closedWith.push({ code, reason });
    },
    ping() {
      this.pings += 1;
    },
    terminate() {
      this.terminated = true;
    },
  };
}

function makeEntry(
  id: string,
  userId: string,
  sessionId: string,
  socket: WsLikeSocket,
): RegisteredSocket {
  return {
    id,
    socket,
    userId,
    sessionId,
    isAlive: true,
    channelsByWorkspace: new Map(),
  };
}

describe("WsRegistry Unit Tests", () => {
  it("closes socket with 4408 when bufferedAmount exceeds 1 MB", () => {
    const registry = new WsRegistry();
    const fake = createFakeSocket(WS_MAX_BUFFERED_BYTES + 1);
    const entry = makeEntry("s1", "u1", "sess1", fake);
    registry.registerAuthenticated(entry);

    const delivered = registry.sendFrame(entry, { v: 1, type: "pong" });
    expect(delivered).toBe(false);
    expect(fake.sent).toHaveLength(0);
    expect(fake.closedWith).toEqual([
      { code: WS_CLOSE_CODES.BACKPRESSURE, reason: "Slow consumer backpressure limit exceeded" },
    ]);
    expect(registry.socketCount).toBe(0);
  });

  it("evicts oldest socket with 4409 when 6th socket connects for same user", () => {
    const registry = new WsRegistry();
    const sockets = Array.from({ length: 6 }, (_, i) => {
      const ws = createFakeSocket();
      const entry = makeEntry(`s-${i}`, "u1", "sess1", ws);
      registry.registerAuthenticated(entry);
      return { ws, entry };
    });

    expect(registry.socketCount).toBe(5);
    expect(sockets[0]!.ws.closedWith[0]?.code).toBe(WS_CLOSE_CODES.SOCKET_LIMIT);
    for (let i = 1; i < 6; i += 1) {
      expect(sockets[i]!.ws.closedWith).toHaveLength(0);
    }
  });

  it("performs at most one DB lookup for uncached channelId per user and caches positive only", async () => {
    const registry = new WsRegistry();
    const ws1 = createFakeSocket();
    const ws2 = createFakeSocket();
    const e1 = makeEntry("s1", "u1", "sess1", ws1);
    const e2 = makeEntry("s2", "u1", "sess2", ws2);
    registry.registerAuthenticated(e1);
    registry.registerAuthenticated(e2);
    registry.subscribeWorkspace(e1, "ws-1", []);
    registry.subscribeWorkspace(e2, "ws-1", []);

    const lookup = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await registry.dispatchWorkspaceEvent(
      {
        v: 1,
        type: "message.created",
        workspaceId: "ws-1",
        channelId: "ch-allowed",
        ts: "2026-01-01T00:00:00Z",
        data: { id: "m1" },
      },
      lookup,
    );

    // One lookup shared across both sockets; both receive & cache ch-allowed
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(ws1.sent).toHaveLength(1);
    expect(ws2.sent).toHaveLength(1);
    expect(e1.channelsByWorkspace.get("ws-1")?.has("ch-allowed")).toBe(true);

    // Second dispatch for cached ch-allowed needs zero DB lookups
    await registry.dispatchWorkspaceEvent(
      {
        v: 1,
        type: "message.created",
        workspaceId: "ws-1",
        channelId: "ch-allowed",
        ts: "2026-01-01T00:00:01Z",
        data: { id: "m2" },
      },
      lookup,
    );
    expect(lookup).toHaveBeenCalledTimes(1);

    // Negative lookup never delivers & never caches
    await registry.dispatchWorkspaceEvent(
      {
        v: 1,
        type: "message.created",
        workspaceId: "ws-1",
        channelId: "ch-denied",
        ts: "2026-01-01T00:00:02Z",
        data: { id: "m3" },
      },
      lookup,
    );
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(ws1.sent).toHaveLength(2);
    expect(e1.channelsByWorkspace.get("ws-1")?.has("ch-denied")).toBe(false);
  });

  it("terminates dead sockets on heartbeat miss", () => {
    const registry = new WsRegistry();
    const ws = createFakeSocket();
    const entry = makeEntry("s1", "u1", "sess1", ws);
    registry.registerAuthenticated(entry);

    registry.runHeartbeat();
    expect(ws.pings).toBe(1);
    expect(ws.terminated).toBe(false);

    // Next heartbeat without pong terminates socket
    registry.runHeartbeat();
    expect(ws.terminated).toBe(true);
    expect(registry.socketCount).toBe(0);
  });

  it("expires cached positive channel memberships after 60s TTL using injectable clock and re-checks DB once", async () => {
    let fakeNow = 1_000_000;
    const registry = new WsRegistry(undefined, { now: () => fakeNow });
    const ws = createFakeSocket();
    const entry = makeEntry("s-ttl", "u-ttl", "sess-ttl", ws);
    registry.registerAuthenticated(entry);
    registry.subscribeWorkspace(entry, "ws-1", ["ch-1"]);

    const lookup = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const makeEvt = (id: string) => ({
      v: 1 as const,
      type: "message.created" as const,
      workspaceId: "ws-1",
      channelId: "ch-1",
      ts: "2026-01-01T00:00:00Z",
      data: { id },
    });

    // t = 0: cached from subscribe -> 0 DB lookups
    await registry.dispatchWorkspaceEvent(makeEvt("m1"), lookup);
    expect(lookup).toHaveBeenCalledTimes(0);
    expect(ws.sent).toHaveLength(1);

    // t = +59_999ms: still within 60s TTL -> 0 DB lookups
    fakeNow += 59_999;
    await registry.dispatchWorkspaceEvent(makeEvt("m2"), lookup);
    expect(lookup).toHaveBeenCalledTimes(0);
    expect(ws.sent).toHaveLength(2);

    // t = +1ms (exact 60s boundary -> expired): re-checks DB once, returns true, caches another 60s
    fakeNow += 1;
    await registry.dispatchWorkspaceEvent(makeEvt("m3"), lookup);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(ws.sent).toHaveLength(3);

    // Within renewed 60s TTL -> 0 DB lookups
    fakeNow += 30_000;
    await registry.dispatchWorkspaceEvent(makeEvt("m4"), lookup);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(ws.sent).toHaveLength(4);

    // Advance past renewed 60s TTL -> re-checks DB once, returns false -> stops delivering
    fakeNow += 30_000;
    await registry.dispatchWorkspaceEvent(makeEvt("m5"), lookup);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(ws.sent).toHaveLength(4);
  });
});
