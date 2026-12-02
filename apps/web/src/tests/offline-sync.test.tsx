import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { resetUndoSendStoreForTests, setUndoSendDelayMsForTests } from "../lib/undo-send";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceShell } from "../views/workspace-shell";
import { queryClient } from "../lib/query-client";
import { messageKeys, type ChannelMessageCache, type MessageDto } from "../lib/message-cache";
import {
  attachNetworkListeners,
  pingNetworkHealth,
  setBrowserOnlineState,
  syncRealtimeStatusToNetwork,
  useNetworkStore,
} from "../lib/network";
import { clearOutbox, drainOutbox, enqueueOutboxMessage, useOutboxStore } from "../lib/outbox";
import { ApiError } from "../lib/api-client";
import type { ChannelDto, WorkspaceDto } from "../lib/workspace-api";
import { useAuthStore } from "../stores/auth";
import { useRealtimeStore } from "../stores/realtime";
import { useUiStore } from "../stores/ui";

const USER_1 = {
  id: "u-offline-1",
  email: "alice@example.com",
  displayName: "Alice Offline",
  avatarUrl: null,
};

const WS_ID = "01936b8e-7c00-7000-8000-000000000010";
const CH_ID = "01936b8e-7c00-7000-8000-000000000020";
const MSG_1 = "01936b8e-7c00-7000-8000-000000000101";
const MSG_2 = "01936b8e-7c00-7000-8000-000000000102";

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

const WORKSPACE_FIXTURE: WorkspaceDto = {
  id: WS_ID,
  slug: "acme",
  name: "Acme Labs",
  role: "member",
  createdAt: "2026-11-01T00:00:00.000Z",
};

const CHANNEL_FIXTURE: ChannelDto = {
  id: CH_ID,
  workspaceId: WS_ID,
  type: "public",
  name: "general",
  topic: "General discussion",
  createdBy: USER_1.id,
  archivedAt: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  isMember: true,
  hasUnread: false,
  mentionCount: 0,
  lastMessageId: MSG_1,
  lastMessageAt: "2026-11-29T07:00:00.000Z",
  lastReadMessageId: MSG_1,
};

function makeMsg(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: MSG_1,
    channelId: CH_ID,
    authorId: USER_1.id,
    author: { displayName: USER_1.displayName },
    kind: "user",
    body: "Initial synced message",
    createdAt: "2026-11-29T07:00:00.000Z",
    editedAt: null,
    deletedAt: null,
    reactions: [],
    mentions: [],
    attachments: [],
    unfurls: [],
    ...overrides,
  };
}

