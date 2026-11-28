import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { ChannelSidebar } from "../components/workspace/channel-sidebar";
import { ChannelArea } from "../components/workspace/channel-area";
import { ChannelMembersDrawer } from "../components/workspace/channel-members-drawer";
import { WorkspaceShell } from "../views/workspace-shell";
import { WorkspaceSettingsView } from "../views/workspace-settings-view";
import { RealtimeClient, type WsSocketLike } from "../lib/realtime";
import { queryClient } from "../lib/query-client";
import { workspaceKeys, type ChannelDto, type WorkspaceDto } from "../lib/workspace-api";
import type { MessageDto } from "../lib/message-cache";
import { useAuthStore } from "../stores/auth";
import {
  handleRealtimeFrame,
  setWorkspacePresenceSnapshot,
  useRealtimeStore,
} from "../stores/realtime";
import { useUiStore } from "../stores/ui";

const USER_1 = {
  id: "u-1",
  email: "alice@example.com",
  displayName: "Alice Tester",
  avatarUrl: null,
};

const WORKSPACE_1: WorkspaceDto = {
  id: "ws-1",
  name: "Acme Workspace",
  slug: "acme-workspace",
  role: "admin",
  createdAt: "2026-11-20T00:00:00.000Z",
};

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

function makeMsg(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: "01936b8e-7c00-7000-8000-000000000001",
    channelId: "ch-1",
    authorId: "u-2",
    author: { displayName: "Bob" },
    kind: "user",
    body: "Hello!",
    createdAt: new Date().toISOString(),
    editedAt: null,
    deletedAt: null,
    reactions: [],
    mentions: [],
    ...overrides,
  };
}

