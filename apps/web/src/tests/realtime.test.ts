import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { WS_CLOSE_CODES } from "@empulz/shared";
import { RealtimeClient, type WsSocketLike } from "../lib/realtime";

class FakeWebSocket implements WsSocketLike {
  static instances: FakeWebSocket[] = [];
  readonly sentFrames: Array<Record<string, unknown>> = [];
  readyState = 0;

  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  closeCalls: Array<{ code?: number; reason?: string }> = [];

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sentFrames.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    this.readyState = 3;
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  triggerServerMessage(payload: unknown): void {
    this.onmessage?.({ data: typeof payload === "string" ? payload : JSON.stringify(payload) });
  }

  triggerClose(code: number, reason = ""): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("RealtimeClient (framework-free unit tests)", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sends auth ticket as first frame, never in URL, subscribes and resubscribes workspaces", async () => {
    let ticketSeq = 0;
    const client = new RealtimeClient({
      WebSocketImpl: FakeWebSocket,
      fetchTicket: async () => `secret-ticket-${++ticketSeq}`,
      refreshAuth: async () => "new-token",
      getWsUrl: () => "ws://localhost:5173/api/ws",
      random: () => 0.5,
    });

    client.subscribeWorkspace("ws-1");
    await client.connect();
    expect(FakeWebSocket.instances).toHaveLength(1);
    const sock1 = FakeWebSocket.instances[0]!;
    expect(sock1.url).toBe("ws://localhost:5173/api/ws");
    expect(sock1.url).not.toContain("secret-ticket");

    sock1.triggerOpen();
    expect(sock1.sentFrames[0]).toEqual({ v: 1, type: "auth", ticket: "secret-ticket-1" });

    sock1.triggerServerMessage({ v: 1, type: "authed", userId: "u-1", sessionId: "s-1" });
    expect(client.getStatus()).toBe("open");
    expect(sock1.sentFrames[1]).toEqual({ v: 1, type: "subscribe", workspaceId: "ws-1" });

    client.unsubscribeWorkspace("ws-1");
    client.subscribeWorkspace("ws-2");
    expect(sock1.sentFrames[2]).toEqual({ v: 1, type: "unsubscribe", workspaceId: "ws-1" });
    expect(sock1.sentFrames[3]).toEqual({ v: 1, type: "subscribe", workspaceId: "ws-2" });

    // Abnormal close -> reconnect and resubscribe ws-2
    sock1.triggerClose(1001, "Server restarting");
    expect(client.getStatus()).toBe("reconnecting");

    await vi.advanceTimersByTimeAsync(500); // attempt 0 -> floor(0.5 * 1000) = 500ms
    await flushMicrotasks();

    expect(FakeWebSocket.instances).toHaveLength(2);
    const sock2 = FakeWebSocket.instances[1]!;
    sock2.triggerOpen();
    sock2.triggerServerMessage({ v: 1, type: "authed", userId: "u-1", sessionId: "s-1" });
    expect(sock2.sentFrames).toEqual([
      { v: 1, type: "auth", ticket: "secret-ticket-2" },
      { v: 1, type: "subscribe", workspaceId: "ws-2" },
    ]);
  });

  it("uses full-jitter exponential backoff capped at 30s and resets after 10s stable open", async () => {
    const client = new RealtimeClient({
      WebSocketImpl: FakeWebSocket,
      fetchTicket: async () => "t-1",
      refreshAuth: async () => "new-token",
      getWsUrl: () => "ws://localhost:5173/api/ws",
      random: () => 0.5,
    });

    await client.connect();
    FakeWebSocket.instances[0]!.triggerOpen();
    FakeWebSocket.instances[0]!.triggerClose(1006);
    // attempt 0: floor(0.5 * 1000) = 500ms
    await vi.advanceTimersByTimeAsync(499);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(FakeWebSocket.instances).toHaveLength(2);

    // attempt 1: floor(0.5 * 2000) = 1000ms
    FakeWebSocket.instances[1]!.triggerOpen();
    FakeWebSocket.instances[1]!.triggerClose(1006);
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeWebSocket.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(FakeWebSocket.instances).toHaveLength(3);

    // Stable open for 10s resets attempt back to 0 (500ms instead of 2000ms)
    FakeWebSocket.instances[2]!.triggerOpen();
    FakeWebSocket.instances[2]!.triggerServerMessage({ v: 1, type: "authed" });
    await vi.advanceTimersByTimeAsync(10_000);
    FakeWebSocket.instances[2]!.triggerClose(1006);
    await vi.advanceTimersByTimeAsync(500);
    await flushMicrotasks();
    expect(FakeWebSocket.instances).toHaveLength(4);
  });

  it("sends ping every 15s and reconnects if pong is missing within 10s", async () => {
    const client = new RealtimeClient({
      WebSocketImpl: FakeWebSocket,
      fetchTicket: async () => "t-hb",
      refreshAuth: async () => "tok",
      getWsUrl: () => "ws://localhost:5173/api/ws",
      random: () => 0,
    });

    await client.connect();
    const sock = FakeWebSocket.instances[0]!;
    sock.triggerOpen();
    sock.triggerServerMessage({ v: 1, type: "authed" });

    // First ping at 15s -> reply with pong within 5s
    await vi.advanceTimersByTimeAsync(15_000);
    expect(sock.sentFrames).toContainEqual({ v: 1, type: "ping" });
    sock.triggerServerMessage({ v: 1, type: "pong" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(client.getStatus()).toBe("open");

    // Second ping at next 5s (total 30s) -> NO pong -> closes after 10s timeout
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sock.sentFrames.filter((f) => f.type === "ping")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sock.closeCalls).toHaveLength(1);
    expect(client.getStatus()).toBe("reconnecting");
  });

  it("handles 4401 (refresh once then logout), 4403, 4409, 4429 (>=30s), and 4400", async () => {
    const refreshAuth = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce("refreshed");
    const onLogout = vi.fn();
    const onWorkspaceRevoked = vi.fn();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const client = new RealtimeClient({
      WebSocketImpl: FakeWebSocket,
      fetchTicket: async () => "t-codes",
      refreshAuth,
      onLogout,
      onWorkspaceRevoked,
      isDev: true,
      random: () => 0,
    });

    // 4401 #1 -> refresh succeeds -> reconnects
    await client.connect();
    FakeWebSocket.instances[0]!.triggerClose(WS_CLOSE_CODES.AUTH_FAILED);
    await flushMicrotasks();
    expect(refreshAuth).toHaveBeenCalledTimes(1);
    expect(FakeWebSocket.instances).toHaveLength(2);

    // 4401 #2 without authed recovery -> logs out instead of looping
    FakeWebSocket.instances[1]!.triggerClose(WS_CLOSE_CODES.AUTH_FAILED);
    await flushMicrotasks();
    expect(onLogout).toHaveBeenCalledTimes(1);

    // 4409 -> stops auto-reconnect with closed_elsewhere; manualReconnect resumes
    client.manualReconnect();
    await flushMicrotasks();
    const sock3 = FakeWebSocket.instances[2]!;
    sock3.triggerClose(WS_CLOSE_CODES.SOCKET_LIMIT);
    await flushMicrotasks();
    expect(client.getStatus()).toBe("closed_elsewhere");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWebSocket.instances).toHaveLength(3);

    client.manualReconnect();
    await flushMicrotasks();
    expect(FakeWebSocket.instances).toHaveLength(4);

    // 4429 -> waits at least 30_000ms
    const sock4 = FakeWebSocket.instances[3]!;
    sock4.triggerOpen();
    sock4.triggerServerMessage({ v: 1, type: "authed" });
    sock4.triggerClose(WS_CLOSE_CODES.RATE_LIMITED);
    await flushMicrotasks();
    expect(client.getStatus()).toBe("reconnecting");
    await vi.advanceTimersByTimeAsync(29_999);
    expect(FakeWebSocket.instances).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    await flushMicrotasks();
    expect(FakeWebSocket.instances).toHaveLength(5);

    // 4400 -> stops auto-reconnect + logs in dev
    FakeWebSocket.instances[4]!.triggerClose(WS_CLOSE_CODES.INVALID_FRAMES);
    await flushMicrotasks();
    expect(client.getStatus()).toBe("idle");
    expect(errorSpy).toHaveBeenCalled();

    // 4403 -> triggers workspace revoked
    client.manualReconnect();
    await flushMicrotasks();
    FakeWebSocket.instances[5]!.triggerClose(WS_CLOSE_CODES.WORKSPACE_REMOVED);
    await flushMicrotasks();
    expect(onWorkspaceRevoked).toHaveBeenCalledTimes(1);
  });

  it("ignores unknown server frames & malformed JSON safely and closes with 1000 on disconnect", async () => {
    const receivedFrames: unknown[] = [];
    const client = new RealtimeClient({
      WebSocketImpl: FakeWebSocket,
      fetchTicket: async () => "t-safe",
      refreshAuth: async () => null,
      onFrame: (f) => receivedFrames.push(f),
    });

    await client.connect();
    const sock = FakeWebSocket.instances[0]!;
    sock.triggerOpen();
    sock.triggerServerMessage({ v: 1, type: "authed" });

    expect(() => {
      sock.triggerServerMessage("not-valid-json{{{");
      sock.triggerServerMessage({ v: 1, type: "typing.started", data: { userId: "u-2" } });
      sock.triggerServerMessage({
        v: 1,
        type: "presence.changed",
        data: { userId: "u-2", online: true },
      });
      sock.triggerServerMessage({ v: 1, type: "read.updated", channelId: "c-1" });
    }).not.toThrow();

    expect(receivedFrames).toHaveLength(3);

    client.disconnect();
    expect(client.getStatus()).toBe("idle");
    expect(sock.closeCalls).toEqual([{ code: 1000, reason: "Client logout" }]);
  });
});