function renderShell() {
  return render(
    <MemoryRouter initialEntries={[`/w/${WS_ID}/c/${CH_ID}`]}>
      <QueryClientProvider client={queryClient}>
        <Routes>
          <Route path="/w/:workspaceId/c/:channelId" element={<WorkspaceShell />} />
        </Routes>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe("Phase 4.2 Offline Sync, Network Store, Outbox & Catch-Up Stream Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    clearOutbox();
    resetUndoSendStoreForTests();
    setUndoSendDelayMsForTests(0);
    setBrowserOnlineState(true);
    syncRealtimeStatusToNetwork("open");
    useAuthStore.setState({ status: "authed", user: USER_1, accessToken: "token" });
    useRealtimeStore.setState({ status: "open", reconnectSeq: 0, presenceByWorkspace: {} });
    useUiStore.setState({
      sidebarOpen: true,
      drawerOpen: false,
      pinsOpen: false,
      activeThreadParentId: null,
      searchOpen: false,
      toast: null,
      pendingInviteToken: null,
    });
  });

  afterEach(() => {
    clearOutbox();
    setBrowserOnlineState(true);
    vi.unstubAllGlobals();
  });

  it("tracks online/offline browser events, heartbeat ping, and realtime status transitions", async () => {
    const fetchMock = vi.fn().mockResolvedValue(makeJsonResponse({ status: "ok" }));
    vi.stubGlobal("fetch", fetchMock);
    const detach = attachNetworkListeners({ fetchImpl: fetchMock as unknown as typeof fetch });

    try {
      syncRealtimeStatusToNetwork("reconnecting");
      expect(useNetworkStore.getState().wsStatus).toBe("reconnecting");
      expect(useNetworkStore.getState().reconnecting).toBe(true);

      syncRealtimeStatusToNetwork("open");
      expect(useNetworkStore.getState().wsStatus).toBe("connected");
      expect(useNetworkStore.getState().reconnecting).toBe(false);
      expect(useNetworkStore.getState().lastConnectedAt).not.toBeNull();

      window.dispatchEvent(new Event("offline"));
      expect(useNetworkStore.getState().isOnline).toBe(false);
      expect(useNetworkStore.getState().wsStatus).toBe("offline");

      window.dispatchEvent(new Event("online"));
      expect(useNetworkStore.getState().isOnline).toBe(true);
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          "/api/health",
          expect.objectContaining({ method: "GET" }),
        );
      });

      const ok = await pingNetworkHealth(fetchMock as unknown as typeof fetch);
      expect(ok).toBe(true);
    } finally {
      detach();
    }
  });

  it("queues failed offline/network messages in outbox, skips auto-drain on 4xx, and drains retryable items sequentially", async () => {
    const sentOrder: string[] = [];
    const sender = vi.fn().mockImplementation(async (_wsId, _chId, input) => {
      sentOrder.push(input.body);
      if (input.body === "Permanent 400") {
        throw new ApiError("Bad body", 400, "VALIDATION_ERROR");
      }
      return makeMsg({
        id:
          input.body === "Queued first"
            ? "01936b8e-7c00-7000-8000-000000000201"
            : "01936b8e-7c00-7000-8000-000000000202",
        clientMsgId: input.clientMsgId,
        body: input.body,
      });
    });

    // Offline send queues without calling sender
    setBrowserOnlineState(false);
    const ok1 = await enqueueOutboxMessage(
      {
        clientMsgId: "c-1",
        workspaceId: WS_ID,
        channelId: CH_ID,
        authorId: USER_1.id,
        authorDisplayName: USER_1.displayName,
        body: "Queued first",
      },
      sender,
    );
    const ok2 = await enqueueOutboxMessage(
      {
        clientMsgId: "c-2",
        workspaceId: WS_ID,
        channelId: CH_ID,
        authorId: USER_1.id,
        authorDisplayName: USER_1.displayName,
        body: "Queued second",
      },
      sender,
    );
    expect(ok1).toBe(false);
    expect(ok2).toBe(false);
    expect(sender).not.toHaveBeenCalled();

    expect(useOutboxStore.getState().items.map((i) => i.status)).toEqual(["failed", "failed"]);

    // Online 4xx failure is NOT auto-retryable (set state directly so global onNetworkOnline doesn't invoke real fetch before drainOutbox(sender))
    useNetworkStore.setState({ isOnline: true, wsStatus: "connected", reconnecting: false });
    const okBad = await enqueueOutboxMessage(
      {
        clientMsgId: "c-bad",
        workspaceId: WS_ID,
        channelId: CH_ID,
        authorId: USER_1.id,
        authorDisplayName: USER_1.displayName,
        body: "Permanent 400",
      },
      sender,
    );
    expect(okBad).toBe(false);
    const badItem = useOutboxStore.getState().items.find((i) => i.clientMsgId === "c-bad");
    expect(badItem?.retryable).toBe(false);

    // Drain retries c-1 then c-2 sequentially and leaves c-bad alone
    sentOrder.length = 0;
    await drainOutbox(sender);

    expect(sentOrder).toEqual(["Queued first", "Queued second"]);
    expect(useOutboxStore.getState().items.find((i) => i.clientMsgId === "c-1")?.status).toBe(
      "sent",
    );
    expect(useOutboxStore.getState().items.find((i) => i.clientMsgId === "c-2")?.status).toBe(
      "sent",
    );
    expect(useOutboxStore.getState().items.find((i) => i.clientMsgId === "c-bad")?.status).toBe(
      "failed",
    );

    const cache = queryClient.getQueryData<ChannelMessageCache>(messageKeys.channel(WS_ID, CH_ID));
    const confirmedBodies = (cache?.messages ?? [])
      .filter((m) => !m.optimisticStatus)
      .map((m) => m.body);
    expect(confirmedBodies).toEqual(["Queued first", "Queued second"]);
  });

  it("shows top offline/reconnecting banner on offline event, drains outbox on online restore, and hydrates catch-up stream without duplicate IDs", async () => {
    class MockWebSocket {
      static readonly OPEN = 1;
      readyState = 1;
      onopen: ((ev: unknown) => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      constructor() {
        setTimeout(() => this.onopen?.({}), 0);
      }
      send(raw: string) {
        const msg = JSON.parse(raw) as { type: string; workspaceId?: string };
        if (msg.type === "auth") {
          setTimeout(() => this.onmessage?.({ data: JSON.stringify({ type: "authed" }) }), 0);
        } else if (msg.type === "subscribe") {
          setTimeout(
            () =>
              this.onmessage?.({
                data: JSON.stringify({ type: "subscribed", workspaceId: msg.workspaceId }),
              }),
            0,
          );
        }
      }
      close() {
        this.readyState = 3;
      }
    }
    vi.stubGlobal("WebSocket", MockWebSocket);

    const m1 = makeMsg({ id: MSG_1, body: "Initial synced message" });
    const m2 = makeMsg({ id: MSG_2, body: "Missed offline message" });
    const deliveredAfterOnline: string[] = [];

    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u === "/api/health") {
        return makeJsonResponse({ status: "ok" });
      }
      if (u === "/api/v1/auth/ws-ticket") {
        return makeJsonResponse({ ticket: "ws-ticket-test" });
      }
      if (u === "/api/v1/workspaces") {
        return makeJsonResponse({ workspaces: [WORKSPACE_FIXTURE] });
      }
      if (u === `/api/v1/workspaces/${WS_ID}/channels`) {
        return makeJsonResponse({ channels: [CHANNEL_FIXTURE] });
      }
      if (u === `/api/v1/workspaces/${WS_ID}/members`) {
        return makeJsonResponse({
          members: [
            {
              id: USER_1.id,
              displayName: USER_1.displayName,
              avatarUrl: null,
              role: "member",
              joinedAt: "2026-11-01",
            },
          ],
        });
      }
      if (u === `/api/v1/workspaces/${WS_ID}/presence`) {
        return makeJsonResponse({ online: [USER_1.id] });
      }
      if (u === `/api/v1/workspaces/${WS_ID}/channels/${CH_ID}/pins`) {
        return makeJsonResponse({ pinnedMessages: [] });
      }
      if (u.includes(`/channels/${CH_ID}/messages`) && init?.method === "POST") {
        const parsed = JSON.parse(init.body as string) as { clientMsgId: string; body: string };
        deliveredAfterOnline.push(parsed.body);
        return makeJsonResponse(
          {
            message: makeMsg({
              id: "01936b8e-7c00-7000-8000-000000000103",
              clientMsgId: parsed.clientMsgId,
              body: parsed.body,
            }),
          },
          201,
        );
      }
      if (u.includes(`after=${MSG_1}`)) {
        // Intentionally return both m1 (duplicate) and m2 (new) to assert client deduplication
        return makeJsonResponse({ messages: [m1, m2], hasMore: false });
      }
      if (u.includes(`/channels/${CH_ID}/messages`)) {
        const current = queryClient.getQueryData<ChannelMessageCache>(
          messageKeys.channel(WS_ID, CH_ID),
        );
        return makeJsonResponse({
          messages: current ? [m1, m2] : [m1],
          hasMore: false,
        });
      }
      return makeJsonResponse({});
    });
    vi.stubGlobal("fetch", fetchMock);

    renderShell();

    expect(await screen.findByText("Initial synced message")).toBeInTheDocument();
    expect(screen.queryByTestId("offline-reconnect-banner")).not.toBeInTheDocument();

    // Simulate network dropping offline
    fireEvent(window, new Event("offline"));

    const banner = await screen.findByTestId("offline-reconnect-banner");
    expect(banner).toHaveTextContent("You are currently offline. Reconnecting to Empulz Chat...");
    expect(within(banner).getByRole("button", { name: "Retry Now" })).toBeInTheDocument();

    // Compose and send a message while offline -> queued as failed immediately
    const composer = screen.getByLabelText("Message #general");
    fireEvent.change(composer, { target: { value: "Queued while offline" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(await screen.findByText("Offline — queued for retry")).toBeInTheDocument();
    expect(deliveredAfterOnline).toHaveLength(0);

    // Click Retry Now (still pings health) -> then restore online event
    fireEvent.click(within(banner).getByRole("button", { name: "Retry Now" }));
    fireEvent(window, new Event("online"));

    await waitFor(() => {
      expect(deliveredAfterOnline).toEqual(["Queued while offline"]);
    });

    // Simulate WS auth completing after reconnect -> banner dismisses cleanly
    syncRealtimeStatusToNetwork("open");
    await waitFor(() => {
      expect(screen.queryByTestId("offline-reconnect-banner")).not.toBeInTheDocument();
    });

    // Simulate WS reconnect catch-up (?after=MSG_1 returns overlapping m1 + m2)
    useRealtimeStore.setState({ status: "open", reconnectSeq: 1 });
    expect(await screen.findByText("Missed offline message")).toBeInTheDocument();

    // Assert zero duplicate message IDs in rendered list or query cache
    expect(screen.getAllByText("Initial synced message")).toHaveLength(1);
    const cache = queryClient.getQueryData<ChannelMessageCache>(messageKeys.channel(WS_ID, CH_ID));
    const ids = (cache?.messages ?? []).map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