class FakeTypingWs implements WsSocketLike {
  static instances: FakeTypingWs[] = [];
  readonly sentFrames: Array<Record<string, unknown>> = [];
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {
    FakeTypingWs.instances.push(this);
  }
  send(data: string): void {
    this.sentFrames.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    this.readyState = 3;
  }
  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  triggerServer(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

describe("DC-4b Chat UX & Members Drawer Coverage", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    FakeTypingWs.instances = [];
    useAuthStore.setState({
      status: "authed",
      user: USER_1,
      accessToken: "mem-token",
    });
    useUiStore.setState({
      sidebarOpen: true,
      drawerOpen: false,
      toast: null,
      pendingInviteToken: null,
    });
    useRealtimeStore.setState({
      status: "open",
      reconnectSeq: 0,
      typingByChannel: {},
      presenceByWorkspace: {},
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("1) renders unread bold + mention pills (incl. 99+), updates on message.created/read.updated, shows New divider, and calls POST /read on view", async () => {
    const chGen: ChannelDto = {
      id: "ch-gen",
      workspaceId: "ws-1",
      type: "public",
      name: "general",
      topic: null,
      createdBy: "u-2",
      archivedAt: null,
      createdAt: "2026-11-20T00:00:00.000Z",
      isMember: true,
      lastMessageId: "01936b8e-7c00-7000-8000-000000000005",
      lastReadMessageId: "01936b8e-7c00-7000-8000-000000000005",
      hasUnread: false,
      mentionCount: 0,
    };
    const chAlerts: ChannelDto = {
      id: "ch-alerts",
      workspaceId: "ws-1",
      type: "public",
      name: "alerts",
      topic: null,
      createdBy: "u-2",
      archivedAt: null,
      createdAt: "2026-11-20T00:00:00.000Z",
      isMember: true,
      lastMessageId: "01936b8e-7c00-7000-8000-000000000010",
      lastReadMessageId: "01936b8e-7c00-7000-8000-000000000001",
      hasUnread: true,
      mentionCount: 105,
    };

    queryClient.setQueryData(workspaceKeys.channels("ws-1"), [chGen, chAlerts]);

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ChannelSidebar
            workspace={WORKSPACE_1}
            channels={queryClient.getQueryData<ChannelDto[]>(workspaceKeys.channels("ws-1"))!}
            activeChannelId="ch-gen"
            isLoading={false}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const alertsLink = screen.getByRole("link", { name: /alerts/i });
    expect(alertsLink.className).toContain("font-semibold");
    expect(alertsLink).toHaveTextContent("99+");

    // Incoming WS message.created on inactive #alerts mentioning u-1 increments mentionCount (stays capped)
    act(() => {
      handleRealtimeFrame({
        v: 1,
        type: "message.created",
        workspaceId: "ws-1",
        channelId: "ch-alerts",
        data: makeMsg({
          id: "01936b8e-7c00-7000-8000-000000000020",
          channelId: "ch-alerts",
          mentions: ["u-1"],
        }),
      });
    });

    // Simulate WS read.updated clearing ch-alerts
    act(() => {
      handleRealtimeFrame({
        v: 1,
        type: "read.updated",
        workspaceId: "ws-1",
        channelId: "ch-alerts",
        lastReadMessageId: "01936b8e-7c00-7000-8000-000000000020",
        hasUnread: false,
        mentionCount: 0,
      });
    });

    const updatedChannels = queryClient.getQueryData<ChannelDto[]>(workspaceKeys.channels("ws-1"))!;
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ChannelSidebar
            workspace={WORKSPACE_1}
            channels={updatedChannels}
            activeChannelId="ch-gen"
            isLoading={false}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByRole("link", { name: /alerts/i })).not.toHaveTextContent("99+");
    expect(screen.getByRole("link", { name: /alerts/i }).className).not.toContain("font-semibold");

    // Open unread channel in ChannelArea -> shows "New" divider and triggers POST /read
    const readCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.includes("/members")) return makeJsonResponse({ members: [] });
        if (init?.method === "POST" && url.includes("/read")) {
          readCalls.push(String(init.body));
          return makeJsonResponse({
            lastReadMessageId: "01936b8e-7c00-7000-8000-000000000009",
            mentionCount: 0,
          });
        }
        return makeJsonResponse({
          messages: [
            makeMsg({ id: "01936b8e-7c00-7000-8000-000000000001", body: "Already read" }),
            makeMsg({ id: "01936b8e-7c00-7000-8000-000000000009", body: "Unread message" }),
          ],
          hasMore: false,
        });
      }),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ChannelArea
            workspaceId="ws-1"
            myRole="admin"
            currentUserId="u-1"
            channel={{
              ...chAlerts,
              lastReadMessageId: "01936b8e-7c00-7000-8000-000000000001",
              hasUnread: true,
              mentionCount: 1,
            }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Unread message")).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: /new messages/i })).toBeInTheDocument();

    await waitFor(() => {
      expect(readCalls).toHaveLength(1);
    });
    expect(JSON.parse(readCalls[0]!)).toEqual({
      messageId: "01936b8e-7c00-7000-8000-000000000009",
    });
  });

  it("2) enforces 3s typing throttle on outgoing client frames, ignores self, renders typing bar, and expires after 4.5s", async () => {
    vi.useFakeTimers();
    let nowMs = 10_000;

    const client = new RealtimeClient({
      WebSocketImpl: FakeTypingWs,
      fetchTicket: async () => "t-typing",
      refreshAuth: async () => null,
      now: () => nowMs,
    });
    client.subscribeWorkspace("ws-1");
    await client.connect();
    const sock = FakeTypingWs.instances[0]!;
    sock.triggerOpen();
    sock.triggerServer({ v: 1, type: "authed" });

    // 1st typing sends, 2nd within 1s dropped, after +3000ms next sends
    expect(client.sendTyping("ws-1", "ch-1")).toBe(true);
    nowMs += 1000;
    expect(client.sendTyping("ws-1", "ch-1")).toBe(false);
    nowMs += 2000;
    expect(client.sendTyping("ws-1", "ch-1")).toBe(true);

    expect(sock.sentFrames.filter((f) => f.type === "typing")).toHaveLength(2);

    vi.useRealTimers();

    // Test UI display + 4500ms expiry + self-exclusion
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes("/members")) {
          return makeJsonResponse({
            members: [
              {
                id: "u-2",
                displayName: "Bob",
                avatarUrl: null,
                role: "member",
                joinedAt: "2026-01-01",
              },
              {
                id: "u-3",
                displayName: "Carol",
                avatarUrl: null,
                role: "member",
                joinedAt: "2026-01-01",
              },
            ],
          });
        }
        return makeJsonResponse({ messages: [], hasMore: false });
      }),
    );

    const ch: ChannelDto = {
      id: "ch-1",
      workspaceId: "ws-1",
      type: "public",
      name: "general",
      topic: null,
      createdBy: "u-1",
      archivedAt: null,
      createdAt: "2026-11-20T00:00:00.000Z",
      isMember: true,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ChannelArea workspaceId="ws-1" myRole="admin" currentUserId="u-1" channel={ch} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/message #general/i)).toBeInTheDocument();
    });

    vi.useFakeTimers();

    act(() => {
      // Self typing ignored
      handleRealtimeFrame({
        v: 1,
        type: "typing.started",
        workspaceId: "ws-1",
        channelId: "ch-1",
        data: { userId: "u-1" },
      });
      handleRealtimeFrame({
        v: 1,
        type: "typing.started",
        workspaceId: "ws-1",
        channelId: "ch-1",
        data: { userId: "u-2" },
      });
    });

    expect(screen.getByText("Bob is typing...")).toBeInTheDocument();

    act(() => {
      handleRealtimeFrame({
        v: 1,
        type: "typing.started",
        workspaceId: "ws-1",
        channelId: "ch-1",
        data: { userId: "u-3" },
      });
    });
    expect(screen.getByText("Bob and Carol are typing...")).toBeInTheDocument();

    // Advance 4500ms -> expired
    act(() => {
      vi.advanceTimersByTime(4500);
    });
    expect(screen.queryByText(/is typing|are typing/i)).not.toBeInTheDocument();
  });

  it("3) loads GET /presence snapshot and updates online/offline dots on live presence.changed events", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/v1/workspaces") {
          return makeJsonResponse({ workspaces: [WORKSPACE_1] });
        }
        if (url === "/api/v1/workspaces/ws-1/channels") {
          return makeJsonResponse({
            channels: [
              {
                id: "ch-dm",
                workspaceId: "ws-1",
                type: "dm",
                dmHash: "hash-1",
                createdAt: "2026-11-20T00:00:00.000Z",
                isMember: true,
                otherUser: { id: "u-2", displayName: "Bob Peer" },
              },
            ],
          });
        }
        if (url === "/api/v1/workspaces/ws-1/presence") {
          return makeJsonResponse({ online: ["u-2"] });
        }
        if (url === "/api/v1/workspaces/ws-1/members") {
          return makeJsonResponse({
            members: [
              {
                id: "u-1",
                displayName: "Alice Tester",
                avatarUrl: null,
                role: "admin",
                joinedAt: "2026-01-01",
              },
              {
                id: "u-2",
                displayName: "Bob Peer",
                avatarUrl: null,
                role: "member",
                joinedAt: "2026-01-01",
              },
            ],
          });
        }
        return makeJsonResponse({ messages: [], hasMore: false });
      }),
    );

    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/c/ch-dm"]}>
          <Routes>
            <Route path="/w/:workspaceId/c/:channelId" element={<WorkspaceShell />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findAllByText("Bob Peer");
    await waitFor(() => {
      expect(screen.getAllByLabelText("Online").length).toBeGreaterThanOrEqual(1);
    });

    // Live presence.changed offline updates dot to Offline
    act(() => {
      handleRealtimeFrame({
        v: 1,
        type: "presence.changed",
        workspaceId: "ws-1",
        data: { userId: "u-2", online: false },
      });
    });

    await waitFor(() => {
      expect(screen.queryByLabelText("Online")).not.toBeInTheDocument();
      expect(screen.getAllByLabelText("Offline").length).toBeGreaterThanOrEqual(1);
    });
    unmount();

    // WorkspaceSettingsView also shows presence dots
    setWorkspacePresenceSnapshot("ws-1", ["u-2"]);
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/settings"]}>
          <Routes>
            <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText("Bob Peer");
    expect(screen.getByLabelText("Online")).toBeInTheDocument();
    expect(screen.getByLabelText("Offline")).toBeInTheDocument();
  });

  it("4) supports emoji picker in composer & message reactions and renders calendar date dividers across days", async () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const reactionPutUrls: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.includes("/members")) return makeJsonResponse({ members: [] });
        if (init?.method === "PUT" && url.includes("/reactions/")) {
          reactionPutUrls.push(url);
          return makeJsonResponse({ status: "ok" });
        }
        return makeJsonResponse({
          messages: [
            makeMsg({
              id: "01936b8e-7c00-7000-8000-000000000001",
              body: "Yesterday note",
              createdAt: yesterday.toISOString(),
            }),
            makeMsg({
              id: "01936b8e-7c00-7000-8000-000000000002",
              body: "Today note",
              createdAt: new Date().toISOString(),
            }),
          ],
          hasMore: false,
        });
      }),
    );

    const ch: ChannelDto = {
      id: "ch-1",
      workspaceId: "ws-1",
      type: "public",
      name: "general",
      topic: null,
      createdBy: "u-1",
      archivedAt: null,
      createdAt: "2026-11-20T00:00:00.000Z",
      isMember: true,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ChannelArea workspaceId="ws-1" myRole="admin" currentUserId="u-1" channel={ch} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("separator", { name: /date yesterday/i })).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: /date today/i })).toBeInTheDocument();

    // Open composer emoji picker and select via keyboard ArrowRight + Enter
    fireEvent.click(screen.getByRole("button", { name: /insert emoji/i }));
    const grid = await screen.findByRole("grid", { name: /emoji options/i });
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "Enter" });

    const composer = screen.getByLabelText(/message #general/i) as HTMLTextAreaElement;
    expect(composer.value).toBe("😂");

    // Open message "Add reaction" emoji picker and pick 🚀
    const addReactionButtons = screen.getAllByRole("button", { name: /add reaction/i });
    fireEvent.click(addReactionButtons[0]!);
    fireEvent.change(await screen.findByLabelText(/search emoji/i), {
      target: { value: "rocket" },
    });
    fireEvent.click(await screen.findByRole("button", { name: /emoji rocket ship launch/i }));

    await waitFor(() => {
      expect(reactionPutUrls).toHaveLength(1);
    });
    expect(decodeURIComponent(reactionPutUrls[0]!)).toContain("🚀");
  });

  it("5) private channel Members drawer lists members, displays presence dots, and adds a workspace member", async () => {
    let addedMember = false;

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === "/api/v1/workspaces/ws-1/channels/ch-priv/members" && init?.method === "POST") {
          expect(JSON.parse(String(init.body))).toEqual({ userId: "u-2" });
          addedMember = true;
          return makeJsonResponse({ status: "ok" }, 201);
        }
        if (url === "/api/v1/workspaces/ws-1/channels/ch-priv/members") {
          const base = [
            {
              userId: "u-1",
              displayName: "Alice Tester",
              email: "alice@example.com",
              role: "admin",
              joinedAt: "2026-11-20T00:00:00.000Z",
            },
          ];
          if (addedMember) {
            base.push({
              userId: "u-2",
              displayName: "Bob Candidate",
              email: "bob@example.com",
              role: "member",
              joinedAt: "2026-11-28T00:00:00.000Z",
            });
          }
          return makeJsonResponse({ members: base });
        }
        if (url === "/api/v1/workspaces/ws-1/members") {
          return makeJsonResponse({
            members: [
              {
                id: "u-1",
                displayName: "Alice Tester",
                avatarUrl: null,
                role: "admin",
                joinedAt: "2026-01-01",
              },
              {
                id: "u-2",
                displayName: "Bob Candidate",
                avatarUrl: null,
                role: "member",
                joinedAt: "2026-01-01",
              },
            ],
          });
        }
        return makeJsonResponse({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
      }),
    );

    setWorkspacePresenceSnapshot("ws-1", ["u-1"]);

    const privChannel: ChannelDto = {
      id: "ch-priv",
      workspaceId: "ws-1",
      type: "private",
      name: "secret-team",
      topic: null,
      createdBy: "u-1",
      archivedAt: null,
      createdAt: "2026-11-20T00:00:00.000Z",
      isMember: true,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ChannelMembersDrawer workspaceId="ws-1" channel={privChannel} onClose={() => {}} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Members (1)")).toBeInTheDocument();
    expect(screen.getByText("Alice Tester")).toBeInTheDocument();
    expect(screen.getByLabelText("Online")).toBeInTheDocument();

    const select = await screen.findByLabelText(/add member/i);
    fireEvent.change(select, { target: { value: "u-2" } });
    fireEvent.click(screen.getByRole("button", { name: /^add$/i }));

    expect(await screen.findByText("Members (2)")).toBeInTheDocument();
    const memberList = screen.getByRole("list");
    expect(memberList).toHaveTextContent("Bob Candidate");
  });
});
